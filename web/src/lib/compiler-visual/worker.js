import { call, validateExports } from "../renderer-wasm.js";
import { compileOrg } from "./org.js";
import { authored, mapPage } from "./paths.js";

const modules = new Map();

function binaryString(bytes) {
  let value = "";
  for (let i = 0; i < bytes.length; i += 32768) {
    value += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return value;
}

async function compile({ root, route, main, texts, title, assets, includes }) {
  const files = Object.keys(texts);
  if (route === "html") {
    const { html, nodes } = authored(main, texts);
    return { html, map: { version: 1, files, nodes } };
  }
  let reply;
  try {
    let wasm = modules.get(route);
    if (!wasm) {
      const url = root + "/" + route + "-probe.wasm";
      const response = await fetch(url);
      if (!response.ok) return null;
      const { instance } = await WebAssembly.instantiateStreaming(response, {});
      wasm = validateExports(instance.exports, url);
      modules.set(route, wasm);
    }
    if (route === "org") return compileOrg(wasm, main, texts, title, includes);
    const binary = Object.fromEntries(Object.entries(assets).map(([path, bytes]) => [path, binaryString(bytes)]));
    const input = JSON.stringify({ main, texts, title: title || undefined, assets: binary, capture: true });
    reply = JSON.parse(call(wasm, "provenance_probe", input).text);
  } catch (error) {
    // A trap may have left the retained source in a partial state.
    modules.delete(route);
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
