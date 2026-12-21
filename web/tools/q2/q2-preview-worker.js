// One Q2 instance per preview worker. Only this queue can mutate its VFS.
import init, * as q2 from "/pkg/wasm_quarto_hub_client.js";

import { addCslAliases } from "./csl-aliases.js";

const metadata = `format: html
theme: none
source-location: none
`;
const hasProvenance = typeof q2.provenance_begin === "function";
const config = `project:
  type: default
  render: ["**/*.qmd"${hasProvenance ? ', "**/*.md"' : ""}]
link-citations: true
format:
  html:
    theme: none
    source-location: none
`;

function result(raw) {
  const value = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!value?.success) throw Error(value?.error || "Q2 operation failed");
  return value;
}

const absolute = path => "/" + path.replace(/^\/+/, "");
const configs = new Set();
let initialized = false, ready = false;

function apply({ full, texts, assets, removed }) {
  if (!full && !ready) throw Error("Q2 needs a full render tree");
  ready = false;
  if (full) {
    result(q2.vfs_clear());
    configs.clear();
    addCslAliases(q2, result);
  }
  const synthetic = !full && !configs.size;
  for (const path of [...removed.texts, ...removed.assets]) {
    result(q2.vfs_remove_file(absolute(path)));
    configs.delete(path);
  }
  // Only synthesize a project when no author config exists.
  for (const path of ["_quarto.yml", "_quarto.yaml"]) {
    if (Object.hasOwn(texts, path)) configs.add(path);
  }
  if (!configs.size && !synthetic) result(q2.vfs_add_file("/_quarto.yml", config));
  if (configs.size && synthetic && !configs.has("_quarto.yml")) result(q2.vfs_remove_file("/_quarto.yml"));
  for (const [path, content] of Object.entries(texts)) {
    result(q2.vfs_add_file(absolute(path), content));
  }
  for (const [path, bytes] of Object.entries(assets)) {
    result(q2.vfs_add_binary_file(absolute(path), bytes));
  }
  if (full) result(q2.vfs_set_runtime_metadata(metadata));
  ready = true;
}

async function render({ tree }) {
  if (!initialized) {
    await init();
    q2.init();
    initialized = true;
  }
  apply(tree);
  const path = absolute(tree.main);
  let html, records;
  if (hasProvenance) q2.provenance_begin();
  try {
    ({ html } = result(await q2.render_page_in_project(path)));
  } finally {
    if (hasProvenance) records = q2.provenance_finish();
  }
  if (typeof html !== "string") throw Error("Missing Q2 HTML");
  if (!hasProvenance) return html;
  return { html, records, paths: JSON.parse(q2.provenance_paths()) };
}

let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      const result = await render(data.args);
      const transfers = typeof result === "string" ? [] : [result.records.buffer];
      self.postMessage({ id: data.id, result }, transfers);
    } catch (error) {
      self.postMessage({ id: data.id, error: String(error) });
    }
  });
};
