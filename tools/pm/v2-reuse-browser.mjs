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
  const fraction = String.raw`\frac{a}{b}`, original = `Before $${fraction}$ after.`;
  await mount("latex", original);
  const formula = page.locator("span.pmv2-rendered-math");
  await formula.waitFor({ state: "visible" });
  const styled = async expression => {
    assert.equal(await formula.getAttribute("aria-description"), expression, "accessible expression retains the math source");
    const html = formula.locator(".katex-html"), mathml = formula.locator(".katex-mathml");
    await html.waitFor({ state: "visible" });
    assert.equal(await html.evaluate(node => { const root = node.getRootNode(); return root instanceof ShadowRoot && root.mode === "open" && root.host.tagName === "SPAN"; }), true, "inline math exercises an open span shadow root");
    const hidden = await mathml.boundingBox(), visible = await html.boundingBox();
    assert.ok(hidden && hidden.width <= 1 && hidden.height <= 1, "accessible MathML is visually clipped");
    assert.ok(visible && visible.width > 5 && visible.height > 5, "styled HTML math remains visible");
    const stacked = await html.locator(".mfrac").evaluate(element => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), boxes = [];
      for (let node; (node = walker.nextNode());) if (/^[abc]$/.test(node.textContent)) {
        const range = document.createRange(); range.selectNodeContents(node);
        const rect = range.getBoundingClientRect(); boxes.push({ top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right });
      }
      return boxes.length === 2 && Math.abs(boxes[0].top - boxes[1].top) > 2 &&
        Math.max(boxes[0].left, boxes[1].left) < Math.min(boxes[0].right, boxes[1].right);
    });
    assert.equal(stacked, true, "fraction numerator and denominator are vertically stacked");
  };
  await styled(fraction);
  await formula.click();
  const dialog = page.locator(".pmv2-source-overlay"), input = dialog.locator("textarea");
  await dialog.waitFor({ state: "visible" });
  assert.equal(await input.inputValue(), `$${fraction}$`);
  await input.fill(String.raw`$\frac{a}{c}$`);
  await dialog.locator('[data-pmv2-object="apply"]').click();
  await sourceIs(String.raw`Before $\frac{a}{c}$ after.`);
  await styled(String.raw`\frac{a}{c}`);

}
