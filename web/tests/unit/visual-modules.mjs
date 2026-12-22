import assert from "node:assert/strict";
import { captureRenderInput, previewScope } from "../../src/lib/reader/render-identity.js";
import { compilerPage } from "../../src/lib/compiler-visual/engine.js";
import { visualModule } from "../../src/lib/visual-module.js";

assert.equal(visualModule("typst"), "");
globalThis.LIBREPAPER_MODULES = { "visual-typst": "/wasm/aaa/visual-typst.wasm" };
assert.equal(visualModule("typst"), "/wasm/aaa/visual-typst.wasm");

// A new module address changes the preview scope and so the cache key.
const capture = () => captureRenderInput({ facts: {}, format: "typst", htmlPreview: false, markdownPdf: false,
  tree: { main: "notes.typ", texts: {}, digests: {} } });
const before = capture().keyOf("identity");
globalThis.LIBREPAPER_MODULES["visual-typst"] = "/wasm/bbb/visual-typst.wasm";
assert.notEqual(capture().keyOf("identity"), before);
assert.equal(previewScope("notes.html"), "");

// The worker is told the module address; it does not derive one from a root.
const sent = [];
globalThis.Worker = class {
  postMessage(data) {
    sent.push(data);
    this.onmessage({ data: { id: data.id, page: null } });
  }
  terminate() {}
};
const page = await compilerPage({ main: "notes.typ", texts: { "notes.typ": "= Title" } });
assert.equal(page, null);
assert.equal(sent.at(-1).wasm, "/wasm/bbb/visual-typst.wasm");
delete globalThis.LIBREPAPER_MODULES;
delete globalThis.Worker;
