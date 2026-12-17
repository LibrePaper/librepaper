import assert from "node:assert/strict";

const source = String.raw`\begin{table}[htbp]
  \centering
  \begin{threeparttable}
    \caption{Summary statistics.}
    \begin{tabular}{lrr}
      \toprule
      Variable & Mean & SD \\
      \midrule
      Age & 42.1 & 11.3 \\
      \bottomrule
    \end{tabular}
    \begin{tablenotes}
      \item Standard errors in parentheses.
    \end{tablenotes}
  \end{threeparttable}
\end{table}`;

async function appendTo(page, selector, text, expectedSource, expected) {
  const target = page.locator(selector).filter({ hasText: text }).first();
  await target.click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  assert.equal(await page.evaluate(() => window.currentText()), expectedSource, expected);
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), source, "undo restores exact threeparttable source");
}

export async function checkThreepart(page) {
  await page.evaluate(value => window.mountCustomPaper("latex", value), source);
  const region = page.locator(".pm-content");
  await region.waitFor();
  assert.equal(await page.evaluate(() => window.currentText()), source, "threeparttable mounts losslessly");
  await appendTo(page, ".pm-content p", "Summary statistics.", source.replace("Summary statistics.", "Summary statistics.!"), "caption typing updates exact native source");
  await appendTo(page, ".pm-content td", "42.1", source.replace("42.1", "42.1!"), "table cell typing updates exact native source");
  await appendTo(page, ".pm-content p", "Standard errors in parentheses.", source.replace("Standard errors in parentheses.", "Standard errors in parentheses.!"), "tablenotes typing updates exact native source");
}
