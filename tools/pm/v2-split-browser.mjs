import assert from "node:assert/strict";

/** Standalone V2 demo: native Enter and immediate typing retain inline ownership. */
export async function checkV2Split(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  const mount = (format, source) => page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
  const select = offset => page.evaluate(value => window.pmV2Demo.editor.selectSource(value), offset);
  const sourceIs = async expected => {
    await page.waitForFunction(value => window.pmV2Demo.source === value, expected);
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), expected);
  };
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    const open = format === "latex" ? "\\textbf{" : format === "typst" ? "#strong[" : "**";
    const close = format === "latex" ? "}" : format === "typst" ? "]" : "**";
    const wrap = body => format === "latex" ? `\\begin{document}\n${body}\n\\end{document}\n` : body;
    const source = wrap(`Before ${open}Boldword${close} after.\n\nFollowing.`);
    await mount(format, source);
    await select(source.indexOf("Boldword") + 4);
    await page.keyboard.press("Enter");
    const split = source.replace("Boldword", `Bold${close}\n\n${open}word`);
    await sourceIs(split);
    // Deliberately no selection restoration or delay between Enter and typing.
    await page.keyboard.type("X");
    const typed = split.replace(`${open}word`, `${open}Xword`);
    await sourceIs(typed);
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(split);
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(source);

    const math = format === "latex" ? "\\(x+1\\)" : "$x+1$";
    const plain = wrap(`Before ${math} after.\n\nFollowing.`);
    await mount(format, plain);
    await select(plain.indexOf(" after.") + 4);
    await page.keyboard.press("Enter");
    const plainSplit = plain.replace(" after.", " aft\n\ner.");
    await sourceIs(plainSplit);
    await page.keyboard.type("Z");
    await sourceIs(plainSplit.replace("er.", "Zer."));
    assert.equal(await page.locator(".pmv2-source-overlay[open]").count(), 0);
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(plainSplit);
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(plain);
  }
}
