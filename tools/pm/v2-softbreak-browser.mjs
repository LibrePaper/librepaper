import assert from "node:assert/strict";

/** Standalone V2: real boundary Backspace/Delete, native source and next key. */
export async function checkV2SoftBreaks(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  for (const format of ["latex", "typst", "markdown", "quarto"]) for (const nl of ["\n", "\r\n"]) for (const key of ["Backspace", "Delete"]) {
    const source = `Alpha${nl}beta.${nl}${nl}Following.`;
    await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
    await page.evaluate(at => window.pmV2Demo.editor.selectSource(at), key === "Backspace" ? 5 + nl.length : 5);
    await page.keyboard.press(key);
    const joined = source.replace(nl, "");
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), joined, `${format}: ${key} ${nl.length}`);
    await page.keyboard.type("X");
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), joined.replace("Alphabeta", "AlphaXbeta"));
  }
  for (const [source, firstText] of [["a *left\nright* tail", "a left"], ["Alpha <!-- hidden -->\nbeta.", "Alpha "], ["Alpha\n# Heading", "Alpha"], ["Alpha  \nbeta.", "Alpha"]]) {
    await page.evaluate(source => window.pmV2Demo.mount("markdown", source), source);
    const caret = await page.evaluate(() => {
      const view = window.pmV2Demo.editor.view, first = view.state.doc.firstChild;
      const end = first.nodeSize - 1;
      view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.near(view.state.doc.resolve(end), -1)));
      view.focus();
      const { empty, $from } = view.state.selection;
      return { empty, first: $from.parent === first, offset: $from.parentOffset, size: first.content.size, text: $from.parent.textContent };
    });
    assert.equal(caret.empty, true);
    assert.equal(caret.first, true, "refusal starts in the first visual paragraph");
    assert.equal(caret.offset, caret.size, "Delete starts at its visual end, before the soft separator");
    assert.equal(caret.text, firstText);
    await page.keyboard.press("Delete");
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), source);
    assert.equal(await page.evaluate(() => {
      const view = window.pmV2Demo.editor.view, { empty, $from } = view.state.selection;
      return empty && $from.parent === view.state.doc.firstChild && $from.parentOffset === $from.parent.content.size;
    }), true, "refused join retains its first-paragraph endpoint");
  }
}
