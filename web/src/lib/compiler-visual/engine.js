import { needsBibliography } from "../bibliography-engine.js";
import { sha256Hex } from "../digest.js";
import { formatOf } from "../formats.js";
import { snapshot } from "./contract.js";

const root = import.meta.env?.LP_COMPILER_VISUAL;

export function compilerEnabled(format) {
  if (!root) return false;
  if (format === "latex") return Boolean(import.meta.env?.LP_OXIDE) &&
    ["localhost", "127.0.0.1"].includes(globalThis.location?.hostname);
  return format === "markdown" || format === "typst" || format === "html";
}

let client;
let sequence = 0;
const pending = new Map();

function request(input) {
  if (!client) {
    const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      pending.get(data.id)?.(data.page);
      pending.delete(data.id);
    };
    worker.onerror = worker.onmessageerror = () => {
      worker.terminate();
      client = null;
      for (const finish of pending.values()) finish(null);
      pending.clear();
    };
    client = worker;
  }
  const id = ++sequence;
  return new Promise(resolve => {
    pending.set(id, resolve);
    try {
      client.postMessage({ ...input, id, root }, Object.values(input.assets).map(bytes => bytes.buffer));
    } catch {
      pending.delete(id);
      resolve(null);
    }
  });
}

// One entry shares in-flight and completed work between the two panes.
// Active file affects validation, never the compiler's input.
let latest;

export async function compilerPage(tree, title = "") {
  const { main, active = main } = tree;
  const format = formatOf(main);
  if (!compilerEnabled(format) || typeof tree.texts?.[main] !== "string") return null;
  const texts = { ...tree.texts };
  const project = { main, active, texts };
  const route = format === "markdown" && needsBibliography({ source: texts[main] }) ? "citations" : format;
  const assets = Object.create(null);
  const digests = {};
  if (format === "typst") {
    for (const [path, bytes] of Object.entries(tree.assets ?? {})) {
      if (!(bytes instanceof Uint8Array) || !tree.digests?.[path] || Object.hasOwn(texts, path)) return null;
      assets[path] = bytes.slice();
      digests[path] = tree.digests[path];
    }
  }
  try {
    for (const path of Object.keys(assets)) {
      if (await sha256Hex(assets[path]) !== digests[path]) return null;
    }
    const key = JSON.stringify([root, route, main, texts, title, digests]);
    if (latest?.key !== key) {
      const work = route === "latex"
        ? import("./oxide.js").then(({ oxidePage }) => oxidePage(project))
        : request({ main, texts, title, assets, route });
      latest = { key, page: work.catch(() => null) };
    }
    const entry = latest;
    const page = await entry.page;
    if (!page) {
      if (latest === entry) latest = null;
      return null;
    }
    return { ...page, route, map: { ...page.map, snapshot: snapshot(project) } };
  } catch {
    return null;
  }
}
