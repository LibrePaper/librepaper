import { verifiedModuleBytes } from "../renderer-wasm.js";
import { dirname, relativePath, resolvePath } from "../completion/paths.js";

const BUNDLE_URL = "https://bundles.texyon.org/texlive2026.ttb";
/** @typedef {{viewport: [number, number], onTail: (pages: readonly import('@texyon/wasm').Page[], result?: {ok: boolean, diagnostics: any[], log: string}) => void}} TexyonPreview */
/** @typedef {{main: string, texts: Record<string, string>, assets?: Record<string, Uint8Array | ArrayBuffer>}} CompileTree */
/** @typedef {{key: string, bibliography?: import("@texyon/wasm").ProjectFiles[string], ready: boolean, wake: (() => void) | null, promise: Promise<import('@texyon/wasm').TexyonEngine> | null}} Resident */
/** @type {Resident | undefined} */
let resident;
let generation = 0;
/** @type {Promise<void> | null} */
let pendingTail = null;
/** @type {Map<string, {text: string, bytes: Uint8Array}>} */
const parentTexts = new Map();
let sourceDirectory = "";
const superseded = () => Object.assign(new Error("Compile superseded"), { name: "Superseded" });

export async function cancel() {
  generation++;
  pendingTail = null;
  parentTexts.clear();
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
  const waitingGeneration = generation;
  if (!texyonPreview) {
    await pendingTail;
    if (generation !== waitingGeneration) throw superseded();
  }
  pendingTail = null;
  const ticket = ++generation;
  const current = () => { if (generation !== ticket) throw superseded(); };
  const directory = dirname(tree.main);
  sourceDirectory = directory;
  const primary = relativePath(directory, tree.main);
  // Changing helper types can leave macros in the old .aux that the new
  // preamble no longer defines (for example when removing biblatex).
  const stem = tree.main.replace(/\.[^./]+$/, "");
  const supplied = (ext) => Object.hasOwn(tree.texts ?? {}, stem + ext) || Object.hasOwn(tree.assets ?? {}, stem + ext);
  const key = JSON.stringify([project, tree.main, supplied(".bbl"), supplied(".ind")]);
  if (resident?.key !== key) {
    const old = resident;
    resident = undefined;
    if (old) await (await old.promise?.catch(() => null))?.close();
    current();
    parentTexts.clear();
    /** @type {Resident} */
    const state = { key, ready: false, wake: null, promise: null };
    state.promise = import("@texyon/wasm").then(async ({ TexyonEngine }) => {
      const [moduleBytes, packBytes] = await Promise.all([
        verifiedModuleBytes(globalThis.LIBREPAPER_MODULES["texyon"]),
        verifiedModuleBytes(globalThis.LIBREPAPER_MODULES["texyon-pack.tar.gz"]),
      ]);
      const moduleUrl = URL.createObjectURL(new Blob([moduleBytes], { type: "application/wasm" }));
      const packUrl = URL.createObjectURL(new Blob([packBytes], { type: "application/gzip" }));
      try {
        return await TexyonEngine.create({
          moduleUrl, packUrl,
          primary, bundleUrl: BUNDLE_URL,
          onRecompileNeeded() { state.ready = true; state.wake?.(); },
          onLog(line) {
            if (/bundle ready:|could not load the bundle index/.test(line.message)) {
              state.ready = true; state.wake?.();
            }
          },
        });
      } finally {
        URL.revokeObjectURL(moduleUrl);
        URL.revokeObjectURL(packUrl);
      }
    });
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
    if (relative.startsWith("../")) {
      let cached = parentTexts.get(relative);
      if (cached?.text !== text) {
        cached = { text, bytes: new TextEncoder().encode(text) };
        parentTexts.set(relative, cached);
      }
      files[relative] = cached.bytes;
    } else files[relative] = text;
  }
  for (const [path, bytes] of Object.entries(tree.assets ?? {})) {
    files[relativePath(directory, path)] = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  }
  for (const path of parentTexts.keys()) if (!Object.hasOwn(files, path)) parentTexts.delete(path);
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
  /** @param {Awaited<ReturnType<typeof run>>} result */
  const settleReferences = async (result) => {
    for (let pass = 0; pass < 2 && !result.tailPending && !result.aborted &&
        result.outcome !== "errors" && !result.preview.diagnostics.some((d) => d.severity === "error"); pass++) {
      const messages = [...result.preview.log, ...result.preview.diagnostics.map((d) => d.message)].join("\n");
      if (!/(?:Label\(s\) may have changed\. Rerun to get cross-references right|Citation\(s\) may have changed\. Rerun to get citations correct)/.test(messages)) break;
      result = await run(undefined);
    }
    return result;
  };
  // A changed bibliography needs an end-to-end pass before the first
  // pages can resolve citations. A viewport pass can stop before the .bbl.
  const bibliography = files[primary.replace(/\.[^./]+$/, "") + ".bbl"];
  const refresh = bibliography != null && bibliography !== state.bibliography;
  let result = await run(refresh ? undefined : texyonPreview?.viewport);
  if (texyonPreview && !refresh && !result.tailPending) result = await settleReferences(result);
  /** @type {Uint8Array | null} */
  let pdf = null;
  if ((!texyonPreview || refresh) && !result.aborted && result.outcome !== "errors") {
    const exported = await engine.exportPdf();
    current();
    result = exported.result;
    if (!texyonPreview) pdf = exported.pdf;
  }
  /** @param {Awaited<ReturnType<typeof run>>} value */
  const outcome = (value) => {
    const diagnostics = value.preview.diagnostics.map((d) => ({
      ...d, file: d.path ? resolvePath(directory, d.path) : "",
      line: d.line ?? 0, column: d.line ? 1 : 0, end_line: d.line ?? 0, end_column: 0, hints: d.help ?? [],
      path: d.path ? resolvePath(directory, d.path) : null,
    }));
    const ok = value.outcome !== "errors" && !Boolean(value.aborted) && !diagnostics.some((d) => d.severity === "error");
    return { ok, diagnostics, log: value.preview.log.join("\n") };
  };
  const { ok, diagnostics, log } = outcome(result);
  if (ok) state.bibliography = bibliography;
  if (texyonPreview && result.tailPending) {
    pendingTail = new Promise((resolve) => setTimeout(resolve, 30)).then(async () => {
      try {
        current();
        let tail;
        do {
          tail = await engine.continueTail();
          current();
          if (tail && !tail.tailPending) tail = await settleReferences(tail);
          if (tail) {
            texyonPreview.onTail?.(tail.preview.pages, outcome(tail));
          }
        } while (tail?.tailPending);
      } catch (error) {
        if (generation !== ticket) return;
        const message = String(error?.message || error);
        texyonPreview.onTail?.([], { ok: false, diagnostics: [{ severity: "error", message, file: "", line: 0, column: 0, end_line: 0, end_column: 0, hints: [] }], log: message });
      }
    });
  }
  return {
    ok, pdf: ok ? pdf : null,
    ...(texyonPreview ? { texyonPages: result.preview.pages } : {}),
    diagnostics, log,
    seconds: (performance.now() - start) / 1000,
    provenance: { backend: "browser", engine: "texyon" }, compiledTree: tree,
  };
}

/** @param {string} path @param {number} line */
export async function forwardSearch(path, line) {
  const state = resident;
  const ticket = generation;
  const engine = await state?.promise;
  if (!engine || state !== resident || ticket !== generation) return null;
  const found = await engine.forwardSearch(relativePath(sourceDirectory, path), line);
  if (state !== resident || ticket !== generation || !found) return null;
  return { page: found.rect.pageIndex + 1, x: found.rect.hBp, y: found.rect.vBp };
}

/** @param {{page: number, x: number, y: number}} point */
export async function backwardSearch(point) {
  const state = resident;
  const ticket = generation;
  const directory = sourceDirectory;
  const engine = await state?.promise;
  if (!engine || state !== resident || ticket !== generation) return null;
  const found = await engine.backwardSearch(point.page - 1, point.x, point.y);
  if (state !== resident || ticket !== generation || !found) return null;
  return { path: resolvePath(directory, found.path), line: found.line };
}
