import assert from "node:assert/strict";

const source = `---
book:
  chapters:
    - index.qmd
    - part: "Notes"
      chapters:
        - design.qmd
---

Before stays.

After stays.
`;
const waitForSource = (page, expected) => page.waitForFunction(value => window.currentText() === value, expected);

export async function checkMetaNames(page) {
  await page.evaluate(value => window.mountCustomPaper("quarto", value), source);
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor({ state: "visible" });
  const part = editor.locator(".pm-document-part");
  await part.click();
  await page.keyboard.press("End");
  await page.keyboard.type(".m", { delay: 25 });
  const partial = source.replace('"Notes"', '"Notes.m"');
  await waitForSource(page, partial);
  await page.keyboard.type("d");
  // The completing key must leave both the native source and visible field unchanged.
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(() => window.currentText()), partial);
  assert.equal(await part.textContent(), "Notes.m");

  const after = editor.locator("p").filter({ hasText: /^After stays\.$/ });
  await after.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Updated.");
  const elsewhere = partial.replace("After stays.", "After stays. Updated.");
  await waitForSource(page, elsewhere);

  await part.click();
  await page.keyboard.press("End");
  await page.keyboard.type("x");
  const continued = elsewhere.replace('"Notes.m"', '"Notes.mx"');
  await waitForSource(page, continued);
  await page.waitForTimeout(1100);
  await page.keyboard.type('"');
  const quoted = continued.replace('"Notes.mx"', '"Notes.mx\\""');
  await waitForSource(page, quoted);
  await page.waitForTimeout(1100);
  await page.keyboard.type("\\");
  const escaped = quoted.replace('"Notes.mx\\""', '"Notes.mx\\"\\\\"');
  await waitForSource(page, escaped);
  assert.equal(await part.textContent(), 'Notes.mx"\\');

  await page.keyboard.press("Control+z");
  await waitForSource(page, quoted);
  assert.equal(await part.textContent(), 'Notes.mx"');
  await page.evaluate(value => window.mountCustomPaper("quarto", value), quoted);
  await waitForSource(page, quoted);
  assert.equal(await editor.locator(".pm-document-part").textContent(), 'Notes.mx"');
  assert.equal(await page.evaluate(() => window.currentText()), quoted, "reopening preserves escaped metadata and the body edit");
}
