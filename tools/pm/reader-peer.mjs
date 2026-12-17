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

  const assertAnchors = async (client, phase) => {
    const comment = client.locator('.ProseMirror [data-review-comment]:not(.pm-review-highlight)').filter({ hasText: "The first paragraph." }).first();
    const highlight = client.locator('.ProseMirror [data-review-comment].pm-review-highlight').filter({ hasText: "A second paragraph." }).first();
    await comment.waitFor({ state: "visible" });
    await highlight.waitFor({ state: "visible" });
    assert.equal(await highlight.evaluate(node => node.style.getPropertyValue("--pm-review-color").trim()), "#80cfb9",
      `${format}: ${phase} preserves the chosen highlight color`);
    assert.match(await comment.textContent(), /The first paragraph\./, `${format}: ${phase} comment passage`);
    assert.match(await highlight.textContent(), /A second paragraph\./, `${format}: ${phase} highlight passage`);
  };
  await assertAnchors(page, "initial");
  await assertAnchors(peer, "initial");
  const peerVisual = peer.getByRole("switch", { name: "Visual mode" });
  const thread = client => client.locator(".comments-panel article.comment-card")
    .filter({ hasText: `Visual review thread: ${format}` }).first();
  const commentMark = client => client.locator('.pm-paper .ProseMirror [data-review-comment]:not(.pm-review-highlight)')
    .filter({ hasText: "The first paragraph." }).first();
  const openPeerThread = async () => {
    await commentMark(peer).click();
    await peerThread.waitFor({ state: "visible" });
  };
  await commentMark(page).click();
  await commentMark(peer).click();
  const ownerThread = thread(page), peerThread = thread(peer);
  await ownerThread.waitFor({ state: "visible" });
  await peerThread.waitFor({ state: "visible" });
  await peer.getByRole("button", { name: /Which comments to show/ }).click();
  await peer.getByRole("menuitemradio", { name: "All", exact: true }).click();

  // Resolve from one signed-in client and reopen from the other. The thread
  // status must converge across clients and survive a Source/Visual switch.
  await ownerThread.getByRole("button", { name: "Resolve" }).click();
  await ownerThread.getByRole("button", { name: "Reopen" }).waitFor({ state: "visible" });
  await peerThread.getByRole("button", { name: "Reopen" }).waitFor({ state: "visible" });
  if (await peerVisual.getAttribute("aria-checked") === "true") await peerVisual.click();
  await peer.locator(".cm-content").waitFor({ state: "visible" });
  await peerVisual.click();
  await peer.locator(".pm-paper .ProseMirror").waitFor({ state: "visible" });
  await openPeerThread();
  await peerThread.getByRole("button", { name: "Reopen" }).waitFor({ state: "visible" });
  await peerThread.getByRole("button", { name: "Reopen" }).click();
  await peerThread.getByRole("button", { name: "Resolve" }).waitFor({ state: "visible" });
  await ownerThread.getByRole("button", { name: "Resolve" }).waitFor({ state: "visible" });
  await peerVisual.click();
  await peer.locator(".cm-content").waitFor({ state: "visible" });
  await peerVisual.click();
  await peer.locator(".pm-paper .ProseMirror").waitFor({ state: "visible" });
  await openPeerThread();
  await peerThread.getByRole("button", { name: "Resolve" }).waitFor({ state: "visible" });
  await assertAnchors(peer, "after mode switch");

  const ownerChanges = page.locator("button[aria-label='Changes'],button[data-tip='Changes']").first();
  if (await ownerChanges.getAttribute("aria-expanded") !== "true") await ownerChanges.click();

  // Create a pending edit after checkReaderTracking has resolved its changes.
  const beforeText = await paragraph(page).textContent();
  assert.equal(await paragraph(peer).textContent(), beforeText, `${format}: clients did not start from the same text`);
  await paragraph(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Owner");
  const ownerInsertion = page.locator(".change-row .insertion").filter({ hasText: "Owner" }).first();
  await ownerInsertion.waitFor({ state: "visible" });
  await peer.waitForFunction(() => document.querySelector(".pm-paper .ProseMirror p")?.textContent?.includes(" Owner"));
  await assertAnchors(page, "after owner edit");
  await assertAnchors(peer, "after remote owner edit");
  await peer.locator(".ProseMirror [data-review-comment]").filter({ hasText: "The first paragraph." }).first().click();
  const comment = peer.locator(".comments-panel article.comment-card").filter({ hasText: `Visual review thread: ${format}` }).first();
  await comment.getByRole("button", { name: "Show in document" }).click();
  await peer.locator('.ProseMirror [data-review-comment].pm-review-selected').filter({ hasText: "The first paragraph." }).waitFor({ state: "visible" });
  const peerChanges = peer.locator("button[aria-label='Changes'],button[data-tip='Changes']").first();
  if (await peerChanges.getAttribute("aria-expanded") !== "true") await peerChanges.click();
  await peer.locator(".change-row .insertion").filter({ hasText: "Owner" }).first().waitFor({ state: "visible" });

  const tracking = peer.locator(".tracking-toggle").first();
  if (await tracking.getAttribute("aria-checked") !== "true") await tracking.click();
  const clean = page.locator("[data-pm-clean-view]");
  await assertAnchors(page, "after peer tracking switch");
  await assertAnchors(peer, "after peer tracking switch");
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
  await assertAnchors(peer, "after local remote edit");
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
  await assertAnchors(page, "after clean-view restore");
  await assertAnchors(peer, "after clean-view restore");

  const restoredText = beforeText + " Owner Peer Remote";
  assert.equal(await paragraph(page).textContent(), restoredText);
  assert.equal(await paragraph(peer).textContent(), restoredText);
  const remoteRow = client => client.locator(".change-row")
    .filter({ has: client.locator(".insertion").filter({ hasText: "Remote" }) }).first();
  const assertRemoteRecord = async phase => {
    for (const client of [page, peer]) {
      await remoteRow(client).waitFor({ state: "visible" });
      assert.equal(await remoteRow(client).locator(".row-author").textContent(), client === peer ? "You" : "Visual Review Peer",
        `${format}: ${phase} retains the peer's attributed pending insertion`);
    }
  };
  await assertRemoteRecord("clean-view restore");
  await paragraph(page).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Control+z");
  await page.waitForFunction(before => {
    const text = document.querySelector(".pm-paper .ProseMirror p")?.textContent;
    return text === before + " Owner Remote" || text === before + " Remote";
  }, beforeText);
  // Owner and Peer may be one Loro typing group. Neither outcome may consume
  // the other client's Remote insertion or earlier accepted manuscript text.
  const undoneText = await paragraph(page).textContent();
  await peer.waitForFunction(expected => document.querySelector(".pm-paper .ProseMirror p")?.textContent === expected, undoneText);
  await assertRemoteRecord("owner undo");
  await assertAnchors(page, "owner undo after clean-view restore");
  await assertAnchors(peer, "owner undo after clean-view restore");
  await page.keyboard.press("Control+Shift+z");
  for (const client of [page, peer]) {
    await client.waitForFunction(expected => document.querySelector(".pm-paper .ProseMirror p")?.textContent === expected, restoredText);
  }
  await assertRemoteRecord("owner redo");
  await assertAnchors(page, "owner redo after clean-view restore");
  await assertAnchors(peer, "owner redo after clean-view restore");

}
