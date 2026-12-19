import assert from "node:assert/strict";
import { until } from "../../web/tests/helpers/deployment.mjs";

/**
 * Cover remote anchor movement that the existing Reader peer case does not:
 * insert a new paragraph before a UI-created thread and keep its range on the
 * original passage in both clients. Call after checkReaderReview and
 * checkReaderPeer with both Reader pages open on that same project.
 */
export async function checkRemoteReviewAnchor(page, peer, format) {
  const passage = "The first paragraph.";
  const annotation = client => client.locator('.pm-paper .ProseMirror [data-review-comment]:not(.pm-review-highlight)')
    .filter({ hasText: passage }).first();
  await annotation(page).waitFor({ state: "visible" });
  await annotation(peer).waitFor({ state: "visible" });

  const first = page.locator(".pm-paper .ProseMirror p").filter({ hasText: passage }).first();
  await first.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await page.locator(".pm-paper .ProseMirror p").first().click();
  await page.keyboard.type("Remote lead.");

  await page.waitForFunction(() => [...document.querySelectorAll(".pm-paper .ProseMirror p")].some(node => node.textContent === "Remote lead."));
  await peer.waitForFunction(() => [...document.querySelectorAll(".pm-paper .ProseMirror p")].some(node => node.textContent === "Remote lead."));
  for (const client of [page, peer]) {
    const paragraphs = await client.locator(".pm-paper .ProseMirror p").allTextContents();
    assert.equal(paragraphs[0], "Remote lead.", `${format}: the remote paragraph is inserted before the annotated passage`);
    assert(paragraphs.some(text => text.includes(passage)), `${format}: original annotated prose remains present`);
    const mark = annotation(client);
    await mark.waitFor({ state: "visible" });
    const markedText = await mark.textContent();
    assert.match(markedText || "", /The first paragraph\./, `${format}: comment range follows its original passage`);
    assert.doesNotMatch(markedText || "", /Remote lead\./, `${format}: preceding remote paragraph is outside the comment range`);
  }
}

/** Ensure deletion leaves an old annotation unresolved rather than finding matching prose elsewhere. */
export async function checkDeletedReviewAnchor(page, peer, format, readPersistedSource) {
  const passage = "The first paragraph.";
  assert.equal(typeof readPersistedSource, "function", `${format}: anchor identity check needs persisted source`);
  const commentCard = client => client.locator(".comments-panel article.comment-card")
    .filter({ hasText: `Visual review thread: ${format}` }).first();
  const commentId = await page.locator('.pm-paper .ProseMirror [data-review-comment]:not(.pm-review-highlight)')
    .evaluateAll(nodes => {
      const textById = new Map();
      for (const node of nodes) {
        const id = node.getAttribute("data-review-comment");
        textById.set(id, (textById.get(id) || "") + node.textContent);
      }
      return [...textById].find(([, text]) => text === "The first paragraph.")?.[0] || null;
    });
  assert.ok(commentId, `${format}: capture the original comment id before peer edits`);
  const commentMark = client => client.locator(`.pm-paper .ProseMirror [data-review-comment="${commentId}"]:not(.pm-review-highlight)`);
  await commentMark(page).first().waitFor({ state: "visible" });
  await commentMark(peer).first().waitFor({ state: "visible" });
  for (const client of [page, peer]) {
    assert.equal((await commentMark(client).allTextContents()).join(""), passage,
      `${format}: original comment id marks the exact passage`);
  }

  // Put identical prose in a different paragraph before removing the
  // annotated one. The later text must not become the old comment's anchor.
  const later = peer.locator(".pm-paper .ProseMirror p").filter({ hasText: "A second paragraph." }).last();
  await later.waitFor({ state: "visible" });
  await later.click();
  await peer.keyboard.press("End");
  await peer.keyboard.press("Enter");
  await peer.keyboard.type(passage);
  for (const client of [page, peer]) {
    await client.locator(".pm-paper .ProseMirror p").filter({ hasText: passage }).nth(1).waitFor({ state: "visible" });
  }

  const sourceWithBoth = await until(`${format}: duplicate passage is persisted`, async () => {
    const text = await readPersistedSource();
    return typeof text === "string" && text.split(passage).length - 1 === 2 ? text : false;
  }, 60000);

  for (const client of [page, peer]) {
    // A peer caret can split the comment into adjacent marked fragments.
    // Click the first fragment by the original id, after checking their exact
    // concatenated passage above.
    await commentMark(client).first().click();
    await commentCard(client).waitFor({ state: "visible" });
  }
  await peer.waitForTimeout(1100); // Separate insertion and deletion in the shared editor undo history.
  const original = peer.locator(".pm-paper .ProseMirror p").filter({ hasText: passage }).first();
  await original.click();
  await peer.keyboard.press("Home");
  for (let i = 0; i < passage.length; i++) await peer.keyboard.press("Shift+ArrowRight");
  assert.equal(await peer.evaluate(() => getSelection()?.toString()), passage,
    `${format}: select only the annotated words`);
  await peer.keyboard.press("Backspace");
  const waitForSingleMatch = async client => {
    try {
      await client.waitForFunction(text => [...document.querySelectorAll(".pm-paper .ProseMirror p")]
        .filter(node => node.textContent?.includes(text)).length === 1, passage, { timeout: 10000 });
    } catch (error) {
      const paragraphs = await client.locator(".pm-paper .ProseMirror p").allTextContents();
      const source = await readPersistedSource();
      throw new Error(`${format}: deletion did not leave exactly the duplicate passage; DOM=${JSON.stringify(paragraphs)}; persisted source=${JSON.stringify(source)}; ${error.message}`);
    }
  };
  await waitForSingleMatch(page);
  await waitForSingleMatch(peer);
  for (const client of [page, peer]) {
    const remaining = client.locator(".pm-paper .ProseMirror p").filter({ hasText: passage });
    assert.equal(await remaining.count(), 1, `${format}: only the unannotated matching passage remains`);
    assert.equal(await client.locator('.pm-paper .ProseMirror [data-review-comment]:not(.pm-review-highlight)').count(), 0,
      `${format}: deleted anchor does not reattach to matching text`);
    const card = commentCard(client);
    await card.locator(".badge").filter({ hasText: /removed|unresolved/i }).waitFor({ state: "visible" });
  }
  const afterDelete = await until(`${format}: passage deletion is persisted`, async () => {
    const text = await readPersistedSource();
    return typeof text === "string" && text.split(passage).length - 1 === 1 ? text : false;
  }, 60000);
  assert.equal(afterDelete, sourceWithBoth.replace(passage, ""), `${format}: deleting the passage changes persisted source`);

  // Restore the exact native source so subsequent review scenarios start from
  // the same document, while proving the deletion was a real undoable edit.
  await peer.locator(".pm-paper .ProseMirror p").filter({ hasText: passage }).first().click();
  await peer.keyboard.press("Control+z");
  for (const client of [page, peer]) {
    await client.locator(".pm-paper .ProseMirror p").filter({ hasText: passage }).nth(1).waitFor({ state: "visible" });
    assert.equal(await client.locator(".pm-paper .ProseMirror p").filter({ hasText: passage }).count(), 2,
      `${format}: undo restores both the original and duplicate passages`);
  }
  await until(`${format}: undo restores exact persisted source`, async () => (await readPersistedSource()) === sourceWithBoth);
  assert.equal(await readPersistedSource(), sourceWithBoth, `${format}: undo restores the exact native source`);
}
