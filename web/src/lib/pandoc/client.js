import { m } from "../paraglide/messages.js";
// One Weavon worker, started on first use and shared by every conversion.
// The module is large, so nothing loads until a download asks for it, and
// conversions run one at a time.
let client = null;
let sequence = 0;
let queue = Promise.resolve();
// True once a worker has reported that its module is ready, until that worker is discarded.
let loaded = false;

function moduleUrl() {
  const url = globalThis.LIBREPAPER_MODULES?.weavon;
  return url ? new URL(url, globalThis.location.href).href : null;
}

/** Whether this deployment offers the converter: globalThis.LIBREPAPER_MODULES?.weavon is a URL. */
export function converterAvailable() {
  return Boolean(globalThis.LIBREPAPER_MODULES?.weavon);
}

function start() {
  const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  const pending = new Map();
  const current = { worker, pending };
  const discard = (message) => {
    if (client === current) client = null;
    loaded = false;
    worker.terminate();
    for (const job of pending.values()) job.reject(new Error(message));
    pending.clear();
  };
  worker.onmessage = ({ data }) => {
    const job = pending.get(data.id);
    if (!job) return;
    if (data.started) {
      loaded = true;
      job.onstart?.();
      return;
    }
    pending.delete(data.id);
    if (!data.error) return job.resolve(data.result);
    job.reject(new Error(data.error));
    if (data.fatal) discard(data.error);
  };
  const failed = (event) => discard(event.message || m.client_worker_failed());
  worker.onerror = failed;
  worker.onmessageerror = failed;
  return current;
}

/** Whether a converter worker has loaded its module, so a conversion starts at once. */
export function converterLoaded() {
  return loaded;
}

function run(options, files, onstart) {
  const url = moduleUrl();
  if (!url) return Promise.reject(new Error(m.client_unavailable()));
  client ||= start();
  const current = client;
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    current.pending.set(id, { resolve, reject, onstart });
    try {
      current.worker.postMessage({ id, url, options, files });
    } catch (error) {
      current.pending.delete(id);
      reject(error);
    }
  });
}

/**
 * Run a conversion once, in its worker.
 * options: a Pandoc defaults-file object, read by Weavon; the output file is chosen here.
 * files: { [projectPath]: string | Uint8Array }, the project, which holds the input file and its images.
 * onstart: optional, called when this job's module is ready and its conversion
 * begins. It does not settle the job.
 * Resolves { output: Uint8Array, warnings: object[], stderr: string }.
 */
export function convert(options, files, /** @type {{ onstart?: () => void }} */ { onstart } = {}) {
  const result = queue.then(() => run(options, files, onstart));
  queue = result.catch(() => {});
  return result;
}
