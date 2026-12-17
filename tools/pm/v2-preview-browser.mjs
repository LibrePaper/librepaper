import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = ["../../web/src/styles/document-headings.css", "../../web/src/styles/document.css", "../../web/src/styles/document-typography.css"]
  .map(path => readFileSync(new URL(path, import.meta.url), "utf8")).join("\n");

/** Real app V2 typography against an isolated page using the actual document styles. */
export async function checkV2Preview(page) {
  const oldURL = page.url();
  await page.evaluate(() => {
    const url = new URL(location.href);
    url.searchParams.set("visual", "v2");
    history.replaceState(null, "", url);
  });
  const failures = [];
  const read = locator => locator.evaluate(element => {
    const style = getComputedStyle(element);
    return { family: style.fontFamily, size: parseFloat(style.fontSize), weight: style.fontWeight, style: style.fontStyle,
      line: parseFloat(style.lineHeight), spacing: style.letterSpacing, before: parseFloat(style.marginBlockStart),
      after: parseFloat(style.marginBlockEnd), align: style.textAlign };
  });
  const proseMarkup = '<p>Article prose with <strong>bold words</strong> and <em>italic words</em>.</p>' +
    '<ul><li>List item prose.</li></ul><figure><img style="width:78%" src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=" alt=""><figcaption>Figure caption.</figcaption></figure>';
  try {
    for (const format of ["latex", "typst", "markdown", "quarto"]) {
      const levels = format === "latex" ? [1, 2, 3] : [1, 2, 3, 4, 5, 6];
      const headings = levels.map(level => format === "latex" ? `\\${["section", "subsection", "subsubsection"][level - 1]}{Style heading ${level}}`
        : `${(format === "typst" ? "=" : "#").repeat(level)} Style heading ${level}`).join("\n\n");
      const source = format === "latex" ? `\\title{Style title}\n\\begin{document}\n${headings}\n\nArticle prose with \\textbf{bold words} and \\emph{italic words}.\n\n\\begin{itemize}\n\\item List item prose.\n\\end{itemize}\n\\end{document}\n`
        : format === "typst" ? `#show: paper.with(title: "Style title")\n\n${headings}\n\nArticle prose with *bold words* and _italic words_.\n\n- List item prose.\n`
          : `---\ntitle: Style title\nsubtitle: Style subtitle\n---\n\n${headings}\n\nArticle prose with **bold words** and *italic words*.\n\n- List item prose.\n\n![Figure caption.](plot.svg){width=78%}\n`;
      const titleMarkup = format === "latex" ? '<h1 class="ltx_title_document">Style title</h1>' : '<header id="title-block-header"><h1 class="title">Style title</h1>' +
        (format === "markdown" || format === "quarto" ? '<p class="subtitle">Style subtitle</p>' : "") + '</header>';
      const headingMarkup = levels.map(level => {
        const tag = format === "latex" ? level + 1 : level;
        const heading = `<h${tag}${format === "latex" ? ` class="ltx_title_${["section", "subsection", "subsubsection"][level - 1]}"` : ""}>Style heading ${level}</h${tag}>`;
        return format === "quarto" ? `<section class="level${level}">${heading}</section>` : heading;
      }).join("");
      const markup = titleMarkup + headingMarkup + proseMarkup;
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
      const editor = page.locator(".pm-paper .pmv2-content");
      await editor.waitFor({ state: "visible" });
      await page.evaluate(() => document.fonts.ready);
      const width = await page.evaluate(() => window.innerWidth);
      await page.evaluate(({ css, width, markup, format }) => {
        const frame = document.createElement("iframe");
        frame.dataset.pmv2StyleProbe = "true";
        frame.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:1000px;border:0`;
        frame.srcdoc = `<!doctype html><html${format === "quarto" ? ' class="lp-quarto"' : ""}><head><style>${css}</style></head><body>${markup}</body></html>`;
        document.body.append(frame);
      }, { css, width, markup, format });
      try {
        const probe = page.frameLocator('iframe[data-pmv2-style-probe="true"]');
        const pairs = [
          ["prose", editor.locator("p").filter({ hasText: /^Article prose/ }), probe.locator("body > p").filter({ hasText: /^Article prose/ }), true],
          ["bold", editor.locator("strong"), probe.locator("strong"), false],
          ["italic", editor.locator("em"), probe.locator("em"), false],
          ["list", editor.locator('[data-kind="item"]'), probe.locator("li"), false],
        ];
        pairs.push(["title", editor.locator("h1, p").filter({ hasText: /^Style title$/ }), probe.locator(format === "latex" ? ".ltx_title_document" : ".title"), true]);
        for (const level of levels) pairs.push([`heading${level}`, editor.locator("h1,h2,h3,h4,h5,h6").filter({ hasText: new RegExp(`^Style heading ${level}$`) }),
          probe.locator("h1,h2,h3,h4,h5,h6").filter({ hasText: new RegExp(`^Style heading ${level}$`) }), true]);
        if (format === "markdown" || format === "quarto") {
          pairs.push(["subtitle", editor.locator("p").filter({ hasText: /^Style subtitle$/ }), probe.locator("#title-block-header .subtitle"), true]);
          pairs.push(["caption", editor.locator("figcaption p"), probe.locator("figcaption"), false]);
        }
        for (const [label, actualNode, expectedNode, margins] of pairs) {
          await actualNode.first().waitFor({ state: "visible" });
          await expectedNode.first().waitFor({ state: "attached" });
          const [actual, expected] = await Promise.all([read(actualNode.first()), read(expectedNode.first())]);
          for (const property of ["family", "weight", "style", "spacing"]) {
            if (actual[property] !== expected[property]) failures.push(`${format}/${label}/${property}: ${actual[property]} vs ${expected[property]}`);
          }
          for (const property of ["size", "line", ...(margins ? ["before", "after"] : [])]) {
            if (!Number.isFinite(actual[property]) || !Number.isFinite(expected[property]) || Math.abs(actual[property] - expected[property]) > 0.1) {
              failures.push(`${format}/${label}/${property}: ${actual[property]} vs ${expected[property]}`);
            }
          }
          if (label === "caption" && actual.align !== expected.align) failures.push(`${format}/caption/alignment: ${actual.align} vs ${expected.align}`);
        }
        assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: presentation leaves native source unchanged`);
      } finally {
        await page.locator('iframe[data-pmv2-style-probe="true"]').evaluate(element => element.remove());
      }
    }
    assert.equal(failures.length, 0, `V2 document typography differs:\n${failures.join("\n")}`);
  } finally {
    await page.evaluate(url => history.replaceState(null, "", url), oldURL);
  }
}
