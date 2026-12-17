import assert from "node:assert/strict";

const source = `Alpha

Another paragraph.
`;

const waitForSource = (page, expected) => page.waitForFunction(value => window.currentText() === value, expected);

export async function checkTypstUrl(page) {
  await page.evaluate(value => window.mountCustomPaper("typst", value), source);
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor({ state: "visible" });
  const paragraph = editor.locator("p").first();
  await paragraph.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" a // b");
  const typed = source.replace("Alpha", "Alpha a /\\/ b");
  await waitForSource(page, typed);

  // Separate deletion from the preceding typing history group.
  await page.waitForTimeout(1100);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Backspace");
  const deleted = source.replace("Alpha", "Alpha a  b");
  await waitForSource(page, deleted);
  await page.keyboard.press("Control+z");
  await waitForSource(page, typed);
  assert.equal(await page.evaluate(() => window.currentText()), typed, "undo restores the exact comment slashes");

  await page.keyboard.press("End");
  await page.keyboard.type(" https://a.org/a_b now", { delay: 25 });
  const urlTyped = typed.replace(" b", " b https://a.org/a_b now");
  await waitForSource(page, urlTyped);

  const another = editor.locator("p").last();
  await another.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Updated.");
  const edited = urlTyped.replace("Another paragraph.", "Another paragraph. Updated.");
  await waitForSource(page, edited);

  await page.evaluate(value => window.mountCustomPaper("typst", value), edited);
  await waitForSource(page, edited);
  assert.equal(await page.evaluate(() => window.currentText()), edited, "reopening preserves the exact URL and surrounding edits");
}
