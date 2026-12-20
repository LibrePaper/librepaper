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

  const passageId = async (client, passage, highlight) => {
    const groups = await client.locator('.ProseMirror [data-review-comment]').evaluateAll((nodes, isHighlight) => {
      const byId = new Map();
      for (const node of nodes) {
        if (node.classList.contains("pm-review-highlight") !== isHighlight) continue;
        const id = node.getAttribute("data-review-comment");
        byId.set(id, (byId.get(id) || "") + node.textContent);
      }
      return [...byId].map(([id, text]) => ({ id, text }));
    }, highlight);
    const match = groups.find(group => group.text === passage);
    assert.ok(match?.id, `${format}: review passage is present: ${passage}`);
    return match.id;
  };
  let commentId, highlightId;
  const reviewPassage = async (client, passage, id, highlight, phase) => {
    const selector = `.ProseMirror [data-review-comment="${id}"]${highlight ? ".pm-review-highlight" : ":not(.pm-review-highlight)"}`;
    const marks = client.locator(selector);
    await marks.first().waitFor({ state: "visible" });
    assert.equal((await marks.allTextContents()).join(""), passage, `${format}: ${phase} review passage remains exact`);
    assert.ok(await marks.evaluateAll(nodes => nodes.every(node => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden")),
      `${format}: ${phase} review passage remains visible`);
    if (highlight) assert.equal(await marks.first().evaluate(node => node.style.getPropertyValue("--pm-review-color").trim()), "#80cfb9",
      `${format}: highlight preserves its chosen color`);
  };
  const assertAnchors = async (client, phase) => {
    if (!commentId) commentId = await passageId(client, "The first paragraph.", false);
    if (!highlightId) highlightId = await passageId(client, "A second paragraph.", true);
    await reviewPassage(client, "The first paragraph.", commentId, false, phase);
    await reviewPassage(client, "A second paragraph.", highlightId, true, phase);
  };
  await assertAnchors(page, "initial");
  await assertAnchors(peer, "initial");
  const peerVisual = peer.locator("#reader-source .editor-mode-picker button[data-mode='visual']");
  const thread = client => client.locator(".comments-panel article.comment-card")
    .filter({ hasText: `Visual review thread: ${format}` }).first();
  const commentMark = client => client.locator(`.pm-paper .ProseMirror [data-review-comment="${commentId}"]:not(.pm-review-highlight)`).first();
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
  const peerSource = peer.locator("#reader-source .editor-mode-picker button[data-mode='source']");
  if (await peerVisual.getAttribute("aria-pressed") === "true") await peerSource.click();
  await peer.locator(".cm-content").waitFor({ state: "visible" });
  await peerVisual.click();
  await peer.locator(".pm-paper .ProseMirror").waitFor({ state: "visible" });
  await openPeerThread();
  await peerThread.getByRole("button", { name: "Reopen" }).waitFor({ state: "visible" });
  await peerThread.getByRole("button", { name: "Reopen" }).click();
  await peerThread.getByRole("button", { name: "Resolve" }).waitFor({ state: "visible" });
  await ownerThread.getByRole("button", { name: "Resolve" }).waitFor({ state: "visible" });
  await peerSource.click();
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
  await peer.locator(`.ProseMirror [data-review-comment="${commentId}"]`).first().click();
  const comment = peer.locator(".comments-panel article.comment-card").filter({ hasText: `Visual review thread: ${format}` }).first();
  await comment.getByRole("button", { name: "Show in document" }).click();
  const selectedComment = peer.locator(`.ProseMirror [data-review-comment="${commentId}"].pm-review-selected:not(.pm-review-highlight)`);
  await selectedComment.first().waitFor({ state: "visible" });
  assert.equal((await selectedComment.allTextContents()).join(""), "The first paragraph.", `${format}: selected comment passage remains exact`);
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
  const restoredText = beforeText + " Owner Peer Remote";
  assert.equal(await paragraph(page).textContent(), restoredText, `${format}: owner text after clean-view restore`);
  assert.equal(await paragraph(peer).textContent(), restoredText, `${format}: peer text after clean-view restore`);
  await assertAnchors(page, "after clean-view restore");
  await assertAnchors(peer, "after clean-view restore");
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
  const ownerEditor = page.locator(".pm-paper .ProseMirror[contenteditable='true']").first();
  await ownerEditor.focus();
  await page.keyboard.press("End");
  const undoState = client => client.evaluate(() => {
    const paragraph = document.querySelector(".pm-paper .ProseMirror p");
    const active = document.activeElement;
    const selection = window.getSelection();
    return {
      text: paragraph?.textContent,
      activeElement: active?.tagName,
      activeClass: active?.className,
      editorFocused: paragraph?.closest(".ProseMirror") === active,
      selectionInParagraph: paragraph?.contains(selection?.anchorNode ?? null),
      selectionOffset: selection?.anchorOffset,
      reviewRows: [...document.querySelectorAll(".change-row")].map(row => row.textContent),
    };
  });
  const beforeUndo = await undoState(page);
  // Loro can split the local typing at any character. Stop when undo reaches
  // the full Owner insertion or removes all local typing.
  const ownerInsertionLength = " Owner".length;
  const localTyping = " Owner Peer";
  const undoTargets = Array.from({ length: localTyping.length + 1 }, (_, length) =>
    beforeText + localTyping.slice(0, length) + " Remote");
  const undoHistory = [restoredText];
  let targetIndex = undoTargets.length - 1;
  try {
    while (targetIndex > 0 && targetIndex !== ownerInsertionLength) {
      const allowed = undoTargets.slice(0, targetIndex);
      await ownerEditor.press("Control+z");
      await page.waitForFunction(expected =>
        expected.includes(document.querySelector(".pm-paper .ProseMirror p")?.textContent), allowed);
      const undoneText = await paragraph(page).textContent();
      targetIndex = allowed.indexOf(undoneText);
      assert.ok(targetIndex >= 0, `${format}: undo must reach a shorter allowed state`);
      await peer.waitForFunction(expected => document.querySelector(".pm-paper .ProseMirror p")?.textContent === expected, undoneText);
      await assertRemoteRecord("owner undo");
      undoHistory.push(undoneText);
    }
  } catch (cause) {
    const [owner, remote] = await Promise.allSettled([undoState(page), undoState(peer)]);
    throw new Error(`${format}: clean-view owner undo failed; ${JSON.stringify({ beforeUndo, owner, peer: remote })}`, { cause });
  }
  await assertAnchors(page, "owner undo after clean-view restore");
  await assertAnchors(peer, "owner undo after clean-view restore");
  for (const expectedText of undoHistory.slice(0, -1).reverse()) {
    await page.keyboard.press("Control+Shift+z");
    for (const client of [page, peer]) {
      await client.waitForFunction(expected => document.querySelector(".pm-paper .ProseMirror p")?.textContent === expected, expectedText);
    }
    await assertRemoteRecord("owner redo");
  }
  await assertAnchors(page, "owner redo after clean-view restore");
  await assertAnchors(peer, "owner redo after clean-view restore");

}
