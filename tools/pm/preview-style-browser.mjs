import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = ["../../web/src/styles/document.css", "../../web/src/styles/document-typography.css"]
  .map(path => readFileSync(new URL(path, import.meta.url), "utf8"))
  .join("\n");

/** Compare editor typography with the document stylesheet at the editor's available width. */
export async function runCases(page) {
  const source = `---\ntitle: Style check title\n---\n\n# Style check heading\n\nA paragraph of article prose.\n\n- A list item\n\n![A figure caption.](plot.svg){width=78%}\n`;
  await page.evaluate(({ source }) => window.mountCustomPaper("quarto", source), { source });
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor({ state: "visible" });
  await page.locator(".pm-document-title").waitFor({ state: "visible" });
  const scroll = page.locator(".pm-app-scroll");
  const figure = editor.locator(".pm-figure").first();
  const caption = editor.locator(".pm-caption").first();
  const image = figure.locator("img").first();
  await figure.waitFor({ state: "visible" });
  const width = await scroll.evaluate(el => el.clientWidth);
  const markup = `<header id="title-block-header"><h1 class="title">Style check title</h1></header><h1>Style check heading</h1><p>A paragraph of article prose.</p><ul><li>A list item</li></ul><figure><img style="width:78%" src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=" alt=""><figcaption>A figure caption.</figcaption></figure>`;
  const frame = await page.evaluateHandle(({ css, width, markup }) => {
    const iframe = document.createElement("iframe");
    iframe.dataset.pmStyleProbe = "true";
    iframe.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:1000px;border:0`;
    iframe.srcdoc = `<!doctype html><html><head><style>${css}</style></head><body>${markup}</body></html>`;
    document.body.append(iframe);
    return iframe;
  }, { css, width, markup });
  const originalScrollWidth = await scroll.evaluate(el => el.style.width);
  const originalTheme = await page.locator("html").evaluate(el => ({ theme: el.getAttribute("data-theme"), mode: el.getAttribute("data-mode") }));
  try {
    const probe = page.frameLocator('iframe[data-pm-style-probe="true"]');
    const pairs = [
      ["prose", "p", "body > p"],
      ["heading", "h1:not(.pm-document-title)", "body > h1"],
      ["list item", "li", "li"],
      ["caption", "figcaption", "figcaption"],
      ["title", ".pm-document-title", "#title-block-header .title"],
    ];
    for (const [label, sourceSelector, targetSelector] of pairs) {
      const sourceNode = editor.locator(sourceSelector).first();
      const targetNode = probe.locator(targetSelector).first();
      await sourceNode.waitFor({ state: "visible" });
      await targetNode.waitFor({ state: "attached" });
      const read = locator => locator.evaluate(el => {
        const style = getComputedStyle(el);
        return { family: style.fontFamily, size: parseFloat(style.fontSize), weight: style.fontWeight, line: parseFloat(style.lineHeight) };
      });
      const [actual, expected] = await Promise.all([read(sourceNode), read(targetNode)]);
      assert.equal(actual.family, expected.family, `${label}: font family`);
      assert.ok(Math.abs(actual.size - expected.size) < 0.1, `${label}: font size ${actual.size} vs ${expected.size}`);
      assert.equal(actual.weight, expected.weight, `${label}: font weight`);
      assert.ok(Math.abs(actual.line - expected.line) < 0.1, `${label}: line height ${actual.line} vs ${expected.line}`);
    }
    const captionProbe = probe.locator("figcaption");
    for (const availableWidth of [width, Math.min(width, 320)]) {
      await page.locator('iframe[data-pm-style-probe="true"]').evaluate((el, w) => { el.style.width = `${w}px`; }, availableWidth);
      await page.evaluate((w) => { document.querySelector(".pm-app-scroll").style.width = `${w}px`; }, availableWidth);
      const [editorAlign, previewAlign] = await Promise.all([
        caption.evaluate(el => getComputedStyle(el).textAlign),
        captionProbe.evaluate(el => getComputedStyle(el).textAlign),
      ]);
      assert.equal(editorAlign, "center", `editor caption centered at ${availableWidth}px`);
      assert.equal(previewAlign, "center", `preview caption centered at ${availableWidth}px`);
      const editorFont = await caption.evaluate(el => getComputedStyle(el).fontFamily);
      const previewFont = await captionProbe.evaluate(el => getComputedStyle(el).fontFamily);
      assert.equal(editorFont, previewFont, `caption font matches at ${availableWidth}px`);
    }
    await page.locator("html").evaluate(el => { el.dataset.theme = "librepaper"; el.dataset.mode = "dark"; });
    await page.locator('iframe[data-pm-style-probe="true"]').evaluate(el => el.contentDocument.documentElement.classList.add("lp-dark", "librepaper-dark"));
    const [editorBackground, previewBackground] = await Promise.all([
      image.evaluate(el => getComputedStyle(el).backgroundColor),
      probe.locator("img").evaluate(el => getComputedStyle(el).backgroundColor),
    ]);
    assert.notEqual(editorBackground, "rgba(0, 0, 0, 0)", "dark editor figure image has a readable background");
    assert.notEqual(previewBackground, "rgba(0, 0, 0, 0)", "dark preview figure image has a readable background");
    assert.equal(editorBackground, previewBackground, "dark figure image backgrounds match");
    const appearance = el => { const s = getComputedStyle(el); return [s.padding, s.filter]; };
    const darkImage = await image.evaluate(appearance);
    assert.deepEqual(darkImage, await probe.locator("img").evaluate(appearance));
    assert.notEqual(darkImage[1], "none", "dark plot filter applied");
  } finally {
    await scroll.evaluate((el, width) => { el.style.width = width; }, originalScrollWidth);
    await page.locator("html").evaluate((el, attrs) => {
      if (attrs.theme == null) delete el.dataset.theme; else el.dataset.theme = attrs.theme;
      if (attrs.mode == null) delete el.dataset.mode; else el.dataset.mode = attrs.mode;
    }, originalTheme);
    await page.evaluate(() => document.querySelector('iframe[data-pm-style-probe="true"]')?.remove());
    await frame.dispose();
  }
}
