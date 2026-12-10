import { m } from "../paraglide/messages.js";

// One PDF check worker, started on first use and shared by every check. The
// module is loaded only when a document is first checked. A worker that fails
// or stalls is terminated, and the next check starts a fresh one.

let client = null;
let sequence = 0;

// Rules about claiming conformance rather than content. A tagged PDF that does
// not claim PDF/UA always fails these, and they say nothing about what a reader
// can use, so they are not reported.
const CONFORMANCE_RULE_PREFIX = "ISO 14289-1:2014:5:";
const CONFORMANCE_RULE = "ISO 14289-1:2014:7.1:10";

function moduleUrl() {
  const url = globalThis.LIBREPAPER_MODULES?.page;
  return url ? new URL(url, globalThis.location.href).href : null;
}

function start() {
  const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  const current = { worker, pending: new Map() };
  worker.onmessage = ({ data }) => {
    const job = current.pending.get(data.id);
    if (!job) return;
    current.pending.delete(data.id);
    clearTimeout(job.timer);
    if (!data.error) return job.resolve(data.failures);
    job.reject(new Error(data.error));
    discard(current, new Error(data.error));
  };
  const failed = (event) => discard(current, new Error(event.message || "worker failed"));
  worker.onerror = failed;
  worker.onmessageerror = failed;
  return current;
}

function discard(current, error) {
  if (client === current) client = null;
  current.worker.terminate();
  for (const job of current.pending.values()) {
    clearTimeout(job.timer);
    job.reject(error);
  }
  current.pending.clear();
}

function request(bytes, timeoutMs) {
  const url = moduleUrl();
  if (!url) return Promise.reject(Object.assign(new Error("page.wasm is not offered"), { shown: m.pdfcheck_not_offered() }));
  client ||= start();
  const current = client;
  const id = ++sequence;
  // The caller's buffer stays the caller's: the worker gets a copy, and only
  // that copy's buffer is transferred.
  const copy = bytes.slice();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      discard(current, Object.assign(new Error(`no reply within ${timeoutMs} ms`), {
        shown: m.pdfcheck_timed_out({ seconds: Math.round(timeoutMs / 1000) }),
      }));
    }, timeoutMs);
    current.pending.set(id, { resolve, reject, timer });
    try {
      current.worker.postMessage({ id, url, bytes: copy }, [copy.buffer]);
    } catch (error) {
      current.pending.delete(id);
      clearTimeout(timer);
      reject(error);
    }
  });
}

/**
 * The failures a PDF/UA check reports, as shown to the writer. Conformance
 * rules are dropped; each remaining failure becomes an error.
 * failures: Array<{ rule: string, message: string }>.
 * @returns {Array<{severity: "error", message: string}>}
 */
export function diagnosticsOf(failures) {
  return failures
    .filter(({ rule }) => !rule.startsWith(CONFORMANCE_RULE_PREFIX) && rule !== CONFORMANCE_RULE)
    .map(({ message }) => ({ severity: "error", message: m.pdfcheck_failure({ message }) }));
}

/**
 * Check a PDF for PDF/UA failures in the worker. Never rejects: a check that
 * cannot run resolves to a single warning.
 * @returns {Promise<Array<{severity: "error"|"warning", message: string}>>}
 */
export async function checkPdf(bytes, { timeoutMs = 10000 } = {}) {
  try {
    return diagnosticsOf(await request(bytes, timeoutMs));
  } catch (error) {
    // A timeout or a missing module says so in the writer's language. Anything
    // else is the module's or the browser's own report, passed on as it is.
    const message = error?.shown || m.pdfcheck_unavailable({ reason: String(error?.message || error) });
    return [{ severity: "warning", message }];
  }
}
