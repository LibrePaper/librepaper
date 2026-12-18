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

  const codeExamples = [
    ["markdown", "`code`"],
    ["quarto", "`code`"],
    ["typst", "`code`"],
    ["latex", String.raw`\verb|code|`],
    ["latex", String.raw`\texttt{code}`],
  ];
  for (const [format, nativeCode] of codeExamples) {
    const original = `Before ${nativeCode} after.`;
    await mount(format, original);
    const code = paragraph.locator("code");
    assert.equal(await code.textContent(), "code", nativeCode);
    const clickAt = await code.evaluate(element => {
      const caret = document.createRange();
      caret.setStart(element.firstChild, 2);
      caret.collapse(true);
      const rectangle = caret.getBoundingClientRect();
      return { x: rectangle.left, y: rectangle.top + rectangle.height / 2 };
    });
    await page.mouse.click(clickAt.x, clickAt.y);
    assert.equal(await dialog.isVisible(), false, nativeCode);
    assert.equal(await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection().head), original.indexOf("code") + 2, nativeCode);

    await page.keyboard.press("Space");
    assert.equal(await code.textContent(), "co de", nativeCode);
    assert.equal(await source(), original.replace("code", "co de"), nativeCode);
    assert.equal(await dialog.isVisible(), false, nativeCode);

    await page.keyboard.press("ControlOrMeta+z");
    assert.equal(await source(), original, nativeCode);
    assert.equal(await code.textContent(), "code", nativeCode);
  }
  const url = "https://example.org/original";
  const changedUrl = "https://example.org/updated";
  const links = [
    ["markdown", `[label](${url})`],
    ["quarto", `[label](${url})`],
    ["latex", String.raw`\href{${url}}{label}`],
    ["typst", `#link("${url}")[label]`],
    ["markdown", `[**label** and more](${url})`],
  ];
  const withProse = link => `Before café ${link} after.\n\nFollowing prose.`;
  for (const [format, nativeLink] of links) {
    const original = withProse(nativeLink);
    await mount(format, original);
    const link = paragraph.locator(".pmv2-link").first();
    const pencil = link.locator("button.pmv2-link-source");
    await link.waitFor({ state: "visible" });
    assert.match(await link.textContent(), /label/);
    if (nativeLink.includes("**")) assert.equal(await link.locator("strong").textContent(), "label");

    const offset = original.indexOf("label") + 2;
    assert.equal(await page.evaluate(at => window.pmV2Demo.editor.selectSource(at), offset), true);
    await page.keyboard.type("X");
    const typedLink = nativeLink.replace("label", "laXbel");
    assert.equal(await source(), withProse(typedLink));

    await pencil.click();
    await dialog.waitFor({ state: "visible" });
    assert.equal(await input.inputValue(), typedLink);
    const updatedLink = typedLink.replace(url, changedUrl);
    await input.fill(updatedLink);
    await finish("apply");
    assert.equal(await source(), withProse(updatedLink));
    assert.match(await link.textContent(), /laXbel/);

    await page.keyboard.press("ControlOrMeta+z");
    assert.equal(await source(), withProse(typedLink));
    await page.keyboard.press("ControlOrMeta+z");
    assert.equal(await source(), original);
  }
}
