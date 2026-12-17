import assert from "node:assert/strict";

/** Same mounted Editor and file ID, two independent Loro documents copied by snapshot. */
export async function checkSessionDraftRecovery(page) {
  const source = "Before $x+1$ after.\n";
  await page.evaluate(value => window.mountCustomPaper("markdown", value), source);
  await page.locator(".pm-paper").waitFor();
  const file = await page.evaluate(() => window.prepareCopiedSession());
  try {
    await page.locator(".pm-math").click();
    const dialog = page.locator("dialog.pm-object-editor");
    await dialog.waitFor();
    await dialog.locator("textarea").fill("x+9");
    // Closing Visual retains the dirty dialog as recovery in the first session.
    await page.evaluate(() => window.switchSource(false));
    await page.evaluate(() => window.switchSource(true));
    const recovery = page.locator(".pm-app-recovery");
    await recovery.waitFor();
    assert.equal(await recovery.locator("textarea").first().inputValue(), "x+9");
    assert.equal(await page.evaluate(() => window.currentText()), source);

    await page.evaluate(() => window.selectCopiedSession("second"));
    await page.locator(".pm-paper").waitFor();
    assert.equal(await page.evaluate(() => window.activeFile()), file, "snapshot retains the same file ID");
    assert.equal(await page.evaluate(() => window.currentText()), source, "the second document has identical source");
    await page.waitForFunction(() => !document.querySelector(".pm-app-recovery"));
    assert.equal(await recovery.count(), 0, "first document's draft is absent from the copied document");
    await page.locator(".pm-math").click();
    await dialog.waitFor();
    assert.equal(await dialog.locator("textarea").inputValue(), "x+1", "copied document opens its authoritative equation");
    // A dirty pane can publish recovery during teardown, after the parent
    // has already received the destination session.
    await dialog.locator("textarea").fill("x+17");

    await page.evaluate(() => window.selectCopiedSession("first"));
    await recovery.waitFor();
    assert.equal(await recovery.locator("textarea").first().inputValue(), "x+9", "returning to the first document restores its own retained draft");
    assert.equal(await page.evaluate(() => window.currentText()), source, "neither session switch applies the draft");
    await page.evaluate(() => window.selectCopiedSession("second"));
    await recovery.waitFor();
    assert.equal(await recovery.locator("textarea").first().inputValue(), "x+17", "teardown records the draft in its original session");
    assert.equal(await page.evaluate(() => window.currentText()), source);
    await recovery.getByRole("button", { name: "Discard draft" }).click();
    await recovery.waitFor({state: "hidden"});
    await page.evaluate(() => window.selectCopiedSession("first"));
    await recovery.waitFor();
    assert.equal(await recovery.locator("textarea").first().inputValue(), "x+9", "discard affects only the copied document");
  } finally {
    await page.evaluate(() => window.disposeCopiedSession());
  }
}
