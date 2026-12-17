import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const waitForSource = (page, expected) => page.waitForFunction(value => window.currentText() === value, expected);

export async function checkLatexFinal(page) {
  const declared = String.raw`\documentclass{article}
\usepackage{tcolorbox}
\usetcbslibrary{theorems} \newtcbtheorem[number within=section]{theorem}{Theorem}{}{thm}
`;
  const theorem = String.raw`\begin{theorem}{Lower bound}{lower}
  Every chain has a minimal element.
\end{theorem}`;
  const source = `${declared}\\begin{document}\n\nBefore stays.\n\n${theorem}\n\nAfter stays.\n\n\\end{document}\n`;
  await page.evaluate(value => window.mountCustomPaper("latex", value), source);
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor({ state: "visible" });
  const title = editor.locator("h1,h2,h3,h4,h5,h6,p").filter({ hasText: /^Lower bound$/ });
  assert.equal(await title.textContent(), "Lower bound");
  assert.equal((await editor.innerText()).includes("{lower}"), false, "native theorem id stays hidden");
  assert.equal((await editor.innerText()).includes("newtcbtheorem"), false, "the declaration stays hidden");
  await title.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.type("Upper limit");
  const titled = source.replace("{Lower bound}", "{Upper limit}");
  await waitForSource(page, titled);
  const body = editor.locator("p").filter({ hasText: /^Every chain has a minimal element\.$/ });
  await body.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Indeed.");
  const edited = titled.replace("minimal element.", "minimal element. Indeed.");
  await waitForSource(page, edited);
  await page.evaluate(value => window.mountCustomPaper("latex", value), edited);
  await waitForSource(page, edited);
  assert.equal(await editor.locator("h1,h2,h3,h4,h5,h6,p").filter({ hasText: /^Upper limit$/ }).textContent(), "Upper limit");

  const tail = "\\end{document}\nNotes typed after the end are ignored by LaTeX.\n";
  const ended = `\\documentclass{article}\n\\begin{document}\n\nBefore stays.\n\nFinal sentence of the paper.\n${tail}`;
  await page.evaluate(value => window.mountCustomPaper("latex", value), ended);
  assert.equal((await editor.innerText()).includes("Notes typed after"), false);
  const last = editor.locator("p").filter({ hasText: /^Final sentence of the paper\.$/ });
  await last.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("One more.");
  const extended = ended.replace("paper.\n", "paper.\n\nOne more.\n");
  await waitForSource(page, extended);
  await page.keyboard.press("Control+z");
  await waitForSource(page, ended);
  assert.equal((await editor.innerText()).includes("Notes typed after"), false);

  const tutorial = readFileSync(new URL("../../docs/examples/tutorial-latex/librepaper.tex", import.meta.url), "utf8");
  await page.evaluate(value => window.mountCustomPaper("latex", value), tutorial);
  const tutorialTitle = editor.locator(".pm-document-title");
  const start = await tutorialTitle.evaluate(node => {
    node.scrollIntoView({ block: "center" });
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getClientRects()[0];
    return { x: rect.left + 1, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(start.x, start.y);
  await page.keyboard.type("Explore ");
  const updatedTutorial = tutorial.replace("\\title{Learn", "\\title{Explore Learn");
  await waitForSource(page, updatedTutorial);
  await page.evaluate(value => window.mountCustomPaper("latex", value), updatedTutorial);
  await waitForSource(page, updatedTutorial);
  assert.equal((await editor.locator(".pm-document-title").textContent()).startsWith("Explore Learn LibrePaper with"), true);
  assert.equal(await page.evaluate(() => window.currentText()), updatedTutorial);
  await checkTitleBlockCommands(page);
}


async function checkTitleBlockCommands(page) {
  const editor = page.locator(".pm-paper .ProseMirror");
  const preamble = "\\documentclass{article}\n\\usepackage{tcolorbox}\n\\newtcbtheorem{theorem}{Theorem}{}{thm}\n";
  const cases = [
    [preamble, "\\begin{theorem}{Main result}{main}\nEvery chain has a minimal element.\n\\end{theorem}"],
    ["\\documentclass{beamer}\n", "\\begin{frame}{Main result}\nEvery chain has a minimal element.\n\\end{frame}"],
    ["\\documentclass{beamer}\n", "\\begin{frame}\n\\frametitle{Main result}\nEvery chain has a minimal element.\n\\end{frame}"],
  ];
  for (const [header, block] of cases) {
    const source = `${header}\\begin{document}\n\nBefore stays.\n\n${block}\n\nAfter stays.\n\n\\end{document}\n`;
    await page.evaluate(value => window.mountCustomPaper("latex", value), source);
    await editor.waitFor({ state: "visible" });
    const title = editor.locator("h1,h2,h3,h4,h5,h6,p").filter({ hasText: /^Main result$/ });
    const style = page.getByRole("combobox", { name: "Block style" });
    for (const command of ["h1", "paragraph"]) {
      await title.click();
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowRight");
      await style.selectOption(command);
      assert.equal(await page.evaluate(() => window.currentText()), source, "block style commands preserve native title arguments");
      assert.equal(await title.count(), 1);
    }
    await title.click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    await page.waitForFunction(() => window.getSelection()?.toString() === "Main result");
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await editor.evaluate(element => {
      const data = new DataTransfer();
      data.setData("text/plain", "First paragraph\n\nSecond paragraph");
      data.setData("text/html", "<p>First paragraph</p><p>Second paragraph</p>");
      const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
      if (event.clipboardData !== data) Object.defineProperty(event, "clipboardData", { value: data });
      element.dispatchEvent(event);
    });
    const expected = source.replace("{Main result}", "{First paragraph Second paragraph}");
    assert.equal(await page.evaluate(() => window.currentText()), expected);
    await waitForSource(page, expected);
    assert.equal(await title.count(), 0);
    assert.equal(await editor.locator("h1,h2,h3,h4,h5,h6,p").filter({ hasText: /^First paragraph Second paragraph$/ }).count(), 1);
    await page.keyboard.press("Control+z");
    await waitForSource(page, source);
    assert.equal(await title.count(), 1);
  }
}
