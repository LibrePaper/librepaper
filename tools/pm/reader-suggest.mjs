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
}
