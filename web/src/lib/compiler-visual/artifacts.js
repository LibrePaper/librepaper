import { lastPreview, rememberPreview } from "../reader/preview-cache.js";
import { localDataForgotten } from "../local-data.js";
import { sha256Hex } from "../digest.js";

const LIMIT = 16 * 1024 * 1024;
const encoder = new TextEncoder();
// A deployment without the optional server-side cache should not pay a
// failed GET/PUT (and its timeout) for every preview.  This is deliberately a
// process-local capability: a reload is the natural point at which to probe
// again after the server has been upgraded.
let sharedCacheAvailable = true;

export function renderCacheAvailable() {
  return sharedCacheAvailable;
}

function stable(value) {
  if (value === null || typeof value !== "object") {
    if (value === undefined) throw new TypeError("undefined artifact input");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new TypeError("artifact inputs must be plain objects");
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
}

export async function artifactKey(input) {
  try {
    return await sha256Hex(encoder.encode(stable(input)));
  } catch { return null; }
}

const cacheId = (scope) => `compiler-artifact:${scope.id}`;
export async function readArtifact(scope, key) {
  if (localDataForgotten() || !scope?.id || !key) return null;
  try {
    const record = await lastPreview(cacheId(scope));
    if (record?.identity !== key || record.kind !== "html" || encoder.encode(record.html).byteLength > LIMIT) return null;
    return JSON.parse(record.html);
  } catch { return null; }
}
export async function writeArtifact(scope, key, page) {
  try {
    if (localDataForgotten() || !scope?.id || !key) return;
    const html = JSON.stringify(page);
    if (encoder.encode(html).byteLength > LIMIT) return;
    rememberPreview(cacheId(scope), { kind: "html", html }, key);
  } catch {}
}

const validKey = (key) => /^[a-f0-9]{64}$/.test(key);
export async function fetchShared(scope, key) {
  try {
    if (!sharedCacheAvailable || localDataForgotten() || !scope?.slug || !validKey(key)) return null;
    const response = await fetch(`/api/documents/${encodeURIComponent(scope.slug)}/render-cache?key=${key}`, { headers: scope.headers?.() || {}, ...(globalThis.AbortSignal?.timeout ? { signal: AbortSignal.timeout(2000) } : {}) });
    if (response.headers?.get("x-librepaper-render-cache") === "disabled") sharedCacheAvailable = false;
    if (!response.ok) return null;
    const html = await response.text();
    return encoder.encode(html).byteLength <= LIMIT ? html : null;
  } catch { return null; }
}
export async function publishShared(scope, key, page) {
  try {
    if (!sharedCacheAvailable || localDataForgotten() || !scope?.slug || !validKey(key) || !scope.canShare?.()) return null;
    const html = typeof page === "string" ? page : page?.html;
    if (typeof html !== "string" || encoder.encode(html).byteLength > LIMIT) return null;
    if (!scope.canShare?.()) return null;
    const response = await fetch(`/api/documents/${encodeURIComponent(scope.slug)}/render-cache?key=${key}`, { method: "PUT", headers: { ...(scope.headers?.() || {}), "Content-Type": "application/octet-stream", "x-librepaper-client": "1" }, body: html, ...(globalThis.AbortSignal?.timeout ? { signal: AbortSignal.timeout(10_000) } : {}) });
    if (response.status === 404) sharedCacheAvailable = false;
    return response.ok ? html : null;
  } catch { return null; }
}
