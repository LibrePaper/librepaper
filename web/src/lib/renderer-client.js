import { markEngineLoaded } from "./engine-loaded.js";

// Compilation must not share the editor's event loop. Keep one worker per
// module so warming a large Typst module cannot delay a Markdown preview.
const workers = new Map();
let sequence = 0;
// Operations whose `tree` is the render tree, kept in the worker between calls.
const STAGED = new Set(["render", "draft"]);

/// What the page sends a worker instead of a whole tree: the entries that
/// differ from `sent`, the tree that worker already holds (null for a worker
/// that holds nothing). Returns the delta and the new `sent`, copied so it
/// keeps no reference to the caller's objects other than the values.
/** @param {{texts: Map<string, string>, assets: Map<string, Uint8Array>, urls: Map<string, string>} | null} sent @param {{main?: string, settings?: object, texts?: Record<string, string>, assets?: Record<string, Uint8Array>, urls?: Record<string, string>}} tree */
export function treeDelta(sent, tree) {
  const texts = tree.texts || {};
  const assets = tree.assets || {};
  const urls = tree.urls || {};
  const delta = {
    main: tree.main,
    settings: tree.settings,
    full: !sent,
    texts: {},
    assets: {},
    urls: {},
    removed: { texts: [], assets: [], urls: [] },
  };
  for (const [path, body] of Object.entries(texts)) {
    if (!sent?.texts.has(path) || sent.texts.get(path) !== body) delta.texts[path] = body;
  }
  for (const [path, bytes] of Object.entries(assets)) {
    if (!sent?.assets.has(path) || sent.assets.get(path) !== bytes) delta.assets[path] = bytes;
  }
  for (const [path, url] of Object.entries(urls)) {
    if (!sent?.urls.has(path) || sent.urls.get(path) !== url) delta.urls[path] = url;
  }
  if (sent) {
    for (const path of sent.texts.keys()) if (!Object.hasOwn(texts, path)) delta.removed.texts.push(path);
    for (const path of sent.assets.keys()) if (!Object.hasOwn(assets, path)) delta.removed.assets.push(path);
    for (const path of sent.urls.keys()) if (!Object.hasOwn(urls, path)) delta.removed.urls.push(path);
  }
  return {
    delta,
    sent: {
      texts: new Map(Object.entries(texts)),
      assets: new Map(Object.entries(assets)),
      urls: new Map(Object.entries(urls)),
    },
  };
}

/// Whether the worker at `url` has its module loaded, as it said itself.
export function rendererReady(url) {
  return Boolean(workers.get(url)?.ready);
}

/// With `stallMs`, a worker that owes an answer and sends nothing for that long
/// is terminated and its requests rejected; the next request starts another.
/// A worker that takes long to load says `{ progress }` meanwhile, and
/// `{ ready }` once loaded.
export function rendererRequest(url, operation, args, createWorker = null, { stallMs = 0 } = {}) {
  let client = workers.get(url);
  if (!client) {
    const worker = createWorker ? createWorker(url) : new Worker(new URL("./renderer-worker.js", import.meta.url), { type: "module" });
    const pending = new Map();
    client = { worker, pending, sent: null, ready: false, timer: null, watch: null };
    const own = client;
    workers.set(url, client);
    worker.onmessage = ({ data }) => {
      if (data.loaded) {
        markEngineLoaded(data.loaded);
        return;
      }
      if (data.ready) own.ready = true;
      const job = pending.get(data.id);
      if (job) pending.delete(data.id);
      own.watch?.();
      if (!job) return;
      if (data.error) {
        // A worker that failed mid-apply may hold a partial mirror: the next
        // request sends the whole tree again.
        own.sent = null;
        job.reject(new Error(data.error));
      } else job.resolve(data.result);
    };
    const failed = (event, stalled = false) => {
      clearTimeout(own.timer);
      if (workers.get(url) === own) workers.delete(url);
      worker.terminate();
      // The worker takes requests in order, so the oldest is the one a loaded
      // worker stopped on. Its error says so.
      let oldest = stalled && own.ready;
      for (const job of pending.values()) {
        job.reject(Object.assign(new Error(event.message || "Renderer worker failed"), oldest ? { stalled: true } : {}));
        oldest = false;
      }
      pending.clear();
    };
    worker.onerror = failed;
    worker.onmessageerror = failed;
    if (stallMs) {
      // Counts from the last message, not the last request: asking more of a
      // hung worker must not keep it alive.
      own.watch = () => {
        clearTimeout(own.timer);
        own.timer = pending.size ? setTimeout(() => failed({ message: "Renderer worker timed out" }, true), stallMs) : null;
      };
    }
  }
  const id = ++sequence;
  let payload = args;
  // Only render trees travel as deltas. Completion sends a tree of its own
  // (texts and a file list, no figures): as a delta it would empty the
  // worker's copy of the figures and make the next render resend them all.
  if (args?.tree && STAGED.has(operation)) {
    // Q2 also keeps generated files in its VFS between renders.
    if (createWorker && (client.project !== args.project || client.main !== args.tree.main)) {
      client.sent = null;
      client.project = args.project;
      client.main = args.tree.main;
    }
    const { delta, sent } = treeDelta(client.sent, args.tree);
    client.sent = sent;
    payload = { ...args, tree: delta };
  }
  const current = client;
  return new Promise((resolve, reject) => {
    current.pending.set(id, { resolve, reject });
    if (current.pending.size === 1) current.watch?.();
    try {
      current.worker.postMessage({ id, url, operation, args: payload });
    } catch (error) {
      current.pending.delete(id);
      current.watch?.();
      current.sent = null;
      reject(error);
    }
  });
}
