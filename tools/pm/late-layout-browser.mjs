import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const anchor = 'Stable unaffected source anchor remains visible here.';
const filler = Array.from({length: 35}, (_, i) => `Unchanged ordinary paragraph ${i + 1} separates the late dependency from the reading position.`).join('\n\n');
const wrap = (format, body) => format === 'latex' ? `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n` : body;
const mount = async (page, format, source, extra = {}) => {
  await page.evaluate(({format, source, extra}) => window.mountCustomPaper(format, source, 'default', extra), {format, source, extra});
  await page.locator('.pm-paper .ProseMirror').waitFor({state:'visible'});
};

// All dependencies use the same every-frame source-anchor probe, including
// unchanged node identity, visibility and a genuine upstream height change.
async function startProbe(page, upstream) {
  await page.evaluate(async ({anchor, upstream}) => {
    await document.fonts.ready;
    const editor = document.querySelector('.pm-paper .ProseMirror');
    const element = [...editor.querySelectorAll('p')].find(node => node.textContent === anchor);
    const scroller = document.querySelector('.pm-app-scroll');
    const dependencies = [...editor.querySelectorAll(upstream)];
    if (!editor || !element || !scroller || !dependencies.length) throw Error(`Missing layout probe elements: editor=${Boolean(editor)} anchor=${Boolean(element)} scroller=${Boolean(scroller)} upstream=${upstream} matches=${dependencies.length}`);
    element.scrollIntoView({block:'center',behavior:'instant'});
    for(let i=0;i<8;i++) await new Promise(requestAnimationFrame);
    const bounds = scroller.getBoundingClientRect();
    const baseline = element.getBoundingClientRect();
    if (baseline.top < bounds.top || baseline.bottom > bounds.bottom || baseline.top < 0 || baseline.bottom > innerHeight) throw Error('Source anchor must already be visible');
    if (dependencies.some(node => node.getBoundingClientRect().bottom >= bounds.top)) throw Error('Dependency must be above viewport');
    const height = () => dependencies.reduce((sum,node)=>sum+node.getBoundingClientRect().height,0);
    const probe = window.__lateLayout = {running:true,frames:0,maxShift:0,visible:true,attached:true,beforeHeight:height(),beforeScroll:scroller.scrollTop,scroller,height};
    const tick = () => {
      if (!probe.running) return;
      const rect=element.getBoundingClientRect(), viewport=scroller.getBoundingClientRect();
      probe.frames++;
      probe.attached &&= element.isConnected && dependencies.every(node=>node.isConnected);
      probe.visible &&= rect.top >= Math.max(0,viewport.top) && rect.bottom <= Math.min(innerHeight,viewport.bottom);
      probe.maxShift=Math.max(probe.maxShift,Math.abs(rect.top-baseline.top),Math.abs(rect.left-baseline.left));
      probe.animation=requestAnimationFrame(tick);
    };
    probe.animation=requestAnimationFrame(tick);
  }, {anchor, upstream});
}
async function finishProbe(page, source, label) {
  const result=await page.evaluate(async()=>{
    for(let i=0;i<12;i++) await new Promise(requestAnimationFrame);
    const probe=window.__lateLayout;
    probe.running=false; cancelAnimationFrame(probe.animation);
    return {frames:probe.frames,attached:probe.attached,visible:probe.visible,maxShift:probe.maxShift,heightChange:Math.abs(probe.height()-probe.beforeHeight),signedHeightChange:probe.height()-probe.beforeHeight,scrollChange:probe.scroller.scrollTop-probe.beforeScroll};
  });
  assert.ok(result.frames>=12,`${label}: every-frame sampling`);
  assert.equal(result.attached,true,`${label}: source anchor and upstream owner retain identity`);
  assert.equal(result.visible,true,`${label}: anchor remains visible`);
  assert.ok(result.heightChange>1,`${label}: dependency must actually resize upstream content`);
  assert.ok(result.maxShift<=1,`${label}: anchor moved ${result.maxShift}px`);
  assert.equal(await page.evaluate(()=>window.currentText()),source,`${label}: exact native bytes`);
  return result;
}
async function stopProbe(page) {
  await page.evaluate(()=>{const p=window.__lateLayout;if(p){p.running=false;cancelAnimationFrame(p.animation);delete window.__lateLayout;}}).catch(()=>{});
}
async function waitArrival(promise,label) {
  let timer;
  try { await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(`${label}: request never arrived`)),15000);})]); }
  finally {clearTimeout(timer);}
}

async function compiler(page) {
  const source=`#lorem(80)\n\n${filler}\n\n${anchor}\n\n${filler}`;
  let release, arrive;
  const gate=new Promise(resolve=>{release=resolve;}), arrival=new Promise(resolve=>{arrive=resolve;});
  const pattern='**/typst.wasm';
  const handler=async route=>{const response=await route.fetch();arrive();await gate;await route.fulfill({response});};
  await page.route(pattern,handler);
  try {
    await mount(page,'typst',source);
    await waitArrival(arrival,'compiler');
    assert.equal(await page.locator('.pm-raw-rendered').count(),0,'compiler result remains gated');
    await startProbe(page,'.pm-raw');
    release();
    await page.locator('.pm-raw-rendered').first().waitFor({state:'visible',timeout:30000});
    await finishProbe(page,source,'Typst compiler');
  } finally {release();await stopProbe(page);await page.unroute(pattern,handler);}
}
async function displayMath(page) {
  // No raw fallback block: mathNodeView itself requests this renderer, so an
  // arriving raw-block preview cannot substitute for the measured equation.
  const equation = '$ frac(1, frac(2, frac(3, frac(4, 5)))) $';
  const source = `${equation}\n\n${filler}\n\n${anchor}\n\n${filler}`;
  let release, arrive;
  const gate = new Promise(resolve => {release=resolve;});
  const arrival = new Promise(resolve => {arrive=resolve;});
  const pattern = '**/typst.wasm';
  const handler = async route => {const response=await route.fetch();arrive();await gate;await route.fulfill({response});};
  await page.route(pattern,handler);
  try {
    await mount(page,'typst',source);
    await waitArrival(arrival,'display math compiler');
    const frame = page.locator('.pm-display-math-frame');
    await frame.waitFor({state:'visible'});
    assert.equal(await frame.locator('math').count(),0,'display equation still shows precompiler fallback');
    await startProbe(page,'.pm-display-math-frame');
    release();
    await frame.locator('math').waitFor({state:'attached',timeout:30000});
    const result = await finishProbe(page,source,'Typst display equation compiler');
    assert.ok(Math.abs(result.scrollChange-result.signedHeightChange)<=1,
      'scroll compensation matches the actual above-viewport equation height change');
    assert.equal(await page.locator('.pm-paper .ProseMirror p').filter({hasText:anchor}).textContent(),anchor,
      'unaffected visible paragraph retains its exact authored text');
  } finally {release();await stopProbe(page);await page.unroute(pattern,handler);}
}

async function latexCompiler(page, mirror) {
  assert.ok(mirror, 'LaTeX late compilation requires a private MIRROR');
  const base = new URL(mirror);
  assert.ok(['localhost','127.0.0.1'].includes(base.hostname), 'LaTeX mirror must be loopback');
  await page.evaluate(url => window.configureLateLayoutLatex(url), mirror);
  const source = wrap('latex', `\\finding{The estimate remains stable.}\n\n${filler}\n\n${anchor}\n\n${filler}`)
    .replace('\\begin{document}', '\\newcommand{\\finding}[1]{\\textbf{Main finding.} #1 ' + 'Additional explanatory text. '.repeat(24) + '}\n\\begin{document}');
  let release, arrive;
  const gate = new Promise(resolve => {release=resolve;}), arrival = new Promise(resolve => {arrive=resolve;});
  const url = new URL('release.json', mirror).href;
  const handler = async route => {
    const response = await route.fetch();
    assert.equal(response.ok(), true, 'real private compiler release exists');
    arrive();
    await gate;
    await route.fulfill({response});
  };
  await page.route(url, handler);
  try {
    await mount(page, 'latex', source);
    await waitArrival(arrival, 'LaTeX compiler release');
    assert.equal(await page.locator('.pm-raw-rendered').count(), 0, 'LaTeX result is still gated');
    await startProbe(page, '.pm-raw');
    release();
    await page.locator('.pm-raw-rendered').first().waitFor({state:'visible',timeout:60000});
    await finishProbe(page, source, 'LaTeX compiler');
  } finally {release();await stopProbe(page);await page.unroute(url,handler);}
}

async function images(page) {
  const figures={latex:'\\begin{figure}\n\\includegraphics[width=.6\\linewidth]{late.svg}\n\\caption{Delayed figure.}\n\\end{figure}',typst:'#figure(image("late.svg", width: 60%), caption: [Delayed figure.])',markdown:'![Delayed figure.](late.svg){width=60%}',quarto:'![Delayed figure.](late.svg){width=60%}'};
  for(const [format,figure] of Object.entries(figures)) {
    const source=wrap(format,`Before figure.\n\n${figure}\n\n${filler}\n\n${anchor}\n\n${filler}`);
    const url=new URL(`/__late_${format}.svg`,page.url()).href;
    let release,arrive;
    const gate=new Promise(resolve=>{release=resolve;}),arrival=new Promise(resolve=>{arrive=resolve;});
    const handler=async route=>{arrive();await gate;await route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1100"><rect width="900" height="1100" fill="gray"/></svg>'});};
    await page.route(url,handler);
    try {
      await page.evaluate(({format,source,url})=>window.mountCustomPaper(format,source,'default',{imageUrl:async()=>url}),{format,source,url});
      await waitArrival(arrival,format+' image');
      await startProbe(page,'.pm-figure');
      release();
      await page.waitForFunction(()=>{const image=document.querySelector('.pm-figure img');return image?.complete&&image.naturalHeight===1100;});
      await finishProbe(page,source,format+' image');
    } finally {release();await stopProbe(page);await page.unroute(url,handler);}
  }
}
async function fonts(page) {
  const bytes=[...await readFile(new URL('./node_modules/@fontsource/source-serif-4/files/source-serif-4-latin-400-normal.woff2',import.meta.url))];
  for(const format of ['latex','typst','markdown','quarto']) {
    const prose='Wide letters and narrow letters change wrapping when a manuscript font arrives. '.repeat(14);
    const source=wrap(format,`Font arrival prose. ${prose}\n\n${filler}\n\n${anchor}\n\n${filler}`);
    await mount(page,format,source);
    // This fixture has no metadata nodes: the first direct paragraph owns the
    // authored font-arrival prose in every format. A stylesheet changes only
    // presentation and never trips ProseMirror's editable DOM observer.
    const selector = '.pm-paper .ProseMirror > p:first-of-type';
    const first = page.locator(selector);
    assert.equal(await first.count(), 1, `${format}: one direct first paragraph for font arrival`);
    assert.ok((await first.textContent()).startsWith('Font arrival prose.'), `${format}: font selector identifies authored upstream prose`);
    const sheet = await page.addStyleTag({content: `${selector} { font-family: LateFont_${format}, monospace !important; font-size: 23px !important; line-height: 31px !important; }`});
    try {
      await startProbe(page,selector);
      await page.evaluate(async({bytes,format})=>{
        const font=new FontFace(`LateFont_${format}`,new Uint8Array(bytes).buffer);
        window.__lateFont=font;document.fonts.add(font);await font.load();await document.fonts.ready;
        if(font.status!=='loaded')throw Error('Font did not load');
      },{bytes,format});
      await finishProbe(page,source,format+' font');
    } finally {await stopProbe(page);await sheet.evaluate(element=>element.remove());await page.evaluate(()=>{if(window.__lateFont)document.fonts.delete(window.__lateFont);delete window.__lateFont;});}
  }
}

/** Compiler runs first on a cold page. Filter with LIBREPAPER_PM_LATE_LAYOUT_CASES. */
export async function checkLateLayout(page, {latexMirror} = {}) {
  const selected=(process.env.LIBREPAPER_PM_LATE_LAYOUT_CASES||(latexMirror ? 'compiler,math,latex,images,fonts' : 'compiler,math,images,fonts')).split(',');
  assert.ok(selected.length&&new Set(selected).size===selected.length&&selected.every(name=>['compiler','math','latex','images','fonts'].includes(name)),'valid late-layout case selection');
  for(const [name,run] of [['compiler',compiler],['math',displayMath],['latex', page => latexCompiler(page,latexMirror)],['images',images],['fonts',fonts]])if(selected.includes(name))await run(page);
}
