import assert from "node:assert/strict";

export async function checkLinkedNavigation(page) {
  const source = `# First\n\n${"A stable reading position remains visible while edits arrive above it. ".repeat(24)}\n\n## Destination heading\n\nThe destination paragraph stays native.`;
  await page.evaluate(source => {
    window.linkedCaretEvents = 0;
    return window.mountCustomPaper("markdown", source, "default", { oncaret: () => window.linkedCaretEvents++ });
  }, source);
  const editor = page.locator(".ProseMirror");
  await editor.waitFor();
  const destination = source.indexOf("Destination heading");
  const before = await page.evaluate(() => window.currentText());
  await page.evaluate(offset => window.editorComponent().goToIn(window.activeFile(), offset, { focus: false }), destination);
  const scroll = page.locator(".pm-app-scroll");
  const isVisible = await page.evaluate(() => {
    const pm = document.querySelector(".pm-paper").pmEditor;
    const caret = pm.coordsAtPos(pm.state.selection.head);
    const bounds = document.querySelector(".pm-app-scroll").getBoundingClientRect();
    return caret.top >= bounds.top && caret.bottom <= bounds.bottom;
  });
  assert.equal(isVisible, true, "outline navigation places the visual caret in the visible page");
  assert.equal(await page.evaluate(() => window.currentText()), before, "navigation does not alter native source");

  await page.evaluate(() => window.caretAt("native.", "native.".length));
  await page.waitForFunction(() => window.linkedCaretEvents > 1);
  assert.equal(await page.evaluate(() => window.editorComponent().caret()), source.indexOf("native.") + "native.".length);
  assert.equal(await page.evaluate(() => window.currentText()), before, "visual caret movement leaves native source unchanged");
  assert.equal(await scroll.count(), 1);

  const anchor = await page.evaluate(() => {
    const port = document.querySelector(".pm-app-scroll");
    const bounds = port.getBoundingClientRect();
    const y = bounds.top + Math.max(40, bounds.height * .32);
    const page = document.querySelector(".pm-app-page").getBoundingClientRect();
    const offset = window.nativePositionAt(page.left + 80, y);
    const coords = offset == null ? null : window.coordsAtNative(offset);
    return {offset, top: coords?.top};
  });
  assert.ok(anchor.offset != null && anchor.top != null, "the visible viewport coordinate maps to native source and back");
  await page.evaluate(() => window.remoteInsert("Remote preface.\n\n", 0));
  await page.waitForFunction(() => window.currentText().startsWith("Remote preface."));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const afterTop = await page.evaluate(offset => window.coordsAtNative(offset)?.top ?? null, anchor.offset + "Remote preface.\n\n".length);
  assert.ok(afterTop != null && Math.abs(afterTop - anchor.top) <= 1,
    `remote edit moved visible native anchor from ${anchor.top} to ${afterTop}`);
}
