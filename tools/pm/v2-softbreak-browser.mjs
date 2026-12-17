import assert from "node:assert/strict";

/** Standalone V2: real boundary Backspace/Delete, native source and next key. */
export async function checkV2SoftBreaks(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  for (const format of ["latex", "typst", "markdown", "quarto"]) for (const nl of ["\n", "\r\n"]) for (const key of ["Backspace", "Delete"]) for (const lines of [1, 2]) {
    const gap = nl.repeat(lines), source = `Alpha${gap}beta.${nl}${nl}Following.`;
    await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
    await page.evaluate(at => window.pmV2Demo.editor.selectSource(at), key === "Backspace" ? 5 + gap.length : 5);
    await page.keyboard.press(key);
    const joined = source.replace(gap, "");
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), joined, `${format}: ${key} ${lines} EOLs of width ${nl.length}`);
    assert.deepEqual(await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection()), { anchor: 5, head: 5 });
    await page.keyboard.type("X");
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), joined.replace("Alphabeta", "AlphaXbeta"));
    assert.deepEqual(await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection()), { anchor: 6, head: 6 });
    await page.keyboard.press("Control+z");
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), joined, "undo next letter preserves joined paragraphs");
    await page.keyboard.press("Control+z");
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), source, "one undo restores exact paragraph separator bytes");
  }
  for (const format of ["latex", "typst", "markdown", "quarto"]) for (const nl of ["\n", "\r\n"]) for (const key of ["Backspace", "Delete"]) {
    const bold = format === "latex" ? "\\textbf{Bold}" : format === "typst" ? "*Bold*" : "**Bold**";
    const source = `${bold} Alpha${nl}beta $x$.${nl}${nl}Following.`, seam = source.indexOf(nl);
    await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
    await page.evaluate(at => window.pmV2Demo.editor.selectSource(at), key === "Backspace" ? seam + nl.length : seam);
    await page.keyboard.press(key);
    const joined = source.slice(0, seam) + source.slice(seam + nl.length);
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), joined, `${format}: ${key} joins plain seam despite unrelated style/math`);
    assert.deepEqual(await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection()), { anchor: seam, head: seam });
    await page.keyboard.type("X");
    const typed = joined.slice(0, seam) + "X" + joined.slice(seam);
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), typed);
    assert.deepEqual(await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection()), { anchor: seam + 1, head: seam + 1 });
    assert.deepEqual(await page.locator(".pmv2-content strong").allTextContents(), ["Bold"], "typing at the plain join does not extend the earlier mark");
    const later = typed.indexOf("Following") + 9;
    await page.evaluate(at => window.pmV2Demo.editor.selectSource(at), later);
    await page.keyboard.type("Y");
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), typed.slice(0, later) + "Y" + typed.slice(later));
  }
  for (const [format, first, second] of [["typst", "A/", "/b disappears."],
    ["markdown", "See @smith", "Next words."], ["quarto", "See @smith", "Next words."]]) {
    for (const newline of ["\n", "\r\n"]) for (const key of format === "typst" ? ["Backspace", "Delete"] : ["Backspace"]) {
      const source = first + newline.repeat(2) + second, at = first.length + (key === "Backspace" ? newline.length * 2 : 0);
      await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
      await page.evaluate(at => window.pmV2Demo.editor.selectSource(at), at);
      await page.keyboard.press(key);
      assert.equal(await page.evaluate(() => window.pmV2Demo.source), source, `${format}: unsafe paragraph ${key} join is refused`);
      assert.equal((await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection())).head, at, "refusal retains its original paragraph caret");
      assert.match(await page.locator(".pmv2-edit-status").textContent(), /\S/, `${format}: refused join is announced`);
      await page.keyboard.type("X");
      assert.equal(await page.evaluate(() => window.pmV2Demo.source), source.slice(0, at) + "X" + source.slice(at), `${format}: safe typing immediately follows refusal`);
      assert.equal(await page.locator(".pmv2-edit-status").textContent(), "");
      await page.keyboard.press("Control+z");
      assert.equal(await page.evaluate(() => window.pmV2Demo.source), source, `${format}: undo restores exact bytes after refused join`);
    }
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
