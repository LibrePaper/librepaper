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
 * rules are dropped; remaining failures are grouped into reader-facing reports.
 * @param {Array<{rule: string, message: string, possible_cause?: string, suggested_fix?: string}>} failures
 * @param {string} [format]
 * @returns {Array<{severity: "error", accessibility: true, message: string, hints: string[], details: Array<{rule: string, message: string}>}>}
 */
const GROUPS = [
  { rules: ["ISO 14289-1:2014:6.2:1", "ISO 14289-1:2014:7.1:11", "ISO 14289-1:2014:7.1:3"], title: () => m.pdfcheck_tags(), hint: (format) => m.pdfcheck_tags_hint({ format }), needs: "ISO 14289-1:2014:7.1:11" },
  { rules: ["ISO 14289-1:2014:7.1:8", "ISO 14289-1:2014:7.1:9"], title: () => m.pdfcheck_metadata(), hint: () => m.pdfcheck_metadata_hint(), needs: "ISO 14289-1:2014:7.1:8" },
  { rules: ["ISO 14289-1:2014:7.1:9"], title: () => m.pdfcheck_title(), hint: () => m.pdfcheck_title_hint() },
  { rules: ["ISO 14289-1:2014:7.2:34"], title: () => m.pdfcheck_language(), hint: () => m.pdfcheck_language_hint() },
  { rules: ["ISO 14289-1:2014:7.3:1"], title: () => m.pdfcheck_image(), hint: (format) => m.pdfcheck_image_hint({ format }) },
  { rules: ["ISO 14289-1:2014:7.7:1"], title: () => m.pdfcheck_formula(), hint: () => m.pdfcheck_formula_hint() },
  { rules: ["ISO 14289-1:2014:7.4.2:1"], title: () => m.pdfcheck_heading(), hint: () => m.pdfcheck_heading_hint() },
  { rules: ["ISO 14289-1:2014:6.1:1"], title: () => m.pdfcheck_version(), hint: () => m.pdfcheck_version_hint() },
];
export function diagnosticsOf(failures, format = "") {
  const relevant = failures.filter(({ rule }) => !rule.startsWith(CONFORMANCE_RULE_PREFIX) && rule !== CONFORMANCE_RULE);
  const used = new Set();
  const result = [];
  for (const group of GROUPS) {
    const grouped = relevant.filter((failure) => group.rules.includes(failure.rule) && !used.has(failure));
    if (!grouped.length) continue;
    if (group.needs && !grouped.some(({ rule }) => rule === group.needs)) continue;
    grouped.forEach((failure) => used.add(failure));
    result.push({ severity: "error", accessibility: true, message: group.title(), hints: [group.hint(format)], details: uniqueDetails(grouped) });
  }
  const unknown = new Map();
  for (const failure of relevant) {
    if (used.has(failure)) continue;
    const records = unknown.get(failure.rule) || [];
    records.push(failure);
    unknown.set(failure.rule, records);
  }
  for (const records of unknown.values()) {
    const failure = records[0];
    result.push({ severity: "error", accessibility: true, message: failure.possible_cause || m.pdfcheck_failure({ message: failure.message }), hints: failure.suggested_fix ? [failure.suggested_fix] : [], details: uniqueDetails(records) });
  }
  return result;
}

function uniqueDetails(records) {
  const seen = new Set();
  return records.flatMap(({ rule, message }) => {
    const key = `${rule}\0${message}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ rule, message }];
  });
}

/**
 * Check a PDF for PDF/UA failures in the worker. Never rejects: a check that
 * cannot run resolves to a single warning.
 * @returns {Promise<Array<{severity: "error"|"warning", message: string}>>}
 */
export async function checkPdf(bytes, { timeoutMs = 10000, format = "" } = {}) {
  try {
    return diagnosticsOf(await request(bytes, timeoutMs), format);
  } catch (error) {
    // A timeout or a missing module says so in the writer's language. Anything
    // else is the module's or the browser's own report, passed on as it is.
    const message = error?.shown || m.pdfcheck_unavailable({ reason: String(error?.message || error) });
    return [{ severity: "warning", accessibility: true, message, hints: [], details: [] }];
  }
}
