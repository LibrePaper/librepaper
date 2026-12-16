import assert from "node:assert/strict";

/** Browser regressions for Markdown inline style editing and neighbor fidelity. */
export async function checkPandocStyles(page) {
  for (const format of ["markdown", "quarto"]) {
    const source = "Before ~~deleted~~, E = mc^2^, H~2~O, ` x_y `, and [small caps]{.smallcaps}.\n\nAfter stays.\n";
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source });
    await page.locator(".ProseMirror").waitFor();
    assert.equal(await page.locator(".pm-inline-code").innerText(), "x_y");
    await page.evaluate(() => window.caretAt("deleted", 3));
    await page.keyboard.type("NEW");
    assert.equal(await page.evaluate(() => window.currentText()), source.replace("deleted", "delNEWeted"));
  }

  // The Markdown writer change must not affect the other native parsers. Edit
  // prose beside native code constructs and verify their bytes stay untouched.
  for (const [format, source, native] of [
    ["latex", "Before \\textsc{Alpha} after.\n\n", "\\textsc{Alpha}"],
    ["typst", 'Before #text(weight: "bold")[Alpha] after.\n\n', '#text(weight: "bold")[Alpha]'],
  ]) {
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source });
    await page.locator(".ProseMirror").waitFor();
    await page.evaluate(() => {
      const view = document.querySelector(".pm-paper").pmEditor;
      let pos = null;
      view.state.doc.descendants((node, offset) => {
        if (node.isText && node.text.includes("Before")) pos = offset + node.text.indexOf("Before");
      });
      if (pos == null) throw new Error("adjacent prose was not editable");
      view.dispatch(view.state.tr.insertText("Ahead", pos, pos + 6));
    });
    const output = await page.evaluate(() => window.currentText());
    assert.equal(output, source.replace("Before", "Ahead"));
    assert(output.includes(native));
    await page.evaluate(() => window.caretAt("Alpha", 2));
    await page.keyboard.type("NEW");
    assert.equal(await page.evaluate(() => window.currentText()), output.replace("Alpha", "AlNEWpha"));
  }
}
