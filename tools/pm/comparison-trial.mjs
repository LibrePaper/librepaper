/** Common Chromium input measurement, independent of the editor implementation. */
export async function runTrial(page, format, source, { keys = 20, warmup = 10, keyString = null, validate = null } = {}) {
  if (!Number.isSafeInteger(keys) || keys < 1 || !Number.isSafeInteger(warmup) || warmup < 0) throw new Error("Invalid trial key counts");
  if (keyString !== null && (typeof keyString !== "string" || !keyString.length || !/^[\x20-\x7e]+$/.test(keyString))) throw new Error("Invalid trial key string");
  const marker = "PERFEDITTARGET";
  const offset = source.indexOf(marker) + marker.length;
  if (offset < marker.length || source.indexOf(marker, offset) !== -1) throw new Error("Trial needs exactly one edit marker");
  const cdp = await page.context().newCDPSession(page);
  const exact = async typed => {
    await page.waitForFunction(text => {
      const trial = window.__comparisonSource;
      return window.readTrial() === trial.source.slice(0, trial.offset) + text + trial.source.slice(trial.offset);
    }, typed).catch(() => { throw new Error(`${format}: exact source verification failed`); });
  };
  let installed = false;
  try {
    const coldMs = await page.evaluate(async ({ format, source, offset }) => {
      for (const name of ["mountTrial", "selectTrial", "readTrial", "trialRoot", "trialScroller"]) {
        if (typeof window[name] !== "function") throw new Error("Missing trial adapter: " + name);
      }
      window.__comparisonSource = { source, offset };
      const start = performance.now();
      await window.mountTrial(format, source);
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (!window.trialRoot() || !window.trialScroller()) throw new Error("Trial layout elements missing");
      return performance.now() - start;
    }, { format, source, offset });
    await exact("");
    await page.evaluate(async offset => {
      if (await window.selectTrial(offset) === false) throw new Error("Trial cannot focus the edit marker");
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const root = window.trialRoot(), scroller = window.trialScroller();
      const geometry = () => {
        const nodes = [], walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let node, text = "";
        const needle = "Stable unaffected paragraph";
        let at = -1;
        while ((node = walker.nextNode())) {
          nodes.push({ node, from: text.length });
          text += node.textContent;
          at = text.indexOf(needle);
          if (at >= 0) break;
        }
        if (at < 0) throw new Error("Stable geometry anchor missing");
        const first = nodes.find(item => item.from + item.node.textContent.length > at);
        const end = at + needle.length;
        const last = nodes.find(item => item.from + item.node.textContent.length >= end);
        if (!first || !last) throw new Error("Stable geometry range missing");
        const range = document.createRange();
        range.setStart(first.node, at - first.from);
        range.setEnd(last.node, end - last.from);
        const rect = range.getBoundingClientRect(), style = getComputedStyle(first.node.parentElement);
        const column = first.node.parentElement.closest(".cm-line,p") || first.node.parentElement;
        const box = column.getBoundingClientRect(), columnStyle = getComputedStyle(column);
        const px = name => parseFloat(columnStyle[name]) || 0;
        const width = box.width - px("paddingLeft") - px("paddingRight") - px("borderLeftWidth") - px("borderRightWidth");
        const clip = scroller.getBoundingClientRect();
        if (rect.top < Math.max(0, clip.top) || rect.bottom > Math.min(innerHeight, clip.bottom) || rect.right <= Math.max(0, clip.left) || rect.left >= Math.min(innerWidth, clip.right)) throw new Error("Stable geometry anchor is not visible");
        const lineHeight = parseFloat(style.lineHeight);
        if (!(width > 0) || !Number.isFinite(lineHeight) || !rect.height) throw new Error("Stable geometry is not measurable");
        return { width, font: style.fontFamily + " " + style.fontSize + " " + style.fontWeight, fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight, anchorWidth: rect.width, lineHeight, top: rect.top, scroll: scroller.scrollTop };
      };
      const samples = [];
      const afterTask = start => new Promise(resolve => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => { const end = performance.now(); channel.port1.close(); channel.port2.close(); resolve([start, end]); };
        channel.port2.postMessage(0);
      });
      const listener = event => {
        if (!root.contains(event.target) && event.target !== root) return;
        if (event.inputType !== "insertText") return;
        const start = performance.now();
        const sample = { work: null, paint: null };
        samples.push(sample);
        const task = afterTask(start);
        requestAnimationFrame(async () => {
          const frame = afterTask(performance.now());
          const intervals = [await task, await frame].sort((a, b) => a[0] - b[0]);
          // Message delivery can trail the rAF callback: overlapping windows
          // represent the same work and must contribute only once.
          const [first, second] = intervals;
          sample.work = first[1] - first[0] + second[1] - Math.max(second[0], first[1]);
          if (second[1] < first[1]) sample.work = first[1] - first[0];
        });
        requestAnimationFrame(() => requestAnimationFrame(() => { sample.paint = performance.now() - start; }));
      };
      document.addEventListener("beforeinput", listener, true);
      window.__comparisonTrial = { samples, geometry, stop: () => document.removeEventListener("beforeinput", listener, true) };
    }, offset);
    installed = true;
    const baseline = await page.evaluate(() => window.__comparisonTrial.geometry());
    let typed = "", scrollShift = 0, blockShift = 0;
    for (let index = 0; index < warmup + keys; index++) {
      const letter = keyString === null ? String.fromCharCode(97 + index % 26) : keyString[index % keyString.length];
      await cdp.send("Input.insertText", { text: letter });
      typed += letter;
      await page.waitForFunction(count => {
        const samples = window.__comparisonTrial.samples;
        return samples.length === count && samples[count - 1].work !== null && samples[count - 1].paint !== null;
      }, index + 1).catch(() => { throw new Error(`${format}: missing input timing data at key ${index + 1}`); });
      await exact(typed);
      if (validate) await validate({ stage: "editing", insertedChars: typed.length });
      const current = await page.evaluate(() => window.__comparisonTrial.geometry());
      scrollShift = Math.max(scrollShift, Math.abs(current.scroll - baseline.scroll));
      blockShift = Math.max(blockShift, Math.abs(current.top - baseline.top));
    }
    const samples = await page.evaluate(() => window.__comparisonTrial.samples);
    const history = async (key, targetChars, direction) => {
      let previousChars = direction === "undo" ? typed.length : 0;
      for (let count = 0; count <= typed.length + 2; count++) {
        if (previousChars === targetChars) return true;
        await page.keyboard.press(key);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const chars = await page.evaluate(typed => {
          const { source, offset } = window.__comparisonSource;
          const actual = window.readTrial();
          const length = actual.length - source.length;
          if (length < 0 || length > typed.length) return null;
          return actual === source.slice(0, offset) + typed.slice(0, length) + source.slice(offset) ? length : null;
        }, typed);
        if (chars === previousChars) throw new Error(`${format}: ${direction} did not advance`);
        if (chars === null) throw new Error(`${format}: ${direction} changed source outside the edit stream`);
        previousChars = chars;
      }
      throw new Error(`${format}: ${direction} did not complete`);
    };
    const undo = await history("Control+z", 0, "undo");
    await exact("");
    if (validate) await validate({ stage: "undo", insertedChars: 0 });
    const redo = await history("Control+y", typed.length, "redo");
    await exact(typed);
    if (validate) await validate({ stage: "redo", insertedChars: typed.length });
    return { coldMs, workMs: samples.slice(warmup).map(sample => sample.work), paintMs: samples.slice(warmup).map(sample => sample.paint),
      geometry: { width: baseline.width, font: baseline.font, fontFamily: baseline.fontFamily, fontSize: baseline.fontSize, fontWeight: baseline.fontWeight, anchorWidth: baseline.anchorWidth, lineHeight: baseline.lineHeight, scrollShift, blockShift }, undo, redo };
  } finally {
    if (installed) await page.evaluate(() => { window.__comparisonTrial?.stop(); delete window.__comparisonTrial; delete window.__comparisonSource; }).catch(() => {});
    await cdp.detach();
  }
}
