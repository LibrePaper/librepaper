import assert from "node:assert/strict";

export async function checkContainers(page) {
  const listSource = "Alpha -- - beta\n\nAfter";
  await page.evaluate(source => window.mountCustomPaper("markdown", source), listSource);
  await page.locator(".ProseMirror").waitFor({ state: "visible" });
  assert(await page.evaluate(() => window.caretAt("- beta")), "caret reaches the hyphenated list tail");
  await page.keyboard.press("Enter");
  await page.keyboard.type("X");
  const listExpected = "Alpha --\n\nX\\- beta\n\nAfter";
  assert.equal(await page.evaluate(() => window.currentText()), listExpected, "Enter before the list marker and immediate typing preserve exact source");
  const caret = await page.evaluate(() => {
    const view = document.querySelector(".pm-paper").pmEditor;
    return view.state.doc.resolve(view.state.selection.head).parent.textContent;
  });
  assert.equal(caret, "X- beta", "caret stays in the new paragraph");

  const figure = String.raw`\documentclass{article}
\begin{document}
\begin{figure}
\includegraphics{plot.pdf}
\caption{Caption tail.}
\end{figure}
\end{document}`;
  await page.evaluate(source => window.mountCustomPaper("latex", source), figure);
  await page.locator(".ProseMirror").waitFor({ state: "visible" });
  await page.evaluate(async () => navigator.clipboard.writeText("First line 5%\nsecond line"));
  await page.evaluate(() => window.caretAt("Caption tail", 0));
  await page.keyboard.press("Control+v");
  await page.waitForFunction(() => window.currentText().includes("second line"));
  const pastedFigure = figure.replace("Caption tail.", "First line 5\\% second lineCaption tail.");
  assert.equal(await page.evaluate(() => window.currentText()), pastedFigure, "multiline figure caption paste escapes percent and preserves the original tail");

  const cases = [
    ["quarto", "::: {.card}\n\nAlpha beta\n\n:::\n", "Alpha beta", "::: {.card}\n\nAlpha\n\nXbeta\n\n:::\n"],
    ["typst", "#block[\n  Alpha beta\n]\n", "Alpha beta", "#block[\n  Alpha\n\n  Xbeta\n]\n"],
    ["markdown", "> Alpha beta\n", "Alpha beta", "> Alpha\n>\n> Xbeta\n"],
  ];
  for (const [format, source, target, expected] of cases) {
    await page.evaluate(([name, value]) => window.mountCustomPaper(name, value), [format, source]);
    await page.locator(".ProseMirror").waitFor({ state: "visible" });
    assert(await page.evaluate(text => window.caretAt(text, 5), target), `${format} caret is placed inside the paragraph`);
    await page.keyboard.press("Enter");
    await page.keyboard.type("X");
    assert.equal(await page.evaluate(() => window.currentText()), expected, `${format} Enter and typing preserve container markers`);
  }
}
