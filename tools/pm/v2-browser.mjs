import assert from "node:assert/strict";

/** Standalone V2 page is already loaded; exercises its real PM view and host. */
export async function checkV2(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  const read = () => page.evaluate(() => window.pmV2Demo.source);
  const expectSource = async expected => {
    await page.waitForFunction(value => window.pmV2Demo.source === value, expected);
    assert.equal(await read(), expected);
    assert.equal(await page.locator("#v2-source").inputValue(), expected.replace(/\r\n/g, "\n"));
  };
  const select = offset => page.evaluate(value => window.pmV2Demo.editor.selectSource(value), offset);
  const mount = (format, source) => page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    const wrap = body => format === "latex" ? `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n` : body;
    const initial = wrap("Alpha beta.\n\nGamma delta.");
    await mount(format, initial);
    await select(initial.indexOf("beta") + 2);
    await page.keyboard.type("X");
    const typed = initial.replace("beta", "beXta");
    await expectSource(typed);
    await page.keyboard.press(`${modifier}+z`);
    await expectSource(initial);
    await page.keyboard.press(`${modifier}+Shift+z`);
    await expectSource(typed);

    await select(typed.indexOf("beXta"));
    for (let index = 0; index < 5; index++) await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press(`${modifier}+b`);
    const bold = format === "latex" ? String.raw`\textbf{beXta}` : format === "typst" ? "*beXta*" : "**beXta**";
    const marked = typed.replace("beXta", bold);
    await expectSource(marked);
    await select(marked.indexOf("Gamma") + 2);
    await page.evaluate(() => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "pq");
      document.querySelector(".pmv2-content").dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
    });
    await expectSource(marked.replace("Gamma", "Gapqmma"));

    const joined = wrap("Alphabeta.\n\nGamma.");
    await mount(format, joined);
    await select(joined.indexOf("Alphabeta") + 5);
    await page.keyboard.press("Enter");
    const split = joined.replace("Alphabeta", "Alpha\n\nbeta");
    await expectSource(split);
    await select(split.indexOf("beta"));
    await page.keyboard.press("Backspace");
    await expectSource(joined);
    await page.keyboard.press(`${modifier}+z`);
    await expectSource(split);

    // Native input synchronizes immediately and survives a format roundtrip.
    const nativeEdit = split.replace("Gamma", "Revised Gamma");
    await page.locator("#v2-source").fill(nativeEdit);
    await expectSource(nativeEdit);
    await page.locator("select").selectOption(format === "latex" ? "typst" : "latex");
    await page.locator("select").selectOption(format);
    await expectSource(nativeEdit);
    assert.equal(await page.locator(".pmv2-content").getAttribute("role"), "textbox");
  }
}
