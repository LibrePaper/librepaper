import assert from "node:assert/strict";

/** Perform the equation and caption portion of the common writing session. */
export async function checkEquation(page, format, source, v2 = false) {
  assert.ok(format === "latex" || format === "typst", `Unsupported equation format: ${format}`);
  if (v2) return checkV2Equation(page, format, source);
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor({ state: "visible" });
  assert.equal(await page.getByRole("switch", { name: "Visual mode" }).getAttribute("aria-checked"), "true");

  const equation = editor.locator(".pm-display-math-frame > .pm-frame-action").first();
  await equation.waitFor({ state: "visible" });
  await equation.scrollIntoViewIfNeeded();
  await equation.click();
  const dialog = page.locator("dialog.pm-object-editor");
  await dialog.waitFor({ state: "visible" });
  const expression = dialog.locator("textarea");
  const exactExpression = await expression.inputValue();
  const expected = format === "latex" ? "y = x + 1" : "y &= x + 1 \\\n    &= 2";
  assert.equal(exactExpression, expected);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await equation.click();
  assert.equal(await expression.inputValue(), expected);
  await expression.fill(expected.replace("x + 1", "x + 2"));
  await dialog.getByRole("button", { name: "Apply changes" }).click();
  await dialog.waitFor({state:"detached"});
  const caption = editor.locator(".pm-caption p").first();
  await caption.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Revised");
  assert.equal(await caption.textContent(), "Estimated effects. Revised");
  assert.equal(await page.locator("dialog.pm-frame-source-editor[open]").count(), 0);
  await page.keyboard.press("Control+z");
  await page.waitForFunction(() => document.querySelector(".pm-caption p")?.textContent === "Estimated effects.");
  assert.equal(await page.locator(".pm-app-recovery").count(), 0);
  return source.replace("x + 1", "x + 2");
}

async function checkV2Equation(page, format, source) {
  const editor = page.locator(".pm-paper .pmv2-content");
  await editor.waitFor({ state: "visible" });
  assert.equal(await page.getByRole("switch", { name: "Visual mode" }).getAttribute("aria-checked"), "true");
  const readSource = () => page.evaluate(() => document.querySelector(".pm-paper").pmV2.getSnapshot().source);
  assert.equal(await readSource(), source);
  const raw = format === "latex" ? String.raw`\begin{equation}
y = x + 1
\end{equation}` : String.raw`$
  y &= x + 1 \
    &= 2
$ <eq-model>`;
  assert.ok(source.includes(raw));
  const equation = editor.locator('pre[aria-description*="x + 1"]').or(editor.locator("pre.pmv2-opaque").filter({ hasText: "x + 1" }));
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
  const caption = editor.locator("figure p").filter({ hasText: "Estimated effects." }).first();
  await caption.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Revised");
  assert.equal(await caption.textContent(), "Estimated effects. Revised");
  assert.equal(await readSource(), expected.replace("Estimated effects.", "Estimated effects. Revised"));
  assert.equal(await page.locator(".pmv2-source-overlay[open]").count(), 0);
  await page.keyboard.press("Control+z");
  assert.equal(await caption.textContent(), "Estimated effects.");
  assert.equal(await readSource(), expected);
  assert.equal(await editor.isVisible(), true);
  assert.equal(await page.locator(".pm-app-recovery").count(), 0);
  return expected;
}
