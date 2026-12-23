import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { modulePath, readQuartoGlue } from "../compiler-visual/assets.mjs";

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

// The glue with its licences, the worker and the bridge, without the WASM module.
export async function q2ScriptAssets() {
  const assets = await q2BridgeAssets();
  assets.set("/pkg/wasm_quarto_hub_client.js", Buffer.from(readQuartoGlue()));
  const licenses = join(import.meta.dirname, "licenses");
  for (const name of (await readdir(licenses)).sort()) assets.set("/licenses/" + name, await readFile(join(licenses, name)));
  assets.set("/q2-preview-worker.js", await readFile(join(import.meta.dirname, "q2-preview-worker.js")));
  return assets;
}

// Serve the fetched Quarto module beside its glue.
export async function q2Assets() {
  const assets = await q2ScriptAssets();
  assets.set("/pkg/wasm_quarto_hub_client_bg.wasm", await readFile(modulePath("quarto")));
  return assets;
}
