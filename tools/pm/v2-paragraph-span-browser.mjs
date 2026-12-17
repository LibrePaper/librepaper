import assert from "node:assert/strict";

/** Standalone V2: real text input/deletion and paste handler across prose owners. */
export async function checkV2ParagraphSpan(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const exact = async source => {
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), source);
  };
  const select = (from, to = from) => page.evaluate(({ from, to }) => window.pmV2Demo.editor.selectSource(from, to), { from, to });
  for (const format of ["latex", "typst", "markdown", "quarto"]) for (const newline of ["\n", "\r\n"]) {
    for (const wrapped of format === "latex" ? [false, true] : [false]) for (const kind of ["type", "delete", "delete-forward", "paste", "paste-paragraphs"]) {
      const body = `Alpha beta.${newline}Middle prose.${newline}${newline}Gamma delta.${newline}${newline}Later prose.`;
      const source = wrapped ? `\\documentclass{article}${newline}\\begin{document}${newline}${body}${newline}\\end{document}${newline}` : body;
      await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      const from = source.indexOf("beta"), to = source.indexOf("delta");
      assert.equal(await select(kind === "delete" ? to : from, kind === "delete" ? from : to), true);
      const inserted = kind === "type" ? "X" : kind === "paste" ? "pasted words " : kind === "paste-paragraphs" ? "First new.\n\nSecond new " : "";
      if (kind === "type") await page.keyboard.type(inserted);
      else if (kind === "delete" || kind === "delete-forward") await page.keyboard.press(kind === "delete" ? "Backspace" : "Delete");
      else await page.evaluate(text => {
        const data = new DataTransfer(); data.setData("text/plain", text);
        document.querySelector(".pmv2-content").dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
      }, inserted);
      const nativeInserted = inserted.replaceAll("\n", newline);
      const expected = source.slice(0, from) + nativeInserted + source.slice(to);
      await exact(expected);
      assert.deepEqual(await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection()), { anchor: from + nativeInserted.length, head: from + nativeInserted.length });
      await page.keyboard.press("Control+z");
      await exact(source);
      await page.keyboard.press("Control+Shift+z");
      await exact(expected);
      const later = expected.indexOf("Later") + 5;
      await select(later);
      await page.keyboard.type("Y");
      await exact(expected.slice(0, later) + "Y" + expected.slice(later));
    }
    const source = `Alpha${newline}${newline}Beta`;
    await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
    await select(5, source.indexOf("Beta"));
    await page.keyboard.press("Backspace");
    await exact("AlphaBeta");
    await page.keyboard.press("Control+z");
    await exact(source);
  }
}
