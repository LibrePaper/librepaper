import { call, validateExports, verifiedModuleBytes } from "../renderer-wasm.js";
import { compileOrg } from "./org.js";
import { authored, mapPage } from "./paths.js";

const modules = new Map();
const MAX_ASSET_BYTES = 16 * 1024 * 1024;
let typstBatch = new Map();

function binaryString(bytes) {
  let value = "";
  for (let i = 0; i < bytes.length; i += 32768) {
    value += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return value;
}

async function compile({ wasm: address, route, main, texts, title, assets, assetDigests = {}, includes }) {
  const files = Object.keys(texts);
  let batch = typstBatch;
  if (route === "typst") {
    const next = new Map();
    let total = 0;
    for (const [path, digest] of Object.entries(assetDigests)) {
      const bytes = assets?.[path];
      const binary = bytes instanceof Uint8Array ? binaryString(bytes) :
        next.get(digest) ?? typstBatch.get(digest);
      if (binary === undefined) return null;
      next.set(digest, binary);
      total += binary.length;
    }
    // Replace the batch before any module fetch/compile awaits. A large batch
    // is used for this render but not retained for the next redraw.
    batch = next;
    typstBatch = total <= MAX_ASSET_BYTES ? next : new Map();
  }
  if (route === "html") {
    const { html, nodes } = authored(main, texts);
    return { html, map: { version: 1, files, nodes } };
  }
  let reply;
  try {
    // Routes that use no module (html) never get here. The address comes
    // from the page's module map.
    if (!address) return null;
    let wasm = modules.get(address);
    if (!wasm) {
      // A failed digest check throws, which ends the compile with page null.
      const { instance } = await WebAssembly.instantiate(await verifiedModuleBytes(address), {});
      wasm = validateExports(instance.exports, address);
      modules.set(address, wasm);
      self.postMessage({ loaded: address });
    }
    if (route === "org") return compileOrg(wasm, main, texts, title, includes);
    const currentAssets = Object.create(null);
    for (const [path, digest] of Object.entries(assetDigests)) {
      const binary = batch.get(digest);
      if (binary === undefined) return null;
      currentAssets[path] = binary;
    }
    const input = JSON.stringify({ main, texts, title: title || undefined, assets: currentAssets, capture: true });
    reply = JSON.parse(call(wasm, "provenance_probe", input).text);
  } catch (error) {
    // A trap may have left the retained source in a partial state.
    modules.delete(address);
    throw error;
  }
  if (reply.error || reply.declined || typeof reply.html !== "string") return null;
  const nodes = mapPage(reply.html, reply.emissions, files, route === "typst" ? texts : undefined);
  // Typst's data-sourcepos tags index the compiler's own file table.
  // Keep its indices, including null slots for non-project sources.
  const page = { html: reply.html, map: { version: 1, files, nodes } };
  if (route === "typst" && Array.isArray(reply.sources))
    page.sources = reply.sources.map(path => typeof path === "string" && Object.hasOwn(texts, path) ? path : null);
  return page;
}

// Preserve compiler state across edits and never interleave two compilations.
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      self.postMessage({ id: data.id, page: await compile(data) });
    } catch {
      self.postMessage({ id: data.id, page: null });
    }
  });
};
