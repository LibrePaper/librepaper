import assert from "node:assert/strict";

/** Standalone V2: native fields survive merged PM text and changing ordinals. */
export async function checkV2Fieldless(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const sourceIs = async source => {
    await page.waitForFunction(expected => window.pmV2Demo.source === expected, source);
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), source);
  };
  const select = offset => page.evaluate(offset => window.pmV2Demo.editor.selectSource(offset), offset);
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    const source = "Alpha beta.\n\nFollowing prose.";
    await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
    await page.evaluate(() => {
      window.v2FieldlessTail = document.querySelectorAll(".pmv2-content p")[1].firstChild;
    });
    await select(5);
    await page.keyboard.type("#z");
    const edited = source.replace("Alpha", String.raw`Alpha\#z`);
    await sourceIs(edited);
    assert.equal(await page.evaluate(() => {
      const editor = window.pmV2Demo.editor;
      return editor.view.state.doc.firstChild.childCount === 1 &&
        editor.view.state.doc.firstChild.firstChild.marks.length === 0 &&
        editor.getSnapshot().fields.filter(field => field.to <= window.pmV2Demo.source.indexOf("\n")).length > 1 &&
        window.v2FieldlessTail === document.querySelectorAll(".pmv2-content p")[1].firstChild;
    }), true, `${format}: field splits do not split PM text or redraw the suffix`);
    await select(edited.indexOf("Following") + 3);
    await page.keyboard.type("Q");
    await sourceIs(edited.replace("Following", "FolQlowing"));
    await page.keyboard.press("Control+z");
    await sourceIs(edited);
    await page.keyboard.press("Control+Shift+z");
    await sourceIs(edited.replace("Following", "FolQlowing"));
    // Empty insertion fields also live in ranges, rather than paragraph attrs.
    await page.evaluate(({ format }) => window.pmV2Demo.mount(format, "Alpha\n\nBeta"), { format });
    await select(0);
    await page.keyboard.press("Enter");
    await sourceIs("\n\nAlpha\n\nBeta");
    assert.deepEqual(await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection()), { anchor: 2, head: 2 },
      "Enter retains the conventional caret at the start of the second paragraph");
    await select(0);
    await page.keyboard.type("Start");
    await sourceIs("Start\n\nAlpha\n\nBeta");
    await page.evaluate(() => { delete window.v2FieldlessTail; });
  }
}
