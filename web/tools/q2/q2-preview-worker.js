// One Q2 instance per preview worker. Only this queue can mutate its VFS.
import init, * as q2 from "/pkg/wasm_quarto_hub_client.js";

const metadata = `format:
  html:
    theme: none
    source-location: none
`;
const config = `project:
  type: default
  render: ["**/*.qmd"]
link-citations: true
` + metadata;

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
  const { html } = result(await q2.render_page_in_project(path));
  if (typeof html !== "string") throw Error("Missing Q2 HTML");
  return html;
}

let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      self.postMessage({ id: data.id, result: await render(data.args) });
    } catch (error) {
      self.postMessage({ id: data.id, error: String(error) });
    }
  });
};
