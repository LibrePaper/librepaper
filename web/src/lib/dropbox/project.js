import { contentHash } from "./api.js";
import { authHeaders } from "../api.js";
import { sha256Hex } from "../digest.js";
import { wordDiff } from "../word-diff.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const REJECTED_CHANGE_STATUSES = new Set([400, 401, 403, 404, 409, 413, 422]);

export function canonicalText(text) {
  return text.replace(/\r\n?/g, "\n");
}

async function jsonResponse(response) {
  if (!response.ok) throw Object.assign(new Error(`LibrePaper request failed (${response.status})`), {
    status: response.status,
    ...(response.status === 409 ? { tag: "stale", stale: true } : {}),
  });
  return response.json();
}

function endpoint(slug, suffix) {
  return `/api/documents/${encodeURIComponent(slug)}${suffix}`;
}

async function readProjectSnapshot(slug, key) {
  const snapshot = await jsonResponse(await fetch(endpoint(slug, "/project?unsuggested=1"), { headers: authHeaders(key) }));
  const entries = snapshot?.tree?.files;
  const texts = snapshot?.texts;
  const blockedPaths = new Set((Array.isArray(snapshot?.changes) ? snapshot.changes : [])
    .map((change) => change?.path).filter((path) => typeof path === "string"));
  if (!entries || typeof entries !== "object" || !texts || typeof texts !== "object") {
    throw new Error("LibrePaper returned an invalid project snapshot");
  }
  return { entries, texts, blockedPaths };
}

async function textFile(path, entry, text, blocked) {
  // Match the canonical LF bytes the project API stores.
  if (typeof text !== "string") throw new Error(`LibrePaper returned no text for ${path}`);
  const bytes = encoder.encode(canonicalText(text));
  return { path, kind: "text", hash: await contentHash(bytes), serverHash: entry.digest, bytes, blocked };
}

/** Read the reviewed path without fetching any asset contents. */
export async function projectTextFile(slug, key, path) {
  const { entries, texts, blockedPaths } = await readProjectSnapshot(slug, key);
  const entry = Object.hasOwn(entries, path) ? entries[path] : null;
  if (entry?.kind === "text") return textFile(path, entry, texts[path], blockedPaths.has(path));
  if (entry) return { path, kind: entry.kind, blocked: blockedPaths.has(path) };
  return null;
}

// An asset's digest names its bytes, so what is known about them never goes stale.
const assetHashes = new Map();

/** Download an asset by digest and verify it. */
export async function downloadAsset(slug, key, digest) {
  const response = await fetch(endpoint(slug, `/assets/${encodeURIComponent(digest)}`), { headers: authHeaders(key) });
  if (!response.ok) throw new Error(`LibrePaper asset download failed (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (await sha256Hex(bytes) !== digest) throw new Error(`LibrePaper returned a damaged asset: ${digest}`);
  return bytes;
}

/** Read the accepted project tree, with pending suggestions removed. */
export async function projectSnapshot(slug, key = "") {
  const { entries, texts, blockedPaths } = await readProjectSnapshot(slug, key);
  const files = [];
  for (const [path, entry] of Object.entries(entries)) {
    if (entry.kind === "text") {
      files.push(await textFile(path, entry, texts[path], blockedPaths.has(path)));
    } else if (entry.kind === "asset") {
      let known = assetHashes.get(entry.digest);
      if (!known) {
        const bytes = await downloadAsset(slug, key, entry.digest);
        known = { hash: await contentHash(bytes), size: bytes.byteLength };
        assetHashes.set(entry.digest, known);
      }
      files.push({ path, kind: "asset", hash: known.hash, serverHash: entry.digest, size: known.size, blocked: false });
    }
  }
  return { files: files.sort((a, b) => a.path.localeCompare(b.path)), blockedPaths };
}

/** @typedef {{ payload: string }} SourceChangeRequest */
/** @typedef {{ request: SourceChangeRequest | null, refusal: Error | null }} SourceChangeAttempt */

/** Upload the assets of the selected Dropbox imports and local deletions, then
 * build them as one checked source change. A retry resends the returned payload
 * so the server can answer from its receipt. Returns null when nothing changes.
 * @returns {Promise<string | null>}
 */
export async function prepareSourceChange(slug, rows, key = "", versionName = undefined, signal = undefined) {
  signal?.throwIfAborted();
  const imports = rows.filter((row) => row.action === "import");
  const deletes = rows.filter((row) => row.action === "deleteLocal");
  const renames = rows.filter((row) => row.action === "renameProject");
  const create = [];
  const patches = [];
  const dependencies = [];
  const deleteFiles = [];
  const renameFiles = [];
  const putBinary = [];

  for (const row of imports) {
    if (!row.remote?.bytes) throw new Error(`Dropbox bytes are missing for ${row.path}`);
    const bytes = row.remote.bytes instanceof Uint8Array ? row.remote.bytes : new Uint8Array(row.remote.bytes);
    const digest = await sha256Hex(bytes);
    if (row.local) {
      if (row.local.kind === "asset") {
        signal?.throwIfAborted();
        await jsonResponse(await fetch(endpoint(slug, "/assets"), {
          method: "PUT", headers: authHeaders(key, "application/octet-stream"), body: bytes,
        }));
        putBinary.push({ path: row.path, hash: digest, expect: row.local.serverHash ?? row.local.hash });
      } else {
        const before = decoder.decode(row.local.bytes);
        const after = canonicalText(decoder.decode(bytes));
        dependencies.push({ path: row.path, file_hash: row.local.serverHash ?? row.local.hash, start: 0, end: 0, exact: "" });
        for (const change of wordDiff(before, after)) {
          patches.push({
            path: row.path,
            start: encoder.encode(before.slice(0, change.fromA)).byteLength,
            end: encoder.encode(before.slice(0, change.toA)).byteLength,
            exact: before.slice(change.fromA, change.toA),
            replacement: after.slice(change.fromB, change.toB),
          });
        }
      }
    } else if (row.remote.kind === "asset") {
      signal?.throwIfAborted();
      await jsonResponse(await fetch(endpoint(slug, "/assets"), {
        method: "PUT", headers: authHeaders(key, "application/octet-stream"), body: bytes,
      }));
      putBinary.push({ path: row.path, hash: digest, expect: null });
    } else {
      create.push({ path: row.path, text: canonicalText(decoder.decode(bytes)) });
    }
  }
  for (const row of deletes) {
    if (row.local.kind === "text") dependencies.push({ path: row.path, file_hash: row.local.serverHash ?? row.local.hash, start: 0, end: 0, exact: "" });
    deleteFiles.push({ path: row.path, expect: row.local.serverHash ?? row.local.hash });
  }
  for (const row of renames) {
    if (!row.from || !row.local) throw new Error(`Dropbox rename source is missing for ${row.path}`);
    renameFiles.push({ from: row.from, to: row.path, expect: row.local.serverHash ?? row.local.hash });
  }

  const change = { dependencies, patches, create, rename: renameFiles, delete: deleteFiles, put_binary: putBinary };
  if (![patches, create, renameFiles, deleteFiles, putBinary].some((operations) => operations.length)) return null;
  const sync = { provider: "dropbox", message: versionName?.trim() || "Dropbox sync" };
  signal?.throwIfAborted();
  const operation = `v2.${Date.now()}.${crypto.randomUUID().replaceAll("-", "")}`;
  return JSON.stringify({ operation, change, sync });
}

/** Send a prepared change. A definitive refusal ends the attempt; any other
 * failure keeps `attempt.request` so the same payload can be resent.
 * @param {string} slug
 * @param {SourceChangeRequest} request
 * @param {string} key
 * @param {SourceChangeAttempt} attempt
 */
export async function dispatchSourceChange(slug, request, key, attempt) {
  const response = await fetch(endpoint(slug, "/source-change"), {
    method: "POST",
    body: request.payload,
    headers: authHeaders(key, "application/json"),
  });
  try {
    await jsonResponse(response);
  } catch (error) {
    if (REJECTED_CHANGE_STATUSES.has(response.status)) {
      attempt.request = null;
      attempt.refusal = error instanceof Error ? error : new Error(String(error));
    }
    throw error;
  }
  attempt.request = null;
}
