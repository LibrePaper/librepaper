import assert from "node:assert/strict";

/** Exercise a suggest-only signed-in Reader against an owner Reader. */
export async function checkReaderSuggest(owner, peer, format) {
  const editor = page => page.locator(".pm-paper .ProseMirror");
  for (const page of [owner, peer]) {
    await editor(page).waitFor({ state: "visible" });
    const changes = page.locator("button[aria-label='Changes'],button[data-tip='Changes']").first();
    if (await changes.getAttribute("aria-expanded") !== "true") await changes.click();
  }
  assert.ok(await peer.locator(".tracking-toggle").first().isDisabled(), "suggester cannot disable tracking");
  await peer.locator(".pm-paper .ProseMirror p").filter({ hasText: "A second paragraph." }).click();
  await peer.keyboard.press("End");
  await peer.keyboard.type(" Suggested");
  const suggestion = owner.locator(".change-row").filter({ has: owner.locator(".insertion").filter({ hasText: "Suggested" }) }).first();
  await suggestion.waitFor({ state: "visible" });

  assert.equal(await suggestion.locator(".row-author").textContent(), "Visual Review Peer");
  await peer.locator(".change-row .insertion").filter({hasText: "Suggested"}).first().waitFor();
  assert.equal(await peer.locator(".row-action.accept").count(), 0);
  await editor(owner).locator("p").first().click();
  await owner.keyboard.press("End");
  await owner.keyboard.type(" Independent");
  await editor(peer).getByText("The first paragraph. Independent", {exact: true}).waitFor();
  await suggestion.locator(".row-main").click();
  await suggestion.locator(".row-action.reject").click();
  await peer.waitForFunction(() => [...document.querySelectorAll(".pm-paper .ProseMirror p")].some(p => p.textContent === "A second paragraph."));
  await owner.waitForFunction(() => [...document.querySelectorAll(".pm-paper .ProseMirror p")].some(p => p.textContent === "A second paragraph."));

  await peer.locator(".pm-paper .ProseMirror p").filter({ hasText: "A second paragraph." }).click();
  await peer.keyboard.press("End");
  await peer.keyboard.type(" Accepted");
  const accepted = owner.locator(".change-row").filter({ has: owner.locator(".insertion").filter({ hasText: "Accepted" }) }).first();
  await accepted.waitFor({ state: "visible" });
  await accepted.locator(".row-main").click();
  await accepted.locator(".row-action.accept").click();
  await accepted.waitFor({state: "detached"});
  for (const page of [owner, peer]) {
    await editor(page).getByText("A second paragraph. Accepted", {exact: true}).waitFor();
    await editor(page).getByText("The first paragraph. Independent", {exact: true}).waitFor();
    assert.equal(await page.locator(".pm-app-recovery").count(), 0);
  }

  // Suggestions inside structured list content must survive a nearby remote
  // edit and remain independently undoable by the suggesting Reader.
  await editor(peer).getByText("Structured list sentence.", {exact: true}).click();
  await peer.keyboard.press("End");
  await peer.keyboard.type(" Suggested");
  const structuredSuggestion = owner.locator(".change-row").filter({
    has: owner.locator(".insertion").filter({hasText: "Suggested"}),
  }).first();
  try {
    await structuredSuggestion.waitFor({state: "visible", timeout: 10000});
  } catch {
    const [peerText, ownerText, rows, peerRecovery, selection] = await Promise.all([
      editor(peer).innerText(),
      editor(owner).innerText(),
      owner.locator(".change-row").allInnerTexts(),
      peer.locator(".pm-app-recovery").allInnerTexts(),
      peer.evaluate(() => {
        const selection = document.getSelection();
        return selection?.anchorNode?.parentElement?.outerHTML?.slice(0, 240) ?? null;
      }),
    ]);
    assert.fail(`Structured suggestion was not tracked (${format}): ${JSON.stringify({peerText, ownerText, rows, peerRecovery, selection})}`);
  }

  await editor(owner).getByText("A second paragraph. Accepted", {exact: true}).click();
  await owner.keyboard.press("End");
  await owner.keyboard.type(" Remote");
  await editor(peer).getByText("A second paragraph. Accepted Remote", {exact: true}).waitFor();
  await peer.keyboard.press("Control+z");

  await editor(peer).getByText("A second paragraph. Accepted Remote", {exact: true}).waitFor();
  await editor(peer).getByText("Structured list sentence.", {exact: true}).waitFor();
  await editor(owner).getByText("Structured list sentence.", {exact: true}).waitFor();
  assert.equal(await owner.locator(".pm-app-recovery").count(), 0);
  assert.equal(await peer.locator(".pm-app-recovery").count(), 0);

  await editor(peer).getByText("Structured list sentence.", {exact: true}).click();
  await peer.keyboard.press("End");
  await peer.keyboard.type(" Accepted");
  const structuredAccepted = owner.locator(".change-row").filter({
    has: owner.locator(".insertion").filter({hasText: "Accepted"}),
  }).last();
  await structuredAccepted.waitFor({state: "visible"});
  await structuredAccepted.locator(".row-main").click();
  await structuredAccepted.locator(".row-action.accept").click();
  await structuredAccepted.waitFor({state: "detached"});
  for (const page of [owner, peer]) {
    await editor(page).getByText("Structured list sentence. Accepted", {exact: true}).waitFor();
    await editor(page).getByText("A second paragraph. Accepted Remote", {exact: true}).waitFor();
    assert.equal(await page.locator(".pm-app-recovery").count(), 0);
  }
}
