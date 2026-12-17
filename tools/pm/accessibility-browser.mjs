import assert from "node:assert/strict";

const forms = {
  latex: { body: "\\documentclass{article}\n\\begin{document}\nOpening paragraph.\n% A11Y_HIDDEN_TOKEN\n\\section{A11y heading}\nSample prose.\n\\begin{figure}\n\\includegraphics{plot.pdf}\n\\caption{A11y figure caption.}\n\\end{figure}\n\\end{document}" },
  typst: { body: "Opening paragraph.\n\n// A11Y_HIDDEN_TOKEN\n\n= A11y heading\n\nSample prose.\n\n#figure(image(\"plot.svg\"), caption: [A11y figure caption.])" },
  markdown: { body: "Opening paragraph.\n\n<!-- A11Y_HIDDEN_TOKEN -->\n\n## A11y heading\n\nSample prose.\n\n![A11y figure caption.](plot.svg)" },
  quarto: { body: "---\ntitle: Accessibility\nformat: html\n---\n\nOpening paragraph.\n\n<!-- A11Y_HIDDEN_TOKEN -->\n\n## A11y heading\n\nSample prose.\n\n![A11y figure caption.](plot.svg)" },
};

export async function runCases(page) {
  for (const [format, { body }] of Object.entries(forms)) {
    await page.evaluate(([name, source]) => window.mountCustomPaper(name, source), [format, body]);
    const paper = page.locator(".pm-content");
    await paper.waitFor();
    const snapshot = await paper.ariaSnapshot();
    const heading = snapshot.indexOf("heading \"A11y heading\"");
    const prose = snapshot.indexOf("Sample prose.");
    const caption = snapshot.indexOf("A11y figure caption.");
    assert(heading >= 0 && prose > heading && caption > prose, `${format}: accessible tree reads heading, prose, then figure caption in document order: ${snapshot}`);
    assert(!snapshot.includes("A11Y_HIDDEN_TOKEN"), `${format}: hidden source comment is omitted from accessibility tree`);

    const controls = page.locator(".pm-figure .pm-frame-action");
    assert(await controls.count() > 0, `${format}: accessible pencil/edit controls exist`);
    assert(await page.evaluate(() => window.caretAt("Sample prose", 2)));
    let found = false;
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      if (await page.evaluate(() => document.activeElement?.matches(".pm-figure .pm-frame-action"))) { found = true; break; }
    }
    assert(found, `${format}: Tab reaches an edit control`);
    const control = page.locator(":focus");
    assert((await control.getAttribute("aria-label"))?.trim(), `${format}: edit control has an accessible name`);
    assert(await control.evaluate(el => el.matches(":focus-visible") && getComputedStyle(el).outlineStyle !== "none" && parseFloat(getComputedStyle(el).outlineWidth) > 0), `${format}: keyboard focus indicator is visible`);
    await page.keyboard.press("Enter");
    const dialog = page.locator("dialog[open]");
    await dialog.waitFor();
    assert((await dialog.getAttribute("aria-label"))?.trim(), `${format}: source dialog has an accessible name`);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.currentText()), body, `${format}: keyboard inspection preserves source`);
  }

  const zoomed = await page.context().browser().newPage();
  try {
    await zoomed.goto(page.url());
    await checkZoom(zoomed);
  } finally {
    await zoomed.close();
  }
}

async function checkZoom(page) {
  await page.evaluate(() => {
    document.documentElement.dataset.mode = "dark";
    document.documentElement.dataset.palette = "librepaper";
    document.documentElement.style.zoom = "200%";
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.evaluate(([name, source]) => window.mountCustomPaper(name, source), ["markdown", forms.markdown.body]);
  const control = page.locator(".pm-figure .pm-frame-action").first();
  await control.waitFor();
  const paper = page.locator(".pm-content");
  const bounds = await paper.boundingBox();
  assert(bounds && bounds.width > 0 && bounds.x < 375, "narrow, zoomed paper remains in the viewport");
  assert.equal(await page.locator("html").getAttribute("data-mode"), "dark", "uses the app's dark mode attribute");
  await page.evaluate(() => window.caretAt("Sample prose", 2));
  for (let step = 0; step < 12 && !await control.evaluate(el => el === document.activeElement); step++) {
    await page.keyboard.press("Tab");
  }
  assert(await control.evaluate(el => el === document.activeElement), "Tab reaches the zoomed pencil");
  assert(await control.evaluate(el => el.getBoundingClientRect().width >= 24 && el.getBoundingClientRect().height >= 24), "edit control retains a usable target at zoom");
  assert(await control.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const text = el.closest(".pm-figure")?.querySelector(".pm-caption")?.getBoundingClientRect();
    if (!text) return false;
    return rect.right <= text.left || rect.left >= text.right || rect.bottom <= text.top || rect.top >= text.bottom;
  }), "zoomed pencil does not cover the figure caption");
  await page.keyboard.press("Enter");
  const zoomDialog = page.locator("dialog[open]");
  await zoomDialog.waitFor();
  const field = zoomDialog.locator("textarea, input, [contenteditable=true]").first();
  assert(await field.isVisible(), "source dialog field remains visible at narrow zoom");
  assert(await field.evaluate(el => el.getBoundingClientRect().width > 100 && el.getBoundingClientRect().height > 30), "source dialog field remains usable at narrow zoom");
  await page.keyboard.press("Escape");
  await zoomDialog.waitFor({ state: "detached" });
}
