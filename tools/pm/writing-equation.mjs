import assert from "node:assert/strict";

/** Perform the equation and caption portion of the common writing session. */
export async function checkEquation(page, format, source) {
  assert.ok(format === "latex" || format === "typst", `Unsupported equation format: ${format}`);
  const editor = page.locator(".pm-paper .compiler-visual[aria-readonly=false]");
  await editor.waitFor({ state: "visible" });
  assert.equal(await page.locator("#reader-source .editor-mode-picker button[data-mode='visual']").getAttribute("aria-pressed"), "true");
  const readSource = () => page.evaluate(() => document.querySelector(".pm-paper").visualEditor.getSource());
  assert.equal(await readSource(), source);
  // A Typst label belongs to the document outside the equation overlay.
  const raw = format === "latex" ? String.raw`\begin{equation}
y = x + 1
\end{equation}` : String.raw`$
  y &= x + 1 \
    &= 2
$`;
  assert.ok(source.includes(raw));
  const equation = editor.locator('[data-rich="block"][data-equation][data-jump]');
  await equation.scrollIntoViewIfNeeded();
  await equation.click();
  const dialog = page.locator(".pmv2-source-overlay"), expression = dialog.locator("textarea");
  await dialog.waitFor({ state: "visible" });
  assert.equal(await expression.inputValue(), raw.replaceAll("\r\n", "\n"));
  await dialog.locator('[data-pmv2-object="cancel"]').click();
  assert.equal(await readSource(), source);
  await equation.click();
  await dialog.waitFor({ state: "visible" });
  assert.equal(await expression.inputValue(), raw.replaceAll("\r\n", "\n"));
  await expression.fill(raw.replaceAll("\r\n", "\n").replace("x + 1", "x + 2"));
  await dialog.locator('[data-pmv2-object="apply"]').click();
  await dialog.waitFor({ state: "hidden" });
  const expected = source.replace("x + 1", "x + 2");
  assert.equal(await readSource(), expected);
  // The host groups typing by time; caption undo must be independent of applying source.
  await page.waitForTimeout(1100);
  const caption = editor.locator("figcaption").filter({ hasText: "Estimated effects." }).first();
  await caption.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Revised");
  assert.ok((await caption.textContent()).endsWith("Estimated effects. Revised"));
  assert.equal(await readSource(), expected.replace("Estimated effects.", "Estimated effects. Revised"));
  assert.equal(await page.locator(".pmv2-source-overlay[open]").count(), 0);
  await page.keyboard.press("Control+z");
  await page.waitForFunction(() => [...document.querySelectorAll(".compiler-visual figcaption")].some(node => node.textContent.endsWith("Estimated effects.")));
  assert.equal(await readSource(), expected);
  assert.equal(await editor.isVisible(), true);
  assert.equal(await page.locator(".pm-app-recovery").count(), 0);
  return expected;
}
