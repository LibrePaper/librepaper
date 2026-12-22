import * as routes from "../desktop/connections.js";
import { m } from "../paraglide/messages.js";
import { gitMoves } from "../reader/git-moves.js";

// The desktop service owns the transaction that was interrupted, including
// across browser reloads. Retrying settles that send without running a merge.
export const GIT_PENDING_SEND = "git:pending-send";
const LEGACY_REVIEW = "git:legacy";

/** @returns {{ revision: string, native: true, rows: [] }} */
export function legacyGitReview() {
  return { revision: LEGACY_REVIEW, native: true, rows: [] };
}

export function gitReviewRequired() {
  return Object.assign(new Error(m.gitsync_review_changed()), { status: 409, body: { reason: "review-required" } });
}

export function gitPendingId(/** @type {any} */ evidence) {
  return typeof evidence?.pending_id === "string" ? evidence.pending_id : "";
}

export function isGitSendPending(/** @type {any} */ error) {
  return Boolean(gitPendingId(error?.body)) || error?.body?.pending === true
    || (error?.status === 409 && error.body?.reason === "pending");
}

/** @param {string} revision */
const reviewToken = (revision) => revision === LEGACY_REVIEW ? "" : revision;

/** @typedef {import("./contract.js").SyncRow} SyncRow */
/** @typedef {ReturnType<typeof gitMoves>["incoming"][number]} Change */

/** @param {Change} file @param {boolean} incoming @returns {SyncRow} */
function moveRow(file, incoming) {
  const deleted = file.change === "deleted";
  return {
    ...file,
    kind: deleted ? (incoming ? "deletedRemote" : "deletedLocal") : file.change,
    action: incoming ? (deleted ? "deleteLocal" : "import") : (deleted ? "deleteRemote" : "export"),
    local: incoming === deleted || (!deleted && file.change !== "added") ? { path: file.path } : null,
    remote: incoming !== deleted || (!deleted && file.change !== "added") ? { path: file.path } : null,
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
      path: row.path, kind: "conflict", action: null,
      local: row.local, remote: incoming.remote,
    } : row);
  }
  return { rows: [...rows.values()], nativeRows: { toProject, toTarget } };
}

/** @param {any} preview */
function reviewFirstSync(preview) {
  const toProject = (preview.local_only ?? []).map((/** @type {string} */ path) => moveRow({ path, change: "added" }, true));
  const toTarget = (preview.project_only ?? []).map((/** @type {string} */ path) => moveRow({ path, change: "added" }, false));
  const different = (preview.different ?? []).map((/** @type {string} */ path) => ({
    path, kind: "conflict", action: null, local: { path }, remote: { path },
  }));
  const same = (preview.equal ?? []).map((/** @type {string} */ path) => ({ path, kind: "same", action: "skip", local: { path }, remote: { path } }));
  const blocked = (preview.blocked ?? []).map((/** @type {{path: string, reason: string}} */ item) => ({ ...item, kind: "blocked", action: null }));
  const ignored = (preview.excluded ?? []).map((/** @type {string} */ path) => ({ path, kind: "same", action: "skip", ignored: true }));
  const additions = [...toProject, ...toTarget];
  return {
    rows: [...toProject, ...toTarget, ...different, ...same, ...blocked, ...ignored],
    nativeRows: { toProject: [], toTarget: [] },
    nativeAlternatives: {
      repository: { toProject: [...additions, ...different.map((row) => ({ ...row, action: "import" }))] },
      project: { toProject: [...additions, ...different.map((row) => ({ ...row, action: "export" }))] },
      merge: { toProject: [...additions, ...different.map((row) => ({ ...row, action: "import", change: "merged" }))] },
    },
    emptyTarget: toProject.length === 0 && different.length === 0 && same.length === 0,
  };
}

/** @param {{ project: string, api?: typeof routes, flush?: () => Promise<void> }} context */
export function createGitAdapter({ project, api = routes, flush = async () => {} }) {
  /** @type {Awaited<ReturnType<typeof routes.checkConnection>> | undefined} */
  let lastCheck;
  let moves = gitMoves(null, false);
  let pending = /** @type {{operationId: string, pendingId: string} | null} */ (null);
  let identifiedPending = false;

  function pendingIdSupported() {
    return identifiedPending || Boolean(api.pendingIdSupported?.());
  }

  function rememberPendingSupport(/** @type {any} */ evidence) {
    if (gitPendingId(evidence) || evidence?.pending === true) identifiedPending = true;
  }

  /** @param {string} [branch] */
  async function snapshot(branch = "") {
    const check = branch ? await api.checkConnection(project, branch) : await api.checkConnection(project);
    lastCheck = check;
    const status = /** @type {routes.ConnectionStatus | undefined} */ (check?.status);
    rememberPendingSupport(status);
    moves = gitMoves(check, Boolean(status?.local));
    const revision = check?.review_token;
    const unavailable = status?.missing || status?.connected === false || status?.signed_in === false || Boolean(check?.origin && "error" in check.origin);
    // The signed review binds the branch, the project, and the Git merge result.
    // The native routes validate it again when reading or applying.
    const nativeDeletions = status?.features === 3 ? {
      toProject: moves.incoming.filter((file) => file.change === "deleted").map((file) => file.path),
      toTarget: moves.outgoing.filter((file) => file.change === "deleted").map((file) => file.path),
    } : undefined;
    return {
      ...legacyGitReview(),
      ...(check?.first_sync?.preview ? reviewFirstSync(check.first_sync.preview) : reviewMoves(moves)),
      revision: revision || LEGACY_REVIEW,
      unavailable: unavailable || (!revision && status?.features === 3),
      moves,
      pendingId: gitPendingId(status) || undefined,
      ...(nativeDeletions ? { nativeDeletions } : {}),
    };
  }

  /** @param {string} path @param {string} revision @param {"incoming" | "outgoing"} [side] */
  function read(path, revision, side) {
    const token = reviewToken(revision);
    const direction = side ?? (moves.outgoing.some((file) => file.path === path)
      && !moves.incoming.some((file) => file.path === path) ? "outgoing" : "incoming");
    return token ? api.readFileConnection(project, path, direction, token) : api.readFileConnection(project, path, direction);
  }

  /** @param {import("./contract.js").SyncPlan} plan @param {import("./contract.js").SyncOperationContext} operation */
  async function apply(plan, { signal }) {
    const token = reviewToken(plan.revision);
    const { firstSync, target = "branch" } = plan.options;
    const deletions = [...plan.deletions];
    if (plan.snapshot.nativeAlternatives && (!firstSync || firstSync.keep !== plan.options.nativeAlternative)) throw gitReviewRequired();
    await flush();
    signal.throwIfAborted();
    try {
      if (firstSync) {
        const { keep, branch } = firstSync;
        return await (token ? api.firstSyncConnection(project, keep, branch, token) : api.firstSyncConnection(project, keep, branch));
      }
      if (plan.direction === "toProject") {
        return await (token ? api.toProjectConnection(project, plan.message, token, deletions) : api.toProjectConnection(project, plan.message));
      }
      return await (token ? api.toRepositoryConnection(project, target, token, deletions) : api.toRepositoryConnection(project, target));
    } catch (error) {
      if (isGitSendPending(error)) {
        rememberPendingSupport(error.body);
        const pendingId = gitPendingId(error.body) || (pendingIdSupported() ? "" : GIT_PENDING_SEND);
        pending = pendingId ? { operationId: plan.operationId, pendingId } : null;
      }
      throw error;
    }
  }

  return {
    capabilities: () => ({ connect: true, disconnect: true, read: true, history: true, ignore: true, recover: true, atomic: true, native: true, cancel: false }),
    connect: (/** @type {string} */ address, { local = false, unlink = false } = {}) => local
      ? api.connectLocalRepository(project, address, { unlink })
      : api.connectRepository(project, address, { unlink }),
    disconnect: ({ unlink = false } = {}) => api.disconnectConnection(project, { unlink }),
    status: async () => {
      const status = await api.connectionStatus(project);
      rememberPendingSupport(status);
      return status;
    },
    pendingIdSupported,
    snapshot,
    get lastCheck() { return lastCheck; },
    read,
    apply,
    history: async () => (await api.activityConnection(project))?.entries,
    retry: async (/** @type {string} */ operationId, /** @type {import("./contract.js").SyncOperationContext} */ operation) => {
      let id = operationId;
      if (operation.plan) {
        if (pending?.operationId !== operationId) throw gitReviewRequired();
        id = pending.pendingId;
      }
      if (id === GIT_PENDING_SEND && pendingIdSupported()) throw gitReviewRequired();
      try {
        const result = await (id === GIT_PENDING_SEND ? api.retryConnection(project) : api.retryConnection(project, id));
        pending = null;
        return result;
      } catch (error) {
        rememberPendingSupport(error?.body);
        throw error;
      }
    },
    readIgnore: () => api.readConnectionIgnore(project),
    saveIgnore: (/** @type {string} */ text, /** @type {string} */ revision) => api.saveConnectionIgnore(project, text, revision),
    switchBranch: (/** @type {string} */ branch) => api.switchBranchConnection(project, branch),
    abortMerge: (/** @type {string} */ token) => token ? api.abortConnection(project, token) : api.abortConnection(project),
    commitMerge: (/** @type {string} */ token) => token ? api.commitConnection(project, token) : api.commitConnection(project),
    readConflict: (/** @type {string} */ path) => api.readConflictConnection(project, path),
    resolveConflict: (/** @type {string} */ path, /** @type {"incoming" | "current"} */ keep, /** @type {string} */ revision) => revision
      ? api.resolveConnection(project, path, keep, revision)
      : api.resolveConnection(project, path, keep),
    saveConflict: (/** @type {string} */ path, /** @type {string} */ text, /** @type {string} */ revision) => api.saveConflictConnection(project, path, text, revision),
  };
}
