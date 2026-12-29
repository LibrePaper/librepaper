import assert from "node:assert/strict";

/** Exercise the real Reader review flow on a signed-in, already-open document. */
export async function checkReaderReview(page, format) {
  const visual = page.locator("#reader-source .editor-mode-picker button[data-mode='visual']");
  const surface = page.locator(".pm-paper .ProseMirror");
  await surface.waitFor({ state: "visible" });
  assert.equal(await visual.getAttribute("aria-pressed"), "true", `${format} opens in Visual mode`);
  const readVisualSource = () => page.locator(".pm-paper").evaluate(node => node.visualEditor.getSource());
  const originalNativeSource = await readVisualSource();

  const selectPassage = async (text) => {
    const paragraph = surface.locator("p").filter({ hasText: text }).first();
    await paragraph.waitFor({ state: "visible" });
    // ProseMirror puts its own selection back just after it gains focus, so
    // the focus comes first, as it does with a mouse.
    await surface.focus();
    await page.waitForTimeout(100);
    await paragraph.selectText();
    await page.waitForFunction((expected) => document.getSelection()?.toString().trim() === expected, text);
    await page.locator(".pm-app-annotation-tools").waitFor({ state: "visible" });
  };

  await selectPassage("The first paragraph.");
  await page.locator('.pm-app-annotation-tools button[aria-label="Comment"]').click();
  const composer = page.locator("#composer");
  const commentField = composer.getByRole("textbox", { name: "Comment" });
  await commentField.waitFor({ state: "visible" });
  await commentField.fill(`Visual review thread: ${format}`);
  await composer.locator("button[data-send]").click();

  const commentsPanel = page.locator(".comments-panel");
  const comment = commentsPanel.locator("article.comment-card").filter({ hasText: `Visual review thread: ${format}` }).first();
  await comment.waitFor({ state: "visible" });
  assert.equal(await comment.locator(".run-author").first().textContent(), "Visual Reviewer",
    `${format} comment retains its signed-in author identity`);
  await page.waitForFunction(() => Boolean(document.querySelector(".ProseMirror [data-review-comment]")));

  // Selecting the thread brings its source-backed passage forward in the
  // editing view and marks the matching decoration as selected.
  await comment.getByRole("button", { name: "Show in document" }).click();
  const selectedMark = page.locator(".ProseMirror [data-review-comment].pm-review-selected").filter({ hasText: "The first paragraph." });
  await selectedMark.waitFor({ state: "visible" });
  assert.match(await selectedMark.textContent(), /The first paragraph\./);

  await comment.getByRole("button", { name: "Reply" }).click();
  const replyField = comment.getByRole("textbox", { name: "Reply" });
  await replyField.fill(`Visual review reply: ${format}`);
  await replyField.press("Enter");
  await comment.getByText(`Visual review reply: ${format}`, { exact: true }).waitFor({ state: "visible" });
  const replyRun = comment.locator(".run").filter({ hasText: `Visual review reply: ${format}` }).first();
  assert.equal(await replyRun.locator(".run-author").first().textContent(), "Visual Reviewer",
    `${format} reply retains its signed-in author identity`);

  await comment.getByRole("button", { name: "Resolve" }).click();
  const reopen = comment.getByRole("button", { name: "Reopen" });
  await reopen.waitFor({ state: "visible" });
  await reopen.click();
  await comment.getByRole("button", { name: "Resolve" }).waitFor({ state: "visible" });

  // Independently anchored threads must navigate in both directions by
  // keyboard, rather than always reopening the one first-created passage.
  await selectPassage("A second paragraph.");
  await page.locator('.pm-app-annotation-tools button[aria-label="Comment"]').click();
  await commentField.waitFor({ state: "visible" });
  const secondThreadText = `Navigation review thread: ${format}`;
  await commentField.fill(secondThreadText);
  await composer.locator("button[data-send]").click();
  const secondThread = commentsPanel.locator("article.comment-card").filter({ hasText: secondThreadText }).first();
  await secondThread.waitFor({ state: "visible" });
  for (const [thread, passage] of [
    [comment, "The first paragraph."],
    [secondThread, "A second paragraph."],
    [comment, "The first paragraph."],
  ]) {
    const action = thread.getByRole("button", { name: "Show in document" });
    await action.focus();
    await page.keyboard.press("Enter");
    const selected = surface.locator("[data-review-comment].pm-review-selected");
    await selected.filter({ hasText: passage }).waitFor({ state: "visible" });
    assert.equal(await selected.count(), 1, `${format}: exactly one thread owns the navigation landing`);
    assert.equal((await selected.textContent()).trim(), passage, `${format}: keyboard thread navigation targets its own passage`);
    assert.equal(await visual.getAttribute("aria-pressed"), "true", `${format}: navigating threads keeps Visual mode`);
  }
  assert.equal(await readVisualSource(), originalNativeSource,
    `${format}: bidirectional thread navigation preserves native source`);
  // Remove the extra thread so subsequent two-client scenarios keep their fixture.
  await secondThread.getByRole("button", { name: "Delete comment" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await secondThread.waitFor({ state: "detached" });

  await selectPassage("A second paragraph.");
  await page.locator('.pm-app-annotation-tools button[aria-label="Highlight"]').click();
  const highlight = page.locator(".ProseMirror [data-review-comment].pm-review-highlight").filter({ hasText: "A second paragraph." }).first();
  await highlight.waitFor({ state: "visible" });

  // Moving between Visual and Source does not turn review data into document
  // text or rewrite the native spelling.
  await page.locator("#reader-source .editor-mode-picker button[data-mode='source']").click();
  const source = page.locator(".cm-content");
  await source.waitFor({ state: "visible" });
  const before = await source.evaluate(node => node.cmTile.root.view.state.doc.toString());
  assert.equal(before, originalNativeSource, `${format} review annotations leave source bytes unchanged`);
  assert.match(before, /The first paragraph\./);
  assert.match(before, /A second paragraph\./);
  await visual.click();
  await surface.waitFor({ state: "visible" });
  const highlightMark = surface.locator("[data-review-comment].pm-review-highlight").filter({ hasText: "A second paragraph." }).first();
  await highlightMark.waitFor({ state: "visible" });

  const deleteHighlight = async mark => {
    const annotationId = await mark.getAttribute("data-review-comment");
    await mark.click();
    const card = page.locator(`#collaboration-highlight-${annotationId}`);
    await card.waitFor({ state: "visible" });
    await card.getByRole("button", { name: "Delete comment" }).click();
    const confirmation = page.getByRole("dialog");
    await confirmation.getByRole("button", { name: "Delete" }).click();
    await card.waitFor({ state: "detached" });
    await mark.waitFor({ state: "detached" });
  };

  // Replace the default highlight with a user-chosen color, then remove it.
  // Selecting in the compiled preview exercises the Reader's color palette
  // while the ProseMirror Visual editor remains active.
  await deleteHighlight(highlightMark);
  await page.waitForFunction(() => !document.querySelector(".ProseMirror [data-review-comment].pm-review-highlight"));
  const preview = page.frameLocator('iframe[title="Document"]');
  await preview.getByText("A second paragraph.", { exact: true }).selectText();
  const selectionBar = page.locator("#selectionbar");
  await selectionBar.waitFor({ state: "visible" });
  await selectionBar.getByRole("button", { name: /choose highlight colour/i }).click();
  await page.getByRole("group", { name: /highlight colour/i }).getByRole("button", { name: /green/i }).click();
  await highlightMark.waitFor({ state: "visible" });
  assert.equal(await highlightMark.evaluate(node => node.style.getPropertyValue("--pm-review-color").trim()), "#80cfb9",
    `${format} changed highlight color in Visual mode`);

  const second = surface.locator("p").filter({ hasText: "A second paragraph." }).first();
  await second.click();
  await page.keyboard.press("Home");
  await page.keyboard.type("Edited: ");
  const previewUrl = await page.locator('iframe[title="Document"]').getAttribute("src");
  assert.match(previewUrl || "", /^http:\/\/docs\.localhost:\d+\/raw\//, `${format} uses the docs.localhost preview origin`);
  await preview.getByText("Edited: A second paragraph.", { exact: true }).waitFor({ state: "visible", timeout: 60000 });
  return "Edited: A second paragraph.";
}
