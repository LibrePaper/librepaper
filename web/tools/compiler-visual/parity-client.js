import { compilerPage } from "../../src/lib/compiler-visual/engine.js";
import { surface } from "../../src/lib/compiler-visual/surface.js";
import { validate } from "../../src/lib/compiler-visual/contract.js";
import { q2Draft } from "../../src/lib/compiler-visual/q2.js";

const now = () => performance.now();
const median = values => {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[Math.floor(sorted.length / 2)] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
};

const p95 = values => values.toSorted((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
// Page JS only. This excludes worker memory and the WASM linear heap.
const heap = () => performance.memory?.usedJSHeapSize ?? null;

// Use only known insertion offsets. Re-render a changed source every time.
export async function measure({ project, format, edits, image }) {
  const { main, texts } = project;
  const assets = image ? { "librepaper-icon.png": Uint8Array.from(atob(image.data), ch => ch.charCodeAt(0)) } : {};
  const digests = image ? { "librepaper-icon.png": image.digest } : {};
  const initialHeapBytes = heap();
  let at = texts[main].indexOf("Welcome to LibrePaper");
  if (at < 0) throw Error("Missing target");
  at += 3;
  let expected = texts[main], stats, first, route;
  const local = [], compile = [], reconcile = [];
  const previewOnly = format === "quarto";
  const editor = previewOnly ? null : surface(document.body, {
    onEdit({ file, from, to, insert }) {
      if (file !== main || from !== at || to !== at || insert !== "x") throw Error("Wrong write");
      texts[main] = texts[main].slice(0, from) + insert + texts[main].slice(to);
      return true;
    },
  });
  for (let i = 0; i <= edits; i++) {
    if (i) {
      expected = expected.slice(0, at) + "x" + expected.slice(at);
      if (editor) {
        const { from, to } = editor.view.state.selection;
        const start = now();
        if (!editor.edit(from, to, "x")) throw Error("Refused edit");
        local.push(now() - start);
      } else texts[main] = expected;
      if (texts[main] !== expected) throw Error("Unexpected source");
      at++;
    }
    const tree = { ...project, assets, digests };
    const start = now();
    const result = previewOnly ? { html: await q2Draft(main, tree), route: "q2" } : await compilerPage(tree);
    const rendered = now();
    if (!result?.html) throw Error("No compiler page");
    if (!i) first = rendered - start;
    else compile.push(rendered - start);
    route = result.route;
    const doc = new DOMParser().parseFromString(result.html, "text/html");
    const word = "Wel" + "x".repeat(i) + "come";
    if (!doc.body.textContent.includes(word)) throw Error("Stale preview");
    if (!editor) continue;
    const checked = validate(doc, result.map, project);
    editor.reconcile(doc, checked.runs, project);
    if (i) reconcile.push(now() - rendered);
    else {
      stats = checked.stats;
      if (!editor.selectSource(at)) throw Error("Cannot select target");
    }
    const selection = editor.getSelection();
    if (selection?.anchor !== at || selection.head !== at || !editor.view.state.doc.textContent.includes(word))
      throw Error("Lost caret or projected text");
  }
  const finalHeapBytes = heap();
  editor?.destroy();
  return { route, firstMs: first, warmMs: median(compile), localMs: previewOnly ? null : median(local),
    parseValidateReconcileMs: previewOnly ? null : median(reconcile), ...stats,
    initialHeapBytes, finalHeapBytes, ...(edits >= 20 ? {
      warmP95Ms: p95(compile), localP95Ms: previewOnly ? null : p95(local),
      parseValidateReconcileP95Ms: previewOnly ? null : p95(reconcile),
    } : {}) };
}
