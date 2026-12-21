import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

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

export function q2Root() {
  return process.env.Q2_ROOT || resolve(import.meta.dirname, "../../wasm/q2");
}

export function q2PackageAvailable(root = q2Root()) {
  return existsSync(join(root, "pkg", "wasm_quarto_hub_client.js")) &&
    existsSync(join(root, "pkg", "wasm_quarto_hub_client_bg.wasm"));
}

function normalizedDigest(path) {
  return createHash("sha256").update(readFileSync(path, "utf8").replaceAll("\r\n", "\n")).digest("hex");
}

export function conventionalManifest(root) {
  try {
    const manifest = JSON.parse(readFileSync(join(root, "q2-build-manifest.json"), "utf8"));
    const source = readFileSync(join(import.meta.dirname, "source.sha256"), "utf8").trim();
    const patch = normalizedDigest(join(import.meta.dirname, "q2-text-provenance.patch"));
    const build = normalizedDigest(join(import.meta.dirname, "build.sh"));
    return manifest.schema === 1 && manifest.source_sha256 === source &&
      manifest.patch_sha256 === patch && manifest.build_sha256 === build &&
      Object.keys(visualPins).every(name => /^[0-9a-f]{64}$/.test(manifest.outputs?.[name])) ? manifest : null;
  } catch { return null; }
}

export function q2PackageNeedsBuild(root = q2Root()) {
  return !q2PackageAvailable(root) || !conventionalManifest(root);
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
export async function q2Assets() {
  const root = q2Root();
  if (!q2PackageAvailable(root)) {
    throw Error("Set Q2_ROOT to the directory containing the patched Q2 pkg folder.");
  }
  const explicit = Boolean(process.env.Q2_ROOT);
  const manifest = !explicit ? conventionalManifest(root) : null;
  if (!explicit && !manifest) throw Error("Q2 conventional package is missing or stale; rebuild it with tools/q2/build.sh.");
  const pins = manifest?.outputs || visualPins;
  const assets = await q2BridgeAssets();
  for (const name of Object.keys(visualPins)) {
    assets.set("/pkg/" + name, await verified(join(root, "pkg", name), pins[name]));
  }
  assets.set("/q2-preview-worker.js", await readFile(join(import.meta.dirname, "q2-preview-worker.js")));
  return assets;
}
