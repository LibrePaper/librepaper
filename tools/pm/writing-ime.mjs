import assert from "node:assert/strict";
import { until } from "../../web/tests/helpers/deployment.mjs";

async function sourceText(page) {
  return page.evaluate(() => document.querySelector(".cm-content")?.cmTile?.root?.view?.state.doc.toString() ?? null);
}

/** Delete the composition anchor remotely while Chromium is composing in Visual mode. */
export async function checkWritingIme(page, peer, source, format, savedSource) {
  const visualSelector = ".pm-paper .pmv2-content";
  const ownerEditor = page.locator(visualSelector);
  const ownerMode = page.locator("#reader-source .editor-mode-picker button[data-mode='visual']");
  const peerMode = peer.locator("#reader-source .editor-mode-picker button[data-mode='visual']");
  if (await ownerMode.getAttribute("aria-pressed") !== "true") await ownerMode.click();
  if (await peerMode.getAttribute("aria-pressed") !== "false") await peer.locator("#reader-source .editor-mode-picker button[data-mode='source']").click();
  const peerSource = peer.locator(".cm-content");
  await peerSource.waitFor({ state: "visible" });
  const line = peer.locator(".cm-line").filter({ hasText: "observed" }).first();
  await line.waitFor({ state: "visible" });
  await line.click();
  await peer.keyboard.press("End");
  await peer.keyboard.press("ArrowLeft");
  for (let i = 0; i < "observed".length; i++) await peer.keyboard.press("Shift+ArrowLeft");
  const deleted = source.replace("observed", "");

  const paragraph = ownerEditor.locator("p").filter({ hasText: "Suppose that" }).first();
  await paragraph.waitFor({ state: "visible" });
  await paragraph.click();
  await page.keyboard.press("End");
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.imeSetComposition", { text: "かな", selectionStart: 2, selectionEnd: 2 });
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent?.includes("obseかなrved"), visualSelector);
    await peer.keyboard.press("Backspace");
    await until("peer deletion delivered while composing", async () => (await sourceText(peer)).includes("is ."));
    await until("persisted peer deletion", async () => await savedSource() === deleted, 15000);
    // The owner receives the remote source while deferring its display during composition.
    await page.waitForFunction(expected => document.querySelector(".pm-paper")?.pmV2?.getSource?.() === expected, deleted);
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent?.includes("obseかなrved"), visualSelector);
    await cdp.send("Input.insertText", { text: "仮名" });
    const recovery = page.locator(".pm-app-recovery textarea");
    await recovery.waitFor({ state: "visible" });
    await page.waitForFunction(expected => document.querySelector(".pm-paper")?.pmV2?.getSnapshot().source === expected, deleted);
    assert.equal(await recovery.inputValue(), "仮名", `${format}: recovery contains only committed Japanese text`);
    assert.equal(await ownerEditor.isVisible(), true, `${format}: conflict retains requested visual engine`);
    await page.locator(".pm-app-recovery").getByRole("button", { name: "Edit in Source" }).click();
    const sourceRecovery = page.locator(".cm-content");
    await sourceRecovery.waitFor({ state: "visible" });
    assert.equal(await page.locator("details[role=alert] textarea").inputValue(), "仮名", `${format}: recovered composition remains accessible in Source mode`);
    if (await ownerMode.getAttribute("aria-pressed") !== "true") await ownerMode.click();
    await ownerEditor.waitFor({ state: "visible" });
    assert.equal(await savedSource(), deleted, `${format}: remote deletion remains persisted`);
  } finally {
    await cdp.detach();
  }

  await peer.keyboard.press("Control+z");
  await until("peer undo restores original source", async () => await savedSource() === source, 15000);
  assert.equal(await savedSource(), source, `${format}: remote undo restores exact original source`);
  assert.ok(await ownerEditor.isVisible());
  await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes("is observed."), visualSelector);
  assert.equal(await page.locator(".pm-app-recovery textarea").inputValue(), "仮名");
  await peerMode.click();
  await peer.locator(visualSelector).waitFor({ state: "visible" });
}
