import { dirname, relativePath, resolvePath } from "../completion/paths.js";

const BUNDLE_URL = "https://bundles.texyon.org/texlive2026.ttb";
/** @typedef {{viewport: [number, number], onTail: (pages: readonly import('@texyon/wasm').Page[]) => void}} TexyonPreview */
/** @typedef {{main: string, texts: Record<string, string>, assets?: Record<string, Uint8Array | ArrayBuffer>}} CompileTree */
/** @typedef {{key: string, ready: boolean, wake: (() => void) | null, promise: Promise<import('@texyon/wasm').TexyonEngine> | null}} Resident */
/** @type {Resident | undefined} */
let resident;
let generation = 0;
const superseded = () => Object.assign(new Error("Compile superseded"), { name: "Superseded" });

export async function cancel() {
  generation++;
  const old = resident;
  resident = undefined;
  old?.wake?.();
  if (old) {
    const engine = await old.promise?.catch(() => null);
    if (engine) { await engine.cancel().catch(() => {}); await engine.close(); }
  }
}

/**
 * @param {CompileTree} tree
 * @param {{project?: string, texyonPreview?: TexyonPreview}} options
 */
export async function compile(tree, { project, texyonPreview } = {}) {
  const ticket = ++generation;
  const current = () => { if (generation !== ticket) throw superseded(); };
  const directory = dirname(tree.main);
  const primary = relativePath(directory, tree.main);
  const key = JSON.stringify([project, tree.main]);
  if (resident?.key !== key) {
    const old = resident;
    resident = undefined;
    if (old) await (await old.promise?.catch(() => null))?.close();
    current();
    /** @type {Resident} */
    const state = { key, ready: false, wake: null, promise: null };
    state.promise = import("@texyon/wasm").then(({ TexyonEngine }) => TexyonEngine.create({
      primary, bundleUrl: BUNDLE_URL,
      onRecompileNeeded() { state.ready = true; state.wake?.(); },
      onLog(line) {
        if (/bundle ready:|could not load the bundle index/.test(line.message)) {
          state.ready = true; state.wake?.();
        }
      },
    }));
    resident = state;
  }
  const state = resident;
  let engine;
  try {
    engine = await state.promise;
  } catch (error) {
    if (resident === state) resident = undefined;
    current();
    throw error;
  }
  if (!engine) throw new Error("TeXyoN initialization did not finish");
  current();
  /** @type {import('@texyon/wasm').ProjectFiles} */
  const files = {};
  for (const [path, text] of Object.entries(tree.texts ?? {})) {
    const relative = relativePath(directory, path);
    files[relative] = relative.startsWith("../") ? new TextEncoder().encode(text) : text;
  }
  for (const [path, bytes] of Object.entries(tree.assets ?? {})) {
    files[relativePath(directory, path)] = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  }
  const start = performance.now();
  /** @param {[number, number] | undefined} viewport */
  const run = async (viewport) => {
    let result = await engine.compile(files, viewport);
    current();
    if (result.provisional) {
      if (!state.ready) await new Promise((resolve) => { state.wake = () => resolve(undefined); });
      state.wake = null;
      current();
      result = await engine.compile(files, viewport);
      current();
    }
    return result;
  };
  let result = await run(texyonPreview?.viewport);
  /** @type {Uint8Array | null} */
  let pdf = null;
  if (!texyonPreview && !result.aborted) {
    const exported = await engine.exportPdf();
    current();
    result = exported.result;
    pdf = exported.pdf;
  }
  const diagnostics = result.preview.diagnostics.map((d) => ({
    ...d, file: d.path ? resolvePath(directory, d.path) : null,
    path: d.path ? resolvePath(directory, d.path) : null,
  }));
  const ok = result.outcome !== "errors" && !Boolean(result.aborted) && !diagnostics.some((d) => d.severity === "error");
  if (texyonPreview && result.tailPending) {
    setTimeout(async () => {
      try {
        current();
        let tail;
        do {
          tail = await engine.continueTail();
          current();
          if (tail) texyonPreview.onTail?.(tail.preview.pages);
        } while (tail?.tailPending);
      } catch { /* A new compile or retirement owns the preview now. */ }
    }, 30);
  }
  return {
    ok, pdf: ok ? pdf : null,
    ...(texyonPreview ? { texyonPages: result.preview.pages } : {}),
    diagnostics, log: result.preview.log.join("\n"),
    seconds: (performance.now() - start) / 1000,
    provenance: { backend: "browser", engine: "texyon" }, compiledTree: tree,
  };
}
