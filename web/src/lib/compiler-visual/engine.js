import { needsBibliography } from "../bibliography-engine.js";
import { verifiedAsset } from "./verified-assets.js";
import { formatOf } from "../formats.js";
import { artifactKey, fetchShared, publishShared, readArtifact, renderCacheAvailable, writeArtifact } from "./artifacts.js";
import { q2Page, q2VisualFormat } from "./q2.js";
import { snapshot } from "./contract.js";
import { markEngineLoaded } from "../engine-loaded.js";

export function compilerEnabled(format) {
  return q2VisualFormat(format) || format === "org" || format === "markdown" || format === "typst" || format === "html" || format === "latex";
}

let client;
let sequence = 0;
const pending = new Map();
const WORKER_TIMEOUT_MS = 120_000;
let sentAssetDigests = new Map();
const ASSET_BATCH_LIMIT = 16 * 1024 * 1024;
const verifiedDigest = digest => typeof digest === "string" && /^[a-f0-9]{64}$/i.test(digest);

export function batchCompilerAssets(input, sent = new Map()) {
  const assetDigests = input.assetDigests || {};
  const source = input.assets || {};
  const assets = Object.create(null);
  const batchBytes = Object.values(source).reduce((total, bytes) => total + bytes.byteLength, 0);
  const cacheable = batchBytes <= ASSET_BATCH_LIMIT;
  if (!cacheable) sent.clear();
  const current = new Set();
  for (const [path, bytes] of Object.entries(source)) {
    const digest = assetDigests[path];
    if (verifiedDigest(digest)) current.add(digest);
    if (!verifiedDigest(digest) || sent.get(digest) !== true) {
      // Transfer a private copy: callers may retain the loader's verified
      // immutable bytes for another consumer or a later redraw.
      assets[path] = bytes.slice();
      if (cacheable && verifiedDigest(digest)) sent.set(digest, true);
    }
  }
  // The worker replaces its current batch on every Typst message. Mirror that
  // set so removing and later re-adding a file's digest resends its bytes.
  for (const digest of sent.keys()) if (!current.has(digest)) sent.delete(digest);
  return { assets, cacheable };
}

function request(input) {
  if (!client) {
    const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    const failWorker = () => {
      if (client !== worker) return;
      worker.terminate();
      client = null;
      sentAssetDigests = new Map();
      for (const { finish, timer } of pending.values()) {
        clearTimeout(timer);
        finish(null);
      }
      pending.clear();
    };
    worker.onmessage = ({ data }) => {
      if (data.loaded) {
        markEngineLoaded(data.loaded);
        return;
      }
      const entry = pending.get(data.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(data.id);
      if (!data.page) sentAssetDigests = new Map();
      entry.finish(data.page);
    };
    worker.onerror = worker.onmessageerror = failWorker;
    client = worker;
  }
  const id = ++sequence;
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      // A compiler can trap or loop without yielding a message. Terminating
      // the worker also releases its WASM heap and unblocks queued formats.
      if (!pending.has(id)) return;
      client?.onerror?.();
    }, WORKER_TIMEOUT_MS);
    pending.set(id, { finish: resolve, timer });
    try {
      const { assets, cacheable } = batchCompilerAssets(input, input.route === "typst" ? sentAssetDigests : new Map());
      if (!cacheable) sentAssetDigests = new Map();
      client.postMessage({ ...input, assets, id, wasm: globalThis.LIBREPAPER_MODULES?.[input.route] ?? "" }, Object.values(assets).map(bytes => bytes.buffer));
    } catch {
      pending.delete(id);
      clearTimeout(timer);
      sentAssetDigests = new Map();
      resolve(null);
    }
  });
}

async function requestDraft(input) {
  if (input.route !== "org" || !/include/i.test(input.texts[input.main])) return request(input);
  const { orgIncludeEdits } = await import("../org-include.js");
  const { orgTreeReady } = await import("../source-trees.js");
  if (!await orgTreeReady(input.texts[input.main])) return null;
  return request({ ...input, includes: orgIncludeEdits(input.texts, input.main) });
}

let session;
let volatileScope;
const REPUBLISH_MS = 5 * 60_000;

function resetDraft() {
  volatileScope = null;
  latest = null;
}

export function installArtifactScope(scope) {
  const installed = { scope, pending: new Map(), newest: null, lastPublished: null, firstKey: null, peer: null };
  resetDraft();
  session = installed;
  return () => {
    if (session === installed) {
      session = null;
      resetDraft();
    }
  };
}

// Reserve the generation before any asynchronous asset checks or hashing.
function beginDraft() {
  const installed = session;
  if (!installed) return null;
  const generation = { key: undefined, ready: null, finish: null };
  generation.ready = new Promise(resolve => { generation.finish = resolve; });
  installed.newest = generation;
  return { installed, generation };
}

// Callers without a document scope have independent lifetimes. Share
// compilation by input while each caller decides whether its result is current.
async function cachedVolatileDraft(input, compile, options) {
  const cache = volatileScope ??= { pending: new Map(), retained: null };
  const current = () => volatileScope === cache && (options.current?.() ?? true);
  if (!current()) return null;
  const fields = typeof input === "function" ? await input() : input;
  const key = fields && await artifactKey({ version: 1, fields });
  if (!current()) return null;
  if (key && cache.retained?.key === key) return cache.retained.page;
  let work = key && cache.pending.get(key);
  if (!work) {
    work = Promise.resolve().then(compile);
    if (key) {
      work = work.then(page => {
        if (page && page.ok !== false) cache.retained = { key, page };
        return page;
      }).finally(() => cache.pending.delete(key));
      cache.pending.set(key, work);
    }
  }
  const page = await work;
  return current() ? page : null;
}

// Only locally compiled pages carry trusted source associations. A peer
// response ends here, before either local storage or publication.
export async function cachedDraft(input, compile, options = {}, job = undefined) {
  if (options.background && options.current?.() === false) return null;
  if (job === undefined) {
    if (!session && options.retain) return cachedVolatileDraft(input, compile, options);
    job = beginDraft();
  }
  if (!job) return compile();
  const { installed, generation } = job;
  const { scope, pending } = installed;
  const inScope = () => installed === session;
  try {
    const fields = typeof input === "function" ? await input() : input;
    generation.key = fields && await artifactKey({ version: 1, fields });
  } finally {
    generation.key ??= null;
    generation.finish();
  }
  const { key } = generation;
  const callerCurrent = () => inScope() && (options.current?.() ?? true);
  const newestNow = () => callerCurrent() &&
    (installed.newest === generation || (key && installed.newest.key === key));
  const newest = async () => {
    // A newer request may still be hashing exactly the same tree.
    while (inScope() && installed.newest.key === undefined) {
      await installed.newest.ready;
    }
    return newestNow();
  };
  // A foreground caller with its own lifetime can still use an older
  // generation. Only the newest input may update the document cache.
  // A foreground Visual request has its own consumer lifetime. A Preview or
  // background warm-up may supersede the shared cache generation, but it must
  // not turn the in-flight Visual result into a compile failure (the host
  // would otherwise eject the pane to Source). Preview callers remain tied to
  // the newest generation because they can safely retry from their own path.
  const independent = !options.background && (options.retain || !options.preview);
  const current = independent ? callerCurrent : newest;
  if (!await current()) return null;
  if (!key) {
    const page = await compile();
    return await current() ? page : null;
  }
  installed.firstKey ??= key;
  // A manual request compiles here: no finished page and no peer draft.
  const read = () => options.manual ? null
    : options.retain && installed.retained?.key === key ? installed.retained.page
    : options.private ? null : readArtifact(scope, key);
  let page = await read();
  if (!await current()) return null;
  // On first open the background job may reach the cache before Preview.
  // Subsequent edits warm locally without waiting for a network round trip.
  const background = options.background;
  const lookup = !options.manual && !options.private && (options.preview || (background && (installed.firstKey === key || installed.peer?.key === key)));
  if (background && installed.peer?.key === key && installed.peer.hit) return null;
  if (!page && !pending.has(key) && lookup && renderCacheAvailable()) {
    if (installed.peer?.key !== key || !installed.peer.response) {
      installed.peer = { key, response: fetchShared(scope, key), hit: false };
    }
    const peer = installed.peer;
    const html = await peer.response;
    // Share the request only while it is in flight. The server expires drafts,
    // so a later lookup has to ask it again.
    peer.response = null;
    if (!await current()) return null;
    if (html) {
      peer.hit = true;
      return background ? null : { html, shared: true };
    }
    if (installed.peer === peer) installed.peer = null;
    // Visual may have completed its own compile in the meantime.
    page = await read();
    if (!await current()) return null;
  }
  if (!page) {
    if (!pending.has(key)) {
      pending.set(key, Promise.resolve().then(compile).finally(() => pending.delete(key)));
    }
    page = await pending.get(key);
    if (!page || !await current()) return null;
    if (page.ok === false) return page;
    // Keep the full compiler log and worker timings on the live result only.
    const stored = page.log != null ? { ...page, log: undefined, timings: undefined } : page;
    if (independent ? newestNow() : await newest()) {
      if (options.retain) installed.retained = { key, page };
      if (!options.private) await writeArtifact(scope, key, stored);
    }
  }
  const last = installed.lastPublished;
  if (!options.private && options.background && await newest() && renderCacheAvailable() && scope.canShare?.() &&
      (last?.key !== key || Date.now() - last.at >= REPUBLISH_MS)) {
    const publication = { key, at: Date.now() };
    installed.lastPublished = publication;
    if (!await publishShared(scope, key, page) && installed.lastPublished === publication) {
      installed.lastPublished = null;
    }
  }
  return await current() ? page : null;
}

// One entry shares in-flight and completed work between the two panes.
// Active file affects validation, never the compiler's input.
let latest;

export async function compilerPage(tree, title = "", options = {}) {
  const { main, active = main } = tree;
  const format = formatOf(main);
  if (!compilerEnabled(format) || typeof tree.texts?.[main] !== "string") return null;
  if (options.background && options.current?.() === false) return null;
  const texts = { ...tree.texts };
  const project = { main, active, texts };
  if (q2VisualFormat(format)) {
    const page = await q2Page(options.project ?? session?.scope.slug ?? tree.project ?? "", tree, options);
    if (page?.map) return { ...page, map: { ...page.map, snapshot: snapshot(project) } };
    return page;
  }
  const route = format === "markdown" && needsBibliography({ source: texts[main] }) ? "citations" : format;
  const assets = Object.create(null);
  const digests = Object.create(null);
  if (format === "typst" || format === "latex") {
    for (const [path, bytes] of Object.entries(tree.assets ?? {})) {
      if (!(bytes instanceof Uint8Array) || !tree.digests?.[path] || Object.hasOwn(texts, path)) return null;
      assets[path] = bytes;
      digests[path] = tree.digests[path];
    }
  }
  const job = beginDraft();
  try {
    for (const path of Object.keys(assets)) {
      const snapshot = await verifiedAsset(assets[path], digests[path]);
      if (!snapshot) return null;
      assets[path] = snapshot;
    }
    const inScope = () => (job?.installed ?? null) === (session ?? null);
    const oxideAdapter = route === "latex" ? await import("./oxide.js") : null;
    let configuration;
    let oxide = "";
    if (oxideAdapter) {
      if (!inScope()) return null;
      configuration = await oxideAdapter.configuration();
      if (!configuration || !inScope()) return null;
      oxide = configuration.identity;
    }
    // The module address is the compiler's identity: a new release has a new
    // address, so its pages are never read from an old cache entry.
    const input = { compiler: route === "latex" ? import.meta.env?.LP_OXIDE?.root : globalThis.LIBREPAPER_MODULES?.[route] ?? "",
      route, main, texts, title, digests, oxide };
    const page = await cachedDraft(input, async () => {
      if (route === "latex" && !inScope()) return null;
      const key = JSON.stringify(input);
      let entry = latest;
      if (entry?.key !== key || (options.manual && entry.done)) {
        const work = oxideAdapter
          ? oxideAdapter.compile({ main, texts, assets }, configuration, { signal: options.signal, protected: !options.preview && !options.background })
          : requestDraft({ main, texts, title, assets, route, assetDigests: digests });
        const started = { key, done: false };
        started.page = work.catch(() => null).finally(() => { started.done = true; });
        entry = started;
        if (inScope()) latest = entry;
      }
      const result = await entry.page;
      if ((!result || result.ok === false) && latest === entry) latest = null;
      return result;
    }, options, job);
    if (route === "latex" && !inScope()) return null;
    if (!page || page.shared || !page.map) return page;
    return { ...page, route, map: { ...page.map, snapshot: snapshot(project) } };
  } catch {
    return null;
  } finally {
    // Asset checks or compiler setup may exit before cachedDraft has a key.
    if (job && job.generation.key === undefined) {
      job.generation.key = null;
      job.generation.finish();
    }
  }
}
