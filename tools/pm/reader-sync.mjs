import assert from "node:assert/strict";
import { until } from "../../web/tests/helpers/deployment.mjs";

/** Capture the next landing highlight before issuing the action that creates it. */
async function armLandingCapture(preview, expected) {
  await preview.locator("body").evaluate((_body, expectedText) => {
    const key = "__librepaperReaderSyncCapture";
    const registry = CSS.highlights;
    const previous = registry.get("librepaper-landing");
    let resolve;
    let animation = 0;
    let timer;
    const promise = new Promise(done => { resolve = done; });
    const cleanup = () => {
      cancelAnimationFrame(animation);
      clearTimeout(timer);
    };
    const check = () => {
      const highlight = registry.get("librepaper-landing");
      if (highlight && highlight !== previous) {
        const passages = [...highlight].map(range => range.startContainer.parentElement?.textContent || "");
        if (passages.some(text => text.includes(expectedText))) {
          cleanup();
          resolve({ passages, timedOut: false });
          return;
        }
      }
      animation = requestAnimationFrame(check);
    };
    timer = setTimeout(() => {
      const passages = [...(registry.get("librepaper-landing") || [])]
        .map(range => range.startContainer.parentElement?.textContent || "");
      cleanup();
      resolve({ passages, timedOut: true });
    }, 3000);
    animation = requestAnimationFrame(check);
    window[key] = { promise };
  }, expected);
  return async () => preview.locator("body").evaluate(async () => {
    const capture = window.__librepaperReaderSyncCapture;
    if (!capture) return { passages: [], timedOut: true };
    const result = await capture.promise;
    delete window.__librepaperReaderSyncCapture;
    return result;
  });
}

/** Exercise bidirectional Reader navigation in Source and Visual modes. */
export async function checkReaderSync(page, format, readSource) {
  const visual = page.locator("#reader-source .editor-mode-picker button[data-mode='visual']");
  const syncButton = page.getByRole("button", { name: "Keep in step" });
  const showPreview = page.getByRole("button", { name: "Show in preview" });
  const preview = page.frameLocator('iframe[title="Document"]');
  const sourceText = "The first paragraph.";
  const previewText = "A second paragraph.";

  assert.equal(typeof readSource, "function", `${format}: Reader sync requires a persisted-source reader`);

  await preview.getByText(sourceText, { exact: true }).waitFor({timeout: 60000});
  const linked = await syncButton.getAttribute("aria-pressed") === "true";
  if (linked) await syncButton.click();
  for (const [mode, selector, landing] of [
    ["source", ".cm-line", ".cm-landing-flash"],
    ["visual", ".pm-paper .ProseMirror p", ".pm-landing-flash"],
  ]) {
    const requestedMode = page.locator(`#reader-source .editor-mode-picker button[data-mode='${mode}']`);
    if (await requestedMode.getAttribute("aria-pressed") !== "true") await requestedMode.click();
    const line = page.locator(selector).filter({hasText: sourceText}).first();
    await line.click();
    await page.keyboard.press("Home");
    const waitForLanding = await armLandingCapture(preview, sourceText);
    await showPreview.click();
    const target = await waitForLanding();
    assert.ok(!target.timedOut && target.passages.some(text => text.includes(sourceText)),
      `${format} ${mode}: preview landed on ${target.passages}`);
    await preview.getByText(previewText, { exact: true }).dblclick({position: {x: 40, y: 12}});
    const flash = page.locator(landing);
    await flash.waitFor({state: "visible", timeout: 5000});
    assert.equal((await flash.textContent()).trim(), previewText, `${format} ${mode}: inverse jump`);
    await flash.waitFor({state: "detached", timeout: 3000});
    assert.equal(await visual.getAttribute("aria-pressed"), String(mode === "visual"));

    // Change a different paragraph in each mode, then check the recompilation
    // still has an exact native source and both navigation directions use it.
    const editFrom = mode === "source" ? sourceText : previewText;
    const editTo = `${editFrom} Updated.`;
    const originalNativeSource = await until(`${format} ${mode} original source snapshot`, async () => {
      const source = await readSource();
      return typeof source === "string" ? source : false;
    });
    const occurrences = originalNativeSource.split(editFrom).length - 1;
    assert.equal(occurrences, 1, `${format} ${mode}: edit target is unique in native source`);
    const editTarget = page.locator(selector).filter({hasText: editFrom}).first();
    await editTarget.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Updated.");
    await preview.getByText(editTo, {exact: true}).waitFor({timeout: 60000});

    const expectedNativeSource = originalNativeSource.replace(editFrom, editTo);
    await until(`${format} ${mode} edited native source`, async () => await readSource() === expectedNativeSource);

    const updatedTarget = page.locator(selector).filter({hasText: editTo}).first();
    await updatedTarget.click();
    await page.keyboard.press("Home");
    const waitForUpdatedLanding = await armLandingCapture(preview, editTo);
    await showPreview.click();
    const updatedHighlight = await waitForUpdatedLanding();
    assert.ok(!updatedHighlight.timedOut && updatedHighlight.passages.some(text => text.includes(editTo)),
      `${format} ${mode}: forward jump uses recompiled edited source: ${updatedHighlight.passages}`);
    await preview.getByText(editTo, {exact: true}).dblclick({position: {x: 40, y: 12}});
    await flash.waitFor({state: "visible", timeout: 5000});
    assert.equal((await flash.textContent()).trim(), editTo, `${format} ${mode}: inverse jump after recompile`);
    await flash.waitFor({state: "detached", timeout: 3000});
    assert.equal(await visual.getAttribute("aria-pressed"), String(mode === "visual"),
      `${format} ${mode}: recompilation jumps retain the active mode`);

    await page.keyboard.press("Control+z");
    await preview.getByText(editFrom, {exact: true}).waitFor({timeout: 60000});
    await preview.getByText(editTo, {exact: true}).waitFor({state: "detached", timeout: 60000});
    await until(`${format} ${mode} undo restores exact native source`, async () => await readSource() === originalNativeSource);
    assert.equal(await visual.getAttribute("aria-pressed"), String(mode === "visual"),
      `${format} ${mode}: undo retains the active mode`);
  }
  if (linked) await syncButton.click();
}
