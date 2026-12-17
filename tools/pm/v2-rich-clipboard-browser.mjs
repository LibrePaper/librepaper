import assert from "node:assert/strict";

/** Standalone V2 page, real Chromium clipboard shortcuts and source history. */
export async function checkV2RichClipboard(page) {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  const select = (from, to = from) => page.evaluate(({ from, to }) => window.pmV2Demo.editor.selectSource(from, to), { from, to });
  const sourceIs = async expected => {
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), expected);
  };
  const styles = { latex: ["\\textbf{", "}", "\\emph{", "}"], typst: ["*", "*", "_", "_"], markdown: ["**", "**", "_", "_"], quarto: ["**", "**", "_", "_"] };
  for (const [format, [bo, bc, eo, ec]] of Object.entries(styles)) {
    const rich = `plain ${bo}bold${bc} and ${eo}emphasis${ec}`, source = `Copy ${rich} end.\n\nDestination: `;
    await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
    const from = source.indexOf(rich);
    await select(from, from + rich.length);
    await page.keyboard.press(`${modifier}+c`);
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), rich, `${format}: plain clipboard stays native source`);
    await select(source.length);
    await page.keyboard.press(`${modifier}+v`);
    await sourceIs(source + rich);
    assert.deepEqual(await page.locator(".pmv2-content strong").allTextContents(), ["bold", "bold"]);
    assert.deepEqual(await page.locator(".pmv2-content em").allTextContents(), ["emphasis", "emphasis"]);
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(source);
    await page.keyboard.press(`${modifier}+Shift+z`);
    await sourceIs(source + rich);

    // A partial marked selection keeps plain clipboard bytes bare, but uses
    // its trusted source-session metadata when pasted into ordinary prose.
    const current = source + rich, partial = current.indexOf("bold") + 1;
    await select(partial, partial + 2);
    await page.keyboard.press(`${modifier}+c`);
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "ol");
    const target = current.indexOf("Destination: ") + "Destination: ".length;
    await select(target);
    await page.keyboard.press(`${modifier}+v`);
    await sourceIs(current.slice(0, target) + bo + "ol" + bc + current.slice(target));
  }
  await page.evaluate(() => window.pmV2Demo.mount("markdown", "Destination: "));
  await select("Destination: ".length);
  await page.evaluate(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "External");
    clipboardData.setData("text/html", '<strong>UNTRUSTED</strong><script>bad()</script>');
    clipboardData.setData("application/x-librepaper-v2-inline", "guessed-token");
    document.querySelector(".pmv2-content").dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  });
  await sourceIs("Destination: External");
  assert.equal(await page.locator(".pmv2-content strong, .pmv2-content script").count(), 0);
}
