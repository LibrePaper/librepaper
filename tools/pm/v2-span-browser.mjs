import assert from "node:assert/strict";

/** Standalone V2 page: real selection replacement and native clipboard cut. */
export async function checkV2Span(page) {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  const sourceIs = async expected => {
    await page.waitForFunction(value => window.pmV2Demo.source === value, expected);
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), expected);
  };
  const mount = (format, source) => page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
  const select = (from, to) => page.evaluate(({ from, to }) => window.pmV2Demo.editor.selectSource(from, to), { from, to });
  const specs = {
    latex: { escape: String.raw`\%`, encoded: String.raw`6\%`, character: "%", open: String.raw`\textbf{\emph{`, close: "}}" },
    typst: { escape: String.raw`\#`, encoded: String.raw`6\#`, character: "#", open: "*_", close: "_*" },
    markdown: { escape: String.raw`\*`, encoded: String.raw`6\*`, character: "*", open: "**_", close: "_**" },
    quarto: { escape: String.raw`\*`, encoded: String.raw`6\*`, character: "*", open: "**_", close: "_**" },
  };
  for (const [format, spec] of Object.entries(specs)) {
    for (const nested of [false, true]) {
      const target = `a 5${spec.escape} value`, open = nested ? spec.open : "", close = nested ? spec.close : "";
      const source = `Before ${open}${target}${close} after.\n\nTail stays.`;
      const from = source.indexOf(target), to = from + target.length;
      await mount(format, source);
      await select(from, to);
      await page.keyboard.insertText("6" + spec.character);
      const expected = source.slice(0, from) + spec.encoded + source.slice(to);
      await sourceIs(expected);
      assert.equal(await page.locator(".pmv2-content p").first().textContent(), `Before 6${spec.character} after.`);
      await select(expected.indexOf("Tail") + 4, expected.indexOf("Tail") + 4);
      await page.keyboard.type("X");
      await sourceIs(expected.replace("Tail", "TailX"));

      await mount(format, source);
      await select(from, to);
      await page.evaluate(() => navigator.clipboard.writeText("KEEP CLIPBOARD"));
      await page.keyboard.press(`${modifier}+x`);
      const cutFrom = nested ? from - open.length : from, cutTo = nested ? to + close.length : to;
      await sourceIs(source.slice(0, cutFrom) + source.slice(cutTo));
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), source.slice(cutFrom, cutTo));
      await page.keyboard.press(`${modifier}+z`);
      await sourceIs(source);
    }
    const hidden = format === "latex" ? "% hidden\n" : format === "typst" ? "/* hidden */" : "<!-- hidden -->";
    const source = `Alpha ${hidden}Beta.\n\nTail.`;
    await mount(format, source);
    await select(source.indexOf("Alpha"), source.indexOf("Beta") + 4);
    await page.evaluate(() => navigator.clipboard.writeText("KEEP CLIPBOARD"));
    await page.keyboard.press(`${modifier}+x`);
    await sourceIs(source);
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "KEEP CLIPBOARD");
    await select(source.indexOf("Tail") + 4, source.indexOf("Tail") + 4);
    await page.keyboard.type("X");
    await sourceIs(source.replace("Tail", "TailX"));
  }
}
