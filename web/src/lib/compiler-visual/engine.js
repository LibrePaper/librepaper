import { needsBibliography } from "../bibliography-engine.js";
import { sha256Hex } from "../digest.js";
import { formatOf } from "../formats.js";
import { artifactKey, fetchShared, publishShared, readArtifact, writeArtifact } from "./artifacts.js";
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

let session;
const REPUBLISH_MS = 5 * 60_000;
// Keep in sync with web/tools/compiler-visual/oxide/oxide.ref.
const OXIDE_REVISION = "26fcd8480527cb3f749af6cd8f022f4eb3ebcd5a";

export function installArtifactScope(scope) {
  const installed = { scope, pending: new Map(), newest: null, lastPublished: null };
  latest = null;
  session = installed;
  return () => {
    if (session === installed) {
      session = null;
      latest = null;
    }
  };
}

// Reserve the generation before any asynchronous asset checks or hashing.
function beginDraft() {
  if (!session) return null;
  const generation = { key: null };
  session.newest = generation;
  return { installed: session, generation };
}

// Only locally compiled pages carry trusted source associations. A peer
// response ends here, before either local storage or publication.
export async function cachedDraft(input, compile, options = {}, job = undefined) {
  if (options.background && options.current?.() === false) return null;
  if (job === undefined) job = beginDraft();
  if (!job) return compile();
  const { installed, generation } = job;
  const { scope, pending } = installed;
  const fields = typeof input === "function" ? await input() : input;
  const key = fields && await artifactKey({ version: 1, fields });
  generation.key = key;
  const current = () => session === installed && (options.current?.() ?? true) &&
    (installed.newest === generation || (key && installed.newest.key === key));
  if (!current()) return options.background ? null : compile();
  if (!key) return compile();
  let page = await readArtifact(scope, key);
  if (options.background && !current()) return null;
  if (!page && !pending.has(key) && options.preview && !options.background && current()) {
    const html = await fetchShared(scope, key);
    // Visual may have started or completed its own compile in the meantime.
    page = await readArtifact(scope, key);
    if (!page && !pending.has(key) && html && current()) return { html, shared: true };
  }
  if (!page) {
    if (!pending.has(key)) {
      pending.set(key, Promise.resolve().then(compile).finally(() => pending.delete(key)));
    }
    page = await pending.get(key);
    if (!page || !current()) return options.background ? null : page;
    await writeArtifact(scope, key, page);
  }
  const last = installed.lastPublished;
  if (options.background && current() && scope.canShare?.() &&
      (last?.key !== key || Date.now() - last.at >= REPUBLISH_MS)) {
    const publication = { key, at: Date.now() };
    installed.lastPublished = publication;
    if (!await publishShared(scope, key, page) && installed.lastPublished === publication) {
      installed.lastPublished = null;
    }
  }
  return page;
}

// One entry shares in-flight and completed work between the two panes.
// Active file affects validation, never the compiler's input.
let latest;

export async function compilerPage(tree, title = "", options = {}) {
  const { main, active = main } = tree;
  const format = formatOf(main);
  if (!compilerEnabled(format) || typeof tree.texts?.[main] !== "string") return null;
  if (options.background && options.current?.() === false) return null;
  const job = beginDraft();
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
    const oxide = route === "latex" ? [import.meta.env?.LP_OXIDE, OXIDE_REVISION] : "";
    const input = { root, route, main, texts, title, digests, oxide };
    const page = await cachedDraft(input, async () => {
      const key = JSON.stringify(input);
      let entry = latest;
      if (entry?.key !== key) {
        const work = route === "latex"
          ? import("./oxide.js").then(({ oxidePage }) => oxidePage(project))
          : request({ main, texts, title, assets, route });
        entry = { key, page: work.catch(() => null) };
        if ((job?.installed ?? null) === (session ?? null)) latest = entry;
      }
      const result = await entry.page;
      if (!result && latest === entry) latest = null;
      // Oxide's snapshot contains the complete source. Recreate it below.
      if (!result?.map?.snapshot) return result;
      const map = { ...result.map };
      delete map.snapshot;
      return { ...result, map };
    }, options, job);
    if (!page || page.shared) return page;
    return { ...page, route, map: { ...page.map, snapshot: snapshot(project) } };
  } catch {
    return null;
  }
}
