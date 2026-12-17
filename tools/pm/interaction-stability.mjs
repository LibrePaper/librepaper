import assert from "node:assert/strict";

// Spec section 8: heading edits, figure overlays and Vim moves may not move visible content by more than 1 CSS px.
const TITLE = "Results heading";
const ABOVE = "Above anchor paragraph.";
const BETWEEN = "Between anchor paragraph.";
const BELOW = "Below anchor paragraph.";
const CAPTION = "Original caption.";
const NEW_CAPTION = "Replaced caption.";

// Native syntax per format. wide and narrow are the width arguments that figure() embeds.
const formats = {
  latex: {
    wrap: body => `\\documentclass{article}\n\\begin{document}\n\n${body}\n\n\\end{document}`,
    heading: (level, text) => `\\${level === 2 ? "subsection" : "subsubsection"}{${text}}`,
    figure: (caption, width) => `\\begin{figure}\n\\includegraphics[width=${width}]{plot.pdf}\n\\caption{${caption}}\n\\end{figure}`,
    equation: () => `\\begin{equation}\nE = mc^2\n\\end{equation}`,
    table: () => String.raw`\begin{tabular}{ll}
Name & Value \\
Alpha & 1 \\
Beta & 2 \\
\end{tabular}`,
    wide: ".6\\linewidth", narrow: ".4\\linewidth",
  },
  typst: {
    wrap: body => body,
    heading: (level, text) => `${"=".repeat(level)} ${text}`,
    figure: (caption, width) => `#figure(image("plot.svg", width: ${width}), caption: [${caption}])`,
    equation: () => "$ E = m c^2 $",
    table: () => "#table(columns: 2, [Name], [Value], [Alpha], [1], [Beta], [2])",
    wide: "60%", narrow: "40%",
  },
  markdown: {
    wrap: body => body,
    heading: (level, text) => `${"#".repeat(level)} ${text}`,
    figure: (caption, width) => `![${caption}](plot.svg){width=${width}}`,
    equation: () => "$$\nE = mc^2\n$$",
    table: () => "| Name | Value |\n| --- | --- |\n| Alpha | 1 |\n| Beta | 2 |",
    wide: "60%", narrow: "40%",
  },
};
formats.quarto = { ...formats.markdown, wrap: body => `---\ntitle: Figure layout\nformat: html\n---\n\n${body}` };

const filler = (from, count) => Array.from({ length: count }, (_, i) => `Filler paragraph ${from + i} with enough words to occupy a line of the page.`);
const pristineSource = format => {
  const f = formats[format];
  return f.wrap([...filler(1, 8), ABOVE, f.heading(2, TITLE), BETWEEN, f.figure(CAPTION, f.wide), BELOW,
    f.equation(), f.table(), ...filler(9, 20)].join("\n\n"));
};

// Runs in the page: compares tracked boxes and scroll with a baseline on every animation frame.
function installSampler() {
  const read = specs => {
    const values = { "scroller.scrollTop": document.querySelector(".pm-app-scroll")?.scrollTop ?? NaN, "window.scrollY": window.scrollY };
    for (const { name, selector, text, props } of specs) {
      const el = [...document.querySelectorAll(selector)].find(node => !text || node.textContent.includes(text));
      if (el) for (const prop of props) values[`${name}.${prop}`] = el.getBoundingClientRect()[prop];
    }
    return values;
  };
  // The scroller rect intersected with the window viewport: the band a target must sit in to count as visible.
  window.pmVisibleBand = () => {
    const rect = document.querySelector(".pm-app-scroll").getBoundingClientRect();
    return { top: Math.max(rect.top, 0), bottom: Math.min(rect.bottom, window.innerHeight) };
  };
  const sampler = window.pmSampler = { running: false, base: {}, specs: [], max: 0, what: "", frames: 0, tops: [] };
  const tick = () => {
    if (!sampler.running) return;
    const now = read(sampler.specs);
    sampler.frames += 1;
    sampler.tops.push(now["scroller.scrollTop"]);
    for (const [key, value] of Object.entries(sampler.base)) {
      const dev = Number.isFinite(now[key]) ? Math.abs(now[key] - value) : Infinity; // A missing element is a failure.
      if (dev > sampler.max) Object.assign(sampler, { max: dev, what: key });
    }
    requestAnimationFrame(tick);
  };
  sampler.start = specs => {
    const base = read(specs);
    const keys = [...specs.flatMap(({ name, props }) => props.map(prop => `${name}.${prop}`)), "scroller.scrollTop"];
    const absent = keys.filter(key => !Number.isFinite(base[key]));
    if (absent.length) throw new Error(`no baseline for ${absent.join(", ")}`);
    Object.assign(sampler, { specs, base, max: 0, what: "", frames: 0, tops: [], running: true });
    requestAnimationFrame(tick);
  };
  sampler.stop = () => { sampler.running = false; const { max, what, frames, tops } = sampler; return { max, what, frames, tops }; };
  window.pmBoxes = read;
}

const frames = (page, count) => page.evaluate(n => new Promise(done => { let left = n; const step = () => (--left > 0 ? requestAnimationFrame(step) : done()); requestAnimationFrame(step); }), count);
const closeDialogs = page => page.evaluate(() => {
  for (const dialog of document.querySelectorAll(".pm-frame-source-editor, dialog.pm-object-editor")) { if (dialog.open) dialog.close(); dialog.remove(); }
});
const BOX = ["left", "top", "width", "height"];
const box = (name, selector, text, props = BOX) => ({ name, selector, text, props });
const tracked = {
  above: box("above", ".ProseMirror p", ABOVE),
  between: box("between", ".ProseMirror p", BETWEEN),
  below: box("below", ".ProseMirror p", BELOW),
  heading: box("heading", ".ProseMirror h2, .ProseMirror h3", TITLE),
  figure: box("figure", ".ProseMirror .pm-figure"),
  caption: box("caption", ".ProseMirror .pm-caption"),
  equation: box("equation", ".ProseMirror .pm-display-math-frame"),
  table: box("table", ".ProseMirror .pm-table-frame"),
};
const everything = Object.values(tracked);
const visibleSpecs = ["above", "heading", "between", "figure", "below"].map(name => ({ ...tracked[name], props: ["top", "bottom"] }));
const state = page => page.evaluate(() => {
  const selection = document.querySelector(".pm-paper").pmEditor.state.selection;
  return { from: selection.from, label: selection.node ? selection.node.type.name : selection.$head.parent.textContent };
});
// Presses key until a stop's label contains the target text; returns every stop visited.
async function walk(page, key, until) {
  const seen = [await state(page)];
  while (!seen.at(-1).label.includes(until) && seen.length < 60) { await page.keyboard.press(key); seen.push(await state(page)); }
  return seen;
}
// Samples while run() acts; null when the action threw (the failure is recorded by the caller).
async function sampleStep(page, failures, label, specs, run) {
  let failed = false;
  try {
    await page.evaluate(list => window.pmSampler.start(list), specs);
    await run();
    await frames(page, 6);
  } catch (error) {
    failed = true;
    failures.push(`${label} ${error.message.split("\n")[0]}`);
    await closeDialogs(page);
  }
  const sample = await page.evaluate(() => window.pmSampler.stop());
  return failed ? null : sample;
}
function stillCheck(failures, label, sample) {
  if (!sample) return;
  if (sample.frames < 3) failures.push(`${label} only ${sample.frames} frames sampled`);
  if (!(sample.max <= 1)) failures.push(`${label} max move ${sample.max}px at ${sample.what}, ${sample.frames} frames`);
}

async function checkFormat(page, format, failures) {
  const f = formats[format];
  const pristine = pristineSource(format);
  const label = step => `${format} ${step}:`;
  const occurrences = (source, text) => source.split(text).length - 1;
  // Derives the expected source from the live starting source; a target not present exactly once skips the step.
  const deriveEdit = (step, source, from, to) => {
    const count = occurrences(source, from);
    if (count !== 1) { failures.push(`${label(step)} expected text occurs ${count} times in the starting source, not once; step skipped`); return null; }
    return source.replace(from, to);
  };
  const current = () => page.evaluate(() => window.currentText());
  const expectSource = async (step, expected) => {
    if ((await current()) !== expected) failures.push(`${label(step)} source is not the expected edit`);
  };
  const mount = async keys => {
    await page.evaluate(([name, text, mode]) => window.mountCustomPaper(name, text, mode), [format, pristine, keys]);
    await page.locator(".pm-paper .ProseMirror").waitFor({state: "visible"});
    // Pin the mounted host to the window height so the scroller is bounded.
    await page.evaluate(() => { const host = document.querySelector(".pm-app-pane")?.closest("main"); if (host) host.style.height = "100vh"; });
  };
  const settle = async () => {
    await page.waitForFunction(() => { const img = document.querySelector(".ProseMirror .pm-figure img"); return Boolean(img?.complete && img.naturalWidth > 0); });
    if (format === "typst") {
      // Typst's initial source fallback is visible before the asynchronous
      // compiler installs MathML. Geometry interactions require the rendered
      // fixture; late-result anchoring is exercised independently.
      await page.locator(".ProseMirror .pm-display-math math").waitFor({ state: "attached" });
    }
    await page.evaluate(() => document.fonts.ready);
  };
  const scrollTop = () => page.evaluate(() => document.querySelector(".pm-app-scroll").scrollTop);
  // Preconditions first, then the above paragraph 60px below the scroller top, then every target must be in the visible band.
  const arrange = async () => {
    await settle();
    const geometry = await page.evaluate(() => { const s = document.querySelector(".pm-app-scroll"); return { client: s.clientHeight, overflow: s.scrollHeight - s.clientHeight, inner: window.innerHeight }; });
    if (!(geometry.client <= geometry.inner && geometry.overflow >= 200)) throw new Error(`precondition: scroller is not bounded (clientHeight ${geometry.client}, window ${geometry.inner}, overflow ${geometry.overflow}px)`);
    const place = () => page.evaluate(needle => {
      const s = document.querySelector(".pm-app-scroll");
      const p = [...document.querySelectorAll(".ProseMirror p")].find(node => node.textContent.includes(needle));
      return p.getBoundingClientRect().top - s.getBoundingClientRect().top;
    }, ABOVE);
    await page.evaluate(needle => {
      const s = document.querySelector(".pm-app-scroll");
      const p = [...document.querySelectorAll(".ProseMirror p")].find(node => node.textContent.includes(needle));
      s.scrollTop += p.getBoundingClientRect().top - s.getBoundingClientRect().top - 60;
    }, ABOVE);
    await frames(page, 2);
    const offset = await place();
    if (Math.abs(offset - 60) > 1) throw new Error(`precondition: above paragraph is ${offset}px below the scroller top, not 60px`);
    const hidden = await page.evaluate(list => {
      const boxes = window.pmBoxes(list);
      const band = window.pmVisibleBand();
      return list.map(spec => spec.name).filter(name => !(boxes[`${name}.top`] >= band.top && boxes[`${name}.bottom`] <= band.bottom));
    }, visibleSpecs);
    if (hidden.length) throw new Error(`not visible before measuring: ${hidden.join(", ")}`);
  };
  const pencil = page.locator(".pm-figure").first().locator(":scope > .pm-frame-action");
  const overlay = page.locator(".pm-frame-source-editor");
  const editOverlay = async edit => {
    await pencil.click();
    await overlay.waitFor();
    const input = overlay.locator("textarea");
    await input.fill(edit(await input.inputValue()));
    await page.keyboard.press("Control+Enter");
    await overlay.waitFor({ state: "detached" });
    await settle();
  };
  const headingHeight = () => page.evaluate(title => [...document.querySelectorAll(".ProseMirror h2, .ProseMirror h3")].find(node => node.textContent.includes(title))?.getBoundingClientRect().height ?? null, TITLE);

  // Default keys. Headings have no pencil and no source overlay here: frame actions exist only on figures and containers, so headings are edited inline and through the toolbar.
  await mount("default");
  await arrange();
  const titled = TITLE + "ZQ";
  const after1 = pristine.replace(f.heading(2, TITLE), f.heading(2, titled));
  let headingBefore = null;
  // Step 1 tracks above, between, figure, below and scroll.
  const s1 = await sampleStep(page, failures, label("1 heading text"), [tracked.above, tracked.between, tracked.figure, tracked.below], async () => {
    headingBefore = await headingHeight();
    assert.equal(await page.evaluate(([needle, offset]) => window.caretAt(needle, offset), [TITLE, TITLE.length]), true);
    await page.keyboard.type("ZQ");
  });
  stillCheck(failures, label("1 heading text"), s1);
  if ((await headingHeight()) !== headingBefore) failures.push(`${label("1 heading text")} heading wrapped or resized`);
  await expectSource("1 heading text", after1);

  // Step 2 tracks only above and scroll. The title is accepted with or without step 1's letters.
  const start2 = await current();
  const titleNow = [titled, TITLE].find(text => occurrences(start2, f.heading(2, text)) === 1) ?? TITLE;
  const after2 = deriveEdit("2 heading level", start2, f.heading(2, titleNow), f.heading(3, titleNow));
  if (after2 !== null) {
    const s2 = await sampleStep(page, failures, label("2 heading level"), [tracked.above], () => page.locator('.pm-app-toolbar select').selectOption('h3'));
    stillCheck(failures, label("2 heading level"), s2);
    await expectSource("2 heading level", after2);
  }

  // Step 3 tracks everything; Escape must leave the source byte-identical.
  const start3 = await current();
  const s3 = await sampleStep(page, failures, label("3 escape cancel"), everything, async () => {
    await pencil.click();
    await overlay.waitFor();
    await page.keyboard.press("Escape");
    await overlay.waitFor({ state: "detached" });
  });
  stillCheck(failures, label("3 escape cancel"), s3);
  await expectSource("3 escape cancel", start3);

  // Step 4 tracks everything except the caption's left and width.
  const start4 = await current();
  const after4 = deriveEdit("4 caption", start4, CAPTION, NEW_CAPTION);
  if (after4 !== null) {
    const s4 = await sampleStep(page, failures, label("4 caption"), [tracked.above, tracked.heading, tracked.between, tracked.figure, tracked.below, { ...tracked.caption, props: ["top", "height"] }], () => editOverlay(text => text.replace(CAPTION, NEW_CAPTION)));
    stillCheck(failures, label("4 caption"), s4);
    await expectSource("4 caption", after4);
  }

  // Step 5 tracks only above and scroll; the figure and content below may move.
  const start5 = await current();
  const after5 = deriveEdit("5 width", start5, f.wide, f.narrow);
  if (after5 !== null) {
    const s5 = await sampleStep(page, failures, label("5 width"), [tracked.above], () => editOverlay(text => text.replace(f.wide, f.narrow)));
    stillCheck(failures, label("5 width"), s5);
    await expectSource("5 width", after5);
  }

  // A decoded image arriving after selection must not shift the figure or
  // displace the user's caret. Use data URLs so this is deterministic offline.
  await mount("default");
  const lateImage = await page.evaluate(caption => {
    const figure = [...document.querySelectorAll(".ProseMirror .pm-figure")].find(node => node.textContent.includes(caption));
    const img = figure?.querySelector("img");
    if (!img) return null;
    const svg = (width, height) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="steelblue"/></svg>`)}`;
    img.src = svg(3, 1);
    return { loaded: svg(1200, 400), resized: svg(900, 500) };
  }, CAPTION);
  if (!lateImage) throw new Error(`${format}: missing figure image for late-load stability case`);
  await page.waitForFunction(() => {
    const img = document.querySelector(".ProseMirror .pm-figure img");
    return Boolean(img?.complete && img.naturalWidth === 3);
  });
  await arrange();
  const imageSelection = await page.evaluate(needle => {
    const pm = document.querySelector(".pm-paper").pmEditor;
    let textPos = null;
    pm.state.doc.descendants((node, at) => {
      if (textPos == null && node.isText && node.text.includes(needle)) textPos = at + node.text.indexOf(needle) + 3;
    });
    if (textPos == null) return null;
    const TextSelection = pm.state.selection.constructor;
    pm.dispatch(pm.state.tr.setSelection(TextSelection.create(pm.state.doc, textPos)));
    pm.focus();
    return { head: pm.state.selection.head, paragraph: pm.state.selection.$head.parent.textContent };
  }, BETWEEN);
  if (!imageSelection) throw new Error(`${format}: could not place caret beside late-loading figure`);
  const imageSample = await sampleStep(page, failures, label("8 late image load"), visibleSpecs, async () => {
    await page.locator(".ProseMirror .pm-figure img").evaluate((img, src) => { img.src = src; }, lateImage.loaded);
    await page.waitForFunction(() => {
      const img = document.querySelector(".ProseMirror .pm-figure img");
      return Boolean(img?.complete && img.naturalWidth === 1200);
    });
  });
  stillCheck(failures, label("8 late image load"), imageSample);
  // A changed aspect ratio legitimately moves the caption and following
  // text. Check the unaffected anchors and the active line above the image.
  const resize = await sampleStep(page, failures, label("8 changed aspect ratio"),
    [tracked.above, tracked.between, { ...tracked.figure, props: ["top"] }], async () => {
      await page.locator(".ProseMirror .pm-figure img").evaluate(async (img, src) => {
        img.src = src;
        await img.decode();
      }, lateImage.resized);
    });
  stillCheck(failures, label("8 changed aspect ratio"), resize);
  const selectionAfterImage = await page.evaluate(() => {
    const selection = document.querySelector(".pm-paper").pmEditor.state.selection;
    return { head: selection.head, paragraph: selection.$head.parent.textContent };
  });
  if (selectionAfterImage.head !== imageSelection.head || selectionAfterImage.paragraph !== imageSelection.paragraph) {
    failures.push(`${label("8 late image load")} changed text selection`);
  }
  await expectSource("8 late image load", pristine);

  // Step 9 selects a visible display equation, opens its native source editor,
  // and cancels without moving nearby content or changing source.
  await mount("default");
  await arrange();
  const equation = page.locator(".ProseMirror .pm-display-math-frame");
  await equation.waitFor({ state: "visible" });
  await equation.scrollIntoViewIfNeeded();
  await frames(page, 3);
  const equationBand = await page.evaluate(() => {
    const rect = document.querySelector(".pm-display-math-frame").getBoundingClientRect();
    const band = window.pmVisibleBand();
    return rect.top >= band.top && rect.bottom <= band.bottom;
  });
  if (!equationBand) failures.push(`${label("9 equation cancel")} equation is not visible before selection`);
  const equationSample = await sampleStep(page, failures, label("9 equation cancel"),
    [tracked.above, tracked.heading, tracked.between, tracked.figure, tracked.equation, tracked.table, tracked.below], async () => {
      await equation.click();
      const sourceDialog = page.locator("dialog.pm-object-editor[open]");
      await sourceDialog.waitFor();
      await sourceDialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await sourceDialog.waitFor({ state: "detached" });
    });
  stillCheck(failures, label("9 equation cancel"), equationSample);
  await expectSource("9 equation cancel", pristine);

  // Step 10 focuses one table cell and moves to its neighbor with Tab. The
  // surrounding layout, scroll position, and native source remain unchanged.
  const firstCell = page.locator(".ProseMirror .pm-table-frame table td").filter({ hasText: "Alpha" }).first();
  await firstCell.waitFor({ state: "visible" });
  await firstCell.scrollIntoViewIfNeeded();
  await frames(page, 3);
  const tableSample = await sampleStep(page, failures, label("10 table cell navigation"),
    [tracked.above, tracked.heading, tracked.between, tracked.figure, tracked.equation, tracked.table, tracked.below], async () => {
      await firstCell.click();
      await page.keyboard.press("Tab");
      const selectedCell = await page.evaluate(() => {
        const pm = document.querySelector(".pm-paper").pmEditor;
        for (let depth = pm.state.selection.$head.depth; depth > 0; depth--) {
          const node = pm.state.selection.$head.node(depth);
          if (node.type.name === "table_cell") return node.textContent;
        }
        return null;
      });
      assert.equal(selectedCell, "1", "Tab moves from Alpha to its neighboring value cell");
    });
  stillCheck(failures, label("10 table cell navigation"), tableSample);
  await expectSource("10 table cell navigation", pristine);

  // Vim keys on the pristine source. Step 6 tracks everything: every target is already visible.
  await mount("vim");
  await arrange();
  let down = [], up = [], counted = null;
  const s6 = await sampleStep(page, failures, label("6 vim j/k"), everything, async () => {
    assert.equal(await page.evaluate(needle => window.caretAt(needle), ABOVE), true);
    await page.keyboard.press("Escape");
    down = await walk(page, "j", BELOW);
    up = await walk(page, "k", ABOVE);
    await page.keyboard.press("3");
    await page.keyboard.press("j");
    counted = await state(page);
  });
  stillCheck(failures, label("6 vim j/k"), s6);
  if (s6) {
    const forward = (steps, sign) => steps.slice(1).every((step, i) => sign * (step.from - steps[i].from) > 0);
    if (!down.at(-1).label.includes(BELOW)) failures.push(`${label("6 vim j/k")} j did not reach the below paragraph`);
    if (!forward(down, 1)) failures.push(`${label("6 vim j/k")} j did not move strictly forwards`);
    if (!forward(up, -1)) failures.push(`${label("6 vim j/k")} k did not move strictly backwards`);
    if (!(counted.from > up.at(-1).from)) failures.push(`${label("6 vim j/k")} 3j did not move forwards`);
    if (!down.some(step => step.label.includes(TITLE)) || !down.some(step => step.label.includes(BETWEEN))) failures.push(`${label("6 vim j/k")} j skipped the heading or the between paragraph`);
    // Vim reaches the figure either as a node selection or on its caption text, since the figure is not an atom.
    if (!down.some(step => step.label === "figure" || step.label.includes(CAPTION))) failures.push(`${label("6 vim j/k")} j never reached the figure (node selection or caption)`);
  }
  await expectSource("6 vim j/k", pristine);

  // Step 7 tracks scroll only. 60j must scroll, end with the caret inside the visible band, and never bounce back.
  let before = 0;
  const s7 = await sampleStep(page, failures, label("7 vim count scroll"), [], async () => {
    assert.equal(await page.evaluate(needle => window.caretAt(needle), ABOVE), true);
    await page.keyboard.press("Escape");
    before = await scrollTop();
    for (const key of ["6", "0", "j"]) await page.keyboard.press(key);
  });
  if (s7) {
    const end = await scrollTop();
    const dir = Math.sign(end - before);
    let peak = before, bounce = 0;
    for (const top of s7.tops) {
      if (dir * (top - peak) >= 0) peak = top;
      else bounce = Math.max(bounce, dir * (peak - top));
    }
    if (dir <= 0) failures.push(`${label("7 vim count scroll")} scroll did not move down (${before} -> ${end})`);
    if (!(bounce <= 1)) failures.push(`${label("7 vim count scroll")} scroll bounced back by ${bounce}px`);
    const inside = await page.evaluate(() => {
      const pm = document.querySelector(".pm-paper").pmEditor;
      const caret = pm.coordsAtPos(pm.state.selection.head);
      const band = window.pmVisibleBand();
      return caret.top >= band.top && caret.bottom <= band.bottom;
    });
    if (!inside) failures.push(`${label("7 vim count scroll")} caret is outside the visible band`);
  }
}

export async function runCases(page) {
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.evaluate(installSampler);
  const margin = await page.evaluate(() => { const old = document.body.style.margin; document.body.style.margin = "0"; return old; });
  const failures = [];
  try {
    for (const format of Object.keys(formats)) {
      await checkFormat(page, format, failures).catch(async error => {
        failures.push(`${format}: ${error.message.split("\n")[0]}`);
        await closeDialogs(page);
      });
    }
  } finally {
    await page.evaluate(old => { document.body.style.margin = old; }, margin);
  }
  assert.deepEqual(failures, []);
}
