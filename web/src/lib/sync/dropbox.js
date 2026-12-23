import { sha256Hex } from "../digest.js";
import { connect as authorize } from "../dropbox/api.js";
import { readDropboxIgnore, saveDropboxIgnore } from "../dropbox/ignore.js";
import { differences, previewSnapshot, sync } from "../dropbox/transfer.js";
import { createSyncHistory } from "./history.js";

const encoder = new TextEncoder();

/** @typedef {ReturnType<typeof import("../dropbox/api.js").createDropboxClient>} DropboxClient */

/**
 * The Dropbox account and folder of one LibrePaper project. The sign-in lives in
 * memory; the folder is remembered for each account.
 * @param {{ slug: string, linkKey?: string }} context
 */
export function createDropboxAdapter({ slug, linkKey = "" }) {
  /** @type {DropboxClient | null} */
  let client = null;
  // Null until one is chosen, because "" is the Dropbox root.
  /** @type {string | null} */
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
  const history = createSyncHistory(() => storageKey(`history:${folder}`));

  function rememberedFolder() {
    try { return localStorage.getItem(storageKey("folder")); }
    catch { return null; }
  }

  function reset() {
    reviewed = null;
    operation = null;
  }

  const status = () => ({
    connected: client !== null && folder !== null,
    root: folder,
    account: client?.accountId ?? "",
    accountName: client?.displayName ?? "",
    client,
  });

  async function transfer(plan, { signal, onProgress }) {
    const { completedPaths, projectChange } = operation;
    const outcome = await sync(slug, connectedClient(), folder, plan.rows, linkKey, plan.message, {
      signal, onProgress, completedPaths, projectChange, ignoreRevision: plan.snapshot.ignoreRevision,
    });
    operation = null;
    return outcome;
  }

  return {
    status,
    /**
     * A `folder` alone changes it on the connected account. Anything else signs
     * in, with the client the desktop dialog authorized or in a browser popup.
     * @param {{ client?: DropboxClient, folder?: string }} [target]
     */
    async connect({ client: authorized, folder: chosen } = {}) {
      if (authorized || chosen === undefined) client = authorized ?? await authorize();
      folder = chosen ?? rememberedFolder();
      if (chosen !== undefined) {
        try { localStorage.setItem(storageKey("folder"), chosen); } catch { /* folder memory is optional */ }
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
      const { rows, emptyTarget, ignoreRevision } = await previewSnapshot(slug, scope, folder, linkKey);
      const revision = await sha256Hex(encoder.encode(JSON.stringify({ slug, account: scope.accountId, folder, rows, emptyTarget, ignoreRevision })));
      const reviewedRows = rows.map((row) => {
        const { local, remote } = row;
        if (row.kind !== "conflict" || !local?.hash || !remote?.hash || !remote.rev) return row;
        const choiceRevision = JSON.stringify([
          slug, scope.accountId, folder, ignoreRevision, local.hash, local.serverHash,
          remote.hash, remote.rawHash, remote.id, remote.rev,
        ]);
        return { ...row, choiceRevision };
      });
      reviewed = { revision, rows: reviewedRows, emptyTarget, ignoreRevision };
      return reviewed;
    },
    async read(path, revision) {
      const row = reviewed?.revision === revision ? reviewed.rows.find((file) => file.path === path) : null;
      if (!row) throw Object.assign(new Error(`Reviewed file changed: ${path}`), { stale: true });
      return differences(slug, connectedClient(), folder, row, linkKey);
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
    recordHistory: (plan) => history.record(plan, folder),
    readIgnore: () => readDropboxIgnore(connectedClient(), folder),
    saveIgnore: (text, revision) => saveDropboxIgnore(connectedClient(), folder, text, revision),
  };
}
