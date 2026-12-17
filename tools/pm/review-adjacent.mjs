import assert from "node:assert/strict";
import { until } from "../../web/tests/helpers/deployment.mjs";

/**
 * Delete only a commented sentence while unrelated tracked insertions remain
 * pending in the same signed-in Reader session. Call after
 * checkRemoteReviewAnchor, with both peers still on the review document.
 */
export async function checkAdjacent(page, peer, format, readPersistedSource) {
  const passage = "The first paragraph.";
  assert.equal(typeof readPersistedSource, "function", `${format}: adjacent review case needs persisted source`);
  const annotation = client => client.locator('.pm-paper .ProseMirror [data-review-comment]:not(.pm-review-highlight)')
    .filter({ hasText: passage }).first();
  const commentCard = client => client.locator(".comments-panel article.comment-card")
    .filter({ hasText: `Visual review thread: ${format}` }).first();
  const insertionTexts = async client => client.locator(".change-row .insertion .change-text").allTextContents();

  await annotation(page).waitFor({ state: "visible" });
  await annotation(peer).waitFor({ state: "visible" });

  // checkReaderPeer leaves the existing owner/peer insertions pending, while
  // checkRemoteReviewAnchor adds the preceding tracked paragraph. Wait for all
  // of them to reach the source snapshot before taking the exact baseline.
  const before = await until(`${format}: source before adjacent deletion`, async () => {
    const source = await readPersistedSource();
    return typeof source === "string" && source.includes(passage)
      && source.includes("Remote lead.") && source.includes(" Remote") ? source : false;
  }, 60000);
  assert.equal(before.split(passage).length - 1, 2, `${format}: annotated sentence and its unannotated duplicate are present`);

  // Capture only pending insertions; the target operation should add one
  // pending deletion while leaving all these unrelated insertions untouched.
  for (const client of [page, peer]) {
    const changesButton = client.locator("button[aria-label='Changes'],button[data-tip='Changes']").first();
    if (await changesButton.getAttribute("aria-expanded") !== "true") await changesButton.click();
    await client.locator(".change-row .insertion .change-text").filter({hasText:"Remote lead."}).first().waitFor({ state: "visible" });
  }
  const insertionsBefore = await insertionTexts(peer);
  assert.ok(insertionsBefore.length > 0, `${format}: peer has pending tracked insertions`);
  assert(insertionsBefore.some(text => text.includes("Owner") || text.includes("Peer") || text.includes("Remote")),
    `${format}: pending insertions include the existing peer edits`);

  const target = peer.locator(".pm-paper .ProseMirror p").filter({ hasText: passage }).first();
  await target.waitFor({ state: "visible" });
  await target.click();
  await peer.keyboard.press("Home");
  for (let i = 0; i < passage.length; i++) await peer.keyboard.press("Shift+ArrowRight");
  const selected = await peer.evaluate(() => getSelection()?.toString() || "");
  if (selected !== passage) {
    const paragraphs = await peer.locator(".pm-paper .ProseMirror p").allTextContents();
    throw new Error(`${format}: could not select only the annotated sentence; selected=${JSON.stringify(selected)}; paragraphs=${JSON.stringify(paragraphs)}; source=${JSON.stringify(await readPersistedSource())}`);
  }
  await peer.keyboard.press("Backspace");

  const expected = before.replace(passage, "");
  let after;
  try {
    after = await until(`${format}: exact tracked deletion reaches persistence`, async () => {
      const source = await readPersistedSource();
      return source === expected ? source : false;
    }, 20000);
  } catch (error) {
    const paragraphs = await peer.locator(".pm-paper .ProseMirror p").allTextContents();
    const insertions = await insertionTexts(peer);
    const deletionRows = await peer.locator(".change-row .deletion").allTextContents();
    throw new Error(`${format}: exact deletion did not persist; expected=${JSON.stringify(expected)}; actual=${JSON.stringify(await readPersistedSource())}; paragraphs=${JSON.stringify(paragraphs)}; insertions=${JSON.stringify(insertions)}; deletions=${JSON.stringify(deletionRows)}; ${error.message}`);
  }
  assert.equal(after, expected, `${format}: persisted source removes only the annotated sentence`);

  for (const client of [page, peer]) {
    const toggle = client.locator("button[aria-label='Changes'],button[data-tip='Changes']").first();
    if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
    await client.locator(".change-row .deletion").first().waitFor({ state: "visible" });
    assert.deepEqual(await insertionTexts(client), insertionsBefore,
      `${format}: unrelated tracked insertions remain unchanged`);
    const changes = client.locator(".change-row .deletion").filter({ hasText: passage });
    await changes.waitFor({ state: "visible" });
    const collaboration = client.locator("button[aria-controls='sidebar-panel-collaboration']").first();
    await collaboration.waitFor({ state: "visible" });
    if (!(await commentCard(client).isVisible().catch(() => false))) await collaboration.click();
    const card = commentCard(client);
    await card.waitFor({ state: "visible" });
    await card.locator(".badge").filter({ hasText: /pending deletion/i }).waitFor({ state: "visible" });
  }
}
