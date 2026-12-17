import assert from "node:assert/strict";

const containers = [
  ["markdown", (...rows) => `::: {.note}\n${rows.join("\n\n")}\n:::\n\nAfter\n`],
  ["markdown", (...rows) => `${rows.map(row => `> ${row}`).join("\n>\n")}\n\nAfter\n`],
  ["quarto", (...rows) => `::: {.callout-note}\n${rows.join("\n\n")}\n:::\n\nAfter\n`],
  ["latex", (...rows) => `\\begin{theorem}\n${rows.join("\n\n")}\n\\end{theorem}\n\nAfter\n`],
  ["latex", (...rows) => `\\begin{quote}\n${rows.join("\n\n")}\n\\end{quote}\n\nAfter\n`],
  ["typst", (...rows) => `#block[\n${rows.map(row => `  ${row}`).join("\n\n")}\n]\n\nAfter\n`],
];

async function enterBlank(page, format, source) {
  await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
  await page.locator(".pm-paper .ProseMirror").waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.caretAt("First", 5)), true, `${format}: caret reaches container text`);
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: Enter opens a source-neutral blank`);
}

async function startAndCancelComposition(page, format, source) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.imeSetComposition", { text: "かな", selectionStart: 2, selectionEnd: 2 });
    await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
    await page.waitForFunction(() => !document.querySelector(".pm-paper .ProseMirror")?.textContent.includes("かな"));
  } finally {
    await cdp.detach();
  }
  assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: cancelling composition preserves native source`);
}

/** Tests real Chromium IME cancellation in a pending blank paragraph inside native containers. */
export async function checkContainerCancellation(page) {
  assert.equal(page.context().browser()?.browserType().name(), "chromium", "container cancellation coverage uses Chromium CDP");

  for (const [format, containerSource] of containers) {
    const original = containerSource("First", "Third");

    // Cancel the provisional composition, then type where Enter opened the blank.
    await enterBlank(page, format, original);
    await startAndCancelComposition(page, format, original);
    await page.keyboard.type("New");
    const inPlace = containerSource("First", "New", "Third");
    await page.waitForFunction(expected => window.currentText() === expected, inPlace);
    assert.equal(await page.evaluate(() => window.currentText()), inPlace, `${format}: typing after cancellation fills the container blank`);

    // A separate run cancels the blank composition, then edits outside the container.
    await enterBlank(page, format, original);
    await startAndCancelComposition(page, format, original);
    assert.equal(await page.evaluate(() => window.caretAt("After", 5)), true, `${format}: caret can move outside the pending blank`);
    await page.keyboard.type("!");
    const elsewhere = original.replace("After", "After!");
    await page.waitForFunction(expected => window.currentText() === expected, elsewhere);
    assert.equal(await page.evaluate(() => window.currentText()), elsewhere, `${format}: outside edit saves without provisional composition text`);
  }
}
