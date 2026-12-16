import assert from "node:assert/strict";

/** Perform the equation and caption portion of the common writing session. */
export async function checkEquation(page, format, source) {
  assert.ok(format === "latex" || format === "typst", `Unsupported equation format: ${format}`);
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
