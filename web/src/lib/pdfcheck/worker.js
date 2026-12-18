// page.wasm, the PDF/UA validator, runs in this worker so a check never blocks
// the editor, and its memory goes away with the worker if the module traps.
//
// The module is fetched from the asset mirror and checked against the digest in
// its URL by verifiedModuleBytes before anything compiles. page-glue.js is the
// wasm-bindgen glue for the same version of the module; see its header.
import * as glue from "./page-glue.js";
import { verifiedModuleBytes } from "../renderer-wasm.js";

let ready = null;

// The instance is kept for the worker's life. A failed load is forgotten, so
// the next request tries again.
function load(url) {
  ready ||= verifiedModuleBytes(url)
    .then(async (bytes) => {
      const { instance } = await WebAssembly.instantiate(bytes, { "./page_validation_bg.js": glue });
      glue.__wbg_set_wasm(instance.exports);
      /** @type {any} */ (instance.exports).__wbindgen_start();
    })
    .catch((error) => {
      ready = null;
      throw error;
    });
  return ready;
}

async function handle(data) {
  await load(data.url);
  const report = JSON.parse(glue.validatePdfBytes(data.bytes, "ua1"));
  return report.failures.map((failure) => ({
    rule: failure.rule_id,
    message: failure.message,
    ...(failure.guidance?.possible_cause ? { possible_cause: failure.guidance.possible_cause } : {}),
    ...(failure.guidance?.suggested_fix ? { suggested_fix: failure.guidance.suggested_fix } : {}),
  }));
}

// Imported by tests in Node, where there is no worker scope to listen on.
/** @type {any} */
const WorkerScope = Reflect.get(globalThis, "WorkerGlobalScope");
/** @type {{ onmessage: ((event: MessageEvent) => void) | null, postMessage: (message: unknown) => void } | null} */
const scope = WorkerScope && self instanceof WorkerScope ? /** @type {any} */ (self) : null;
if (scope) {
  scope.onmessage = async ({ data }) => {
    try {
      scope.postMessage({ id: data.id, failures: await handle(data) });
    } catch (error) {
      scope.postMessage({ id: data.id, error: String(error?.message || error) });
    }
  };
}
