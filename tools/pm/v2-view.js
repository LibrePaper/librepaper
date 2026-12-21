// The standalone V2 demo and its accessibility fixtures contain single-file
// Typst examples. Production Visual uses the compiler host for these files.
import { createEditor as createView } from "../../web/tests/fixtures/legacy-visual/view.js";
import { call, verifiedModuleBytes } from "../../web/src/lib/renderer-wasm.js";

let compiler;
async function load() {
  const module = globalThis.LIBREPAPER_MODULES?.typst;
  const bytes = module ? await verifiedModuleBytes(module) : await (await fetch("./typst.wasm")).arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const now = new Date();
  instance.exports.set_today(now.getFullYear(), now.getMonth() + 1, now.getDate());
  return instance.exports;
}

export async function renderTypst(source, { signal } = {}) {
  const wasm = await (compiler ??= load());
  if (signal?.aborted) return null;
  // Typst HTML otherwise drops the template fixture's centered alignment.
  const text = '#show align: it => { let a = repr(it.alignment); let side = if a.contains("center") { "center" } else if a.contains("right") { "right" } else if a.contains("end") { "end" } else if a.contains("left") { "left" } else { "start" }; html.elem("div", attrs: (style: "text-align: " + side), it.body) }\n' + source;
  wasm.clear_files();
  call(wasm, "add_file", "main.typ", text);
  call(wasm, "set_main", "main.typ");
  const result = call(wasm, "compile_html", text, "");
  return result.ok ? result.text : null;
}

export function createEditor(host, options) {
  return createView(host, { renderTypst, ...options });
}
