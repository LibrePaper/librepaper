import { sha256Hex } from "../digest.js";
import { connect as authorize } from "../dropbox/api.js";
import { readDropboxIgnore, saveDropboxIgnore } from "../dropbox/ignore.js";
import { differences, previewSnapshot, sync } from "../dropbox/transfer.js";
import { createSyncHistory } from "./history.js";

const encoder = new TextEncoder();

/** @typedef {ReturnType<typeof import("../dropbox/api.js").createDropboxClient>} DropboxClient */

/**
 * The Dropbox account and folder of one LibrePaper project. The sign-in lives in
 * memory; the folder is remembered for each account, by its Dropbox id so that
 * renaming it loses nothing. The account's root is never a project folder.
 * @param {{ slug: string, linkKey?: string }} context
 */
export function createDropboxAdapter({ slug, linkKey = "" }) {
  /** @type {DropboxClient | null} */
  let client = null;
  // `path` is where the folder was last seen. A folder remembered by path only
  // has no id until it is found once.
  /** @type {{ id: string | null, path: string } | null} */
  let folder = null;
  // The reviewed rows back read(); the retained operation lets a failed
  // transfer resume without repeating what already finished.
  let reviewed = null;
  /** @type {{ id: string, completedPaths: Set<string>, projectChange: object } | null} */
  let operation = null;

  function connectedClient() {
    if (!client) throw Object.assign(new Error("Dropbox is disconnected"), { tag: "expired" });
    return client;
  }

  const storageKey = (key) => `librepaper-dropbox:${slug}:${connectedClient().accountId}:${key}`;
  const history = createSyncHistory(() => storageKey(`history:${folder?.id ?? folder?.path}`));

  function rememberedFolder() {
    try {
      const value = localStorage.getItem(storageKey("folder"));
      if (!value) return null;
      // A bare path is what was kept before ids.
      const kept = value.startsWith("{") ? JSON.parse(value) : { id: null, path: value };
      return kept.path ? kept : null;
    } catch { return null; }
  }

  function remember() {
    try { localStorage.setItem(storageKey("folder"), JSON.stringify(folder)); }
    catch { /* folder memory is optional */ }
  }

  /** Where the folder is now. A folder that is gone fails with `not_found`.
   * @param {AbortSignal} [signal] */
  async function locate(signal) {
    const wanted = folder;
    const found = await connectedClient().folder(wanted.id ?? wanted.path, { signal });
    if (folder === wanted) {
      folder = found;
      remember();
    }
    return found;
  }

  function reset() {
    reviewed = null;
    operation = null;
  }

  const status = () => ({
    connected: client !== null && folder !== null,
    root: folder?.path ?? null,
    folderId: folder?.id ?? null,
    account: client?.accountId ?? "",
    accountName: client?.displayName ?? "",
    client,
  });

  async function transfer(plan, { signal, onProgress }) {
    const { completedPaths, projectChange } = operation;
    // An upload to a path that has moved would make the folder anew.
    const { id, path } = await locate(signal);
    const outcome = await sync(slug, connectedClient(), path, plan.rows, linkKey, plan.message, {
      signal, onProgress, completedPaths, projectChange, ignoreRevision: plan.snapshot.ignoreRevision, folderId: id,
    });
    operation = null;
    return outcome;
  }

  return {
    status,
    /**
     * A `folder` alone changes it on the connected account. Anything else signs
     * in, with the client the desktop dialog authorized or in a browser popup,
     * which `signal` cancels.
     * @param {{ client?: DropboxClient, folder?: string, signal?: AbortSignal }} [target]
     */
    async connect({ client: authorized, folder: chosen, signal } = {}) {
      if (chosen === "") throw new Error("The Dropbox root cannot be a project folder");
      if (authorized || chosen === undefined) client = authorized ?? await authorize({ signal });
      if (chosen === undefined) {
        folder = rememberedFolder();
        // The check that follows reports a folder that cannot be found.
        if (folder) await locate(signal).catch(() => {});
      } else {
        folder = await connectedClient().folder(chosen);
        remember();
      }
      reset();
      return status();
    },
    async disconnect() {
      const previous = client;
      client = null;
      folder = null;
      reset();
      await previous?.disconnect();
      return status();
    },
    async snapshot() {
      const scope = connectedClient();
      const { id, path } = await locate();
      const { rows, emptyTarget, ignoreRevision } = await previewSnapshot(slug, scope, path, linkKey, id);
      const revision = await sha256Hex(encoder.encode(JSON.stringify({ slug, account: scope.accountId, folder: id, rows, emptyTarget, ignoreRevision })));
      const reviewedRows = rows.map((row) => {
        const { local, remote } = row;
        if (row.kind !== "conflict" || !local?.hash || !remote?.hash || !remote.rev) return row;
        const choiceRevision = JSON.stringify([
          slug, scope.accountId, id, ignoreRevision, local.hash, local.serverHash,
          remote.hash, remote.rawHash, remote.id, remote.rev,
        ]);
        return { ...row, choiceRevision };
      });
      // `target` updates the status, so a rename shows.
      reviewed = { revision, rows: reviewedRows, emptyTarget, ignoreRevision, target: { root: path, folderId: id } };
      return reviewed;
    },
    async read(path, revision) {
      const row = reviewed?.revision === revision ? reviewed.rows.find((file) => file.path === path) : null;
      if (!row) throw Object.assign(new Error(`Reviewed file changed: ${path}`), { stale: true });
      return differences(slug, connectedClient(), folder.path, row, linkKey);
    },
    apply(plan, options) {
      operation = { id: plan.operationId, completedPaths: new Set(), projectChange: { request: null, refusal: null } };
      return transfer(plan, options);
    },
    retry(operationId, options) {
      if (operation?.id !== operationId) throw new Error("Dropbox operation is unavailable");
      return transfer(options.plan, options);
    },
    history: history.list,
    recordHistory: (plan) => history.record(plan, folder.path),
    readIgnore: async () => {
      const { path } = await locate();
      return readDropboxIgnore(connectedClient(), path);
    },
    saveIgnore: async (text, revision) => {
      const { path } = await locate();
      return saveDropboxIgnore(connectedClient(), path, text, revision);
    },
  };
}
