// One Q2 instance per preview worker. Only this queue can mutate its VFS.
import init, * as q2 from "/pkg/wasm_quarto_hub_client.js";

import { addCslAliases } from "./csl-aliases.js";

const metadata = `format: html
theme: none
source-location: none
`;
const config = `project:
  type: default
  render: ["**/*.qmd", "**/*.md"]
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

// The page ends a worker that stays silent, so a slow download says that it is
// still moving, at most once a second.
function received(response) {
  if (!response.body) return response.arrayBuffer();
  let said = 0;
  const report = new TransformStream({
    transform(chunk, controller) {
      if (Date.now() - said >= 1000) {
        said = Date.now();
        self.postMessage({ progress: true });
      }
      controller.enqueue(chunk);
    },
  });
  return new Response(response.body.pipeThrough(report)).arrayBuffer();
}

// The app passes the module's address, whose path holds the SHA-256 of its
// bytes. Check the bytes before they reach the compiler.
async function verifiedBytes(address) {
  const url = new URL(address, self.location.href);
  const digest = url.pathname.split("/").at(-2) ?? "";
  if (!/^[0-9a-f]{64}$/.test(digest)) throw Error("Q2 module address names no digest");
  const response = await fetch(url);
  if (!response.ok) throw Error(`Q2 module could not be fetched (${response.status})`);
  const bytes = new Uint8Array(await received(response));
  self.postMessage({ progress: true });
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
  if (hash !== digest) throw Error("Q2 module failed digest verification");
  return bytes;
}

async function render({ tree, wasm }) {
  if (!initialized) {
    // A failed check or init leaves this unset, so the next message tries again.
    // Harnesses without an address keep the default location.
    await (wasm ? init({ module_or_path: await verifiedBytes(wasm) }) : init());
    q2.init();
    initialized = true;
    self.postMessage({ ready: true });
  }
  apply(tree);
  const path = absolute(tree.main);
  let html, records;
  q2.provenance_begin();
  try {
    ({ html } = result(await q2.render_page_in_project(path)));
  } finally {
    records = q2.provenance_finish();
  }
  if (typeof html !== "string") throw Error("Missing Q2 HTML");
  return { html, records, paths: JSON.parse(q2.provenance_paths()) };
}

let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      const result = await render(data.args);
      self.postMessage({ id: data.id, result }, [result.records.buffer]);
    } catch (error) {
      self.postMessage({ id: data.id, error: String(error) });
    }
  });
};
