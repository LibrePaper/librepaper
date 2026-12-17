import assert from "node:assert/strict";

const papers = {
  markdown: body => body,
  quarto: body => `---\ntitle: Paper\n---\n\n${body}`,
  latex: body => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}`,
  typst: body => body,
};
const listSource = (format, items) => format === "latex"
  ? `\\begin{itemize}\n${items.map(text => `\\item ${text}`).join("\n")}\n\\end{itemize}`
  : items.map(text => `- ${text}`).join("\n");
const waitForSource = (page, expected) => page.waitForFunction(value => window.currentText() === value, expected);

async function checkBlankList(page, format) {
  const source = papers[format]("First\n\nSecond\n\nThird");
  await page.evaluate(([name, value]) => window.mountCustomPaper(name, value), [format, source]);
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor({ state: "visible" });
  const second = editor.locator("p").filter({ hasText: "Second" }).first();
  await second.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.press("Backspace");
  const blankSource = papers[format]("First\n\n\n\nThird");
  await waitForSource(page, blankSource);

  const blankParagraph = editor.locator("p").filter({ hasNotText: /\S/ }).first();
  await blankParagraph.click();
  await page.getByRole("button", { name: "Bulleted list" }).click();
  await page.keyboard.type("One");
  const oneItem = papers[format](`First\n\n${listSource(format, ["One"])}\n\nThird`);
  await waitForSource(page, oneItem);

  await page.keyboard.press("Enter");
  await page.keyboard.type("Two");
  const twoItems = papers[format](`First\n\n${listSource(format, ["One", "Two"])}\n\nThird`);
  await waitForSource(page, twoItems);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.locator(".pm-paper .ProseMirror p").filter({ hasText: "Third" }).waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), twoItems,
    `${format}: Enter twice exits the list without changing its native source`);

  await page.waitForTimeout(1100); // Keep the final edit in its own undo group.
  const third = editor.locator("p").filter({ hasText: "Third" }).first();
  await third.click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  const editedElsewhere = papers[format](`First\n\n${listSource(format, ["One", "Two"])}\n\nThird!`);
  await waitForSource(page, editedElsewhere);
  assert.equal(await page.evaluate(() => window.currentText()), editedElsewhere,
    `${format}: another paragraph remains editable after leaving the list`);

  await page.keyboard.press("Control+z");
  await waitForSource(page, twoItems);
  assert.equal(await page.evaluate(() => window.currentText()), twoItems,
    `${format}: undo restores the exact saved native source`);
}

async function checkExplicitHeadingId(page, format) {
  const body = "## Title {#sec-a}\n\nBody.";
  const source = papers[format](body);
  await page.evaluate(([name, value]) => window.mountCustomPaper(name, value), [format, source]);
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor({ state: "visible" });
  const heading = editor.locator("h2").filter({ hasText: "Title" }).first();
  await heading.waitFor({ state: "visible" });
  await heading.dblclick({ position: { x: 12, y: 14 } });
  assert.equal(await page.evaluate(() => window.getSelection()?.toString()), "Title");
  await page.keyboard.press("Backspace");
  await page.waitForFunction(() => window.currentText().includes("{#sec-a}") && !window.currentText().includes("Titl"));
  await page.keyboard.type("Restored");
  const expected = papers[format]("## Restored {#sec-a}\n\nBody.");
  await waitForSource(page, expected);
  assert.equal(await page.evaluate(() => window.currentText()), expected,
    `${format}: deleting and retyping a heading preserves its explicit identifier`);
}

export async function checkBlankToolbar(page) {
  for (const format of ["markdown", "quarto", "latex", "typst"]) await checkBlankList(page, format);
  for (const format of ["markdown", "quarto"]) await checkExplicitHeadingId(page, format);
}
