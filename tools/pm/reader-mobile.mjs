import assert from "node:assert/strict";

const text = n => `Linked passage ${n} contains a distinctive sentence for navigation.`;

/** Check compact Reader restores the preview reading place after editing. */
export async function checkMobile(page, format) {
  const original = page.viewportSize();
  const visual = page.locator("#reader-source .editor-mode-picker button[data-mode='visual']");
  const preview = page.frameLocator('iframe[title="Document"]');
  const tab = name => page.locator(".mobile-mode-switch").getByRole("tab", { name });
  const revealPreview = async () => {
    if (await page.locator(".mobile-mode-slot").evaluate(el => el.classList.contains("collapsed"))) {
      await page.locator(".pm-app-scroll").hover();
      await page.mouse.wheel(0, -320);
      await page.waitForFunction(() => !document.querySelector(".mobile-mode-slot")?.classList.contains("collapsed"));
    }
    await tab("Preview").click();
  };
  const position = n => preview.getByText(text(n), { exact: true }).evaluate(el => {
    el.scrollIntoView({ block: "start" });
    window.scrollBy(0, -64);
  });
  const top = n => preview.getByText(text(n), { exact: true }).evaluate(el => el.getBoundingClientRect().top);

  try {
    for (const [mode, selector] of [["source", ".cm-line"], ["visual", ".pm-paper .pmv2-content p"]]) {
      const requestedMode = page.locator(`#reader-source .editor-mode-picker button[data-mode='${mode}']`);
      if (await requestedMode.getAttribute("aria-pressed") !== "true") await requestedMode.click();
      await page.setViewportSize({width: 390, height: 844});
      await tab("Preview").focus();
      await tab("Preview").press("Enter");
      await preview.getByText(text(17), {exact:true}).waitFor();
      await page.waitForTimeout(350);
      await position(17);
      const initial = await top(17);
      await page.waitForTimeout(100);
      await tab("Editor").focus();
      await tab("Editor").press("Enter");
      const target = page.locator(selector).filter({hasText: text(17)}).first();
      await target.waitFor({timeout: 5000});
      await target.evaluate(async el => {
        const start = performance.now();
        while (el.getBoundingClientRect().top < 0 || el.getBoundingClientRect().bottom > innerHeight) {
          if (performance.now() - start > 4000) throw new Error("Target passage is outside the compact editor");
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
      });
      await tab("Preview").focus();
      await tab("Preview").press("Enter");
      await preview.getByText(text(17), {exact:true}).waitFor();
      const restored = await top(17);
      assert.ok(Math.abs(restored - initial) < 12, `${format} ${mode}: returning to preview restored its reading position (${initial} -> ${restored})`);
      await page.setViewportSize(original);
      await visual.waitFor();
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await tab("Editor").focus();
    await tab("Editor").press("Enter");
    const target = page.locator(".pm-paper .pmv2-content p").filter({ hasText: text(17) }).first();
    await target.waitFor({ state: "visible" });
    await target.click();
    await target.selectText();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type(" Updated.");
    const edited = text(17) + " Updated.";
    await page.waitForFunction(expected => [...document.querySelectorAll(".pmv2-content p")].some(node => node.textContent === expected), edited);
    await revealPreview();
    await preview.getByText(edited, { exact: true }).waitFor({ timeout: 60000 });
    await tab("Editor").click();
    await target.click();
    await page.keyboard.press("Control+z");
    await page.waitForFunction(expected => [...document.querySelectorAll(".pmv2-content p")].some(node => node.textContent === expected), text(17));
    await revealPreview();
    await preview.getByText(text(17), { exact: true }).waitFor({ timeout: 60000 });
    await preview.getByText(edited, { exact: true }).waitFor({ state: "detached", timeout: 60000 });
  } finally {
    await page.setViewportSize(original);
  }
}
