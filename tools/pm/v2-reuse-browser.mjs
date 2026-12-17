import assert from "node:assert/strict";

/** Standalone tools/pm/v2.html, already loaded by the browser harness. */
export async function checkV2Reuse(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const mount = (format, source) => page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
  const sourceIs = async expected => {
    await page.waitForFunction(value => window.pmV2Demo.source === value, expected);
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), expected);
  };
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    const display = format === "typst" ? "$ y^2 $" : "$$y^2$$";
    const original = `Before $x^2$ after.\n\n${display}\n\nFollowing.`;
    await mount(format, original);
    await page.waitForFunction(() => document.querySelectorAll(".pmv2-rendered-math").length === 2);
    await page.evaluate(() => {
      window.v2ReuseNodes = [...document.querySelectorAll(".pmv2-rendered-math")].map(node => ({ node, child: node.firstChild }));
      window.pmV2Demo.editor.selectSource(6);
    });
    await page.keyboard.type("abc");
    let source = original.replace("Before", "Beforeabc");
    await sourceIs(source);
    assert.equal(await page.evaluate(() => window.v2ReuseNodes.every(({ node, child }, index) =>
      node === document.querySelectorAll(".pmv2-rendered-math")[index] && node.firstChild === child && node.isConnected)), true,
      `${format}: offset-only changes retain formula DOM and its rendered subtree`);
    const dialog = page.locator(".pmv2-source-overlay"), input = dialog.locator("textarea");
    await page.locator(".pmv2-rendered-math").first().click();
    await dialog.waitFor({ state: "visible" });
    assert.equal(await input.inputValue(), "$x^2$");
    await input.fill("$x^3$");
    await dialog.locator('[data-pmv2-object="apply"]').click();
    source = source.replace("$x^2$", "$x^3$");
    await sourceIs(source);
    await page.waitForFunction(() => document.querySelector(".pmv2-rendered-math")?.getAttribute("aria-description") === "x^3");
    await page.locator(".pmv2-rendered-math").first().click();
    assert.equal(await input.inputValue(), "$x^3$");
    await dialog.locator('[data-pmv2-object="cancel"]').click();
    assert.equal(await page.evaluate(() => {
      const { node, child } = window.v2ReuseNodes[1];
      return node === document.querySelectorAll(".pmv2-rendered-math")[1] && node.firstChild === child;
    }), true, "editing one formula preserves the other rendering");
    await page.evaluate(() => { delete window.v2ReuseNodes; });
  }
}
