import assert from "node:assert/strict";

const spellings = {
  latex: { bold: ["\\textbf{", "}"], link: ["\\href{https://example.org}{", "}"], object: "\\cite{smith2020}" },
  typst: { bold: ["*", "*"], link: ['#link("https://example.org")[', "]"], object: "`x_y`" },
  markdown: { bold: ["**", "**"], link: ["[", "](https://example.org)"], object: "`x_y`" },
  quarto: { bold: ["**", "**"], link: ["[", "](https://example.org)"], object: "`x_y`" },
};

/**
 * Real app editor with ?visual=v2. The button's clipboard write goes to a recorder
 * (restored at the end, also on failure), so the system clipboard is never touched.
 */
export async function checkV2CopySource(page) {
  await page.evaluate(() => {
    const url = new URL(location.href);
    url.searchParams.set("visual", "v2");
    history.replaceState(null, "", url);
  });
  const button = page.locator("[data-pm-copy-native-source]");
  const selection = () => page.evaluate(() => {
    const { from, to } = document.querySelector(".pm-paper").pmV2.view.state.selection;
    return { from, to };
  });
  const select = (from, to = from) => page.evaluate(({ from, to }) =>
    window.editorComponent().selectIn(window.activeFile(), from, to), { from, to });
  const writes = () => page.evaluate(() => window.v2CopySourceWrites.splice(0));

  await page.evaluate(() => {
    window.v2CopySourceSaved = Object.getOwnPropertyDescriptor(navigator.clipboard, "writeText") ?? null;
    window.v2CopySourceWrites = [];
    Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async text => { window.v2CopySourceWrites.push(text); } });
  });
  try {
    for (const format of ["latex", "typst", "markdown", "quarto"]) {
      const { bold: [open, close], link: [linkOpen, linkClose], object } = spellings[format];
      const bold = `${open}bold words${close}`;
      const linked = `${linkOpen}link text${linkClose}`;
      const source = `Alpha beta ${bold} and ${linked} now see ${object} end.\n\nSecond paragraph.`;
      const span = (first, last = first) => {
        const from = source.indexOf(first);
        return [from, source.indexOf(last, from) + last.length];
      };
      await page.evaluate(async ({ format, source }) => {
        await window.mountCustomPaper(format, source, "default", {
          tracking: true, annotating: false, me: { who: "writer", author: "Writer" },
          oncleanview: value => window.editorComponent().$set({ cleanView: value }),
        });
      }, { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: mounted source`);

      await select(0, 0);
      assert.equal(await button.isDisabled(), true, `${format}: empty selection disables the button`);

      for (const [name, [from, to], expected] of [
        ["plain text", span("beta"), "beta"],
        ["part of bold", span("words"), "words"],
        ["whole bold body", span("bold words"), bold],
        ["link crossing its label end", span("link text", "now"), `${linked} now`],
        ["inline protected object", span(object), object],
        ["text around an object", span("see", "end"), `see ${object} end`],
        ["two paragraphs", span("end", "Second"), "end.\n\nSecond"],
      ]) {
        const label = `${format}: copy ${name}`;
        await select(from, to);
        assert.equal(await button.isDisabled(), false, `${label}: button enabled`);
        const before = await selection();
        await button.click();
        assert.deepEqual(await writes(), [expected], label);
        assert.deepEqual(await selection(), before, `${label}: selection unchanged`);
        assert.equal(await page.evaluate(() => window.currentText()), source, `${label}: source unchanged`);
      }
    }
  } finally {
    await page.evaluate(() => {
      if (window.v2CopySourceSaved) Object.defineProperty(navigator.clipboard, "writeText", window.v2CopySourceSaved);
      else delete navigator.clipboard.writeText;
      delete window.v2CopySourceSaved;
      delete window.v2CopySourceWrites;
    });
  }
}
