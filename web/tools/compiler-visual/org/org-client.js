import { call } from "../../../src/lib/renderer-wasm.js";
import { compilerPage } from "../../../src/lib/compiler-visual/engine.js";
import { surface } from "../../../src/lib/compiler-visual/surface.js";
import { validate } from "../../../src/lib/compiler-visual/contract.js";
import { createCompilerEditor } from "../../../src/lib/compiler-visual/host.js";
import { orgTreeReady } from "../../../src/lib/source-trees.js";
import { expandOrgIncludes } from "../../../src/lib/org-include.js";
import { createAppEditor } from "../../../src/lib/compiler-visual/source/host.js";

const root = document.querySelector("#visual");
const main = "main.org";
const tree = (source, files = {}) => ({ main, active: main, texts: { ...files, [main]: source } });
const now = () => performance.now();
const tick = () => new Promise(resolve => requestAnimationFrame(resolve));
const stats = values => {
  values.sort((a, b) => a - b);
  const p = n => Number(values[Math.ceil(n * values.length) - 1].toFixed(3));
  return { median: p(.5), p95: p(.95) };
};

async function engine(url) {
  const bytes = await (await fetch(url)).arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes);
  return instance.exports;
}

// Isolate the full export from worker transport, validation and PM projection.
// The direct WASMs are measuring instruments, separate from the app's worker.
async function measure(source, files, edits, fixture) {
  const stock = await engine(window.LIBREPAPER_MODULES.org);
  const observer = await engine(import.meta.env.LP_COMPILER_VISUAL + "/org-probe.wasm");
  const pane = surface(root, { source, format: "org", onEdit: () => false });
  const samples = { stock: [], observer: [], worker: [], validate: [], reconcile: [] };
  const initial = performance.memory?.usedJSHeapSize;
  let peak = initial, equal = 0, workerEqual = 0, coverage, cold, words;
  try {
    for (let i = 0; i <= edits; i++) {
      // Every warm request has a new source, preventing draft-cache hits.
      const project = tree(i ? source + "\n\nRevision " + i + ".\n" : source, files);
      await orgTreeReady(project.texts[main]);
      const input = expandOrgIncludes(project).texts[main];
      const timing = {};
      const render = (wasm, method, field) => {
        const start = now();
        const reply = call(wasm, method, input, "");
        timing[field] = now() - start;
        if (!reply.ok) throw Error(JSON.stringify(reply.diagnostics));
        return reply.text;
      };
      const html = render(stock, "compile", "stock");
      if (render(observer, "compile_with_provenance", "observer") === html) equal++;
      const start = now();
      const page = await compilerPage(project, "");
      timing.worker = now() - start;
      if (!page?.map) throw Error("Org worker returned no source map");
      if (page.html === html) workerEqual++;
      const parse = now();
      const doc = new DOMParser().parseFromString(page.html, "text/html");
      const result = validate(doc, page.map, project);
      const projected = now();
      pane.reconcile(doc, result.runs, project);
      timing.validate = projected - parse;
      timing.reconcile = now() - projected;
      if (!i) {
        // Check both repeated tokens against independently known fixture positions.
        const runs = [...result.runs.values()].flat().filter(run => run.editable);
        const covers = (pos, length) => runs.some(run =>
          run.file === main && run.from <= pos && run.to >= pos + length);
        if (fixture === "unicode" && (!covers(source.indexOf("Apple"), 5) ||
            !covers(source.lastIndexOf("Apple"), 5))) throw Error("Lost editable Apple after CRLF");
        if (fixture === "include") {
          const from = source.indexOf("#+INCLUDE");
          const to = source.indexOf("After child");
          if (!covers(0, 6) || !covers(to, 5) ||
              runs.some(run => run.file !== main || run.to > from && run.from < to))
            throw Error("Incorrect active ranges around Org include");
        }
        cold = timing;
        coverage = result.stats;
        words = observer.provenance_len();
      } else for (const key in samples) samples[key].push(timing[key]);
      peak = Math.max(peak, performance.memory?.usedJSHeapSize);
    }
    return { equal, workerEqual, total: edits + 1, coverage, sidecarBytes: words * 4, cold,
      warm: Object.fromEntries(Object.entries(samples).map(([key, values]) => [key, stats(values)])),
      memory: { initial, sampledPeak: peak, end: performance.memory?.usedJSHeapSize,
        stockLinearBytes: stock.memory.buffer.byteLength, observerLinearBytes: observer.memory.buffer.byteLength } };
  } finally { pane.destroy(); }
}

let editor, source, fallback, revision;
async function mount(mode, text, files = {}) {
  editor?.destroy();
  root.replaceChildren();
  fallback = false;
  source = text;
  revision = 0;
  const start = now();
  if (!await orgTreeReady(source)) throw Error("Org syntax unavailable");
  const create = mode === "compiler" ? createCompilerEditor : createAppEditor;
  editor = create(root, {
    source, format: "org", labels: { document: main }, project: () => tree(source, files),
    onChange(plan) {
      if (plan.baseSource !== source) throw Error("Stale binding");
      return { source: source = plan.source, revision: ++revision };
    },
    onUndo: () => false, onRedo: () => false, onSelect() {}, active: () => true,
    onSource() { fallback = true; },
  });
  while (!editor.canRunCommands() && !fallback && now() - start < 10000) await tick();
  if (fallback || !editor.canRunCommands()) throw Error("No editable projection");
  return now() - start;
}

async function typing(mode, text, files, pos, count) {
  const mountMs = await mount(mode, text, files);
  if (!editor.selectSource(pos, pos, true) || editor.getSourceSelection()?.head !== pos)
    return { mountMs, blocked: true };
  const times = [];
  for (let i = 0; i < count; i++) {
    const view = editor.view;
    const start = now();
    view.dispatch(view.state.tr.insertText("x"));
    times.push(now() - start);
    if (source !== text.slice(0, pos) + "x".repeat(i + 1) + text.slice(pos))
      return { mountMs, blocked: source === text.slice(0, pos) + "x".repeat(i) + text.slice(pos), mismatchAt: i };
  }
  return { mountMs, localDispatch: stats(times), caret: editor.getSourceSelection()?.head === pos + count };
}

window.orgBench = { mount, measure, typing, source: () => source,
  command: command => editor.command(command), ready: () => !fallback && editor.canRunCommands() };
