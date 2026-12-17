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
  await checkHiddenTypstLanguage(page);
}

/** Typst's asynchronous language upgrade must respect the hidden-source suspension. */
export async function checkHiddenTypstLanguage(page) {
  const source = '= Typst heading\n\nThe plain paragraph.\n\n#let answer = 42\n';
  const pm = page.locator('.pm-paper .ProseMirror');
  const syntax = async present => page.waitForFunction(present => {
    const headings = [...document.querySelectorAll('.cm-line span')].filter(span => span.textContent.includes('Typst heading'));
    return headings.some(span => Number(getComputedStyle(span).fontWeight) >= 600) === present;
  }, present);
  const sourceIs = async expected => {
    assert.equal(await page.evaluate(() => window.currentText()), expected, "Typst mode switching preserves the expected source and undo boundary");
  };
  await page.evaluate(source => window.mountCustomPaper('typst', source), source);
  await pm.waitFor({ state: 'visible' });
  await page.locator('.cm-content').waitFor({ state: 'attached' });
  await syntax(false);
  await pm.locator('p').filter({ hasText: /^The plain paragraph\.$/ }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Visual.');
  const edited = source.replace('The plain paragraph.', 'The plain paragraph. Visual.');
  await sourceIs(edited);
  await syntax(false);

  await page.evaluate(() => window.switchSource(false));
  const cm = page.locator('.cm-content');
  await cm.waitFor({ state: 'visible' });
  await syntax(true);
  await cm.click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('End');
  await page.keyboard.type(' revised');
  const revised = edited.replace('= Typst heading', '= Typst heading revised');
  await sourceIs(revised);
  await page.keyboard.press('Control+z');
  await sourceIs(edited);
  await page.keyboard.press('Control+y');
  await sourceIs(revised);
  await syntax(true);

  await page.evaluate(() => window.switchSource(true));
  await pm.waitFor({ state: 'visible' });
  await syntax(false);
  await page.evaluate(() => window.switchSource(false));
  await cm.waitFor({ state: 'visible' });
  await syntax(true);
  await sourceIs(revised);

  // In either direction, undo stops at the mode switch.
  await page.evaluate(source => window.mountCustomPaper('typst', source), source);
  await pm.waitFor({ state: 'visible' });
  await page.evaluate(() => window.switchSource(false));
  await cm.waitFor({ state: 'visible' });
  await syntax(true);
  await cm.click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('End');
  await page.keyboard.type(' source');
  const sourceTyped = source.replace('= Typst heading', '= Typst heading source');
  await sourceIs(sourceTyped);
  await page.evaluate(() => window.switchSource(true));
  await pm.waitFor({ state: 'visible' });
  await syntax(false);
  await pm.locator('p').filter({ hasText: /^The plain paragraph\.$/ }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' visual');
  const both = sourceTyped.replace('The plain paragraph.', 'The plain paragraph. visual');
  await sourceIs(both);
  await page.keyboard.press('Control+z');
  await sourceIs(sourceTyped);
  await page.keyboard.press('Control+Shift+z');
  await sourceIs(both);

  const firstFile = await page.evaluate(() => window.activeFile());
  const secondSource = '= Typst heading\n\nCached second paragraph.\n';
  const secondFile = await page.evaluate(source => window.addTestFile('cached-second.typ', source), secondSource);
  await page.evaluate(secondFile => window.showTestFile(secondFile, 'typst'), secondFile);
  await page.waitForFunction(() => document.querySelector('.pm-paper .ProseMirror')?.textContent.includes('Cached second paragraph.'));
  await syntax(false);
  await sourceIs(secondSource);
  await page.evaluate(() => window.switchSource(false));
  await cm.waitFor({ state: 'visible' });
  await syntax(true);
  await page.evaluate(firstFile => window.showTestFile(firstFile, 'typst'), firstFile);
  await cm.waitFor({ state: 'visible' });
  await syntax(true);
  await sourceIs(both);
}
