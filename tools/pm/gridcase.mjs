import assert from "node:assert/strict";

// Flat index i is table floor(i / 6), body row floor((i % 6) / 3), column i % 3.
const BASE = Array.from({ length: 12 }, (_, i) => ["Same", "0.42", "0.42"][i % 3]);
const rows = (cells, t) => [0, 1].map(r => cells.slice(t * 6 + r * 3, t * 6 + r * 3 + 3));
const withCell = (cells, i, value) => cells.map((cell, j) => (j === i ? value : cell));
const doc = (table, head = [], tail = []) =>
  [...head, "Before 0.42.", "", table(0), "", "Between 0.42.", "", table(1), "", "After 0.42.", ...tail].join("\n");
const latexTable = (cells, t) => String.raw`\begin{tabular}{lrr}
\hline
Term & Low & High \\
\hline
${rows(cells, t).map(([a, b, c]) => String.raw`${a}  & ${b} &   ${c} \\`).join("\n")}
\hline
\end{tabular}`;
const pipeTable = (cells, t) => `| Term  | Low | High |
|:-----|----:|----:|
${rows(cells, t).map(([a, b, c]) => `| ${a}  | ${b} |   ${c} |`).join("\n")}`;
const typstTable = (cells, t) => `#table(
  columns: 3,
  align: (left, right, right),
  table.header[Term][Low][High],
${rows(cells, t).map(([a, b, c]) => `  [${a}], [${b}],   [${c}],`).join("\n")}
)`;
const renderers = {
  latex: cells => doc(t => latexTable(cells, t), ["\\documentclass{article}", "\\begin{document}"], ["\\end{document}"]),
  markdown: cells => doc(t => pipeTable(cells, t)),
  quarto: cells => doc(t => pipeTable(cells, t), ["---", "title: Spacing", "---", ""]),
  typst: cells => doc(t => typstTable(cells, t)),
};

async function checkFormat(page, format, render) {
  const cells = [...BASE];
  const tables = page.locator(".ProseMirror table");
  const currentText = () => page.evaluate(() => window.currentText());
  const expectText = async (label, expected) => assert.equal(await currentText(), expected, label);
  const typeInCell = async (i, key, text) => {
    const row = tables.nth(Math.floor(i / 6)).locator("tr").nth(Math.floor((i % 6) / 3) + 1);
    await row.locator("th, td").nth(i % 3).click();
    await page.keyboard.press(key);
    await page.keyboard.type(text);
  };
  await page.evaluate(([name, source]) => window.mountCustomPaper(name, source), [format, render(cells)]);
  await tables.nth(1).waitFor();
  assert.equal(await tables.count(), 2, "mounts two tables");
  await expectText("mounts losslessly", render(cells));
  // "2" repeats the last digit, so a text diff alone cannot place the edit.
  for (const [i, suffix] of [[10, "2"], [2, "2"], [5, " a"], [7, " a"]]) {
    await typeInCell(i, "End", suffix);
    cells[i] += suffix;
    await expectText(`cell ${i} End+${JSON.stringify(suffix)}`, render(cells));
  }
  await typeInCell(1, "Home", "0");
  cells[1] = `0${cells[1]}`;
  await expectText("cell 1 Home+0", render(cells));

  await page.waitForTimeout(1100); // Start a separate undo group.
  await typeInCell(4, "End", "9");
  await expectText("cell 4 End+9", render(withCell(cells, 4, `${cells[4]}9`)));
  await page.keyboard.press("Control+z");
  await expectText("cell 4 undo", render(cells));
  // Tab may select cell 3 or place the caret at either end.
  await typeInCell(2, "Tab", "7");
  const afterTab = await currentText();
  const variants = ["7Same", "Same7", "7"].map(value => render(withCell(cells, 3, value)));
  assert(variants.includes(afterTab), `cell 2 Tab edits only cell 3:\n${afterTab}`);
  await page.evaluate(() => window.switchSource(false));
  await page.locator(".cm-content").waitFor();
  await page.evaluate(() => window.switchSource(true));
  await tables.first().waitFor();
  await expectText("source round trip", afterTab);
}

export async function runCases(page) {
  const failures = [];
  for (const [format, render] of Object.entries(renderers)) {
    await checkFormat(page, format, render).catch(error => failures.push(`${format}: ${error.message}`));
  }
  assert.deepEqual(failures, []);
}
