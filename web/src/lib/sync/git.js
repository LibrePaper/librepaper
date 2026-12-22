import * as routes from "../desktop/connections.js";
import { m } from "../paraglide/messages.js";
import { gitMoves } from "../reader/git-moves.js";

/** @typedef {import("./contract.js").SyncRow} SyncRow */
/** @typedef {ReturnType<typeof gitMoves>["incoming"][number]} Change */

/** One file the project receives from the repository, or the repository from the project.
 * @param {Change} file @param {boolean} incoming @returns {SyncRow} */
function moveRow(file, incoming) {
  const deleted = file.change === "deleted";
  const source = !deleted;
  const destination = file.change !== "added";
  return {
    ...file,
    kind: deleted ? (incoming ? "deletedRemote" : "deletedLocal") : (incoming ? "import" : "export"),
    local: incoming ? destination : source,
    remote: incoming ? source : destination,
  };
}

/** @param {ReturnType<typeof gitMoves>} moves */
function reviewMoves(moves) {
  const toProject = moves.incoming.map((file) => moveRow(file, true));
  const toTarget = moves.outgoing.map((file) => moveRow(file, false));
  const rows = new Map(toProject.map((row) => [row.path, row]));
  for (const row of toTarget) {
    const incoming = rows.get(row.path);
    rows.set(row.path, incoming ? {
      path: row.path, kind: "conflict", local: row.local, remote: incoming.remote,
    } : row);
  }
  return { rows: [...rows.values()], transfers: { toProject, toTarget } };
}

/** @param {any} preview */
function reviewFirstSync(preview) {
  const paths = (/** @type {string[] | undefined} */ list) => list ?? [];
  const rows = [
    ...paths(preview.local_only).map((path) => ({ path, kind: "import", local: false, remote: true })),
    ...paths(preview.project_only).map((path) => ({ path, kind: "export", local: true, remote: false })),
    ...paths(preview.different).map((path) => ({ path, kind: "conflict", local: true, remote: true })),
  ];
  const blocked = (preview.blocked ?? []).map((/** @type {{path: string, reason: string}} */ item) => ({ ...item, kind: "blocked" }));
  return { rows: [...rows, ...blocked], transfers: { toProject: rows }, firstSync: true };
}

/** @param {{ project: string, api?: typeof routes, flush?: () => Promise<void> }} context
 * @returns {import("./contract.js").SyncAdapter} */
export function createGitAdapter({ project, api = routes, flush = async () => {} }) {
  /** @param {string} [branch] */
  async function snapshot(branch = "") {
    const check = await api.checkConnection(project, branch);
    const status = /** @type {any} */ (check?.status) ?? {};
    // An open merge answers without a review token, and an origin that did not
    // answer leaves half of the comparison unknown.
    const unavailable = !check?.review_token || Boolean(status.missing) || status.signed_in === false
      || Boolean(check.origin && "error" in check.origin);
    const preview = check?.first_sync?.preview;
    return {
      // The signed review binds the branch, the project, and the Git merge result.
      revision: check?.review_token || "unreviewed",
      unavailable,
      check,
      ...(preview ? reviewFirstSync(preview) : reviewMoves(gitMoves(check, Boolean(status.local)))),
    };
  }

  return {
    recover: true,
    cancel: false,
    connect: (/** @type {string} */ address, { local = false, unlink = false } = {}) => local
      ? api.connectLocalRepository(project, address, { unlink })
      : api.connectRepository(project, address, { unlink }),
    disconnect: ({ unlink = false } = {}) => api.disconnectConnection(project, { unlink }),
    status: () => api.connectionStatus(project),
    snapshot,
    read: (/** @type {string} */ path, /** @type {string} */ revision, /** @type {"incoming" | "outgoing"} */ side = "incoming") =>
      api.readFileConnection(project, path, side, revision),
    async apply(plan) {
      const { firstSync, target = "branch" } = plan.options;
      // A first sync and an ordinary one are different transactions.
      if (Boolean(firstSync) !== Boolean(plan.snapshot.firstSync)) {
        throw Object.assign(new Error(m.gitsync_review_changed()), { stale: true });
      }
      await flush();
      if (firstSync) return api.firstSyncConnection(project, firstSync.keep, firstSync.branch, plan.revision);
      const deletions = [...plan.deletions];
      return plan.direction === "toProject"
        ? api.toProjectConnection(project, plan.message, plan.revision, deletions)
        : api.toRepositoryConnection(project, target, plan.revision, deletions);
    },
    retry: (/** @type {string} */ pendingId) => api.retryConnection(project, pendingId),
    history: async () => (await api.activityConnection(project))?.entries,
    readIgnore: () => api.readConnectionIgnore(project),
    saveIgnore: (/** @type {string} */ text, /** @type {string} */ revision) => api.saveConnectionIgnore(project, text, revision),
  };
}
