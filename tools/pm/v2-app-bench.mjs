import { buildDocument, workloadTargets } from "./v2-workload.mjs";
import assert from "node:assert/strict";
const stats = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = q => Math.round(sorted[Math.ceil(q * sorted.length) - 1] * 100) / 100;
  return { count: sorted.length, p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) };
};
const timings = (frame, handler) => ({ frame: stats(frame), inputHandler: stats(handler) });
function documentFor(format) {
  const bytes = Number(process.env.LIBREPAPER_PM_V2_BYTES || 102400);
  assert.ok(Number.isInteger(bytes) && bytes > 0, "LIBREPAPER_PM_V2_BYTES must be a positive integer");
  if (process.env.LIBREPAPER_PM_V2_DENSE === "1") {
    const doc = buildDocument(format, bytes);
    return { ...doc, units: doc.paragraphs, ...workloadTargets(doc) };
  }
  const open = format === "latex" ? "\\documentclass{article}\n\\begin{document}\n\n" : "";
  const close = format === "latex" ? "\n\\end{document}\n" : "\n";
  let source = open, units = 0;
  do {
    const n = ++units, bold = format === "latex" ? "\\textbf{bold words}" : ["typst", "org"].includes(format) ? "*bold words*" : "**bold words**";
    const detail = n % 20 ? "" : format === "org" ? ", code ~x^2 + y~" : ", math $x^2 + y$";
    source += `Paragraph ${n} opens here with prose${detail} and ${bold} text that keeps going. This section describes a repeatable observation and the details that support it.\n\n`;
    source += `Plain ${n} stays here as ordinary text. Additional sentences explain the observation in familiar language. The measurements are described carefully so the next paragraph can develop their meaning.\n\n`;
  } while (source.length + close.length < bytes);
  const middle = Math.min(units, Math.max(20, Math.floor(units / 40) * 20));
  return { source: source + close, units, formulas: format === "org" ? 0 : Math.floor(units / 20), middle };
}
/** Opt-in real app Editor/CodeMirror/Loro host, not the standalone demo. */
export async function checkV2AppBench(page) {
  const results = [];
  const session = process.env.LIBREPAPER_PM_V2_SESSION === "1";
  const sequence = "Alpha, beta. ".repeat(25).slice(0, session ? 300 : 150);
  const warmup = "Warm words";
  const exact = async (expected) => {
    const result = await page.evaluate((expected) => {
      const source = window.currentText();
      return { ...(source === expected ? {} : { mismatch: source }), count: document.querySelectorAll(".pmv2-content").length };
    }, expected);
    if ("mismatch" in result) assert.equal(result.mismatch, expected);
    assert.equal(result.count, 1);
  };
  const formats = ["latex", "typst", "markdown", "quarto", "org"];
  const requested = process.env.LIBREPAPER_PM_V2_FORMAT;
  assert.equal(!requested || formats.includes(requested), true, "LIBREPAPER_PM_V2_FORMAT must name one supported format");
  for (const format of requested ? [requested] : formats) {
    const doc = documentFor(format);
    for (const kind of ["plain-interior", "rich-marker", "plain-end"]) {
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source: doc.source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      await page.waitForFunction(count => document.querySelectorAll(".pmv2-rendered-math").length === count, doc.formulas, { timeout: 300000 });
      const plain = doc.markers?.["plain-interior"] ?? `Plain ${doc.middle} stays here as ordinary`;
      const plainAt = doc.source.indexOf(plain);
      assert.ok(plainAt >= 0, "Plain benchmark paragraph missing");
      const marker = kind === "plain-end" ? doc.source.slice(plainAt, doc.source.indexOf("\n", plainAt))
        : kind === "plain-interior" ? plain : doc.markers?.[kind] ?? `Paragraph ${doc.middle} opens`;
      const offset = kind === "plain-interior" ? marker.length - 4 : marker.length;
      const point = await page.evaluate(async ({ marker, offset }) => {
        await document.fonts.ready;
        const view = document.querySelector(".pm-paper").pmV2.view;
        let pos = null;
        view.state.doc.descendants((node, at) => { if (pos == null && node.isText && node.text.includes(marker)) pos = at + node.text.indexOf(marker) + offset; });
        if (pos == null) throw new Error("App benchmark target missing");
        const { node } = view.domAtPos(pos), element = node.nodeType === 3 ? node.parentElement : node;
        element.scrollIntoView({ block: "center" });
        let previous = "", stable = 0;
        for (let frame = 0; stable < 3 && frame < 120; frame++) {
          await new Promise(resolve => requestAnimationFrame(resolve));
          const rect = element.getBoundingClientRect(), value = `${rect.top}/${rect.height}`;
          stable = value === previous ? stable + 1 : 0; previous = value;
        }
        if (stable < 3) throw new Error("App benchmark target did not settle");
        const rect = view.coordsAtPos(pos); return { x: rect.left, y: (rect.top + rect.bottom) / 2 };
      }, { marker, offset });
      await page.mouse.click(point.x, point.y);
      let expected = doc.source, caret = expected.indexOf(marker) + offset;
      for (const key of warmup) {
        await page.keyboard.type(key);
        expected = expected.slice(0, caret) + key + expected.slice(caret);
        caret++;
        await exact(expected);
      }
      await page.evaluate(() => {
        const view = document.querySelector(".pm-paper").pmV2.view, original = view.props.handleTextInput;
        if (!original) throw new Error("V2 input handler missing");
        const probe = { current: null, original, view, start: view.state.selection.from };
        probe.listener = event => {
          if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
          const record = { start: performance.now(), handlerMs: 0, calls: 0, beforeinput: 0, prevented: 0 };
          probe.current = record;
          record.done = new Promise(resolve => requestAnimationFrame(() => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => { channel.port1.close(); channel.port2.close(); resolve(performance.now() - record.start); };
            channel.port2.postMessage(null);
          }));
        };
        view.setProps({ handleTextInput(...args) {
          const start = performance.now();
          try { return original(...args); }
          finally { if (probe.current) { probe.current.handlerMs += performance.now() - start; probe.current.calls++; } }
        } });
        probe.beforeinput = event => {
          if (event.inputType !== "insertText" || !probe.current) return;
          probe.current.beforeinput++;
          if (event.defaultPrevented) probe.current.prevented++;
        };
        window.addEventListener("beforeinput", probe.beforeinput);
        window.addEventListener("keydown", probe.listener, true);
        window.__v2AppBench = probe;
      });
      const frame = [], handler = [];
      let beforeinput = 0, defaultPrevented = 0;
      try {
        for (const [sample, key] of [...sequence].entries()) {
          await page.keyboard.type(key);
          const timing = await page.evaluate(async () => {
            const record = window.__v2AppBench.current;
            if (!record) throw new Error("App benchmark keydown missing");
            const frameMs = await record.done;
            return { frameMs, handlerMs: record.handlerMs, calls: record.calls, beforeinput: record.beforeinput, prevented: record.prevented,
              selection: { from: window.__v2AppBench.view.state.selection.from, empty: window.__v2AppBench.view.state.selection.empty, start: window.__v2AppBench.start } };
          });
          expected = expected.slice(0, caret) + key + expected.slice(caret); caret++;
          await exact(expected);
          assert.equal(timing.calls, 1, "one native text handler measures the synchronous local edit");
          assert.deepEqual(timing.selection, { from: timing.selection.start + sample + 1, empty: true, start: timing.selection.start }, "visible PM caret advances once per ASCII key");
          frame.push(timing.frameMs); handler.push(timing.handlerMs);
          beforeinput += timing.beforeinput; defaultPrevented += timing.prevented;
        }
      } finally {
        await page.evaluate(() => {
          const probe = window.__v2AppBench;
          if (probe) { window.removeEventListener("keydown", probe.listener, true); window.removeEventListener("beforeinput", probe.beforeinput); probe.view.setProps({ handleTextInput: probe.original }); delete window.__v2AppBench; }
        });
      }
      results.push({ format, kind, ...(doc.markers ? { workload: "dense-shared", units: doc.units, formulas: doc.formulas } : {}), characters: doc.source.length, ...timings(frame, handler), insertTextBeforeinput: { count: beforeinput, defaultPrevented },
        ...(session ? { first50: timings(frame.slice(0, 50), handler.slice(0, 50)),
          last50: timings(frame.slice(-50), handler.slice(-50)) } : {}) });
    }
  }
  console.log(JSON.stringify({ v2AppBench: results, method: (process.env.LIBREPAPER_PM_V2_DENSE === "1" ? "Shared dense workload. " : "") + `Live Visual editor and Loro host; ${sequence.length} checked ASCII keys after ${warmup.length} checked warm-up keys. Frame latency: capture keydown to RAF+task, including frame scheduling. Input handler: synchronous handleTextInput including guarded source/host commit and projection, excluding earlier browser events and later layout/paint. Correctness reads outside timing; input instrumentation adds overhead. Nearest-rank percentiles; synthetic mostly-prose ASCII documents.` }));
  return results;
}
