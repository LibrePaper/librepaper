import assert from "node:assert/strict";

const tableSource = environment => String.raw`\documentclass{article}
\begin{document}
\begin{${environment}}{ll}
Name & Result \\
Middle & Other \\
Last & Final \\
\end{${environment}}
\end{document}`;

const waitForSource = (page, expected) => page.waitForFunction(value => window.currentText() === value, expected);

export async function checkRowGuard(page) {
  for (const environment of ["tabular", "longtable"]) {
    for (const [row, first, second] of [[1, "Middle", "Other"], [2, "Last", "Final"]]) {
      const source = tableSource(environment);
      await page.evaluate(value => window.mountCustomPaper("latex", value), source);
      const editor = page.locator(".pm-paper .ProseMirror");
      await editor.waitFor({ state: "visible" });
      const table = editor.locator("table").first();
      await table.waitFor({ state: "visible" });
      assert.equal(await page.evaluate(() => window.currentText()), source,
        `${environment} starts with exact native source`);
      const cells = table.locator("tr").nth(row).locator("td, th");
      assert.equal((await cells.nth(0).textContent())?.trim(), first,
        `${environment} target is the requested first cell`);
      assert.equal((await cells.nth(1).textContent())?.trim(), second,
        `${environment} target row has its adjacent next cell`);

      await cells.nth(0).click();
      await page.keyboard.press("Home");
      await page.keyboard.type("* p");
      const starred = source.replace(first, `{}* p${first}`);
      await waitForSource(page, starred);
      assert.equal(await page.evaluate(() => window.currentText()), starred,
        `${environment} row ${row}: a leading star receives a native guard without changing indentation`);

      await cells.nth(0).click();
      await page.keyboard.press("Home");
      await page.waitForTimeout(1100); // Separate deletion from the preceding typing undo group.
      await page.keyboard.press("Shift+ArrowRight");
      assert.equal(await page.evaluate(() => getSelection()?.toString()), "*",
        `${environment} row ${row}: only the star is selected`);
      await page.keyboard.press("Backspace");
      const withoutStar = starred.replace("{}* p", "{} p");
      await waitForSource(page, withoutStar);
      assert.equal(await page.evaluate(() => window.currentText()), withoutStar,
        `${environment} row ${row}: deleting the star keeps the row guard and adjacent text`);

      await page.keyboard.press("Control+z");
      await waitForSource(page, starred);
      assert.equal(await page.evaluate(() => window.currentText()), starred,
        `${environment} row ${row}: undo restores the guarded star exactly`);

      await cells.nth(1).click();
      await page.keyboard.press("End");
      await page.keyboard.type(" edited");
      const adjacentEdit = starred.replace(second, `${second} edited`);
      await waitForSource(page, adjacentEdit);
      assert.equal(await page.evaluate(() => window.currentText()), adjacentEdit,
        `${environment} row ${row}: the adjacent cell remains editable with exact source`);
    }
  }
}
