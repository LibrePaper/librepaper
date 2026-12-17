import assert from "node:assert/strict";

const source = String.raw`\documentclass{article}
\begin{document}
\begin{itemize}
\item First item text.
\item Yield \checkmark today.
\end{itemize}
\end{document}`;

export async function checkLatexItem(page) {
  await page.evaluate(text => window.mountCustomPaper("latex", text), source);
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor({ state: "visible" });

  await page.evaluate(() => window.caretAt("First item text.", 0));
  await page.keyboard.type("[1] ");
  const prefixed = source.replace("\\item First", "\\item {}[1] First");
  assert.equal(await page.evaluate(() => window.currentText()), prefixed, "bracket prefix remains item text after real key input");

  await page.waitForTimeout(1100); // Separate the prefix and split in host undo history.
  await page.evaluate(() => window.caretAt("item text.", 4));
  await page.keyboard.press("Enter");
  const split = prefixed.replace("item text.", "item\n\\item  text.");
  assert.equal(await page.evaluate(() => window.currentText()), split, "Enter in an item preserves the marker and splits at the caret");
  await page.waitForTimeout(1100); // The split and the next word have separate undo groups.
  await page.keyboard.type("Middle");
  const filled = split.replace("\\item  text.", "\\item Middle text.");
  assert.equal(await page.evaluate(() => window.currentText()), filled, "typing after the split edits the new item");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), split, "undo removes only the new item text");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), prefixed, "undo restores the original item");
  await page.keyboard.press("Control+y");
  assert.equal(await page.evaluate(() => window.currentText()), split, "redo restores both spaces at the split");
  await page.keyboard.press("Control+y");
  assert.equal(await page.evaluate(() => window.currentText()), filled, "redo restores the new item text");

  await page.waitForTimeout(1100); // Start an independent edit after redo.
  await page.evaluate(() => window.caretAt(" today.", 0));
  await page.keyboard.type("a");
  const controlWord = filled.replace("\\checkmark today", "\\checkmark{}a today");
  assert.equal(await page.evaluate(() => window.currentText()), controlWord, "typing after a control word terminates it safely");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), filled, "control-word typing has its own undo group after the item edits");
  await page.keyboard.press("Control+y");
  assert.equal(await page.evaluate(() => window.currentText()), controlWord, "redo restores the post-control-word edit");
}
