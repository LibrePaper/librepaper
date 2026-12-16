import assert from "node:assert/strict";

const cases = {
  latex: {
    source: String.raw`\documentclass{article}
\begin{document}
Alpha beta.
\end{document}`,
    super: String.raw`\documentclass{article}
\begin{document}
\textsuperscript{Alpha} beta.
\end{document}`,
  },
  typst: { source: "Alpha beta.", super: "#super[Alpha] beta." },
  markdown: { source: "Alpha beta.", super: "^Alpha^ beta." },
  quarto: { source: "Alpha beta.", super: "^Alpha^ beta." },
};

export async function runCases(page) {
  for (const [format, spec] of Object.entries(cases)) {
    await page.evaluate(([f, source]) => window.mountCustomPaper(f, source), [format, spec.source]);
    const editor = page.locator(".pm-paper .ProseMirror");
    await editor.waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => window.currentText()), spec.source);

    await page.evaluate(() => window.caretAt("Alpha", 0));
    for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowRight");
    await page.getByRole("button", { name: "Superscript" }).click();
    assert.equal(await page.evaluate(() => window.currentText()), spec.super, `${format}: superscript serializes natively`);

    await page.evaluate(() => window.caretAt("beta", 0));
    await page.keyboard.press("Shift+ArrowRight");
    await page.getByRole("button", { name: "Subscript" }).click();
    const expected = format === "latex"
      ? spec.super.replace(" beta", " \\textsubscript{b}eta")
      : format === "typst"
        ? spec.super.replace(" beta", " #sub[b]eta")
        : spec.super.replace(" beta", " ~b~eta");
    assert.equal(await page.evaluate(() => window.currentText()), expected, `${format}: subscript serializes natively`);

    await page.evaluate(([f, source]) => window.mountCustomPaper(f, source), [format, spec.source]);
    await editor.waitFor({state:"visible"});
    await page.evaluate(() => window.caretAt("Alpha", 2));
    const heading = page.getByRole("combobox", { name: "Block style" });
    await heading.selectOption("h4");
    await page.locator(".ProseMirror h4").waitFor({ state: "visible" });
    const afterHeading = await page.evaluate(() => window.currentText());
    if (format === "latex") assert.match(afterHeading, /\\paragraph\{Alpha beta\.\}/);
    else if (format === "typst") assert.match(afterHeading, /==== Alpha beta\./);
    else assert.match(afterHeading, /#### Alpha beta\./);
    await heading.selectOption("paragraph");
    assert.equal(await page.locator(".ProseMirror p").filter({ hasText: "Alpha" }).count(), 1, `${format}: returns to paragraph`);
  }
}
