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
  const width = await scroll.evaluate(el => el.clientWidth);
  const markup = `<header id="title-block-header"><h1 class="title">Style check title</h1></header><h1>Style check heading</h1><p>A paragraph of article prose.</p><ul><li>A list item</li></ul><figure><img src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=" alt=""><figcaption>A figure caption.</figcaption></figure>`;
  const frame = await page.evaluateHandle(({ css, width, markup }) => {
    const iframe = document.createElement("iframe");
    iframe.dataset.pmStyleProbe = "true";
    iframe.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:1000px;border:0`;
    iframe.srcdoc = `<!doctype html><html><head><style>${css}</style></head><body>${markup}</body></html>`;
    document.body.append(iframe);
    return iframe;
  }, { css, width, markup });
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
  } finally {
    await page.evaluate(() => document.querySelector('iframe[data-pm-style-probe="true"]')?.remove());
    await frame.dispose();
  }
}
