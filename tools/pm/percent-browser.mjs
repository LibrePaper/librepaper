import assert from "node:assert/strict";

const source = String.raw`\begin{tabular}{ll}
Price & Note \\
\end{tabular}`;

export async function checkPercent(page) {
  await page.evaluate(text => window.mountCustomPaper("latex", text), source);
  await page.locator(".ProseMirror").waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), source, "tabular opens with exact saved source");
  assert(await page.evaluate(() => window.caretAt("Price", 5)), "caret reaches end of first cell");
  await page.keyboard.type(" 5%");
  const percentSource = source.replace("Price", String.raw`Price 5\%`);
  assert.equal(await page.evaluate(() => window.currentText()), percentSource, "literal percent is escaped in exact LaTeX source");

  assert(await page.evaluate(() => window.caretAt("Note", 4)), "caret reaches second cell");
  await page.waitForTimeout(1100); // Separate the two cells in the host undo history.
  await page.keyboard.type("X");
  const edited = percentSource.replace("Note", "NoteX");
  assert.equal(await page.evaluate(() => window.currentText()), edited, "second cell edits after percent insertion");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), percentSource, "undo preserves escaped percent source");
  await page.keyboard.press("Control+y");
  assert.equal(await page.evaluate(() => window.currentText()), edited, "redo restores the second cell edit");

  const reopened = percentSource;
  await page.evaluate(text => window.mountCustomPaper("latex", text), reopened);
  await page.locator(".ProseMirror").waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), reopened, "opening source with an escaped percent preserves its exact bytes");
  assert(await page.evaluate(() => window.caretAt("Note", 4)));
  await page.keyboard.type("X");
  assert.equal(await page.evaluate(() => window.currentText()), edited, "the reopened table remains editable");
}
