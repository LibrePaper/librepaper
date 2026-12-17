import assert from "node:assert/strict";

const fixtures = {
  latex: String.raw`\documentclass{article}
\begin{document}
Before inline % hidden INLINE note
after visible sentence.
% standalone HIDDEN note
Last visible sentence.
\end{document}`,
  typst: "Before inline // hidden INLINE note\nafter visible sentence.\n\n/* standalone HIDDEN note */\n\nLast visible sentence.\n",
  markdown: "Before inline <!-- hidden INLINE note --> after visible sentence.\n\n<!-- standalone HIDDEN note -->\n\nLast visible sentence.\n",
  quarto: "Before inline <!-- hidden INLINE note --> after visible sentence.\n\n<!-- standalone HIDDEN note -->\n\nLast visible sentence.\n",
};

export async function checkHiddenComments(page) {
  for (const [format, source] of Object.entries(fixtures)) {
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    const editor = page.locator(".pm-paper .ProseMirror");
    await editor.waitFor({ state: "visible" });
    const visibleText = await editor.textContent();
    assert.match(visibleText, /Before inline/);
    assert.match(visibleText, /after visible sentence/);
    assert.match(visibleText, /Last visible sentence/);
    assert.doesNotMatch(visibleText, /hidden INLINE|standalone HIDDEN/);

    await editor.click();
    await page.keyboard.press("Control+f");
    const search = page.locator("[data-pm-search]");
    const status = page.locator("[data-pm-search-status]");
    await search.fill("visible sentence");
    assert.equal(await status.getAttribute("data-search-matches"), "true");
    for (const token of ["hidden INLINE", "standalone HIDDEN"]) {
      await search.fill(token);
      assert.equal(await status.getAttribute("data-search-matches"), "false");
    }
    await page.keyboard.press("Escape");

    for (const word of ["inline", "after", "Last"]) {
      assert.ok(await page.evaluate(word => window.caretAt(word, 1), word));
      const head = () => page.evaluate(() => document.querySelector(".pm-paper").pmEditor.state.selection.head);
      const before = await head();
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(before => document.querySelector(".pm-paper").pmEditor.state.selection.head === before + 1, before);
      assert.equal(await head(), before + 1);
      await page.keyboard.type("X");
      assert.equal(await page.evaluate(() => window.currentText()), source.replace(word, word.slice(0, 2) + "X" + word.slice(2)), format);
      await page.keyboard.press("Control+z");
      assert.equal(await page.evaluate(() => window.currentText()), source, format);
    }

    for (const action of ["copy", "cut"]) {
      const data = await page.evaluate(action => {
        const view = document.querySelector(".pm-paper").pmEditor;
        const { doc, selection } = view.state;
        view.dispatch(view.state.tr.setSelection(selection.constructor.create(doc, 1, doc.content.size - 1)));
        const clipboardData = new DataTransfer();
        const event = new ClipboardEvent(action, { bubbles: true, cancelable: true, clipboardData });
        view.dom.dispatchEvent(event);
        return ["text/plain", "text/html"].map(type => event.clipboardData.getData(type));
      }, action);
      for (const text of data) {
        assert.match(text, /Before inline/);
        assert.match(text, /Last visible sentence/);
        assert.doesNotMatch(text, /hidden INLINE|standalone HIDDEN/i, `${format} ${action}`);
      }
      assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: ${action} preserves hidden source`);
    }
    await page.locator(".pm-app-recovery").getByRole("button", {name: "Discard draft"}).click();
    assert.equal(await editor.textContent(), visibleText, `${format}: discard restores the original visible text`);
  }
}
