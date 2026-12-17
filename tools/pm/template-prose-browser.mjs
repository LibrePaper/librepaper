import assert from "node:assert/strict";

/** Real Chromium typing through literal template metadata and multiline cell alt text. */
export async function checkTemplateProse(page) {
  const editor = page.locator(".pm-paper .ProseMirror");
  const sourceIs = async expected => {
    await page.waitForFunction(value => window.currentText() === value, expected, { timeout: 3500 });
    assert.equal(await page.evaluate(() => window.currentText()), expected);
  };
  const mount = async (format, source) => {
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    await editor.waitFor({ state: "visible" });
    await sourceIs(source);
  };
  const insert = async (needle, text) => {
    assert.ok(await page.evaluate(value => window.caretAt(value, value.length), needle));
    await page.keyboard.type(text);
  };
  const undo = async expected => {
    await page.keyboard.press("Control+z");
    await sourceIs(expected);
  };
  // The host normalizes CRLF at import. Unit cases also exercise native CRLF.
  const typst = '#show: paper.with(\n  title: [Rain and fields],\n  abstract: [First paragraph.\n\nSecond paragraph.],\n)\n\nFollowing body.\n';
  await mount("typst", typst);
  const title = editor.locator(".pm-document-title");
  await title.click();
  await page.waitForTimeout(250); // ProseMirror ignores native moves to document start within 200 ms of focus.
  await page.keyboard.press("Home");
  await page.waitForFunction(() => document.querySelector(".pm-paper").pmEditor.state.selection.from === 1);
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.type("fall");
  const titled = typst.replace("Rain and fields", "Rainfall and fields");
  await sourceIs(titled);
  const abstract = editor.locator(".pm-document-abstract");
  await insert("Second", " revised");
  const revised = titled.replace("Second paragraph.", "Second revised paragraph.");
  await sourceIs(revised);
  await page.waitForTimeout(1100); // Separate host undo groups.
  await insert("Following", " revised");
  await sourceIs(revised.replace("Following body.", "Following revised body."));
  await undo(revised);
  assert.equal(await title.textContent(), "Rainfall and fields");
  assert.ok((await abstract.textContent()).endsWith("Second revised paragraph."));

  const quarto = 'Before stays.\n\n```{r}\n#| fig-alt: |\n#|   Blue dots indicate observations.  \n#|   A line indicates their trend.\nplot(x)\n```\n\nFollowing body.\n';
  await mount("quarto", quarto);
  const alt = page.locator('.pm-quarto-cell-caption p[data-layout-label="fig-alt"]');
  assert.equal(await alt.count(), 2, "both literal alt lines retain their field meaning");
  const second = alt.filter({ hasText: /^A line indicates their trend\.$/ });
  await insert("A line", " clearly");
  const described = quarto.replace("A line indicates", "A line clearly indicates");
  await sourceIs(described);
  assert.equal(await second.count(), 0);
  assert.equal(await alt.filter({ hasText: /^A line clearly indicates their trend\.$/ }).count(), 1);
  await page.waitForTimeout(1100); // Separate host undo groups.
  await insert("Following", " revised");
  await sourceIs(described.replace("Following body.", "Following revised body."));
  await undo(described);
  assert.equal(await alt.count(), 2);
  assert.equal(await alt.filter({ hasText: /^A line clearly indicates their trend\.$/ }).count(), 1);
}
