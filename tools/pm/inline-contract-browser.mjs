import assert from "node:assert/strict";

const cases = [
  {
    format: "latex",
    source: String.raw`Before \mystery{value} after.` + "\n",
    original: String.raw`\mystery{value}`,
    edited: String.raw`\mystery{revised}`,
  },
  {
    format: "typst",
    source: "Before #mystery(value) after.\n",
    original: "#mystery(value)",
    edited: "#mystery(revised)",
  },
  {
    format: "markdown",
    source: "Before `code()` after.\n",
    original: "`code()`",
    edited: "`revised()`",
  },
  {
    format: "quarto",
    source: 'Before {{< badge tone="soft" >}} after.\n',
    original: '{{< badge tone="soft" >}}',
    edited: '{{< badge tone="bright" >}}',
  },
];

async function editOverlayObject(page, { format, source, original, edited }) {
  await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
  const pm = page.locator(".pm-paper .ProseMirror");
  await pm.waitFor({ state: "visible" });
  const atom = pm.locator(".pm-raw-inline").filter({ hasText: format === "markdown" ? "code()" : original });
  await atom.waitFor({ state: "visible" });
  assert.equal(await atom.count(), 1, `${format}: source object has one visible owner`);

  await atom.press("Enter");
  let dialog = page.locator("dialog.pm-object-editor[open]");
  await dialog.waitFor();
  const input = dialog.locator("textarea");
  assert.equal(await input.inputValue(), original, `${format}: overlay starts with exact native spelling`);
  await input.fill(edited);
  await dialog.getByRole("button", { name: /Discard/i }).click();
  assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: cancel leaves native source untouched`);

  await atom.click();
  dialog = page.locator("dialog.pm-object-editor[open]");
  await dialog.waitFor();
  await dialog.locator("textarea").fill(edited);
  await dialog.getByRole("button", { name: "Apply changes" }).click();
  const changed = source.replace(original, edited);
  await page.waitForFunction(expected => window.currentText() === expected, changed);
  assert.equal(await page.evaluate(() => window.currentText()), changed, `${format}: applying changes only the selected object`);
  await page.keyboard.press("Control+z");
  await page.waitForFunction(expected => window.currentText() === expected, source);
  assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: undo restores exact source bytes`);
}

/** Exercises inline source overlays and native marked text in all four formats. */
export async function checkInlineContract(page) {
  for (const spec of cases) await editOverlayObject(page, spec);

  const source = 'Before `code()` and [guide](https://example.org "Guide") after.\n';
  await page.evaluate(text => window.mountCustomPaper("markdown", text), source);
  const code = page.locator(".pm-paper .ProseMirror .pm-raw-inline").filter({ hasText: "code()" });
  await code.waitFor({ state: "visible" });
  await code.click();
  let dialog = page.locator("dialog.pm-object-editor[open]");
  await dialog.waitFor();
  assert.equal(await dialog.locator("textarea").inputValue(), "`code()`", "Markdown code opens with its original delimiters");
  await dialog.locator("textarea").fill("`local()`");
  await dialog.getByRole("button", { name: /Discard/i }).click();
  assert.equal(await page.evaluate(() => window.currentText()), source, "canceling a Markdown code draft keeps source intact");

  const link = page.locator(".pm-paper .ProseMirror .pm-link").filter({ hasText: "guide" });
  await link.waitFor({ state: "visible" });
  await link.dblclick();
  await page.keyboard.type("manual");
  const edited = source.replace("[guide]", "[manual]");
  await page.waitForFunction(expected => window.currentText() === expected, edited);
  assert.equal(await page.evaluate(() => window.currentText()), edited, "editing link label retains its destination and title");
  await page.keyboard.press("Control+z");
  await page.waitForFunction(expected => window.currentText() === expected, source);
  assert.equal(await page.evaluate(() => window.currentText()), source, "undo restores link source exactly");
}
