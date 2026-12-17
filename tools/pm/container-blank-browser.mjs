import assert from "node:assert/strict";

// [format, source of a container with these paragraphs, whether an empty paragraph stays in view]
const containers = [
  ["markdown", (...rows) => `::: {.note}\n${rows.join("\n\n")}\n:::\n\nAfter\n`, true],
  ["markdown", (...rows) => `${rows.map(row => `> ${row}`).join("\n>\n")}\n\nAfter\n`, false],
  ["quarto", (...rows) => `::: {.callout-note}\n${rows.join("\n\n")}\n:::\n\nAfter\n`, true],
  ["latex", (...rows) => `\\begin{theorem}\n${rows.join("\n\n")}\n\\end{theorem}\n\nAfter\n`, true],
  ["latex", (...rows) => `\\begin{quote}\n${rows.join("\n\n")}\n\\end{quote}\n\nAfter\n`, false],
  ["typst", (...rows) => `#block[\n${rows.map(row => `  ${row}`).join("\n\n")}\n]\n\nAfter\n`, true],
];

/** Press Enter in a container, type nothing there, and go on elsewhere with real keys. */
export async function checkContainerBlank(page) {
  const text = () => page.evaluate(() => window.currentText());
  const caret = async (needle, offset) => assert.equal(await page.evaluate(([value, at]) => window.caretAt(value, at), [needle, offset]), true);
  const blanks = () => page.evaluate(() => {
    let count = 0;
    document.querySelector(".pm-paper").pmEditor.state.doc.descendants(node => { if (node.type.name === "paragraph" && !node.content.size) count++; });
    return count;
  });
  for (const [format, source, stays] of containers) {
    const label = `${format} ${JSON.stringify(source("First", "Third"))}`;
    const open = async () => {
      await page.evaluate(([name, value]) => window.mountCustomPaper(name, value), [format, source("First", "Third")]);
      await page.locator(".pm-paper .ProseMirror").waitFor({ state: "visible" });
      await caret("First", 5);
      await page.keyboard.press("Enter");
      assert.equal(await blanks(), 1, `${label}: Enter opens an empty paragraph`);
      assert.equal(await text(), source("First", "Third"), `${label}: it alone changes nothing`);
    };

    await open();
    await caret("After", 5);
    await page.keyboard.type("XY");
    assert.equal(await text(), source("First", "Third").replace("After", "AfterXY"), `${label}: an edit after the container is saved`);
    assert.equal(await blanks(), stays ? 1 : 0, `${label}: the empty paragraph ${stays ? "stays" : "goes away"}`);
    await caret("Third", 5);
    await page.keyboard.type("!");
    assert.equal(await text(), source("First", "Third!").replace("After", "AfterXY"), `${label}: an edit in the container is saved`);
    if (stays) {
      await page.locator(".pm-paper .ProseMirror p").filter({ hasNotText: /\S/ }).click();
      await page.keyboard.type("New");
      assert.equal(await text(), source("First", "New", "Third!").replace("After", "AfterXY"), `${label}: text goes into the empty paragraph later`);
    }

    await open();
    await caret("Third", 5);
    const cdp = await page.context().newCDPSession(page);
    const composed = source("First", "Third\u4eee\u540d");
    try {
      await cdp.send("Input.imeSetComposition", { text: "\u304b\u306a", selectionStart: 2, selectionEnd: 2 });
      await cdp.send("Input.insertText", { text: "\u4eee\u540d" });
      await page.waitForFunction(value => window.currentText() === value, composed);
    } finally {
      await cdp.detach();
    }
    await caret("First", 5);
    await page.keyboard.type("!");
    assert.equal(await text(), composed.replace("First", "First!"), `${label}: editing goes on after a composition`);
  }

  // Enter twice at the end of a list leaves it; the next edit is somewhere else.
  const list = "- First.\n- Second.\n\nAfter\n";
  await page.evaluate(value => window.mountCustomPaper("markdown", value), list);
  await page.locator(".pm-paper .ProseMirror").waitFor({ state: "visible" });
  await caret("Second.", 7);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  const left = await text();
  await caret("After", 5);
  await page.keyboard.type("XY");
  assert.equal(await text(), left.replace("After", "AfterXY"), "an edit is saved after leaving a list");
}
