import { validate } from "../../src/lib/compiler-visual/contract.js";
import { compilerPage } from "../../src/lib/compiler-visual/engine.js";

const worker = new Worker("/corpus-probe-worker.js", { type: "module" });
const encoder = new TextEncoder();
function probe(input) {
  return new Promise(resolve => {
    worker.onmessage = ({ data }) => resolve(data);
    worker.onerror = worker.onmessageerror = () => resolve({ stage: "worker", error: "worker-failed" });
    worker.postMessage(input);
  });
}

export async function measure(project, metadata, editor) {
  const { html, ...raw } = await probe({ project, metadata });
  const result = html === undefined ? raw : { ...raw, htmlBytes: encoder.encode(html).length };
  if (!editor) return result;

  const start = performance.now();
  let page;
  try {
    page = await compilerPage(project);
  } catch {
    return { ...result, editorMs: performance.now() - start, editor: "compile-failed" };
  }
  result.editorMs = performance.now() - start;
  if (!page?.map || typeof page.html !== "string") return { ...result, editor: "missing-map" };
  const validation = performance.now();
  const doc = new DOMParser().parseFromString(page.html, "text/html");
  const { stats, runs } = validate(doc, page.map, project);
  const active = project.active ?? project.main;
  let writableRuns = 0;
  let wrongRange = 0;
  for (const [node, list] of runs) {
    for (const run of list) {
      if (!run.editable) continue;
      writableRuns++;
      if (run.file !== active ||
          node.data.slice(run.start, run.end) !== project.texts[active].slice(run.from, run.to)) wrongRange++;
    }
  }
  return { ...result, editor: "mapped", ...(html === undefined ? {} : { editorRawParity: page.html === html }),
    validationMs: performance.now() - validation, writableRuns, wrongRange, ...stats };
}
