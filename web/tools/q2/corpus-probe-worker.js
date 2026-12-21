import init, * as q2 from "/pkg/wasm_quarto_hub_client.js";

import { addCslAliases } from "./csl-aliases.js";

// Only these fixed categories leave the browser. Diagnostics may contain
// private filenames and excerpts, so keep the compiler payload local.
function category(value) {
  const message = JSON.stringify(value).toLowerCase();
  if (/out of memory|memory access out of bounds|unreachable/.test(message)) return "wasm-trap";
  if (/csl style file '\/?https?:\/[^']+\.csl' not found: path not found:/.test(message)) return "remote-csl";
  if (/json filter [^"]+ is an external program and cannot run in the browser/.test(message)) return "unsupported-filter";
  if (/failed to spawn filter '[^']+':[^"\n]*(?:unsupported|not supported)/.test(message)) return "unsupported-filter";
  if (/\bsass(?: compilation| compiler)? (?:is )?(?:unavailable|not available|not supported)/.test(message)) return "sass-unavailable";
  const code = /\bq-2-(?:3|26|55|56|62)\b/.exec(message);
  if (code) return code[0];
  if (/bibliography|citeproc|citation style/.test(message)) return "bibliography";
  if (/include/.test(message)) return "include";
  if (/parse error|syntax error|did not parse|parsing failed|failed to parse/.test(message)) return "parse";
  if (/format|template|theme/.test(message)) return "format-or-template";
  if (/not found|no such file/.test(message)) return "missing-resource";
  return "unclassified";
}

function result(raw) {
  const value = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!value?.success) throw Error(category(value ?? null));
  return value;
}

let wasm;
function load({ texts, config }, metadata) {
  result(q2.vfs_clear());
  addCslAliases(q2, result);
  result(q2.vfs_add_file("/_quarto.yml", config));
  for (const [name, text] of Object.entries(texts)) result(q2.vfs_add_file("/" + name, text));
  result(q2.vfs_set_runtime_metadata(metadata));
}

async function render(project, metadata, capture) {
  load(project, metadata);
  if (capture) q2.provenance_begin();
  const start = performance.now();
  let raw, records;
  try {
    raw = await q2.render_page_in_project("/" + project.main);
  } finally {
    if (capture) records = q2.provenance_finish().length / 5;
  }
  const ms = performance.now() - start;
  const { html } = result(raw);
  if (typeof html !== "string") throw Error("invalid-html");
  return { html, ms, records };
}

self.onmessage = async ({ data: { project, metadata } }) => {
  let stage = "init";
  try {
    if (!wasm) {
      wasm = await init();
      q2.init();
    }
    stage = "raw";
    const raw = await render(project, metadata, false);
    stage = "capture";
    const captured = await render(project, metadata, true);
    self.postMessage({ html: raw.html, rawMs: raw.ms, captureMs: captured.ms,
      rawParity: raw.html === captured.html, rawRecords: captured.records,
      wasmBytes: wasm.memory.buffer.byteLength });
  } catch (error) {
    // Match only the known labels raised by result(), even if a raw WASM
    // exception carries a diagnostic we have never encountered before.
    const reason = /^(sass-unavailable|q-2-(?:3|26|55|56|62)|wasm-trap|remote-csl|unsupported-filter|bibliography|include|parse|format-or-template|missing-resource|unclassified|invalid-html)$/.test(error.message)
      ? error.message : category({ message: error.message });
    self.postMessage({ stage, error: reason });
  }
};
