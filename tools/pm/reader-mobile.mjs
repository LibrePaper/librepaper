import assert from "node:assert/strict";

const text = n => `Linked passage ${n} contains a distinctive sentence for navigation.`;

/** Check compact Reader restores the preview reading place after editing. */
export async function checkMobile(page, format) {
  const original = page.viewportSize();
  const visual = page.getByRole("switch", { name: "Visual mode" });
  const preview = page.frameLocator('iframe[title="Document"]');
  const tab = name => page.locator(".mobile-mode-switch").getByRole("tab", { name });
  const position = n => preview.getByText(text(n), { exact: true }).evaluate(el => {
    el.scrollIntoView({ block: "start" });
    window.scrollBy(0, -64);
  });
  const top = n => preview.getByText(text(n), { exact: true }).evaluate(el => el.getBoundingClientRect().top);

  try {
    for (const [mode, selector] of [["source", ".cm-line"], ["visual", ".pm-paper .ProseMirror p"]]) {
      await visual.click();
      await page.setViewportSize({width: 390, height: 844});
      await tab("Preview").focus();
      await tab("Preview").press("Enter");
      await preview.getByText(text(17), {exact:true}).waitFor();
      await page.waitForTimeout(350);
      await position(17);
      const initial = await top(17);
      await page.waitForTimeout(100);
      await tab("Source").focus();
      await tab("Source").press("Enter");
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
  } finally {
    await page.setViewportSize(original);
  }
}
