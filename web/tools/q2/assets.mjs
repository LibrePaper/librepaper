import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const pins = {
  "wasm_quarto_hub_client.js": "fa075deb539c454466e6bf4eae180ea0e3f28cec5b932fc272d767f500195724",
  "wasm_quarto_hub_client_bg.wasm": "f0b41383decccdc3ac347ebdf8e4d5bef1e506b06d4cdcb4bb02175b5ad051eb",
};

// The stock glue imports these module names even for a purely local render.
const bridge = "/src/wasm-js-bridge/";
const cache = `
  const stores = new Map();
  export async function jsCacheGet(ns, key) { return stores.get(ns)?.get(key) ?? null; }
  export async function jsCacheSet(ns, key, bytes) {
    if (!stores.has(ns)) stores.set(ns, new Map());
    stores.get(ns).set(key, bytes.slice());
  }
  export async function jsCacheDelete(ns, key) { stores.get(ns)?.delete(key); }
  export async function jsCacheClearNamespace(ns) { stores.delete(ns); }
`;

async function verified(path, digest) {
  const bytes = await readFile(path);
  if (createHash("sha256").update(bytes).digest("hex") !== digest) throw Error("Unexpected local asset " + path);
  return bytes;
}

export function q2BridgeAssets() {
  return new Map([
    [bridge + "cache.js", cache],
    [bridge + "fetch.js", 'export async function jsFetchUrl() { throw Error("Network disabled"); } export { jsFetchUrl as jsFetchUrlHardened };'],
    [bridge + "rasterize.js", 'export function jsCanRasterizeSvg() { return false; } export async function jsRasterizeSvg() { throw Error("Rasterization unavailable"); }'],
    [bridge + "sass.js", 'export function jsSassAvailable() { return false; } export async function jsCompileSass() { throw Error("Sass unavailable"); }'],
  ]);
}

// Serve the stock WASM package and its absolute JS imports on the worker origin.
export async function q2Assets() {
  const root = process.env.Q2_ROOT;
  if (!root) throw Error("Set Q2_ROOT to the directory containing the Q2 2.0.54 pkg folder for LP_Q2 builds.");
  const assets = q2BridgeAssets();
  for (const [name, digest] of Object.entries(pins)) {
    assets.set("/pkg/" + name, await verified(join(root, "pkg", name), digest));
  }
  assets.set("/q2-preview-worker.js", await readFile(join(import.meta.dirname, "q2-preview-worker.js")));
  return assets;
}
