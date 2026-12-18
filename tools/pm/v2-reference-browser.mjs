import assert from "node:assert/strict";

/** Standalone V2 reference display and access to native inline source. */
export async function checkV2Reference(page) {
  const mount = (format, source) => page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
  const source = () => page.evaluate(() => window.pmV2Demo.source);
  const dialog = page.locator(".pmv2-source-overlay");
  const input = dialog.locator("textarea");
  const finish = async action => {
    await dialog.locator(`[data-pmv2-object="${action}"]`).click();
    await dialog.waitFor({ state: "hidden" });
  };

  const label = "eq:standard-error";
  const nextLabel = "eq:robust-error";
  const command = String.raw`\ref{${label}}`;
  const latex = `Equation~${command}\n\nFollowing prose.`;
  const paragraph = page.locator(".pmv2-content p").first();
  const reference = paragraph.locator(".pmv2-source-chip[role=button]");
  await mount("latex", latex);
  assert.equal(await paragraph.textContent(), `Equation\u00a0${label}`);
  assert.equal(await reference.textContent(), label);
  assert.ok(await paragraph.evaluate(p => {
    const word = document.createRange();
    word.selectNodeContents(p.firstChild);
    return word.getBoundingClientRect().bottom > p.querySelector(".pmv2-source-chip").getBoundingClientRect().top;
  }), "the reference stays on the same line as Equation");
  assert.equal(await source(), latex);

  await reference.press("Enter");
  await dialog.waitFor({ state: "visible" });
  assert.equal(await input.inputValue(), command);
  assert.equal(await source(), latex);
  await input.fill(command.replace(label, nextLabel));
  await finish("apply");
  assert.equal(await source(), latex.replace(label, nextLabel));
  assert.equal(await paragraph.textContent(), `Equation\u00a0${nextLabel}`);

  await page.keyboard.press("ControlOrMeta+z");
  assert.equal(await source(), latex);
  assert.equal(await paragraph.textContent(), `Equation\u00a0${label}`);

  const markdown = "Before `code` after.";
  await mount("markdown", markdown);
  const code = paragraph.locator("code.pmv2-opaque[role=button]");
  assert.equal(await code.textContent(), "code");
  await code.click();
  await dialog.waitFor({ state: "visible" });
  assert.equal(await input.inputValue(), "`code`");
  await finish("cancel");
  assert.equal(await source(), markdown);
}
