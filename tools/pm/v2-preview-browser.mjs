import assert from "node:assert/strict";

/** Real app V2 typography against an isolated page using the actual document styles. */
export async function checkV2Preview(page) {
  const css = await page.evaluate(() => window.houseCss);
  const oldViewport = page.viewportSize();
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
    for (const width of [1100, 720, 320]) {
      await page.setViewportSize({ width, height: 700 });
      for (const format of ["latex", "typst", "markdown", "quarto", "org"]) {
        const yaml = format === "markdown" || format === "quarto";
        const levels = format === "latex" ? [1, 2, 3] : [1, 2, 3, 4, 5, 6];
        const headings = levels.map(level => format === "latex" ? `\\${["section", "subsection", "subsubsection"][level - 1]}{Style heading ${level}}`
          : `${(format === "typst" ? "=" : format === "org" ? "*" : "#").repeat(level)} Style heading ${level}`).join("\n\n");
        const source = format === "latex" ? `\\title{Style title}\n\\author{Style author}\n\\begin{document}\n${headings}\n\nArticle prose with \\textbf{bold words} and \\emph{italic words}.\n\n\\begin{itemize}\n\\item List item prose.\n\\end{itemize}\n\\begin{verbatim}\ncode block sample\n\\end{verbatim}\n\\end{document}\n`
          : format === "org" ? `#+TITLE: Style title\n#+AUTHOR: Style author\n\n${headings}\n\nArticle prose with *bold words* and /italic words/.\n\n- List item prose.\n\n#+BEGIN_SRC text\ncode block sample\n#+END_SRC\n`
          : format === "typst" ? `#show: paper.with(title: "Style title")\n\n${headings}\n\nArticle prose with *bold words* and _italic words_.\n\n- List item prose.\n\n\`\`\`text\ncode block sample\n\`\`\`\n`
            : `---\ntitle: Style title\nsubtitle: Style subtitle\nauthor: Style author\n---\n\n${headings}\n\nArticle prose with **bold words** and *italic words*.\n\n- List item prose.\n\n\`\`\`text\ncode block sample\n\`\`\`\n\n![Figure caption.](plot.svg){width=78%}\n`;
        const titleMarkup = format === "latex" ? '<h1 class="ltx_title_document">Style title</h1><div class="ltx_authors">Style author</div>' : '<header id="title-block-header"><h1 class="title">Style title</h1>' +
          (yaml ? '<p class="subtitle">Style subtitle</p>' : "") + (yaml || format === "org" ? '<p class="author">Style author</p>' : "") + '</header>';
        const headingMarkup = levels.map(level => {
          const tag = format === "latex" ? level + 1 : level;
          const heading = `<h${tag}${format === "latex" ? ` class="ltx_title_${["section", "subsection", "subsubsection"][level - 1]}"` : ""}>Style heading ${level}</h${tag}>`;
          return format === "quarto" ? `<section class="level${level}">${heading}</section>` : heading;
        }).join("");
        const codeMarkup = format === "latex" ? '<pre class="ltx_verbatim"><code>code block sample</code></pre>' : '<pre><code>code block sample</code></pre>';
        const previewProseMarkup = format === "latex" ? proseMarkup.replace("<figcaption>", '<figcaption><span class="caption-label">Figure 1:</span><span class="ltx_tag ltx_tag_figure">Figure 1:</span>') : proseMarkup;
        const markup = titleMarkup + headingMarkup + previewProseMarkup + codeMarkup;
        await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
        const editor = page.locator(".pm-paper .pmv2-content");
        await editor.waitFor({ state: "visible" });
        await page.evaluate(() => document.fonts.ready);
        const paperWidth = await page.locator(".pm-paper").evaluate(paper => paper.clientWidth);
        await page.evaluate(({ css, paperWidth, markup, format }) => {
          const surface = document.createElement("div");
          surface.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;background-color:var(--color-shell);color:var(--color-text)";
          document.body.append(surface);
          const { backgroundColor: paper, color: ink } = getComputedStyle(surface);
          surface.remove();
          const frame = document.createElement("iframe");
          frame.dataset.pmv2StyleProbe = "true";
          frame.style.cssText = `position:fixed;left:-10000px;top:0;width:${paperWidth}px;height:1000px;border:0`;
          frame.srcdoc = `<!doctype html><html style="--lp-paper:${paper};--lp-ink:${ink}"${format === "quarto" ? ' class="lp-quarto"' : ""}><head><style>${css}</style></head><body>${markup}</body></html>`;
          document.body.append(frame);
        }, { css, paperWidth, markup, format });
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
          if (format === "latex" || yaml || format === "org") {
            pairs.push(["author", editor.locator("p.pmv2-document-author").filter({ hasText: /^Style author$/ }),
              probe.locator(format === "latex" ? ".ltx_authors" : ".author"), true]);
          }
          if (yaml) {
            pairs.push(["subtitle", editor.locator("p").filter({ hasText: /^Style subtitle$/ }), probe.locator("#title-block-header .subtitle"), true]);
            pairs.push(["caption", editor.locator("figcaption p"), probe.locator("figcaption"), false]);
          }
          if (format === "latex") {
            const label = probe.locator(".caption-label");
            const expectedLabel = probe.locator(".ltx_tag.ltx_tag_figure");
            await Promise.all([label.waitFor({ state: "visible" }), expectedLabel.waitFor({ state: "attached" })]);
            const [actual, expected] = await Promise.all([
              label.evaluate(element => { const style = getComputedStyle(element); return [style.color, style.marginRight]; }),
              expectedLabel.evaluate(element => { const style = getComputedStyle(element); return [style.color, style.marginRight]; }),
            ]);
            for (const [index, property] of ["color", "margin-right"].entries()) {
              if (actual[index] !== expected[index]) failures.push(`${format}/${width}/caption-label/${property}: ${actual[index]} vs ${expected[index]}`);
            }
          }
          const codeProbe = probe.locator(format === "latex" ? "pre.ltx_verbatim" : "pre").last();
          const codeRealNode = editor.locator("pre.pmv2-code-block").first();
          const expectedEditorCode = format === "org" ? "code block sample" : format === "latex"
            ? "\\begin{verbatim}\ncode block sample\n\\end{verbatim}"
            : "```text\ncode block sample\n```";
          assert.equal((await codeRealNode.textContent()).trim(), expectedEditorCode, `${format}/${width}: editor retains its native code block delimiters`);
          assert.equal((await codeProbe.locator("code").textContent()).trim(), "code block sample", `${format}/${width}: preview contains only code body`);
          pairs.push(["codeblock", codeRealNode, codeProbe, true]);
          for (const [label, actualNode, expectedNode, margins] of pairs) {
            await actualNode.first().waitFor({ state: "visible" });
            await expectedNode.first().waitFor({ state: "attached" });
            const [actual, expected] = await Promise.all([read(actualNode.first()), read(expectedNode.first())]);
            for (const property of ["family", "weight", "style", "spacing"]) {
              if (actual[property] !== expected[property]) failures.push(`${format}/${width}/${label}/${property}: ${actual[property]} vs ${expected[property]}`);
            }
            for (const property of ["size", "line", ...(margins ? ["before", "after"] : [])]) {
              if (!Number.isFinite(actual[property]) || !Number.isFinite(expected[property]) || Math.abs(actual[property] - expected[property]) > 0.1) {
                failures.push(`${format}/${width}/${label}/${property}: ${actual[property]} vs ${expected[property]}`);
              }
            }
            if (label === "caption" && actual.align !== expected.align) failures.push(`${format}/${width}/caption/alignment: ${actual.align} vs ${expected.align}`);
          }
          const readCodeBox = locator => locator.evaluate(element => {
            const style = getComputedStyle(element), box = element.getBoundingClientRect();
            return { width: box.width / parseFloat(getComputedStyle(element.parentElement).width), height: box.height, line: parseFloat(style.lineHeight), padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
              background: style.backgroundColor, border: [style.borderWidth, style.borderStyle, style.borderColor, style.borderRadius] };
          });
          const [codeReal, codeExpected] = await Promise.all([readCodeBox(codeRealNode), readCodeBox(codeProbe)]);
          const delimiterHeight = format === "org" ? 0 : 2 * codeReal.line;
          if (Math.abs(codeReal.height - codeExpected.height - delimiterHeight) > 0.5) failures.push(`${format}/${width}/codeblock/height: ${codeReal.height} vs ${codeExpected.height} plus ${delimiterHeight} delimiter pixels`);
          if (codeReal.background !== codeExpected.background) failures.push(`${format}/${width}/codeblock/background: ${codeReal.background} vs ${codeExpected.background}`);
          if (Math.abs(codeReal.width - codeExpected.width) > 0.01) failures.push(`${format}/${width}/codeblock/available-width: ${codeReal.width} vs ${codeExpected.width}`);
          for (const property of ["padding", "border"]) if (JSON.stringify(codeReal[property]) !== JSON.stringify(codeExpected[property])) failures.push(`${format}/${width}/codeblock/${property}: ${codeReal[property]} vs ${codeExpected[property]}`);
          assert.equal(await page.evaluate(() => window.currentText()), source, `${format}/${width}: presentation leaves native source unchanged`);
        } finally {
          await page.locator('iframe[data-pmv2-style-probe="true"]').evaluate(element => element.remove());
        }
      }
    }
    for (const width of [1100, 320]) {
      await page.setViewportSize({ width, height: 700 });
      for (const format of ["latex", "typst", "markdown", "quarto"]) {
        const text = "List words remain readable when this ordinary sentence wraps onto several lines.";
        const source = format === "latex" ? `\\begin{enumerate}\n\\item ${text}\n\\item ${text}\n\\end{enumerate}\n\n\\begin{itemize}\n\\item ${text}\n\\end{itemize}\n\n\\begin{tabular}{ll}A & B \\\\ \\end{tabular}`
          : format === "typst" ? `+ ${text}\n+ ${text}\n\n- ${text}\n\n#table(columns: 2, [A], [B])`
            : `1. ${text}\n1. ${text}\n\n- ${text}\n\n| A | B |\n|---|---|\n| C | D |`;
        await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
        const editor = page.locator(".pmv2-content");
        await editor.waitFor({ state: "visible" });
        const geometry = await editor.locator('[data-kind="item"]').evaluateAll(items => items.map(item => {
          const text = document.createTreeWalker(item, NodeFilter.SHOW_TEXT).nextNode(), range = document.createRange();
          range.selectNodeContents(text);
          const rects = [...range.getClientRects()], box = item.getBoundingClientRect(), marker = getComputedStyle(item, "::before");
          return { marker: marker.content, gap: rects[0].left - (box.left + parseFloat(marker.left) + parseFloat(marker.width)),
            width: box.width - parseFloat(getComputedStyle(item).paddingInlineStart),
            // Chromium can return an extra rectangle for the trailing space on a line.
            aligned: rects.every((rect, i) => (i > 0 && rect.top === rects[i - 1].top) || Math.abs(rect.left - rects[0].left) <= 1) };
        }));
        assert.equal(geometry.length, 3, `${format}/${width}: all list items render`);
        for (const item of geometry) {
          assert.ok(item.marker && !["none", "normal", '""'].includes(item.marker));
          assert.ok(item.gap >= 3, `${format}/${width}: marker and text are separated`);
          assert.ok(item.width >= 64, `${format}/${width}: list text has readable width`);
          assert.equal(item.aligned, true, `${format}/${width}: wrapped lines align with list text`);
        }
        const pencil = editor.locator(".pmv2-figure-source").first();
        await pencil.scrollIntoViewIfNeeded();
        assert.equal(await pencil.evaluate(button => {
          const box = button.getBoundingClientRect(), scroll = button.closest(".pm-app-scroll").getBoundingClientRect();
          return box.width > 0 && box.left >= Math.max(0, scroll.left) - 1 && box.right <= Math.min(innerWidth, scroll.right) + 1;
        }), true, `${format}/${width}: source pencil is not horizontally clipped`);
        assert.equal(await page.evaluate(() => {
          const scroll = document.querySelector(".pm-app-scroll");
          return document.documentElement.scrollWidth <= innerWidth + 1 && scroll.scrollWidth <= scroll.clientWidth + 1;
        }), true, `${format}/${width}: no horizontal page overflow`);
        assert.equal(await page.evaluate(() => window.currentText()), source, `${format}/${width}: layout preserves exact source`);
      }
    }
    assert.equal(failures.length, 0, `V2 document typography differs:\n${failures.join("\n")}`);
  } finally {
    if (oldViewport) await page.setViewportSize(oldViewport);
  }
}
