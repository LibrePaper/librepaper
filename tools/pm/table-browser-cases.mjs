import assert from "node:assert/strict";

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
    edited: String.raw`\documentclass{article}
\begin{document}
Before.

\begin{tabular}{lr}
Name & Value \\
Alpha! & 1 \\
\end{tabular}

After.
\end{document}`,
    first: "Alpha",
    next: "1",
  },
  {
    format: "markdown",
    source: "Before.\n\n| Name | Value |\n|:-----|------:|\n| Alpha | 1 |\n\nAfter.",
    edited: "Before.\n\n| Name | Value |\n|:-----|------:|\n| Alpha! | 1 |\n\nAfter.",
    first: "Alpha",
    next: "1",
  },
  {
    format: "typst",
    source: "Before.\n\n#table(\n  columns: 2,\n  align: (left, right),\n  table.header[Name][Value],\n  [Alpha], [1],\n)\n\nAfter.",
    edited: "Before.\n\n#table(\n  columns: 2,\n  align: (left, right),\n  table.header[Name][Value],\n  [Alpha!], [1],\n)\n\nAfter.",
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
    await page.keyboard.type("!");
    assert.equal(await page.evaluate(() => window.currentText()), spec.edited, `${spec.format} cell typing changes only its native content`);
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
  }
}
