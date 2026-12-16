import assert from "node:assert/strict";

export async function runCases(page) {
  const failures = [];
  for (const format of ["markdown", "quarto"]) {
    const prefix = format === "quarto" ? "---\ntitle: Notes\n---\n\n" : "";
    const source = `${prefix}Before[^note-a] stays.\n\n[^note-a]: A short source note.\n\nAfter stays.\n`;
    await page.evaluate(([name, text]) => window.mountCustomPaper(name, text), [format, source]);
    await page.waitForFunction(() => Boolean(document.querySelector(".pm-paper .ProseMirror")));

    const reference = page.locator(".pm-footnote-reference").first();
    if ((await reference.textContent())?.trim() !== "note-a") failures.push(`${format}: footnote reference is not shown as a superscript label`);
    await reference.click();
    const dialog = page.locator(".pm-object-editor[open]");
    await dialog.waitFor({ state: "visible" });
    const referenceInput = dialog.locator("textarea");
    if (!(await referenceInput.inputValue()).includes("[^note-a]")) failures.push(`${format}: source dialog omitted the native reference`);
    await referenceInput.fill("[^note-b]");
    await page.keyboard.press("Control+Enter");
    await dialog.waitFor({ state: "detached" });
    const editedReferenceSource = source.replace("[^note-a]", "[^note-b]");
    if (await page.evaluate(() => window.currentText()) !== editedReferenceSource) failures.push(`${format}: source edit to reference changed unrelated bytes`);
    await page.keyboard.press("Backspace");
    const deletedReferenceSource = editedReferenceSource.replace("[^note-b]", "");
    if (await page.evaluate(() => window.currentText()) !== deletedReferenceSource) failures.push(`${format}: deleting the reference changed unrelated bytes`);

    const definitionAction = page.locator(".pm-footnote-definition .pm-frame-action");
    await definitionAction.click();
    await dialog.waitFor({ state: "visible" });
    const definitionInput = dialog.locator("textarea");
    const originalDefinition = await definitionInput.inputValue();
    if (!originalDefinition.includes("A short source note.")) failures.push(`${format}: definition source dialog omitted its prose`);
    await definitionInput.fill(originalDefinition.replace("A short source note.", "An updated source note."));
    await dialog.locator("button").first().click();
    await dialog.waitFor({ state: "detached" });
    const expected = deletedReferenceSource.replace("A short source note.", "An updated source note.");
    if (await page.evaluate(() => window.currentText()) !== expected) failures.push(`${format}: definition source edit changed unrelated bytes`);
    if (!(await page.locator(".pm-footnote-definition-content").textContent())?.includes("An updated source note.")) failures.push(`${format}: definition prose did not remain editable/visible`);
  }
  assert.deepEqual(failures, []);
}
