import assert from "node:assert/strict";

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
