import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const cases = [
  {
    format: "latex",
    source: String.raw`\documentclass{article}
\begin{document}
Before.

\begin{tabular}{lr}
Name & Value \\
Alpha & 1 \\
\end{tabular}

After.
\end{document}`,
    first: "Alpha",
    next: "1",
  },
  {
    format: "markdown",
    source: "Before.\n\n| Name | Value |\n|:-----|------:|\n| Alpha | 1 |\n\nAfter.",
    first: "Alpha",
    next: "1",
  },
  {
    format: "quarto",
    source: "Before.\n\n| Name  | Value |\n|:------|------:|\n| Alpha | 1     |\n\nAfter.",
    first: "Alpha",
    next: "1",
  },
  {
    format: "typst",
    source: "Before.\n\n#table(\n  columns: 2,\n  align: (left, right),\n  table.header[Name][Value],\n  [Alpha], [1],\n)\n\nAfter.",
    first: "Alpha",
    next: "1",
  },
];

export async function checkTables(page) {
  for (const spec of cases) {
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), spec);
    const grid = page.locator(".ProseMirror table");
    await grid.waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.currentText()), spec.source, `${spec.format} table mounts losslessly`);
    const cell = grid.locator("td, th").filter({ hasText: spec.first }).first();
    await cell.click();
    await page.keyboard.press("End");
    const typed = "ab c";
    await page.keyboard.type(typed);
    const expected = spec.source.replace(spec.first, spec.first + typed);
    assert.equal(await page.evaluate(() => window.currentText()), expected, `${spec.format} cell typing changes only its native content`);
    await page.keyboard.press("Tab");
    const nextCell = await page.evaluate(() => {
      const pm = document.querySelector(".pm-paper").pmEditor;
      const $head = pm.state.doc.resolve(pm.state.selection.head);
      for (let depth = $head.depth; depth > 0; depth--) {
        const node = $head.node(depth);
        if (node.type.name === "table_cell") return node.textContent;
      }
      return null;
    });
    assert.equal(nextCell, spec.next, `${spec.format} Tab advances to the next cell`);
    assert.equal(await page.evaluate(() => window.currentText()), expected, "Cell navigation leaves exact padded source intact");
  }

  const typstSource = readFileSync(new URL("../../web/src/templates/article/typst/main.typ", import.meta.url), "utf8");
  await page.evaluate(source => window.mountCustomPaper("typst", source), typstSource);
  const demoTable = page.locator(".ProseMirror table").filter({ hasText: "Difference in means" }).first();
  await demoTable.waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), typstSource, "article template table mounts without rewriting native source");
  const demoCell = demoTable.locator("td").filter({ hasText: "0.52 (0.11)" }).first();
  await demoCell.click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  assert.equal(await page.evaluate(() => window.currentText()), typstSource.replace("0.52 (0.11)", "0.52 (0.11)!"), "article template table cell is editable in place");
}
