import { plan, resolve } from "./plan.js";
import { projectSnapshot, projectTextFile, applyChanges, canonicalText, dispatchSourceChange } from "./project.js";
import { checkPath } from "../paths.js";
import { readDropboxIgnore, ignoreMatcher } from "./ignore.js";
import { contentHash } from "./api.js";

const PREFIX = "librepaper.dropbox.base.";
const TRANSFER_ACTIONS = new Set(["export", "import", "deleteLocal", "deleteRemote"]);
const DIFF_SIZE_LIMIT = 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const keyFor = (slug, client, folder) => `${PREFIX}${encodeURIComponent(client.accountId)}:${encodeURIComponent(slug)}:${encodeURIComponent(folder)}`;
function readBase(slug, client, folder) {
  try { return JSON.parse(localStorage.getItem(keyFor(slug, client, folder)) || "{}"); }
  catch (error) { throw new Error(`Dropbox sync baseline is unreadable: ${error.message}`); }
}
function writeBase(slug, client, folder, base) { localStorage.setItem(keyFor(slug, client, folder), JSON.stringify(base)); }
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

async function comparison(slug, client, folder, linkKey, base) {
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
  const foldedPathCounts = new Map();
  for (const path of new Set([...localKinds.keys(), ...remoteFiles.map((file) => file.path)])) {
    const key = path.normalize("NFC").toLowerCase();
    foldedPathCounts.set(key, (foldedPathCounts.get(key) ?? 0) + 1);
  }
  const rows = plan(localFiles, remoteFiles, filteredBase).filter((row) =>
    !configResponse || row.local || row.remote?.kind !== "blocked" ||
    foldedPathCounts.get(row.path.normalize("NFC").toLowerCase()) > 1 ||
    blockedPaths.has(row.path) || Object.hasOwn(filteredBase, row.path));
  const emptyTarget = !rows.some((row) => row.remote && row.kind !== "blocked");
  return { rows, filteredBase, ignored, ignoreRevision, emptyTarget };
}

export async function previewSnapshot(slug, client, folder, linkKey = "") {
  const base = readBase(slug, client, folder);
  const current = await comparison(slug, client, folder, linkKey, base);
  const { emptyTarget, filteredBase, ignoreRevision } = current;
  const rows = current.rows.map((row) => {
    const { bytes, ...localFile } = row.local ?? {};
    const local = row.local ? { ...localFile, size: bytes.byteLength } : null;
    const compared = { ...row, local };
    const reviewed = { ...compared, ignoreRevision, emptyTarget: false, remoteHistoryChanged: false };
    const record = filteredBase[row.path];
    if (row.kind === "same" && local && row.remote) {
      base[row.path] = sharedReviewedRecord(compared, record);
    }
    if (!local && !row.remote) delete base[row.path];
    if (row.kind === "blocked" || row.kind === "same") return reviewed;
    if (emptyTarget && local && Object.hasOwn(filteredBase, row.path)) {
      return { ...reviewed, action: null, emptyTarget: true };
    }
    if (row.remote && record?.remoteHash === rawHash(row.remote) &&
        ((record.remoteRev && record.remoteRev !== row.remote.rev) || (record.remoteId && record.remoteId !== row.remote.id))) {
      return { ...reviewed, kind: "conflict", action: null, remoteHistoryChanged: true };
    }
    return reviewed;
  });
  writeBase(slug, client, folder, base);
  return { rows, ignoreRevision };
}

export async function preview(slug, client, folder, linkKey = "") {
  return (await previewSnapshot(slug, client, folder, linkKey)).rows;
}

export async function differences(slug, client, folder, row, linkKey = "") {
  if (row.local?.kind === "asset" || row.remote?.kind === "asset") return { binary: true };
  if ((row.local?.size ?? row.local?.bytes?.byteLength ?? 0) > DIFF_SIZE_LIMIT || (row.remote?.size ?? 0) > DIFF_SIZE_LIMIT) return { too_large: true };
  const local = await projectTextFile(slug, linkKey, row.path);
  if (local?.kind !== row.local?.kind || local?.blocked || !sameVersion(local, row.local)) throw Object.assign(new Error(`Reviewed file changed: ${row.path}`), { stale: true });
  let remote = null;
  if (row.remote) {
    const bytes = await client.download(fullPath(folder, row.path), row.remote.rev, row.remote.id);
    if (bytes.byteLength > DIFF_SIZE_LIMIT) return { too_large: true };
    remote = canonicalText(decoder.decode(bytes));
  }
  return {
    local: local && "bytes" in local ? decoder.decode(local.bytes) : null,
    remote,
  };
}

/**
 * @typedef {import("./project.js").SourceChangeAttempt & {
 *   batch: {
 *     paths: Map<string, { kind: string, hash: string } | null>,
 *     baseline: Map<string, ReturnType<typeof sharedRecord> | undefined>,
 *     imported: number,
 *     deleted: number,
 *   } | null
 * }} ProjectChange
 */

async function syncTask(slug, client, folder, rows, linkKey, state, versionName, signal, projectChange) {
  signal?.throwIfAborted();
  if (projectChange.refusal) throw projectChange.refusal;
  const request = projectChange.request;
  const recovery = request && projectChange.batch;
  const base = readBase(slug, client, folder);
  const { rows: current, ignored, ignoreRevision, emptyTarget, filteredBase } = await comparison(slug, client, folder, linkKey, base);
  signal?.throwIfAborted();
  for (const row of rows) {
    if (ignored(row.path)) throw Object.assign(new Error(`Ignored file: ${row.path}`), { stale: true, failedPath: row.path });
  }
  const currentByPath = new Map(current.map((row) => [row.path, row]));
  const selected = [];
  const output = { imported: 0, exported: 0, skipped: 0, deleted: 0 };
  if (emptyTarget && Object.keys(filteredBase).length > 0 && rows.some((row) => row.action === "deleteLocal")) {
    throw Object.assign(new Error("Dropbox target is empty; review is required before deleting project files"), { stale: true });
  }
  const update = { ...base };
  const pendingWrites = [];
  let matchesBefore = true;
  let matchesAfter = true;
  for (const row of rows) {
    if (row.kind === "blocked" || row.action === "skip") continue;
    const currentRow = currentByPath.get(row.path);
    const nowLocal = currentRow?.local ?? null;
    const nowRemote = currentRow?.remote ?? null;
    const unchanged = sameVersion(nowLocal, row.local) &&
      nowLocal?.serverHash === row.local?.serverHash;
    if (recovery?.paths.has(row.path)) {
      const expected = recovery.paths.get(row.path);
      matchesBefore &&= unchanged;
      matchesAfter &&= expected == null ? nowLocal == null :
        nowLocal?.kind === expected.kind && nowLocal.hash === expected.hash;
    }
    if ((Object.hasOwn(row, "ignoreRevision") && row.ignoreRevision !== ignoreRevision) ||
        currentRow?.kind === "blocked" || !(recovery?.paths.has(row.path) ? matchesBefore || matchesAfter : unchanged) ||
        !sameVersion(nowRemote, row.remote)) {
      throw Object.assign(new Error(`Reviewed file changed: ${row.path}`), { stale: true, failedPath: row.path });
    }
  }
  for (const row of rows) {
    if (recovery?.paths.has(row.path)) continue;
    const action = row.action;
    const currentRow = currentByPath.get(row.path);
    const nowLocal = currentRow?.local ?? null;
    const nowRemote = currentRow?.remote ?? null;
    if (action === "skip" || row.kind === "blocked") {
      output.skipped++;
      if (row.kind === "same" && row.local && row.remote && row.local.hash === row.remote.hash &&
          currentRow?.kind !== "blocked" && sameVersion(nowLocal, row.local) && sameVersion(nowRemote, row.remote)) {
        update[row.path] = sharedReviewedRecord(row, base[row.path]);
      }
      continue;
    }
    if (!TRANSFER_ACTIONS.has(action)) throw new Error(`Choose an action for ${row.path}`);
    if (action === "import") {
      if (nowRemote) {
        signal?.throwIfAborted();
        state.failedPath = row.path;
        const raw = await client.download(fullPath(folder, row.path), nowRemote.rev, nowRemote.id);
        const kind = nowLocal?.kind ?? row.remote.kind;
        const lineEnding = kind === "text" ? lineEndingOf(raw) : undefined;
        const bytes = kind === "text" ? encoder.encode(canonicalText(decoder.decode(raw))) : raw;
        const canonicalHash = await contentHash(bytes);
        selected.push({ ...row, action: "import", local: nowLocal, remote: { ...nowRemote, hash: canonicalHash, kind, bytes } });
        update[row.path] = sharedRecord(canonicalHash, nowRemote, lineEnding);
        output.imported++;
        state.failedPath = null;
      } else if (nowLocal) {
        throw new Error(`Remote file is missing: ${row.path}`);
      }
    } else if (action === "export") {
      if (nowLocal) {
        pendingWrites.push(async () => {
          signal?.throwIfAborted();
          state.failedPath = row.path;
          const path = fullPath(folder, row.path);
          let bytes = nowLocal.bytes;
          let lineEnding;
          if (nowLocal.kind === "text") {
            lineEnding = rememberedLineEnding(base[row.path], nowRemote);
            if (lineEnding === undefined) {
              lineEnding = nowRemote ? lineEndingOf(await client.download(path, nowRemote.rev, nowRemote.id)) : "\n";
            }
            if (lineEnding !== "\n") bytes = encoder.encode(decoder.decode(bytes).replaceAll("\n", lineEnding));
          }
          signal?.throwIfAborted();
          const uploaded = await client.upload(path, bytes, nowRemote?.rev ?? null);
          update[row.path] = sharedRecord(nowLocal.hash, { ...uploaded, id: uploaded.id ?? nowRemote?.id }, lineEnding);
          writeBase(slug, client, folder, update);
          output.exported++;
          state.complete([row.path]);
        });
      } else if (nowRemote) {
        throw new Error(`Local file is missing: ${row.path}`);
      }
    } else if (action === "deleteLocal") {
      selected.push({ ...row, action, local: nowLocal }); delete update[row.path]; output.deleted++;
    } else if (action === "deleteRemote") {
      if (nowRemote) pendingWrites.push(async () => {
        signal?.throwIfAborted();
        state.failedPath = row.path;
        await client.remove(fullPath(folder, row.path), nowRemote.rev);
        delete update[row.path]; writeBase(slug, client, folder, update); output.deleted++;
        state.complete([row.path]);
      });
    }
  }
  // Project changes are one checked source-change transaction. If it fails,
  // no baseline is advanced; successful Dropbox writes are discoverable on retry.
  const postImage = new Map(selected.map((row) => [row.path, row.action === "import"
    ? { kind: row.remote.kind, hash: row.remote.hash }
    : null]));
  const removals = selected.filter((row) => row.action === "deleteLocal");
  for (const imported of selected.filter((row) => row.action === "import" && row.remote?.id)) {
    const candidates = removals.filter((removed) => {
      const record = base[removed.path];
      const id = record && typeof record === "object" ? record.remoteId : null;
      return removed.path !== imported.path && imported.local == null && removed.local?.kind === "text" &&
        imported.remote.kind === "text" && id === imported.remote.id && removed.local?.hash === imported.remote.hash;
    });
    if (candidates.length === 1) {
      const removed = candidates[0];
      imported.action = "renameProject";
      imported.from = removed.path;
      imported.local = removed.local;
      removed.action = "pairedRename";
      output.deleted--;
      delete update[removed.path];
    }
  }
  if (recovery) {
    signal?.throwIfAborted();
    await dispatchSourceChange(slug, request, linkKey, projectChange);
    for (const [path, record] of recovery.baseline) {
      if (record) update[path] = record;
      else delete update[path];
    }
    output.imported = recovery.imported;
    output.deleted = recovery.deleted;
  } else if (selected.length) {
    state.failedPath = selected.length === 1 ? selected[0].path : null;
    projectChange.batch = {
      paths: postImage,
      baseline: new Map(selected.map(({ path }) => [path, update[path]])),
      imported: output.imported,
      deleted: output.deleted,
    };
    await applyChanges(slug, selected, linkKey, versionName, { accountId: client.accountId, folder, signal, attempt: projectChange });
  }
  writeBase(slug, client, folder, update);
  projectChange.batch = null;
  if (recovery) state.complete([...recovery.paths.keys()]);
  else if (selected.length) state.complete(selected.map((row) => row.path));
  for (const write of pendingWrites) await write();
  return output;
}

/** @param {{ signal?: AbortSignal, onProgress?: (progress: { completed: number, total: number }) => void, completedPaths?: Set<string>, projectChange?: ProjectChange }} [options] */
export async function sync(slug, client, folder, rows, linkKey = "", versionName = undefined, options = {}) {
  const { signal, onProgress, completedPaths = new Set(), projectChange = { request: null, refusal: null, batch: null } } = options;
  const remaining = rows.filter((row) => !completedPaths.has(row.path));
  const state = {
    failedPath: null,
    complete(paths) {
      for (const path of paths) completedPaths.add(path);
      state.failedPath = null;
      onProgress?.({ completed: completedPaths.size, total: rows.length });
    },
  };
  try {
    return await syncTask(slug, client, folder, remaining, linkKey, state, versionName, signal, projectChange);
  } catch (error) {
    const details = /** @type {{ status?: number, tag?: string, stale?: boolean, failedPath?: string }} */ (error);
    const failure = Object.assign(error instanceof Error ? error : new Error(String(error)), {
      completed: completedPaths.size,
      stale: details?.stale ?? false,
      ...(Number.isInteger(details?.status) ? { status: details.status } : {}),
      ...(typeof details?.tag === "string" ? { tag: details.tag } : {}),
      ...(state.failedPath && details?.failedPath === undefined ? { failedPath: state.failedPath } : {}),
    });
    throw failure;
  }
}

export { resolve };
