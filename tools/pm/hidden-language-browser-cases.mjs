import assert from "node:assert/strict";

const fixtures = {
  markdown: "# Heading\n\nThe plain paragraph.",
  quarto: "---\ntitle: Language suspension\n---\n\n# Heading\n\nThe plain paragraph.",
};

async function waitForMarkdownHighlight(page, text, present) {
  await page.waitForFunction(({ text, present }) => {
    const spans = [...document.querySelectorAll(".cm-line span")];
    const found = spans.some(span => span.textContent.trim() === text && Number(getComputedStyle(span).fontWeight) >= 600);
    return found === present;
  }, { text, present });
}

/** Checks that source language parsing pauses only while the PM editor is active. */
export async function checkHiddenLanguageMode(page) {
  for (const format of ["markdown", "quarto"]) {
    const source = fixtures[format];
    await page.evaluate(async ({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    const pm = page.locator(".pm-paper .ProseMirror");
    await pm.waitFor({ state: "visible" });
    await page.locator(".cm-content").waitFor({state:"attached"});
    await waitForMarkdownHighlight(page, "Heading", false);

    // Source mode restores Markdown syntax highlighting and keeps native edits
    // and their CodeMirror undo history available.
    await page.evaluate(() => window.switchSource(false));
    await page.locator(".cm-content").waitFor({ state: "visible" });
    await waitForMarkdownHighlight(page, "Heading", true);
    await page.locator(".cm-content").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" Source.");
    const edited = source + " Source.";
    assert.equal(await page.evaluate(() => window.currentText()), edited, `${format} source edit reaches native text`);
    await page.keyboard.press("Control+z");
    assert.equal(await page.evaluate(() => window.currentText()), source, `${format} CodeMirror undo remains connected`);
    await page.keyboard.press("Control+y");
    assert.equal(await page.evaluate(() => window.currentText()), edited, `${format} CodeMirror redo remains connected`);

    await page.evaluate(() => window.switchSource(true));
    await pm.waitFor({ state: "visible" });
    await page.waitForFunction(() => document.querySelector(".pm-paper .ProseMirror")?.textContent.includes("Source."));
    await waitForMarkdownHighlight(page, "Heading", false);

    const firstFile = await page.evaluate(() => window.activeFile());
    const secondSource = "# Second heading\n\nAnother plain paragraph.";
    const secondFile = await page.evaluate(({ format, source }) => window.addTestFile(`second.${format === "quarto" ? "qmd" : "md"}`, source), { format, source: secondSource });
    await page.evaluate(({ secondFile, format }) => window.showTestFile(secondFile, format), { secondFile, format });
    await page.waitForFunction(() => document.querySelector(".pm-paper .ProseMirror")?.textContent.includes("Second heading"));
    await waitForMarkdownHighlight(page, "Second heading", false);

    await page.evaluate(() => window.switchSource(false));
    await page.locator(".cm-content").waitFor({ state: "visible" });
    await waitForMarkdownHighlight(page, "Second heading", true);
    await page.evaluate(() => window.switchSource(true));
    await page.waitForFunction(() => document.querySelector(".pm-paper .ProseMirror")?.textContent.includes("Second heading"));
    await waitForMarkdownHighlight(page, "Second heading", false);

    await page.evaluate(({ firstFile, format }) => window.showTestFile(firstFile, format), { firstFile, format });
    await page.waitForFunction(() => document.querySelector(".pm-paper .ProseMirror")?.textContent.includes("Source."));
    assert.equal(await page.evaluate(() => window.currentText()), edited, `${format} keeps the other file's source and edit when switching back`);
  }
}
