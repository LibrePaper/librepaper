import assert from "node:assert/strict";

/** Exercise bidirectional Reader navigation in Source and Visual modes. */
export async function checkReaderSync(page, format) {
  const visual = page.getByRole("switch", { name: "Visual mode" });
  const syncButton = page.getByRole("button", { name: "Keep in step" });
  const showPreview = page.getByRole("button", { name: "Show in preview" });
  const preview = page.frameLocator('iframe[title="Document"]');
  const sourceText = "The first paragraph.";
  const previewText = "A second paragraph.";

  await preview.getByText(sourceText, { exact: true }).waitFor({timeout: 60000});
  const linked = await syncButton.getAttribute("aria-pressed") === "true";
  if (linked) await syncButton.click();
  for (const [mode, selector, landing] of [
    ["source", ".cm-line", ".cm-landing-flash"],
    ["visual", ".pm-paper .ProseMirror p", ".pm-landing-flash"],
  ]) {
    await visual.click();
    const line = page.locator(selector).filter({hasText: sourceText}).first();
    await line.click();
    await page.keyboard.press("Home");
    await showPreview.click();
    const target = await preview.locator("body").evaluate(async () => {
      const started = performance.now();
      while (!CSS.highlights.has("librepaper-landing")) {
        if (performance.now() - started > 3000) throw new Error("Preview landing highlight did not appear");
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      return [...CSS.highlights.get("librepaper-landing")].map(range => range.startContainer.parentElement.textContent);
    });
    assert.ok(target.some(text => text.includes(sourceText)), `${format} ${mode}: preview landed on ${target}`);
    await preview.getByText(previewText, { exact: true }).dblclick({position: {x: 40, y: 12}});
    const flash = page.locator(landing);
    await flash.waitFor({state: "visible", timeout: 5000});
    assert.equal((await flash.textContent()).trim(), previewText, `${format} ${mode}: inverse jump`);
    await flash.waitFor({state: "detached", timeout: 3000});
    assert.equal(await visual.getAttribute("aria-checked"), String(mode === "visual"));
  }
  if (linked) await syncButton.click();
}
