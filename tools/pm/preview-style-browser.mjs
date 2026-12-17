import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = ["../../web/src/styles/document-headings.css", "../../web/src/styles/document.css", "../../web/src/styles/document-typography.css"]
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
  await checkPlainParagraphContainment(page);
}


async function checkPlainParagraphContainment(page) {
  if (!await page.evaluate(() => CSS.supports('selector(:has(*))'))) return;
  for (const format of ['latex', 'typst', 'markdown', 'quarto']) {
    const body = 'Small plain words.\n\nFollowing visible anchor.\n\nInline formula $x + 1$ remains accessible.\n';
    const source = format === 'latex' ? `\\documentclass{article}\n\\begin{document}\n${body}\\end{document}\n` : body;
    await page.evaluate(({format, source}) => window.mountCustomPaper(format, source), {format, source});
    const editor = page.locator('.pm-paper .ProseMirror');
    const paragraph = editor.locator('p').filter({hasText:/^Small plain words\.$/});
    await paragraph.waitFor({state:'visible'});
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await paragraph.evaluate(element => getComputedStyle(element).contain.includes('layout')), true, `${format}: plain paragraph has layout containment`);
    await paragraph.click();
    assert.equal(await page.evaluate(() => window.caretAt('plain', 0)), true);
    for (let i=0;i<'plain'.length;i++) await page.keyboard.press('Shift+ArrowRight');
    await page.evaluate(async () => {
      for(let i=0;i<3;i++) await new Promise(requestAnimationFrame);
      const paragraph=[...document.querySelectorAll('.ProseMirror p')].find(node=>node.textContent==='Small plain words.');
      const anchor=[...document.querySelectorAll('.ProseMirror p')].find(node=>node.textContent==='Following visible anchor.');
      const scroller=document.querySelector('.pm-app-scroll');
      const box=anchor.getBoundingClientRect();
      if(box.top<0||box.bottom>innerHeight)throw Error('Following anchor must be visible');
      const baseline={top:box.top,left:box.left,scroll:scroller.scrollTop};
      const probe=window.__plainContainment={running:true,maxShift:0,clipped:false,frames:0};
      const tick=()=>{
        if(!probe.running)return;
        const rect=anchor.getBoundingClientRect(), bounds=paragraph.getBoundingClientRect();
        const range=document.createRange();range.selectNodeContents(paragraph);
        const ink=range.getBoundingClientRect();
        probe.frames++;
        probe.clipped ||= ink.top<bounds.top-1||ink.bottom>bounds.bottom+1||ink.left<bounds.left-1||ink.right>bounds.right+1;
        probe.maxShift=Math.max(probe.maxShift,Math.abs(rect.top-baseline.top),Math.abs(rect.left-baseline.left),Math.abs(scroller.scrollTop-baseline.scroll));
        probe.animation=requestAnimationFrame(tick);
      };
      probe.animation=requestAnimationFrame(tick);
    });
    try {
      await page.keyboard.press('Control+b');
      await paragraph.locator('strong').waitFor({state:'visible'});
      assert.equal(await paragraph.evaluate(element=>getComputedStyle(element).contain.includes('layout')),false,`${format}: decorated paragraph leaves containment`);
      const marked=format==='latex'?'\\textbf{plain}':format==='typst'?'*plain*':'**plain**';
      await page.waitForFunction(expected=>window.currentText()===expected,source.replace('plain',marked));
      await page.keyboard.press('Control+z');
      await page.waitForFunction(expected=>window.currentText()===expected,source);
      assert.equal(await paragraph.evaluate(element=>getComputedStyle(element).contain.includes('layout')),true,`${format}: undo restores plain paragraph eligibility`);
      await page.evaluate(async()=>{for(let i=0;i<8;i++)await new Promise(requestAnimationFrame);});
      const result=await page.evaluate(()=>{const probe=window.__plainContainment;probe.running=false;cancelAnimationFrame(probe.animation);return {frames:probe.frames,maxShift:probe.maxShift,clipped:probe.clipped};});
      assert.ok(result.frames>=8,`${format}: sampled mark/undo transition every frame`);
      assert.ok(result.maxShift<=1,`${format}: mark/undo moved following anchor or scroll ${result.maxShift}px`);
      assert.equal(result.clipped,false,`${format}: text ink remains inside the unwrapped paragraph`);
      const formula=editor.locator('p').filter({hasText:/Inline formula/});
      await formula.locator('.pm-math').waitFor({state:'visible'});
      assert.equal(await formula.evaluate(element=>getComputedStyle(element).contain.includes('layout')),false,`${format}: paragraph with inline rendered/positioned children is never contained`);
      assert.equal(await page.evaluate(()=>window.currentText()),source);
    } finally {
      await page.evaluate(()=>{const probe=window.__plainContainment;if(probe){probe.running=false;cancelAnimationFrame(probe.animation);delete window.__plainContainment;}});
    }
  }
}
