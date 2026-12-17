import assert from "node:assert/strict";

const filler = from => Array.from({ length: 14 }, (_, i) => `Filler paragraph ${from + i} with enough words to occupy a line.`);
const latexFig = c => `\\begin{figure}\n\\includegraphics[width=.6\\linewidth]{plot.pdf}\n\\caption{${c}}\n\\end{figure}`;
const typstFig = c => `#figure(image("plot.svg", width: 60%), caption: [${c}])`;
const mdFig = c => `![${c}](plot.svg){width=60%}`;
const blocks = fig => [...filler(1), "Lead paragraph.", fig("First caption."), "Middle paragraph.", fig("Second caption."), "Tail paragraph.", ...filler(15)].join("\n\n");
const sources = {
  latex: `\\documentclass{article}\n\\begin{document}\n\n${blocks(latexFig)}\n\n\\end{document}`,
  typst: blocks(typstFig),
  markdown: blocks(mdFig),
  quarto: `---\ntitle: Figure geometry\nformat: html\n---\n\n${blocks(mdFig)}`,
};

// Runs in the page: samples geometry and scroll positions on every animation frame.
const installSampler = () => {
  const texts = ["Lead paragraph.", "Middle paragraph.", "Tail paragraph."];
  const measure = () => {
    const out = {};
    const sets = [["figure", ".pm-figure"], ["img", ".pm-figure img"], ["caption", ".pm-caption"], ...texts.map(t => [t, "p"])];
    for (const [label, selector] of sets) {
      const els = [...document.querySelectorAll(selector)].filter(el => !texts.includes(label) || el.textContent.trim() === label);
      if (els.length !== (texts.includes(label) ? 1 : 2)) return null;
      els.forEach((el, i) => { const r = el.getBoundingClientRect(); for (const p of ["left", "top", "width", "height"]) out[`${label}${i}.${p}`] = r[p]; });
    }
    const scroller = document.querySelector(".pm-app-scroll");
    return scroller ? { ...out, "scroller.scrollTop": scroller.scrollTop, "window.scrollY": window.scrollY } : null;
  };
  const figcase = window.figcase = { base: null, max: 0, what: "", frames: 0, running: false };
  const tick = () => {
    if (!figcase.running) return;
    const now = measure();
    const [dev, what] = now ? Object.keys(figcase.base).reduce((a, k) => (Math.abs(now[k] - figcase.base[k]) > a[0] ? [Math.abs(now[k] - figcase.base[k]), k] : a), [0, ""]) : [Infinity, "element count changed"];
    figcase.frames += 1; if (dev > figcase.max) Object.assign(figcase, { max: dev, what });
    requestAnimationFrame(tick);
  };
  figcase.startSampling = () => {
    if (!(figcase.base = measure())) throw new Error("no baseline: element counts differ");
    Object.assign(figcase, { max: 0, what: "", frames: 0, running: true }); requestAnimationFrame(tick);
  };
  figcase.stopSampling = () => { figcase.running = false; const { max, what, frames } = figcase; return { max, what, frames }; };
};

export async function runCases(page) {
  await page.setViewportSize({ width: 1100, height: 800 }); await page.evaluate(installSampler);
  const frames = n => page.evaluate(count => new Promise(done => { let left = count; const step = () => (--left > 0 ? requestAnimationFrame(step) : done()); requestAnimationFrame(step); }), n);
  const widths = () => page.$$eval(".pm-figure img", imgs => imgs.map(img => img.style.width));
  const all60 = list => list.length === 2 && list.every(w => w === "60%");
  const failures = [];
  for (const [format, source] of Object.entries(sources)) {
    await page.evaluate(([name, text]) => window.mountCustomPaper(name, text), [format, source]);
    await page.waitForFunction(() => { const imgs = [...document.querySelectorAll(".pm-figure img")]; return imgs.length === 2 && imgs.every(img => img.complete && img.naturalWidth > 0); });
    await page.evaluate(() => document.querySelectorAll(".pm-figure")[1].scrollIntoView({ block: "center" }));
    await frames(2);
    const widthsStart = await widths();
    const runStep = async (step, action) => {
      await page.evaluate(() => window.figcase.startSampling());
      try { await action(); await frames(6); } catch (error) { failures.push(`${format} ${step}: ${error.message.split("\n")[0]}`); }
      const { max, what, frames: sampled } = await page.evaluate(() => window.figcase.stopSampling());
      if (sampled < 3 || !(max <= 1)) failures.push(`${format} ${step}: max move ${max}px at ${what}, ${sampled} frames`);
    };
    const action = page.locator(".pm-figure").nth(1).locator(":scope > .pm-frame-action"); const dialog = page.locator(".pm-frame-source-editor[open]");
    const closed = () => page.locator(".pm-frame-source-editor").waitFor({ state: "detached" });
    await runStep("a focus", () => action.evaluate(el => el.focus({ preventScroll: true })));
    await runStep("b enter opens", async () => {
      await page.keyboard.press("Enter"); const text = await dialog.locator("textarea").inputValue();
      if (!text.includes("Second caption.") || text.includes("First caption.")) failures.push(`${format} b enter opens: wrong twin ${JSON.stringify(text.slice(0, 80))}`);
    });
    await runStep("c escape cancel", async () => { await page.keyboard.press("Escape"); await closed(); });
    await runStep("d click discard", async () => {
      const editorFocused = () => page.evaluate(() => document.activeElement?.matches(".pm-paper .ProseMirror"));
      const focusedBefore = await editorFocused();
      const point = await action.boundingBox();
      assert.ok(point, "the restored frame action has a mouse target");
      await page.mouse.move(point.x + point.width / 2, point.y + point.height / 2);
      await page.mouse.down();
      try {
        await frames(2);
        assert.equal(await editorFocused(), focusedBefore,
          "holding mousedown on the frame action does not refocus the contenteditable");
        const held = await action.boundingBox();
        assert.ok(held, "the frame action remains mounted while the mouse is held");
        assert.ok(Math.abs(held.y - point.y) <= 1, "mousedown keeps the frame action under the pointer");
      } finally {
        await page.mouse.up();
      }
      const input = dialog.locator("textarea"); await input.fill((await input.inputValue()).replace("Second caption.", "Discarded caption."));
      await dialog.getByRole("button", { name: "Discard draft" }).click(); await closed();
    });
    if ((await page.evaluate(() => window.currentText())) !== source || (await page.locator(".pm-app-recovery").count()) !== 0) failures.push(`${format} after c and d: source changed or recovery draft kept`);
    const widthsEnd = await widths();
    if (!all60(widthsStart) || JSON.stringify(widthsEnd) !== JSON.stringify(widthsStart) || !all60(widthsEnd)) failures.push(`${format} end: widths ${JSON.stringify(widthsStart)} -> ${JSON.stringify(widthsEnd)}`);
  }
  assert.deepEqual(failures, []);
}
