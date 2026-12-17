import assert from "node:assert/strict";

const body = String.raw`\begin{longtable}{lrr}
\caption{Full list of respondents by wave.}\label{tab:long}\\
\hline
Wave & Respondents & Dropped \\
\hline
\endfirsthead
\multicolumn{3}{c}{\tablename\ \thetable{} -- continued} \\
\hline
Wave & Respondents & Dropped \\
\hline
\endhead
\hline
\multicolumn{3}{r}{Continued on next page} \\
\endfoot
\hline
\endlastfoot
1 & 1200 & 14 \\
2 & 1187 & 9 \\
\end{longtable}`;
const source = `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}`;
const replaceNth = (text, needle, replacement, nth) => {
  let offset = -1;
  for (let index = 0; index <= nth; index++) offset = text.indexOf(needle, offset + 1);
  assert.notEqual(offset, -1);
  return text.slice(0, offset) + replacement + text.slice(offset + needle.length);
};

export async function checkLongtable(page) {
  await page.evaluate(value => window.mountCustomPaper("latex", value), source);
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor({state: "visible"});

  await page.evaluate(() => window.caretAt("Full list of respondents by wave.", 0));
  await page.keyboard.press("Shift+End");
  await page.keyboard.type("Respondents by survey wave.");
  let expected = source.replace("Full list of respondents by wave.", "Respondents by survey wave.");
  await page.waitForFunction(value => window.currentText() === value, expected);
  assert.equal(await page.evaluate(() => window.currentText()), expected, "longtable caption edit preserves wrapper and label");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), source, "caption edit undo restores exact longtable source");

  const repeatedHeader = editor.getByText("Wave", {exact: true}).nth(1);
  await repeatedHeader.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" (continued)");
  expected = replaceNth(source, "Wave & Respondents & Dropped", "Wave (continued) & Respondents & Dropped", 1);
  await page.waitForFunction(value => window.currentText() === value, expected);
  assert.equal(await page.evaluate(() => window.currentText()), expected, "only the repeated header copy is edited");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), source, "repeated header edit undo restores exact source");

  await page.evaluate(() => window.caretAt("1187", 4));
  await page.keyboard.type("8");
  expected = source.replace("1187", "11878");
  await page.waitForFunction(value => window.currentText() === value, expected);
  assert.equal(await page.evaluate(() => window.currentText()), expected, "body cell edits preserve caption and repeated header sections");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), source, "body edit undo restores exact longtable source");
}
