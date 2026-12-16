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
}
