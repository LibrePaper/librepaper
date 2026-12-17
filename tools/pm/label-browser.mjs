import assert from "node:assert/strict";

const source = String.raw`\documentclass{article}
\begin{document}
\begin{itemize}
\item[Label] Body text.
\end{itemize}
\end{document}`;

export async function checkLabel(page) {
  await page.evaluate(text => window.mountCustomPaper("latex", text), source);
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), source);

  await page.evaluate(() => window.caretAt("Label", 2));
  await page.keyboard.press("Enter");
  const labelSplit = source.replace("\\item[Label] Body", "\\item[La] \n\\item bel Body");
  assert.equal(await page.evaluate(() => window.currentText()), labelSplit, "physical Enter inside a label splits label tail into a new item");

  await page.evaluate(text => window.mountCustomPaper("latex", text), source);
  await editor.waitFor({ state: "visible" });
  assert(await page.evaluate(() => window.caretAt("Body", 4)), "caret is placed after Body");
  await page.keyboard.press("Enter");
  const bodySplit = source.replace("Body text.", "Body\n\\item  text.");
  assert.equal(await page.evaluate(() => window.currentText()), bodySplit, "Enter before the body space splits the item");
  await page.keyboard.press("Delete");
  const deletedSpace = source.replace("Body text.", "Body\n\\item text.");
  assert.equal(await page.evaluate(() => window.currentText()), deletedSpace, "Delete removes the split space");
  await page.keyboard.type("Typed");
  const typed = source.replace("Body text.", "Body\n\\item Typedtext.");
  assert.equal(await page.evaluate(() => window.currentText()), typed, "typing after deletion remains in the new item");
}
