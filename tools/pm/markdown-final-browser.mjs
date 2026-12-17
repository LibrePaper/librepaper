import assert from "node:assert/strict";

const manuscript = body => `Before stays.\n\n${body}\n\nAfter stays.\n`;
const metadata = '---\ntitle: Second section\n...';
const list = '(@good) This is a good example.\n\n(@) This example is numbered sequentially.\n\nAs (@good) illustrates, the examples continue.';
const waitSource = (page, source) => page.waitForFunction(value => window.currentText() === value, source);

/** Native metadata programs and example labels remain exact through UI edits. */
export async function checkMarkdownFinal(page) {
  const editor = page.locator(".pm-paper .ProseMirror");
  const mount = async (format, source) => {
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    await editor.waitFor({ state: "visible" });
    await waitSource(page, source);
  };
  const changeObject = async (object, original, replacement) => {
    await object.click();
    const dialog = page.locator(".pm-object-editor[open]");
    await dialog.waitFor({ state: "visible" });
    const input = dialog.locator("textarea");
    assert.equal(await input.inputValue(), original, "the dialog owns exactly the selected native construct");
    await input.fill(replacement);
    await page.keyboard.press("Control+Enter");
    await dialog.waitFor({ state: "detached" });
  };
  const afterEdit = async expected => {
    await editor.locator("p").filter({ hasText: /^After stays\.$/ }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Updated.");
    const edited = expected.replace("After stays.", "After stays. Updated.");
    await waitSource(page, edited);
    assert.equal(await page.evaluate(() => window.currentText()), edited);
    await page.keyboard.press("Control+z");
    await waitSource(page, expected);
  };

  for (const format of ["markdown", "quarto"]) {
    const initial = manuscript(`First paragraph of the document.\n\n${metadata}\n\nText after the metadata block.`);
    await mount(format, initial);
    const changedMetadata = metadata.replace("Second section", "Revised section");
    await changeObject(editor.locator(".pm-raw-block").filter({ hasText: "title: Second section" }), metadata + "\n\n", changedMetadata + "\n\n");
    const changed = initial.replace(metadata, changedMetadata);
    await waitSource(page, changed);
    await page.keyboard.press("Control+z");
    await waitSource(page, initial);
    await afterEdit(initial);

    const pending = manuscript("---\nNote x\n---");
    await mount(format, pending);
    assert.equal(await page.evaluate(() => window.caretAt("Note x", 4)), true);
    await page.keyboard.type(":");
    const completed = pending.replace("Note x", "Note: x");
    await waitSource(page, completed);
    await editor.locator(".pm-raw-block").filter({ hasText: "Note: x" }).waitFor();
    await page.waitForTimeout(1100);
    await afterEdit(completed);
    await page.keyboard.press("Control+z");
    await waitSource(page, pending);

    const citations = manuscript("As shown in\n(@fig-one) below.\n\n| A | B |\n|---|---|\n| (@smith2020) | Cell |");
    await mount(format, citations);
    const cites = editor.locator(".pm-raw-inline");
    assert.deepEqual(await cites.allTextContents(), ["@fig-one", "@smith2020"]);
    assert.equal(await editor.locator("td .pm-raw-inline").count(), 1);
    assert.equal(await page.evaluate(() => window.caretAt("below", 5)), true);
    await page.keyboard.type(" here");
    await waitSource(page, citations.replace("below", "below here"));
    assert.equal(await page.evaluate(() => window.caretAt("Cell", 4)), true);
    await page.keyboard.type("s");
    await waitSource(page, citations.replace("below", "below here").replace("Cell", "Cells"));
    assert.deepEqual(await cites.allTextContents(), ["@fig-one", "@smith2020"]);
    assert.equal(await editor.locator("td .pm-raw-inline").count(), 1);

    const exampleSource = manuscript(list);
    await mount(format, exampleSource);
    // Declaration and use are independent protected objects. Rename only
    // the declaration, then verify a later edit does not rewrite the use.
    const labels = editor.locator(".pm-raw-inline").filter({ hasText: /^\(@good\)$/ });
    assert.equal(await labels.count(), 2, `${format}: declaration and prose reference are protected`);
    await changeObject(labels.first(), "(@good)", "(@better)");
    const renamed = exampleSource.replace("(@good)", "(@better)");
    await waitSource(page, renamed);
    await page.waitForTimeout(1100);
    await afterEdit(renamed);
    await page.keyboard.press("Control+z");
    await waitSource(page, exampleSource);

    const reference = editor.locator("p").filter({ hasText: /^As / }).locator(".pm-raw-inline");
    await changeObject(reference, "(@good)", "(@better)");
    const refChanged = exampleSource.replace("As (@good)", "As (@better)");
    await waitSource(page, refChanged);
    await page.waitForTimeout(1100);
    await afterEdit(refChanged);
    await page.keyboard.press("Control+z");
    await waitSource(page, exampleSource);
  }
}
