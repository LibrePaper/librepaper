import assert from "node:assert/strict";

/** A remote revision retains both the opened expression and the unsaved proposal. */
export async function checkStaleObject(page) {
  const source = "Before $x+1$ after.\n";
  await page.evaluate(source => window.mountCustomPaper("latex", source), source);
  await page.locator(".pm-paper .ProseMirror").waitFor({ state: "visible" });
  await page.locator(".pm-math").click();
  const dialog = page.locator("dialog.pm-object-editor");
  await dialog.waitFor();
  const originalValue = await dialog.locator("textarea").inputValue();
  assert.equal(originalValue, "x+1");
  await dialog.locator("textarea").fill("x+9");
  await page.evaluate(() => {
    const source = window.currentText();
    const from = source.indexOf("x+1");
    window.remoteDelete(from, from + 3);
    window.remoteInsert("y+2", from);
  });
  const expected = source.replace("x+1", "y+2");
  await page.waitForFunction(value => window.currentText() === value, expected);
  const recovery = page.locator(".pm-app-recovery");
  await recovery.waitFor();
  assert.equal(await recovery.locator("textarea").first().inputValue(), "x+9", "the saved proposal stays in the first recovery textarea");
  const comparison = recovery.locator(".pm-draft-comparison");
  await comparison.locator("summary").click();
  const versions = comparison.locator("textarea[readonly]");
  assert.equal(await versions.count(), 2);
  assert.equal(await versions.nth(0).inputValue(), originalValue, "comparison retains the inspector's original value");
  assert.equal(await versions.nth(1).inputValue(), expected, "comparison shows the full current source");
  await page.waitForFunction(() => {
    const textarea = document.querySelectorAll(".pm-draft-comparison textarea")[1];
    return textarea && textarea.selectionEnd > textarea.selectionStart;
  });
  assert.equal(await recovery.getByRole("button", { name: "Resume edit" }).count(), 0);
  assert.equal(await page.locator("dialog.pm-object-editor").count(), 0);
  assert.equal(await page.evaluate(() => window.currentText()), expected, "the stale proposal never overwrites the remote source");
  await page.evaluate(() => window.switchSource(false));
  await page.evaluate(() => window.switchSource(true));
  await recovery.waitFor();
  assert.equal(await recovery.locator("textarea").first().inputValue(), "x+9", "mode switching preserves the saved proposal");
  assert.equal(await page.evaluate(() => window.currentText()), expected);
  await recovery.getByRole("button", { name: "Discard draft" }).click();
  assert.equal(await page.evaluate(() => window.currentText()), expected, "discarding recovery does not write stale source");
}
