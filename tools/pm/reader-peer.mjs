import assert from "node:assert/strict";

/**
 * Check Reader clean view and tracking with a second signed-in editor open on
 * the same project. Call after checkReaderTracking(page, format), when the
 * owner page has finished its review actions and both pages are in Visual mode.
 */
export async function checkReaderPeer(page, peer, format) {
  assert.ok(["latex", "typst", "markdown", "quarto"].includes(format), `Unexpected format: ${format}`);

  const paragraph = locator => locator.locator(".pm-paper .ProseMirror p").first();
  const paper = page.locator(".pm-paper");
  const peerPaper = peer.locator(".pm-paper");
  await paragraph(page).waitFor({ state: "visible" });
  await paragraph(peer).waitFor({ state: "visible" });

  // Create a pending edit after checkReaderTracking has resolved its changes.
  const beforeText = await paragraph(page).textContent();
  assert.equal(await paragraph(peer).textContent(), beforeText, `${format}: clients did not start from the same text`);
  await paragraph(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Owner");
  const ownerInsertion = page.locator(".change-row .insertion").filter({ hasText: "Owner" }).first();
  await ownerInsertion.waitFor({ state: "visible" });
  await peer.waitForFunction(() => document.querySelector(".pm-paper .ProseMirror p")?.textContent?.includes(" Owner"));
  const peerChanges = peer.locator("button[aria-label='Changes'],button[data-tip='Changes']").first();
  if (await peerChanges.getAttribute("aria-expanded") !== "true") await peerChanges.click();
  await peer.locator(".change-row .insertion").filter({ hasText: "Owner" }).first().waitFor({ state: "visible" });

  const tracking = peer.locator(".tracking-toggle").first();
  if (await tracking.getAttribute("aria-checked") !== "true") await tracking.click();
  const clean = page.locator("[data-pm-clean-view]");
  await clean.click();
  await page.waitForFunction(() => {
    const rows = [...document.querySelectorAll(".change-row")];
    return rows.length > 0 && rows.every(row => getComputedStyle(row).visibility === "hidden");
  });
  assert.ok(await peer.locator(".change-row .insertion").first().isVisible(), `${format}: peer review marks were hidden too`);

  const bounds = await paper.boundingBox();
  assert.ok(bounds);
  await paragraph(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Peer");
  await page.waitForFunction(() => document.querySelector(".pm-paper .ProseMirror p")?.textContent?.includes(" Peer"));
  await peer.waitForFunction(() => document.querySelector(".pm-paper .ProseMirror p")?.textContent?.includes(" Peer"));

  // A second client edit while the owner is clean must still be tracked and
  // delivered. Review rows remain mounted but their visibility is concealed.
  await paragraph(peer).click();
  await peer.keyboard.press("End");
  await peer.keyboard.type(" Remote");
  await page.waitForFunction(() => document.querySelector(".pm-paper .ProseMirror p")?.textContent?.includes(" Remote"));
  const hiddenPeerChange = page.locator(".change-row .insertion").filter({ hasText: "Remote" }).first();
  await hiddenPeerChange.waitFor({state:"attached"});
  assert.equal(await hiddenPeerChange.isVisible(), false, `${format}: clean view exposed a remote review mark`);
  await peer.locator(".change-row .insertion").filter({ hasText: "Remote" }).first().waitFor({ state: "visible" });
  const after = await paper.boundingBox();
  assert.ok(after);
  assert.ok(Math.abs(after.x - bounds.x) < 1 && Math.abs(after.width - bounds.width) < 1, `${format}: clean view changed paper geometry`);
  assert.ok(await peerPaper.boundingBox());

  // Restoring annotations must reveal the same tracked edit without changing
  // the remote source text or accepting/rejecting its review record.
  await clean.click();
  await page.locator(".change-row .insertion").filter({ hasText: "Peer" }).first().waitFor({ state: "visible" });
  assert.ok(await paragraph(page).textContent().then(text => text.includes(" Peer")));
  assert.ok(await paragraph(peer).textContent().then(text => text.includes(" Peer")));
}
