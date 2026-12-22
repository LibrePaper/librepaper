import { plan, resolve } from "./plan.js";
import { projectFiles, applyChanges } from "./project.js";
import { checkPath } from "../paths.js";
import { readDropboxIgnore, ignoreMatcher } from "./ignore.js";
import { contentHash } from "./api.js";

const PREFIX = "librepaper.dropbox.base.";
const keyFor = (slug, client, folder) => `${PREFIX}${encodeURIComponent(client.accountId)}:${encodeURIComponent(slug)}:${encodeURIComponent(folder)}`;
function readBase(slug, client, folder) {
  try { return JSON.parse(localStorage.getItem(keyFor(slug, client, folder)) || "{}"); }
  catch (error) { throw new Error(`Dropbox sync baseline is unreadable: ${error.message}`); }
}
function writeBase(slug, client, folder, base) { localStorage.setItem(keyFor(slug, client, folder), JSON.stringify(base)); }
const fullPath = (folder, path) => `${folder.replace(/\/$/, "")}/${path}`;
const version = (file) => file ? `${file.rawHash ?? file.hash ?? ""}:${file.rev ?? ""}` : null;
const canonicalText = (bytes) => new TextEncoder().encode(new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\r\n?/g, "\n"));

async function listDropboxFiles(client, folder) {
  const files = await client.listFiles(folder);
  const { text } = await readDropboxIgnore(client, folder, files);
  return { files, ignored: ignoreMatcher(text) };
}

export async function preview(slug, client, folder, linkKey = "") {
  const base = readBase(slug, client, folder);
  const [local, { files: remote, ignored }, configResponse] = await Promise.all([
    projectFiles(slug, linkKey), listDropboxFiles(client, folder), fetch("/api/config").then((response) => response.ok ? response.json() : {}),
  ]);
  const kindFor = (path) => checkPath(configResponse, path).kind || "blocked";
  const localFiles = local.filter((file) => !ignored(file.path)).map(({ bytes, ...file }) => file);
  const localKinds = new Map(localFiles.map((file) => [file.path, file.kind]));
  const remoteFiles = await Promise.all(remote.filter((file) => !ignored(file.path)).map(async (file) => {
    const kind = localKinds.get(file.path) || kindFor(file.path);
    const record = base[file.path];
    const savedHash = record && typeof record === "object" ? record.hash : record;
    if (kind !== "text" || file.path.toLowerCase() === ".librepaperignore") return { ...file, kind, blocked: kind === "blocked" };
    if (record && typeof record === "object" && record.remoteHash === file.hash && record.remoteRev === file.rev) {
      return { ...file, rawHash: file.hash, hash: savedHash, kind, blocked: kind === "blocked" };
    }
    // Only fetch changed remote text that has a corresponding project file.
    // New remote files are canonicalized when selected for import.
    if (!localKinds.has(file.path)) return { ...file, kind, blocked: kind === "blocked" };
    const bytes = canonicalText(await client.download(fullPath(folder, file.path), file.rev));
    return { ...file, rawHash: file.hash, hash: await contentHash(bytes), kind, blocked: kind === "blocked" };
  }));
  const filteredBase = Object.fromEntries(Object.entries(base).filter(([path]) => !ignored(path)));
  let rows = plan(localFiles, remoteFiles, filteredBase);
  const uncertainPaths = new Set(remoteFiles.filter((file) => {
    const record = base[file.path];
    return record && typeof record === "object" && record.remoteHash === (file.rawHash ?? file.hash) &&
      record.remoteRev && file.rev && record.remoteRev !== file.rev;
  }).map((file) => file.path));
  rows = rows.map((row) => uncertainPaths.has(row.path) && row.kind !== "same"
    ? { ...row, kind: "conflict", action: null, remoteHistoryChanged: true }
    : row);
  // An empty filtered Dropbox target cannot authorize mass local deletion.
  if (remoteFiles.length === 0 && Object.keys(filteredBase).length > 0) {
    rows = rows.map((row) => !row.remote && Object.hasOwn(filteredBase, row.path)
      ? { ...row, kind: row.kind === "same" ? "conflict" : row.kind, action: null, emptyTarget: true }
      : row);
  }
  for (const row of rows) {
    if (row.kind === "same" && row.local && row.remote && row.local.hash === row.remote.hash) base[row.path] = {
      hash: row.local.hash, remoteHash: row.remote.rawHash ?? row.remote.hash, remoteId: row.remote.id ?? null, remoteRev: row.remote.rev ?? null,
    };
    if (!row.local && !row.remote) delete base[row.path];
  }
  writeBase(slug, client, folder, base);
  return rows;
}

export async function differences(slug, client, folder, row, linkKey = "") {
  if (row.local?.kind === "asset" || row.remote?.kind === "asset") return { binary: true };
  if ((row.local?.bytes?.byteLength ?? 0) > 1024 * 1024 || (row.remote?.size ?? 0) > 1024 * 1024) return { too_large: true };
  const files = await projectFiles(slug, linkKey);
  const local = files.find((file) => file.path === row.path);
  if (version(local || null) !== version(row.local || null)) throw Object.assign(new Error(`Reviewed file changed: ${row.path}`), { stale: true });
  let remote = null;
  if (row.remote) {
    remote = await client.download(fullPath(folder, row.path), row.remote.rev);
    if (remote.byteLength > 1024 * 1024) return { too_large: true };
    remote = canonicalText(remote);
  }
  return {
    local: local ? new TextDecoder("utf-8", { fatal: true }).decode(local.bytes) : null,
    remote: remote ? new TextDecoder("utf-8", { fatal: true }).decode(remote) : null,
  };
}

async function syncTask(slug, client, folder, rows, linkKey, state, versionName) {
  const [localFiles, { files: remoteFiles, ignored }] = await Promise.all([projectFiles(slug, linkKey), listDropboxFiles(client, folder)]);
  for (const row of rows) {
    if (ignored(row.path)) throw Object.assign(new Error(`Ignored file: ${row.path}`), { stale: true, failedPath: row.path });
  }
  const localMap = new Map(localFiles.map((file) => [file.path, file]));
  const remoteMap = new Map(remoteFiles.map((file) => [file.path, file]));
  const selected = [];
  const output = { imported: 0, exported: 0, skipped: 0, deleted: 0 };
  const base = readBase(slug, client, folder);
  if (!remoteFiles.some((file) => !ignored(file.path)) && Object.keys(Object.fromEntries(Object.entries(base).filter(([path]) => !ignored(path)))).length > 0 &&
      rows.some((row) => row.action === "deleteLocal")) {
    throw Object.assign(new Error("Dropbox target is empty; review is required before deleting project files"), { stale: true });
  }
  const update = { ...base };
  const pendingWrites = [];
  for (const row of rows) {
    if (row.kind === "blocked" || row.action === "skip") continue;
    const nowLocal = localMap.get(row.path) || null;
    const nowRemote = remoteMap.get(row.path) || null;
    if (nowLocal?.blocked || nowRemote?.blocked || version(nowLocal) !== version(row.local) || version(nowRemote) !== version(row.remote)) {
      throw Object.assign(new Error(`Reviewed file changed: ${row.path}`), { stale: true, failedPath: row.path });
    }
  }
  for (const row of rows) {
    const action = row.action;
    if (action === "skip" || row.kind === "blocked") {
      output.skipped++;
      if (row.kind === "same" && row.local && row.remote && row.local.hash === row.remote.hash) update[row.path] = {
        hash: row.local.hash, remoteHash: row.remote.rawHash ?? row.remote.hash, remoteId: row.remote.id ?? null, remoteRev: row.remote.rev ?? null,
      };
      continue;
    }
    if (!new Set(["export", "import", "deleteLocal", "deleteRemote"]).has(action)) throw new Error(`Choose an action for ${row.path}`);
    const nowLocal = localMap.get(row.path) || null;
    const nowRemote = remoteMap.get(row.path) || null;
    if (action === "import") {
      if (nowRemote) {
        state.failedPath = row.path;
        let bytes = await client.download(fullPath(folder, row.path), nowRemote.rev);
        if ((row.remote?.kind ?? nowLocal?.kind) === "text") bytes = canonicalText(bytes);
        const canonicalHash = await contentHash(bytes);
        selected.push({ ...row, action: "import", local: nowLocal, remote: { ...nowRemote, rawHash: nowRemote.hash,
          hash: canonicalHash, kind: nowLocal?.kind || row.remote.kind, bytes } });
        update[row.path] = { hash: canonicalHash, remoteHash: nowRemote.hash, remoteId: nowRemote.id ?? null, remoteRev: nowRemote.rev ?? null };
        output.imported++;
        state.failedPath = null;
      } else if (nowLocal) {
        throw new Error(`Remote file is missing: ${row.path}`);
      }
    } else if (action === "export") {
      if (nowLocal) {
        pendingWrites.push(async () => {
          state.failedPath = row.path;
          const uploaded = await client.upload(fullPath(folder, row.path), nowLocal.bytes, nowRemote?.rev ?? null);
          update[row.path] = { hash: nowLocal.hash, remoteHash: uploaded.hash, remoteId: uploaded.id ?? nowRemote?.id ?? null, remoteRev: uploaded.rev ?? null };
          writeBase(slug, client, folder, update);
          output.exported++;
          state.completed++;
          state.failedPath = null;
        });
      } else if (nowRemote) {
        throw new Error(`Local file is missing: ${row.path}`);
      }
    } else if (action === "deleteLocal") {
      selected.push({ ...row, action, local: nowLocal }); delete update[row.path]; output.deleted++;
    } else if (action === "deleteRemote") {
      if (nowRemote) pendingWrites.push(async () => {
        state.failedPath = row.path;
        await client.remove(fullPath(folder, row.path), nowRemote.rev);
        delete update[row.path]; writeBase(slug, client, folder, update); output.deleted++;
        state.completed++;
        state.failedPath = null;
      });
    }
  }
  // Project changes are one checked source-change transaction. If it fails,
  // no baseline is advanced; successful Dropbox writes are discoverable on retry.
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
      update[imported.path] = { hash: imported.local.hash, remoteHash: imported.remote.rawHash ?? imported.remote.hash,
        remoteId: imported.remote.id, remoteRev: imported.remote.rev ?? null };
    }
  }
  if (selected.length) {
    state.failedPath = selected.length === 1 ? selected[0].path : null;
    await applyChanges(slug, selected, linkKey, versionName, { accountId: client.accountId, folder });
    state.completed += selected.length;
    state.failedPath = null;
  }
  writeBase(slug, client, folder, update);
  for (const write of pendingWrites) await write();
  return output;
}

export async function sync(slug, client, folder, rows, linkKey = "", versionName = undefined) {
  const state = { completed: 0, failedPath: null };
  try {
    return await syncTask(slug, client, folder, rows, linkKey, state, versionName);
  } catch (error) {
    const details = /** @type {{ status?: number, tag?: string, stale?: boolean, failedPath?: string }} */ (error);
    const failure = Object.assign(error instanceof Error ? error : new Error(String(error)), {
      completed: state.completed,
      stale: details?.stale ?? false,
      ...(Number.isInteger(details?.status) ? { status: details.status } : {}),
      ...(typeof details?.tag === "string" ? { tag: details.tag } : {}),
      ...(state.failedPath && details?.failedPath === undefined ? { failedPath: state.failedPath } : {}),
    });
    throw failure;
  }
}

export { resolve };
