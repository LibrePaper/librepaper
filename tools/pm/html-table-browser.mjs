import assert from "node:assert/strict";

const source = `<table>\n<tr><td>Raw</td><td>cell</td></tr>\n</table>\n\nAfter.\n`;

function pasteBoldLines(page) {
  return page.evaluate(() => {
    const editor = document.querySelector(".pm-paper .ProseMirror");
    const data = new DataTransfer();
    data.setData("text/plain", "pasted one\npasted two");
    data.setData("text/html", "<p><strong>pasted one</strong></p><p><strong>pasted two</strong></p>");
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
    if (event.clipboardData !== data) Object.defineProperty(event, "clipboardData", { value: data });
    editor.dispatchEvent(event);
  });
}

export async function checkHtmlTable(page) {
  for (const format of ["markdown", "quarto"]) {
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    const table = page.locator(".ProseMirror table.pm-table-grid");
    await table.waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.currentText()), source, `${format} HTML table source is preserved on mount`);

    const rawCell = table.locator("td").first();
    await rawCell.click();
    await page.keyboard.press("End");
    await page.keyboard.press("Control+b");
    await page.keyboard.type(" bold");
    const typed = source.replace("Raw", "Raw bold");
    assert.equal(await page.evaluate(() => window.currentText()), typed, `${format} typing after Ctrl-B writes plain text in the HTML cell`);
    const formatting = await page.evaluate(() => {
      const view = document.querySelector(".pm-paper").pmEditor;
      const marks = [];
      view.state.doc.descendants(node => {
        if (node.isText && node.text.includes("Raw bold")) marks.push(...node.marks.map(mark => mark.type.name));
      });
      return { storedMarks: view.state.storedMarks?.map(mark => mark.type.name) || [], marks };
    });
    assert.deepEqual(formatting, { storedMarks: [], marks: [] }, `${format} HTML cells do not retain an unsupported bold mark`);

    await page.waitForTimeout(1100); // Keep typing and the paste in separate undo groups.
    await pasteBoldLines(page);
    const pasted = typed.replace("Raw bold", "Raw boldpasted one pasted two");
    await page.waitForFunction(expected => window.currentText() === expected, pasted);
    assert.equal(await page.evaluate(() => window.currentText()), pasted, `${format} multiline bold paste becomes plain one-line cell text`);

    await page.waitForTimeout(1100); // Ensure a later edit is independently undoable.
    const after = page.locator(".ProseMirror p").filter({ hasText: "After." });
    await after.click();
    await page.keyboard.press("End");
    await page.keyboard.type("!");
    const fresh = pasted.replace("After.", "After.!");
    assert.equal(await page.evaluate(() => window.currentText()), fresh, `${format} accepts a fresh edit after the paste`);

    await page.keyboard.press("Control+z");
    assert.equal(await page.evaluate(() => window.currentText()), pasted, `${format} undo removes the fresh edit without losing cell content`);
    await page.keyboard.press("Control+z");
    assert.equal(await page.evaluate(() => window.currentText()), typed, `${format} undo removes pasted multiline text`);
    await page.keyboard.press("Control+z");
    assert.equal(await page.evaluate(() => window.currentText()), source, `${format} undo restores exact HTML table source`);
  }
}
