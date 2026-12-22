import { sha256Hex } from "../digest.js";
import { connect as authorize } from "../dropbox/api.js";
import { readDropboxIgnore, saveDropboxIgnore } from "../dropbox/ignore.js";
import { differences, previewSnapshot, sync } from "../dropbox/transfer.js";
import { createSyncHistory } from "./history.js";

const encoder = new TextEncoder();

/**
 * A Dropbox account and folder scoped to one LibrePaper project. The desktop
 * authorization dialog and the adapter can both supply the connected client.
 * @param {{ slug: string, linkKey?: string, folder?: string, client?: ReturnType<typeof import('../dropbox/api.js').createDropboxClient> }} context
 */
export function createDropboxAdapter({ slug, linkKey = "", folder = "", client = null }) {
  let reviewed = null;
  let operation = null;

  function connectedClient() {
    if (!client) throw Object.assign(new Error("Dropbox is disconnected"), { tag: "expired" });
    return client;
  }

  function cacheKey(key) {
    return `librepaper-dropbox:${slug}:${connectedClient().accountId}:${key}:${folder}`;
  }

  const history = createSyncHistory(() => cacheKey("history"));

  async function transfer(plan, completedPaths, { signal, onProgress }) {
    const rows = [...plan.rows].sort((a, b) => Number(a.action === "deleteRemote") - Number(b.action === "deleteRemote"));
    const result = await sync(slug, connectedClient(), folder, rows, linkKey, plan.message, { signal, onProgress, completedPaths });
    operation = null;
    return result;
  }

  return {
    capabilities: () => ({ connect: true, disconnect: true, pull: true, push: true, read: true, history: true, ignore: true, cancel: true, retry: true }),
    async connect(authorizedClient = null) {
      const next = authorizedClient ?? client ?? await authorize();
      if (next !== client) {
        reviewed = null;
        operation = null;
      }
      client = next;
      return client;
    },
    async disconnect() {
      const previous = client;
      client = null;
      reviewed = null;
      operation = null;
      await previous?.disconnect();
    },
    async snapshot() {
      const scope = connectedClient();
      const { rows, ignoreRevision } = await previewSnapshot(slug, scope, folder, linkKey);
      const emptyTarget = rows.some((row) => row.emptyTarget);
      const revision = await sha256Hex(encoder.encode(JSON.stringify({ slug, account: scope.accountId, folder, rows, ignoreRevision })));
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
      const result = await differences(slug, connectedClient(), folder, row, linkKey);
      if ("local" in result) return { old: result.local, new: result.remote };
      return result;
    },
    apply(plan, options) {
      const completedPaths = new Set();
      operation = { plan, completedPaths };
      return transfer(plan, completedPaths, options);
    },
    retry(operationId, options) {
      if (operation?.plan.operationId !== operationId) throw new Error("Dropbox operation is unavailable");
      // The transfer lists both sides again and validates every remaining row
      // against the original review before dispatching any further writes.
      return transfer(operation.plan, operation.completedPaths, options);
    },
    history: () => client ? history.list() : [],
    recordHistory: (plan) => history.record(plan, folder),
    readIgnore: () => readDropboxIgnore(connectedClient(), folder),
    saveIgnore: (text, revision) => saveDropboxIgnore(connectedClient(), folder, text, revision),
  };
}
