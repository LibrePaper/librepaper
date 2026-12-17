import assert from "node:assert/strict";

const source = String.raw`\begin{tabular}{ll}
Price & Note \\
\end{tabular}`;

const cases = [
  {
    name: "plain price",
    source,
    caret: 5,
    typed: " 5%",
    expectedPrice: String.raw`Price 5\%`,
  },
  {
    name: "bold price",
    source: String.raw`\begin{tabular}{ll}
\textbf{Price} & Note \\
\end{tabular}`,
    caret: 3,
    typed: "5%",
    expectedPrice: String.raw`Pri5\%ce`,
  },
];

export async function checkPercent(page) {
  for (const testCase of cases) {
    await page.evaluate(text => window.mountCustomPaper("latex", text), testCase.source);
    await page.locator(".ProseMirror").waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.currentText()), testCase.source,
      `${testCase.name}: tabular opens with exact saved source`);
    assert(await page.evaluate(offset => window.caretAt("Price", offset), testCase.caret),
      `${testCase.name}: caret reaches price text`);
    await page.keyboard.type(testCase.typed);
    const percentSource = testCase.source.replace("Price", testCase.expectedPrice);
    assert.equal(await page.evaluate(() => window.currentText()), percentSource,
      `${testCase.name}: literal percent is escaped in exact LaTeX source`);

    assert(await page.evaluate(() => window.caretAt("Note", 4)), `${testCase.name}: caret reaches second cell`);
    await page.waitForTimeout(1100); // Separate the two cells in the host undo history.
    await page.keyboard.type("X");
    const edited = percentSource.replace("Note", "NoteX");
    assert.equal(await page.evaluate(() => window.currentText()), edited,
      `${testCase.name}: second cell edits after percent insertion`);
    await page.keyboard.press("Control+z");
    assert.equal(await page.evaluate(() => window.currentText()), percentSource,
      `${testCase.name}: undo preserves escaped percent source`);
    await page.keyboard.press("Control+y");
    assert.equal(await page.evaluate(() => window.currentText()), edited,
      `${testCase.name}: redo restores the second cell edit`);

    const reopened = percentSource;
    await page.evaluate(text => window.mountCustomPaper("latex", text), reopened);
    await page.locator(".ProseMirror").waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.currentText()), reopened,
      `${testCase.name}: reopening preserves exact bytes`);
    assert(await page.evaluate(() => window.caretAt("Note", 4)), `${testCase.name}: reopened table is editable`);
    await page.keyboard.type("X");
    assert.equal(await page.evaluate(() => window.currentText()), edited,
      `${testCase.name}: reopened table preserves exact source on edit`);
  }
}
