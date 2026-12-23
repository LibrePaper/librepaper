import { createSyncHistory } from "./history.js";

/**
 * What the Local folder and the Git branch share: both are checked, read, applied
 * and retried through the desktop companion, which owns the operation once it is
 * dispatched and settles it even after a reload. A target adds how it connects
 * and what else it can do.
 *
 * `ops` holds `status`, `disconnect`, `check`, `file`, `apply` and `retry`, each
 * taking the project first. `connect` receives `remember` and the caller's
 * arguments. `message` is what a plan sends as its message. `describe` reads a
 * status before the adapter keeps and returns it.
 * @param {{
 *   project: string, storage?: Pick<Storage, "getItem" | "setItem">, historyKey: string,
 *   ops: Record<"status" | "disconnect" | "check" | "file" | "apply" | "retry", (project: string, ...args: any[]) => Promise<any>>,
 *   connect: (remember: (status: any) => any, ...args: any[]) => Promise<any>,
 *   message: (plan: import("./contract.js").SyncPlan) => string,
 *   describe?: (status: any) => any,
 * }} options
 */
export function createCompanionAdapter({ project, storage, historyKey, ops, connect, message, describe = (status) => status }) {
  let root = "";
  const history = createSyncHistory(() => `${historyKey}:${JSON.stringify([project, root])}`, storage);

  function remember(status) {
    const known = describe(status);
    root = known?.root ?? "";
    return known;
  }

  return {
    recover: true,
    cancel: false,
    status: async () => remember(await ops.status(project)),
    connect: (...args) => connect(remember, ...args),
    disconnect: async (...args) => remember(await ops.disconnect(project, ...args)),
    async snapshot() {
      const { review_token: revision, rows, empty_target: emptyTarget, uncommitted, unsynced } = await ops.check(project);
      return {
        revision,
        rows: rows.map(({ choice_revision: choiceRevision, ...row }) =>
          choiceRevision ? { ...row, choiceRevision } : row),
        emptyTarget,
        ...(uncommitted ? { uncommitted } : {}),
        ...(unsynced ? { unsynced } : {}),
      };
    },
    async read(path, revision) {
      const result = await ops.file(project, path, revision);
      if (result.tooLarge) return { too_large: true };
      if (result.binary) return { binary: true };
      return { old: result.oldText, new: result.newText };
    },
    async apply(plan) {
      const selected = new Set(plan.rows.map((row) => row.path));
      const leave = plan.snapshot.rows
        .filter((row) => row.kind === "conflict" && !selected.has(row.path))
        .map((row) => row.path);
      // The companion owns the operation after dispatch and can settle a
      // pending send even after the caller reloads.
      return remember(await ops.apply(
        project, [...selected], plan.direction, plan.revision, message(plan), plan.deletions, leave,
      ));
    },
    async retry(operationId) {
      return remember(await ops.retry(project, operationId));
    },
    history: history.list,
    recordHistory: (plan) => history.record(plan, root),
  };
}
