import assert from "node:assert/strict";

const latex = (body, includeEnd = true) => String.raw`\documentclass{article}
\begin{document}
${body}${includeEnd ? String.raw`
\end{document}` : ""}`;

async function mount(page, source) {
  await page.evaluate(source => window.mountCustomPaper("latex", source), source);
  await page.locator(".ProseMirror").waitFor();
}

async function place(page, text, offset) {
  assert.equal(await page.evaluate(({text, offset}) => window.caretAt(text, offset), {text, offset}), true);
}

async function source(page) {
  return page.evaluate(() => window.currentText());
}

export async function checkParagraphs(page) {
  // Enter twice at a paragraph edge leaves one pending paragraph; Backspace
  // removes it without touching the native bytes.
  const original = latex("Alpha");
  await mount(page, original);
  await place(page, "Alpha", 5);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Backspace");
  assert.equal(await source(page), original);

  // The first typed character commits a real new paragraph before the document
  // terminator, while a chapter include at EOF keeps its trailing blank run.
  await place(page, "Alpha", 5);
  await page.keyboard.press("Enter");
  await page.keyboard.type("New");
  assert.equal(await source(page), latex("Alpha\n\nNew"));

  const chapter = latex("Chapter prose.\n\n", false);
  await mount(page, chapter);
  await place(page, "Chapter prose.", "Chapter prose.".length);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Next");
  assert.equal(await source(page), latex("Chapter prose.\n\nNext\n\n", false));

  // A middle split retains text on both sides, consuming whitespace at the seam.
  const mid = latex("Alpha beta.");
  await mount(page, mid);
  await place(page, "Alpha beta.", 6);
  await page.keyboard.press("Enter");
  assert.equal(await source(page), latex("Alpha\n\nbeta."));

  // Backspace and Delete both join neighbouring paragraphs with a word space,
  // then accept typing at the resulting seam.
  const separated = latex("Alpha\n\nBeta");
  await mount(page, separated);
  await place(page, "Beta", 0);
  await page.keyboard.press("Backspace");
  await page.keyboard.type("X");
  assert.equal(await source(page), latex("Alpha XBeta"));

  await mount(page, separated);
  await place(page, "Alpha", 5);
  await page.keyboard.press("Delete");
  await page.keyboard.type("X");
  assert.equal(await source(page), latex("AlphaX Beta"));
}
