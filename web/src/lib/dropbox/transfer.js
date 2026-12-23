import { compare } from "../sync/plan.js";
import { projectSnapshot, projectTextFile, downloadAsset, prepareSourceChange, canonicalText, dispatchSourceChange } from "./project.js";
import { checkPath } from "../paths.js";
import { readDropboxIgnore, ignoreMatcher } from "./ignore.js";
import { contentHash } from "./api.js";

const PREFIX = "librepaper.dropbox.base.";
const DIFF_SIZE_LIMIT = 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
// By the folder's lasting id, so a renamed folder keeps its history.
const keyFor = ({ slug, client, folder, folderId = folder }) => `${PREFIX}${encodeURIComponent(client.accountId)}:${encodeURIComponent(slug)}:${encodeURIComponent(folderId)}`;
function readBase(target) {
  try { return JSON.parse(localStorage.getItem(keyFor(target)) || "{}"); }
  catch (error) { throw new Error(`Dropbox sync baseline is unreadable: ${error.message}`); }
}
function writeBase(target, base) { localStorage.setItem(keyFor(target), JSON.stringify(base)); }
const stale = (message, failedPath = undefined) => Object.assign(new Error(message), { stale: true, failedPath });
const fullPath = (folder, path) => `${folder.replace(/\/$/, "")}/${path}`;
const rawHash = (file) => file.rawHash ?? file.hash;

function sameVersion(current, reviewed) {
  if (!current || !reviewed) return !current && !reviewed;
  return rawHash(current) === rawHash(reviewed) && (current.id ?? null) === (reviewed.id ?? null) && current.rev === reviewed.rev;
}

function sharedRecord(hash, remote, lineEnding = undefined) {
  return {
    hash,
    remoteHash: rawHash(remote),
    remoteId: remote.id ?? null,
    remoteRev: remote.rev ?? null,
    ...(lineEnding !== undefined ? { lineEnding } : {}),
  };
}

function lineEndingOf(bytes) {
  const first = bytes.findIndex((byte) => byte === 13 || byte === 10);
  if (bytes[first] !== 13) return "\n";
  return bytes[first + 1] === 10 ? "\r\n" : "\r";
}

function rememberedLineEnding(record, remote) {
  if (!remote || record?.remoteHash === rawHash(remote)) return record?.lineEnding;
}

function sharedReviewedRecord(row, record) {
  const lineEnding = rememberedLineEnding(record, row.remote) ??
    (row.local.kind === "text" && row.local.hash === rawHash(row.remote) ? "\n" : undefined);
  return sharedRecord(row.local.hash, row.remote, lineEnding);
}

async function listDropboxFiles(client, folder) {
  const files = await client.listFiles(folder);
  const { text, revision } = await readDropboxIgnore(client, folder, files);
  const ignored = ignoreMatcher(text);
  return { files: files.filter((file) => !ignored(file.path)), ignored, ignoreRevision: revision };
}

const foldedPath = (path) => path.normalize("NFC").toLowerCase();

/** Read both sides and compare them with the baseline, minus ignored paths. */
async function readCurrent({ slug, client, folder, linkKey }, base) {
  const [{ files: local, blockedPaths }, { files: remote, ignored, ignoreRevision }, configResponse] = await Promise.all([
    projectSnapshot(slug, linkKey), listDropboxFiles(client, folder), fetch("/api/config").then((response) => response.ok ? response.json() : null),
  ]);
  const localFiles = local.filter((file) => !ignored(file.path));
  const localKinds = new Map(localFiles.map((file) => [file.path, file.kind]));
  const remoteFiles = remote.map((file) => {
    if (file.blocked === true) blockedPaths.add(file.path);
    const kind = localKinds.get(file.path) ?? checkPath(configResponse, file.path).kind ?? "blocked";
    const record = base[file.path];
    // Reuse the canonical hash for known bytes. Other text is normalized
    // when selected for import so preview needs only Dropbox metadata.
    const hash = kind === "text" && record && record.remoteHash === file.hash ? record.hash : file.hash;
    return { ...file, rawHash: file.hash, hash, kind, blocked: blockedPaths.has(file.path) || kind === "blocked" };
  });
  const filteredBase = Object.fromEntries(Object.entries(base).filter(([path]) => !ignored(path)));
  // Keep unsupported entries in the comparison so they still protect
  // collisions and shared history. Hide only unrelated remote-only entries.
  const foldedCounts = new Map();
  for (const path of new Set([...localKinds.keys(), ...remoteFiles.map((file) => file.path)])) {
    const key = foldedPath(path);
    foldedCounts.set(key, (foldedCounts.get(key) ?? 0) + 1);
  }
  const rows = compare(localFiles, remoteFiles, filteredBase).filter((row) =>
    !configResponse || row.local || row.remote?.kind !== "blocked" ||
    foldedCounts.get(foldedPath(row.path)) > 1 ||
    blockedPaths.has(row.path) || Object.hasOwn(filteredBase, row.path));
  const emptyTarget = Object.keys(filteredBase).length > 0 && !rows.some((row) => row.remote && row.kind !== "blocked");
  return { rows, filteredBase, ignoreRevision, emptyTarget };
}

/** The same bytes under a new revision or file id mean the file was deleted and
 * recreated or restored, so the baseline no longer describes its history. */
const historyChanged = (row, record) => !!row.remote && record?.remoteHash === rawHash(row.remote) &&
  ((record.remoteRev && record.remoteRev !== row.remote.rev) || (record.remoteId && record.remoteId !== row.remote.id));

function withoutBytes(file) {
  if (!file) return null;
  const { bytes, ...rest } = file;
  return { ...rest, size: bytes?.byteLength ?? file.size };
}

/**
 * Compare the project with Dropbox for review. `emptyTarget` is set when a
 * non-empty baseline meets a Dropbox folder with nothing usable in it.
 * @param {string} slug
 * @param {ReturnType<typeof import("./api.js").createDropboxClient>} client
 * @param {string} folder
 * @param {string} [linkKey]
 * @param {string} [folderId] what the baseline is kept under
 * @returns {Promise<{ rows: import("../sync/plan.js").ComparedRow[], emptyTarget: boolean, ignoreRevision: string | null }>}
 */
export async function previewSnapshot(slug, client, folder, linkKey = "", folderId = folder) {
  const target = { slug, client, folder, folderId, linkKey };
  const base = readBase(target);
  const { rows: compared, filteredBase, emptyTarget, ignoreRevision } = await readCurrent(target, base);
  const rows = compared.map((row) => {
    const record = filteredBase[row.path];
    if (row.kind === "same" && row.local && row.remote) base[row.path] = sharedReviewedRecord(row, record);
    if (!row.local && !row.remote) delete base[row.path];
    const reviewed = { ...row, local: withoutBytes(row.local) };
    if (row.kind !== "blocked" && row.kind !== "same" && historyChanged(row, record)) reviewed.kind = "conflict";
    return reviewed;
  });
  writeBase(target, base);
  return { rows, emptyTarget, ignoreRevision };
}

/**
 * The project text (`old`) and the Dropbox text (`new`) of one reviewed row.
 * @returns {Promise<{ old: string | null, new: string | null } | { binary: true } | { too_large: true }>}
 */
export async function differences(slug, client, folder, row, linkKey = "") {
  if (row.local?.kind === "asset" || row.remote?.kind === "asset") return { binary: true };
  if ((row.local?.size ?? row.local?.bytes?.byteLength ?? 0) > DIFF_SIZE_LIMIT || (row.remote?.size ?? 0) > DIFF_SIZE_LIMIT) return { too_large: true };
  const local = await projectTextFile(slug, linkKey, row.path);
  if (local?.kind !== row.local?.kind || local?.blocked || !sameVersion(local, row.local)) throw stale(`Reviewed file changed: ${row.path}`);
  let remote = null;
  if (row.remote) {
    const bytes = await client.download(fullPath(folder, row.path), row.remote.rev, row.remote.id);
    if (bytes.byteLength > DIFF_SIZE_LIMIT) return { too_large: true };
    remote = canonicalText(decoder.decode(bytes));
  }
  return { old: local && "bytes" in local ? decoder.decode(local.bytes) : null, new: remote };
}

/**
 * What the project change must leave behind, and the baseline records to save
 * once it is confirmed. Kept with the request so a resend can finish the job.
 * @typedef {{
 *   paths: Map<string, { kind: string, hash: string } | null>,
 *   baseline: Map<string, ReturnType<typeof sharedRecord> | undefined>,
 * }} Batch
 * @typedef {{ request: (import("./project.js").SourceChangeRequest & Batch) | null, refusal: Error | null }} ProjectChange
 */

const sameLocal = (current, reviewed) => sameVersion(current, reviewed) && current?.serverHash === reviewed?.serverHash;

/** Refuse unless every file is still as reviewed. A pending project change may
 * have landed already, so its paths may instead hold exactly the expected result. */
function verifyRows(rows, now, pending) {
  let before = true;
  let after = true;
  for (const row of rows) {
    const current = now.get(row.path);
    const local = current?.local ?? null;
    let localOk = sameLocal(local, row.local);
    const expected = pending?.paths.get(row.path);
    if (pending?.paths.has(row.path)) {
      before &&= localOk;
      after &&= expected == null ? local == null : local?.kind === expected.kind && local.hash === expected.hash;
      localOk = before || after;
    }
    if (current?.kind === "blocked" || !localOk || !sameVersion(current?.remote ?? null, row.remote)) {
      throw stale(`Reviewed file changed: ${row.path}`, row.path);
    }
  }
}

/** Download a reviewed import and return the project row and baseline record. */
async function downloadImport(target, row, current, state, signal) {
  signal?.throwIfAborted();
  state.failedPath = row.path;
  const { local, remote } = current;
  const raw = await target.client.download(fullPath(target.folder, row.path), remote.rev, remote.id);
  const text = remote.kind === "text";
  const bytes = text ? encoder.encode(canonicalText(decoder.decode(raw))) : raw;
  const hash = await contentHash(bytes);
  state.failedPath = null;
  return {
    row: { ...row, local, remote: { ...remote, hash, bytes } },
    record: sharedRecord(hash, remote, text ? lineEndingOf(raw) : undefined),
  };
}

/** Turn a deletion plus an import of the same file id and bytes into a project rename. */
function pairRenames(imports, removals, base) {
  const paired = new Set();
  const changes = imports.map((imported) => {
    if (imported.local || imported.remote.kind !== "text" || !imported.remote.id) return imported;
    const candidates = removals.filter((removed) => removed.local?.kind === "text" &&
      base[removed.path]?.remoteId === imported.remote.id && removed.local.hash === imported.remote.hash);
    if (candidates.length !== 1) return imported;
    paired.add(candidates[0].path);
    return { ...imported, action: "renameProject", from: candidates[0].path, local: candidates[0].local };
  });
  return [...changes, ...removals.filter((removed) => !paired.has(removed.path))];
}

/** Download the imports, check them and send the one source change. Returns what
 * it left behind, to save in the baseline. A change that no longer applies is
 * refused by the server and nothing is saved. */
async function stageProject(target, rows, now, base, state, projectChange, message, signal) {
  const downloaded = [];
  for (const row of rows.filter((candidate) => candidate.action === "import")) {
    downloaded.push(await downloadImport(target, row, now.get(row.path), state, signal));
  }
  const removals = rows.filter((row) => row.action === "deleteLocal").map((row) => ({ ...row, local: now.get(row.path).local }));
  const changes = pairRenames(downloaded.map(({ row }) => row), removals, base);
  const batch = {
    paths: new Map([
      ...downloaded.map(({ row }) => [row.path, { kind: row.remote.kind, hash: row.remote.hash }]),
      ...removals.map((row) => [row.path, null]),
    ]),
    baseline: new Map([...downloaded.map(({ row, record }) => [row.path, record]), ...removals.map((row) => [row.path, undefined])]),
  };
  state.failedPath = batch.paths.size === 1 ? [...batch.paths.keys()][0] : null;
  const payload = await prepareSourceChange(target.slug, changes, target.linkKey, message, signal);
  if (payload) {
    projectChange.request = { payload, ...batch };
    await dispatchSourceChange(target.slug, projectChange.request, target.linkKey, projectChange);
  }
  return batch;
}

/** Upload one project file, keeping the line endings the Dropbox file uses. */
async function upload(target, row, current, record, signal) {
  const { client, folder } = target;
  const { local, remote } = current;
  const path = fullPath(folder, row.path);
  let bytes = local.bytes ?? await downloadAsset(target.slug, target.linkKey, local.serverHash);
  let lineEnding;
  if (local.kind === "text") {
    lineEnding = rememberedLineEnding(record, remote);
    if (lineEnding === undefined) lineEnding = remote ? lineEndingOf(await client.download(path, remote.rev, remote.id)) : "\n";
    if (lineEnding !== "\n") bytes = encoder.encode(decoder.decode(bytes).replaceAll("\n", lineEnding));
  }
  signal?.throwIfAborted();
  const uploaded = await client.upload(path, bytes, remote?.rev ?? null);
  return sharedRecord(local.hash, { ...uploaded, id: uploaded.id ?? remote?.id }, lineEnding);
}

/** Write to Dropbox one file at a time, uploads first, saving the baseline after each. */
async function writeDropbox(target, rows, now, base, update, state, signal) {
  const writes = [...rows.filter((row) => row.action === "export"), ...rows.filter((row) => row.action === "deleteRemote")];
  for (const row of writes) {
    signal?.throwIfAborted();
    state.failedPath = row.path;
    const current = now.get(row.path);
    if (row.action === "export") {
      update[row.path] = await upload(target, row, current, base[row.path], signal);
    } else {
      await target.client.remove(fullPath(target.folder, row.path), current.remote.rev);
      delete update[row.path];
    }
    writeBase(target, update);
    state.complete([row.path]);
  }
}

async function transfer(target, rows, message, options, state) {
  const { signal, projectChange, ignoreRevision } = options;
  signal?.throwIfAborted();
  if (projectChange.refusal) throw projectChange.refusal;
  const base = readBase(target);
  const current = await readCurrent(target, base);
  signal?.throwIfAborted();
  if (current.ignoreRevision !== ignoreRevision) throw stale("Dropbox ignore rules changed");
  if (current.emptyTarget && rows.some((row) => row.action === "deleteLocal")) {
    throw stale("Dropbox target is empty; review is required before deleting project files");
  }
  const now = new Map(current.rows.map((row) => [row.path, row]));
  const pending = projectChange.request;
  verifyRows(rows, now, pending);

  const update = { ...base };
  const projectRows = rows.filter((row) => row.action === "import" || row.action === "deleteLocal");
  if (pending || projectRows.length) {
    signal?.throwIfAborted();
    // A pending request is resent unchanged; the server answers from its receipt.
    let batch = pending;
    if (pending) await dispatchSourceChange(target.slug, pending, target.linkKey, projectChange);
    else batch = await stageProject(target, projectRows, now, base, state, projectChange, message, signal);
    for (const [path, record] of batch.baseline) {
      if (record) update[path] = record;
      else delete update[path];
    }
    writeBase(target, update);
    state.complete([...batch.paths.keys()]);
  }
  await writeDropbox(target, rows, now, base, update, state, signal);
}

/**
 * Apply the approved rows, each with an action of import, export, deleteLocal or
 * deleteRemote. Imports and local deletions go to the project as one checked
 * change; Dropbox is then written one file at a time.
 * @param {{ signal?: AbortSignal, onProgress?: (progress: { completed: number, total: number }) => void, completedPaths?: Set<string>, projectChange?: ProjectChange, ignoreRevision?: string | null, folderId?: string }} [options]
 */
export async function sync(slug, client, folder, rows, linkKey = "", message = undefined, options = {}) {
  const { onProgress, completedPaths = new Set(), projectChange = { request: null, refusal: null }, folderId } = options;
  const state = {
    failedPath: null,
    complete(paths) {
      for (const path of paths) completedPaths.add(path);
      state.failedPath = null;
      onProgress?.({ completed: completedPaths.size, total: rows.length });
    },
  };
  const remaining = rows.filter((row) => !completedPaths.has(row.path));
  try {
    return await transfer({ slug, client, folder, folderId, linkKey }, remaining, message, { ...options, projectChange }, state);
  } catch (error) {
    const details = /** @type {{ status?: number, tag?: string, stale?: boolean, failedPath?: string }} */ (error);
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
      completed: completedPaths.size,
      stale: details?.stale ?? false,
      ...(Number.isInteger(details?.status) ? { status: details.status } : {}),
      ...(typeof details?.tag === "string" ? { tag: details.tag } : {}),
      ...(state.failedPath && details?.failedPath === undefined ? { failedPath: state.failedPath } : {}),
    });
  }
}
