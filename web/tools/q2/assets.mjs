import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const stockPins = {
  "wasm_quarto_hub_client.js": "fa075deb539c454466e6bf4eae180ea0e3f28cec5b932fc272d767f500195724",
  "wasm_quarto_hub_client_bg.wasm": "f0b41383decccdc3ac347ebdf8e4d5bef1e506b06d4cdcb4bb02175b5ad051eb",
};

const visualPins = {
  "wasm_quarto_hub_client.js": "74b04ade8f4d3e7d726b9bb35e630296ed4b08db0c93a57d879c44510e8662ad",
  "wasm_quarto_hub_client_bg.wasm": "cea2f62f87594b4b467c2858d5fb66b929b83868343f8e823d111afca0df12a0",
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

// A checked-in build is deliberately not used as a fallback for Q2 itself. This
// only makes a locally prepared distribution discoverable; release builds still
// have to opt into Q2 or provide Q2_ROOT explicitly.
export function q2Root() {
  return process.env.Q2_ROOT || resolve(import.meta.dirname, "../../wasm/q2");
}

export function q2Mode(env = process.env, defaultRoot = q2Root()) {
  if (env.LP_Q2_VISUAL === "0") return null;
  if (env.LP_Q2_VISUAL === "1") return "visual";
  if (env.LP_Q2 === "1") return "stock";
  return existsSync(join(env.Q2_ROOT || defaultRoot, "pkg")) ? "visual" : null;
}

export async function q2BridgeAssets({ cslDirectory = process.env.Q2_CSL_DIR } = {}) {
  const styles = [];
  if (cslDirectory) {
    const entries = await readdir(cslDirectory, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || !/^[a-z0-9-]+\.csl$/.test(entry.name)) continue;
      styles.push([entry.name, new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await readFile(join(cslDirectory, entry.name)))]);
    }
  }
  return new Map([
    ["/csl-cache.js", "export const styles = new Map(" + JSON.stringify(styles) + ");"],
    ["/csl-aliases.js", await readFile(join(import.meta.dirname, "csl-aliases.js"))],
    [bridge + "cache.js", cache],
    [bridge + "fetch.js", 'export async function jsFetchUrl() { throw Error("Network disabled"); } export { jsFetchUrl as jsFetchUrlHardened };'],
    [bridge + "rasterize.js", 'export function jsCanRasterizeSvg() { return false; } export async function jsRasterizeSvg() { throw Error("Rasterization unavailable"); }'],
    [bridge + "sass.js", 'export function jsSassAvailable() { return false; } export async function jsCompileSass() { throw Error("Sass unavailable"); }'],
  ]);
}

// Serve the selected WASM package and its absolute JS imports on the worker origin.
export async function q2Assets({ visual = q2Mode() === "visual" } = {}) {
  const root = q2Root();
  if (!existsSync(join(root, "pkg"))) {
    const build = visual ? "LP_Q2_VISUAL" : "LP_Q2";
    throw Error(`Set Q2_ROOT to the directory containing the Q2 pkg folder for ${build} builds.`);
  }
  const pins = visual ? visualPins : stockPins;
  const assets = await q2BridgeAssets();
  for (const [name, digest] of Object.entries(pins)) {
    assets.set("/pkg/" + name, await verified(join(root, "pkg", name), digest));
  }
  assets.set("/q2-preview-worker.js", await readFile(join(import.meta.dirname, "q2-preview-worker.js")));
  return assets;
}
