import assert from "node:assert/strict";

const labels = Array.from({ length: 30 }, (_, i) => `Linked passage ${i + 1} contains a distinctive sentence for navigation.`);

export function linkedSource(format) {
  const body = labels.map((text, i) => i === 14 && format === "markdown"
    ? `\n\n## Middle navigation marker\n\n${text}`
    : `\n\n${text}`).join("");
  if (format === "markdown") {
    // Leave enough room to align the heading without hitting the end of the editor.
    const tail = Array.from({ length: 20 }, (_, i) => `\n\nLinked navigation extension ${i + 1} adds room beyond the middle heading.`).join("");
    return `# Linked navigation${body}${tail}\n`;
  }
  if (format === "quarto") return `# Linked navigation${body}\n`;
  if (format === "typst") return `= Linked navigation${body}\n`;
  if (format === "latex") return `\\documentclass{article}\n\\begin{document}\n\\section{Linked navigation}${body}\n\\end{document}\n`;
  throw new Error(`Unsupported linked navigation format: ${format}`);
}

/** Check real wheel scrolling in both panes without changing the active editor. */
export async function checkLinkedWheel(page, format) {
  const preview = page.frameLocator('iframe[title="Document"]');
  const frame = page.locator('iframe[title="Document"]');
  const toggle = page.getByRole("button", { name: "Keep in step" });
  const visual = page.locator("#reader-source .editor-mode-picker button[data-mode='visual']");
  if (await visual.getAttribute("aria-pressed") !== "true") await visual.click();
  if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
  const source = page.locator(".pm-app-pane .pm-app-scroll");
  const target = preview.locator("body");
  await source.waitFor({state: "visible"});
  await target.waitFor({state: "visible"});
  const sourceScroll = () => source.evaluate(el => el.scrollTop);
  const previewScroll = () => target.evaluate(el => el.ownerDocument.defaultView.scrollY);
  await source.evaluate(el => { el.scrollTop = 0; });
  await target.evaluate(el => { el.ownerDocument.defaultView.scrollTo(0, 0); });
  const sourceBefore = await sourceScroll(), previewBefore = await previewScroll();
  await source.hover(); await page.mouse.wheel(0, 180);
  await page.waitForTimeout(300);
  assert.ok(await sourceScroll() > sourceBefore, `${format}: source wheel scrolls source`);
  assert.ok(await previewScroll() > previewBefore, `${format}: linked source wheel scrolls preview`);
  if (format === "markdown") {
    const marker = preview.getByRole("heading", { name: "Middle navigation marker" });
    await marker.evaluate(el => {
      const spacer = el.ownerDocument.createElement("div");
      spacer.style.height = "420px";
      spacer.dataset.linkedScrollTestOffset = "true";
      el.before(spacer);
    });
    const editorMarker = page.locator(".pm-paper .ProseMirror h2").filter({hasText: "Middle navigation marker"});
    await editorMarker.waitFor({state: "visible"});
    const targetTop = 16;
    const delta = await source.evaluate((el, top) => {
      const heading = el.querySelector(".pm-paper .ProseMirror h2");
      return heading.getBoundingClientRect().top - el.getBoundingClientRect().top - top;
    }, targetTop);
    await source.hover();
    await page.mouse.wheel(0, delta);
    await Promise.all([editorMarker, marker].map(locator => locator.evaluate(async (el, target) => {
      const started = performance.now();
      const pane = el.closest(".pm-app-scroll");
      const top = () => el.getBoundingClientRect().top - (pane?.getBoundingClientRect().top ?? 0);
      while (Math.abs(top() - target) > 65) {
        if (performance.now() - started > 4000) throw new Error("Linked heading did not settle near the pane top");
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
    }, targetTop)));
    const editorTop = await editorMarker.evaluate(el => el.getBoundingClientRect().top - el.closest(".pm-app-scroll").getBoundingClientRect().top);
    const previewTop = await marker.evaluate(el => el.getBoundingClientRect().top);
    assert.ok(Math.abs(editorTop - previewTop) < 80, `${format}: linked wheel aligns middle heading despite preview offset`);
    await preview.locator('[data-linked-scroll-test-offset="true"]').evaluate(el => el.remove());
  }
  const active = await page.evaluate(() => ({tag: document.activeElement?.tagName, cls: document.activeElement?.className}));
  const selection = await source.evaluate(el => JSON.stringify(el.querySelector(".pm-paper").visualEditor.view.state.selection.toJSON()));
  const p0 = await previewScroll(), s0 = await sourceScroll();
  await frame.hover(); await page.mouse.wheel(0, -100); await page.waitForTimeout(300);
  assert.ok(await previewScroll() < p0, `${format}: preview wheel scrolls preview`);
  assert.ok(await sourceScroll() < s0, `${format}: linked preview wheel scrolls source`);
  assert.deepEqual(await page.evaluate(() => ({tag: document.activeElement?.tagName, cls: document.activeElement?.className})), active, `${format}: wheel preserves focus`);
  assert.equal(await source.evaluate(el => JSON.stringify(el.querySelector(".pm-paper").visualEditor.view.state.selection.toJSON())), selection, `${format}: wheel preserves selection`);
  await toggle.click();
  const detached = await sourceScroll();
  await frame.hover(); await page.mouse.wheel(0, 420); await page.waitForTimeout(300);
  assert.equal(await sourceScroll(), detached, `${format}: unlinked preview wheel leaves source still`);
  await toggle.click();
  await source.evaluate(el => { el.scrollTop = 0; });
  await target.evaluate(el => { el.ownerDocument.defaultView.scrollTo(0, 0); });
}

/** Run real Reader navigation checks on a signed-in document with linkedSource(format). */
export async function checkLinked(page, format) {
  const visual = page.locator("#reader-source .editor-mode-picker button[data-mode='visual']");
  const preview = page.frameLocator('iframe[title="Document"]');
  const toggle = page.getByRole("button", { name: "Keep in step" });
  const showSource = page.getByRole("button", { name: "Show in source" });
  const frameScroll = () => preview.locator("body").evaluate(body => body.ownerDocument.defaultView.scrollY);
  const paragraph = (n) => labels[n - 1];

  await page.locator(".pm-paper .ProseMirror").waitFor({ state: "visible" });
  assert.equal(await visual.getAttribute("aria-pressed"), "true", `${format}: starts in Visual mode`);
  if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();

  const passage = n => preview.getByText(paragraph(n), { exact: true });
  await passage(24).waitFor({ timeout: 60000 });
  const position = n => passage(n).evaluate(el => window.scrollBy({top: el.getBoundingClientRect().top - 65, behavior: "instant"}));
  for (const [mode, selector, landing] of [
    ["visual", ".pm-paper .ProseMirror p", ".pm-landing-flash"],
    ["source", ".cm-line", ".cm-landing-flash"],
  ]) {
    const line = n => page.locator(selector).filter({hasText: paragraph(n)}).first();
    await position(2);
    await page.locator(selector).first().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.press("ArrowLeft");
    await passage(30).evaluate(async el => {
      const start = performance.now();
      while (el.getBoundingClientRect().top >= innerHeight) {
        if (performance.now() - start > 4000) throw new Error("Linked preview did not follow the caret");
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
    });
    // Finish the preceding scroll before simulating a new preview position.
    // The last paragraph can already be visible before the 120 ms caret timer fires.
    await page.waitForTimeout(150);
    await passage(30).evaluate(async () => {
      let previous = scrollY, stable = 0;
      for (let frame = 0; frame < 90 && stable < 3; frame++) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        stable = scrollY === previous ? stable + 1 : 0;
        previous = scrollY;
      }
    });
    await passage(6).scrollIntoViewIfNeeded();
    await position(6);
    await passage(6).evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const passageBounds = await passage(6).boundingBox();
    assert.ok(passageBounds, `${format} ${mode}: passage 6 has a visible click point`);
    const clickPoint = {
      x: passageBounds.x + passageBounds.width / 2,
      y: passageBounds.y + Math.min(passageBounds.height / 2, 12),
    };
    // Resolve the target before ArrowLeft. Playwright's locator click can
    // otherwise spend the entire 120 ms follow delay waiting for stability.
    await passage(6).evaluate(el => {
      delete el.dataset.linkedHit;
      el.addEventListener("click", () => { el.dataset.linkedHit = "yes"; }, { capture: true, once: true });
    });
    const beforeCaretClick = await frameScroll();
    // The caret still belongs to the last paragraph. Move it and immediately
    // click the preview before the debounced follow can scroll back to the end.
    await page.keyboard.press("ArrowLeft");
    await page.mouse.click(clickPoint.x, clickPoint.y);
    assert.equal(await passage(6).getAttribute("data-linked-hit"), "yes", `${format} ${mode}: physical click hit passage 6`);
    await line(6).waitFor({timeout: 4000});

    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "IFRAME");
    assert.ok(Math.abs(await frameScroll() - beforeCaretClick) < 2, `${format} ${mode}: scroll echo`);
    assert.ok(await line(6).evaluate(el => el.getBoundingClientRect().bottom > 0 && el.getBoundingClientRect().top < innerHeight));
    await toggle.focus();
    await toggle.press("Space");
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    await position(12);
    await line(6).click();
    await page.keyboard.press("Control+Home");
    await page.waitForTimeout(300);
    assert.ok(Math.abs(await passage(12).evaluate(el => el.getBoundingClientRect().top) - 65) < 3);
    await showSource.click();
    await page.locator(landing).waitFor({timeout: 4000});
    assert.equal(await page.locator(landing).textContent(), paragraph(12));
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    const nextMode = mode === "visual" ? "source" : "visual";
    await page.locator(`#reader-source .editor-mode-picker button[data-mode='${nextMode}']`).click();
    await toggle.click();
  }
  await checkLinkedWheel(page, format);
}
