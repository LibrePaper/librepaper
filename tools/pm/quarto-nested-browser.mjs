import assert from "node:assert/strict";

const escaped = "{{{< include other.qmd >}}}";
const source = `Before stays.\n\nWrite ${escaped} here.\n\nAfter stays.\n`;
const waitForSource = (page, expected) => page.waitForFunction(value => window.currentText() === value, expected);
const currentSource = page => page.evaluate(() => window.currentText());

export async function checkQuartoNested(page) {
  await page.evaluate(value => window.mountCustomPaper("quarto", value), source);
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor({ state: "visible" });
  const prose = editor.locator("p").filter({ hasText: /^Write / });
  await prose.click();
  await page.keyboard.press("Home");
  for (let i = 0; i < "Write ".length; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.type("x");
  const before = source.replace(escaped, `x${escaped}`);
  await waitForSource(page, before);
  await page.keyboard.press("ArrowRight");
  if (await page.evaluate(() => window.selectionRange()[0] !== window.selectionRange()[1])) await page.keyboard.press("ArrowRight");
  await page.keyboard.type("y");
  const around = source.replace(escaped, `x${escaped}y`);
  await waitForSource(page, around);

  await page.waitForTimeout(1100);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Backspace");
  await waitForSource(page, source.replace(escaped, "xy"));
  await page.keyboard.press("Control+z");
  await waitForSource(page, around);

  const after = editor.locator("p").filter({ hasText: /^After stays\.$/ });
  await after.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Updated.");
  const edited = around.replace("After stays.", "After stays. Updated.");
  await waitForSource(page, edited);
  await page.evaluate(value => window.mountCustomPaper("quarto", value), edited);
  await waitForSource(page, edited);
  assert.equal(await currentSource(page), edited, "reopening preserves escaped shortcode and surrounding edits");

  for (const className of ["column-page-right", "r-fit-text"]) {
    const nested = `Before stays.\n\n::: {.${className}}\nFirst body paragraph.\n\nSecond body paragraph.\n:::\n\nAfter stays.\n`;
    await page.evaluate(value => window.mountCustomPaper("quarto", value), nested);
    const second = editor.locator("p").filter({ hasText: /^Second body paragraph\.$/ });
    await second.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Updated.");
    const updated = nested.replace("Second body paragraph.", "Second body paragraph. Updated.");
    await waitForSource(page, updated);
    await page.keyboard.press("Control+z");
    await waitForSource(page, nested);
    await page.evaluate(value => window.mountCustomPaper("quarto", value), updated);
    await waitForSource(page, updated);
    assert.equal(await editor.locator("p").filter({ hasText: /^Second body paragraph\. Updated\.$/ }).textContent(), "Second body paragraph. Updated.");
    assert.equal(await currentSource(page), updated, `reopening preserves .${className} and its second paragraph edit`);
  }
  await checkEmptyConditional(page);
}


async function checkEmptyConditional(page) {
  const include = "{{< include _interactive.qmd >}}";
  const open = '::: {.content-visible when-format="html"}\n';
  const pageSource = body => `Before stays.\n\n${open}${body}:::\n\nAfter stays.\n`;
  const initial = pageSource(`\n${include}\n\n`);
  const emptied = pageSource("\n\n\n");
  await page.evaluate(value => window.mountCustomPaper("quarto", value), initial);
  const editor = page.locator(".pm-paper .ProseMirror");
  const inside = editor.locator('[data-env="quarto-content-visible"] p').first();
  await inside.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.press("Backspace");
  await waitForSource(page, emptied);
  await page.waitForTimeout(1100);
  await page.keyboard.type("New");
  const typed = pageSource("\nNew\n\n");
  await waitForSource(page, typed);
  await page.keyboard.press("Control+z");
  await waitForSource(page, emptied);
  await page.evaluate(value => window.mountCustomPaper("quarto", value), emptied);
  await waitForSource(page, emptied);
  await inside.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Backspace");
  await waitForSource(page, "Before stays.\n\nAfter stays.\n");
  await page.keyboard.press("Control+z");
  await waitForSource(page, emptied);
  const after = editor.locator("p").filter({ hasText: /^After stays\.$/ });
  await after.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Updated.");
  const edited = emptied.replace("After stays.", "After stays. Updated.");
  await waitForSource(page, edited);
  await page.evaluate(value => window.mountCustomPaper("quarto", value), edited);
  await waitForSource(page, edited);
  assert.equal(await currentSource(page), edited, "empty conditional div survives undo, nearby editing and reopening");
}
