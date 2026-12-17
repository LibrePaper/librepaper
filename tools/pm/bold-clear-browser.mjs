import assert from "node:assert/strict";

const source = "Name | Value\n-----|------\n**Alpha** | 1\nBeta | **Two**\n";

export async function checkBoldClear(page) {
  await page.evaluate(value => window.mountCustomPaper("markdown", value), source);
  const table = page.locator(".ProseMirror table");
  await table.waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), source, "pipe table starts byte-exact");

  const first = table.locator("tr").nth(1).locator("td").nth(0);
  await first.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.press("Backspace");
  const cleared = source.replace("**Alpha**", "|");
  assert.equal(await page.evaluate(() => window.currentText()), cleared, "clearing the fully bold first cell preserves the source table");

  // Keep the selection where deletion left it: typing must enter the same cell
  // without a second pointer action or stale mark state.
  await page.keyboard.type("X");
  const restored = source.replace("**Alpha** ", "| X");
  assert.equal(await page.evaluate(() => window.currentText()), restored, "typing immediately after clear stays in the first cell");
  const selection = await page.evaluate(() => {
    const view = document.querySelector(".pm-paper").pmEditor;
    const $head = view.state.doc.resolve(view.state.selection.head);
    for (let depth = $head.depth; depth > 0; depth--) {
      if ($head.node(depth).type.name === "table_cell") return { text: $head.node(depth).textContent, marks: $head.parent.textContent };
    }
    return null;
  });
  assert.equal(selection?.text, "X", "caret remains inside the first cell after immediate typing");

  const last = table.locator("tr").nth(2).locator("td").nth(1);
  await last.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.press("Backspace");
  const clearedLast = restored.replace("**Two**", "|");
  assert.equal(await page.evaluate(() => window.currentText()), clearedLast, "clearing the fully bold last cell preserves the table");
  await page.keyboard.type("Three");
  const changedLast = restored.replace("**Two**", "Three|");
  assert.equal(await page.evaluate(() => window.currentText()), changedLast, "last cell remains editable after clearing its bold wrapper");

  await table.locator("tr").nth(1).locator("td").nth(0).click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  assert.equal(await page.evaluate(() => window.currentText()), changedLast.replace("X", "X!"), "another row edit remains independent after bold cell edits");
}
