import assert from "node:assert/strict";

const source = `Before **bold words** stay in prose.\n\n<table>\n<tr><td>Raw</td><td>cell</td></tr>\n</table>\n\nAfter.\n`;

async function textBounds(page, needle) {
  return page.evaluate(value => {
    const walker = document.createTreeWalker(document.querySelector(".pm-paper .ProseMirror"), NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const offset = node.textContent.indexOf(value);
      if (offset < 0) continue;
      const range = document.createRange();
      range.setStart(node, offset);
      range.setEnd(node, offset + value.length);
      const rect = range.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    }
    return null;
  }, needle);
}

async function dragCopy(page, text, target) {
  const bounds = await textBounds(page, text);
  assert(bounds, `visible text exists for drag source: ${text}`);
  const y = (bounds.top + bounds.bottom) / 2;
  // First select the phrase with a real mouse gesture.
  await page.mouse.move(bounds.left + 1, y);
  await page.mouse.down();
  await page.mouse.move(bounds.right - 1, y, { steps: 8 });
  await page.mouse.up();
  assert.equal(await page.evaluate(() => window.getSelection()?.toString()), text, "mouse drag selects the bold source phrase");

  // Control-drag copies the selected browser text into the target cell.
  await page.keyboard.down("Control");
  await page.mouse.move((bounds.left + bounds.right) / 2, y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 12 });
  await page.mouse.up();
  await page.keyboard.up("Control");
}

export async function checkHtmlDrop(page) {
  for (const format of ["markdown", "quarto"]) {
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    const table = page.locator(".ProseMirror table.pm-table-grid");
    await table.waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.currentText()), source, `${format} HTML table source is exact before drag`);

    const target = await textBounds(page, "Raw");
    assert(target, `${format} table cell exposes its text as a drag target`);
    await dragCopy(page, "bold words", { x: target.right - 1, y: (target.top + target.bottom) / 2 });

    const expected = source.replace("<td>Raw</td>", "<td>Rawbold words</td>");
    await page.waitForFunction(value => window.currentText() === value, expected);
    assert.equal(await page.evaluate(() => window.currentText()), expected, `${format} drop uses the cell drop point and inserts bold prose as plain HTML-cell text`);
    const cellFormatting = await table.locator("td").first().locator("p").evaluate(element => ({
      text: element.textContent,
      hasBold: Boolean(element.querySelector("strong, b")),
    }));
    assert.deepEqual(cellFormatting, { text: "Rawbold words", hasBold: false }, `${format} dropped formatting is removed inside the literal HTML cell`);
    assert(expected.includes("**bold words**"), `${format} copy-drag leaves the original bold prose untouched`);

    await page.keyboard.press("Control+z");
    assert.equal(await page.evaluate(() => window.currentText()), source, `${format} undo restores exact table and prose source`);
  }
}
