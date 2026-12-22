import * as desktopFolders from "../desktop/folders.js";
import { createSyncHistory } from "./history.js";

const defaultActions = {
  import: "import",
  export: "export",
  deletedLocal: "deleteRemote",
  deletedRemote: "deleteLocal",
};

export function folderHistoryKey(project, root) {
  return `librepaper-folder-history:${JSON.stringify([project, root])}`;
}

/** @param {{project: string, transport?: typeof desktopFolders, storage?: Pick<Storage, "getItem" | "setItem">}} context */
export function createFolderAdapter({ project, transport = desktopFolders, storage }) {
  let root = "";
  const history = createSyncHistory(() => folderHistoryKey(project, root), storage);

  function remember(status) {
    root = status?.root ?? "";
    return status;
  }

  return {
    capabilities: () => ({ recover: true, cancel: false }),
    status: async () => remember(await transport.folderStatus(project)),
    connect: async () => remember(await transport.chooseFolder(project)),
    disconnect: async () => remember(await transport.disconnectFolder(project)),
    async snapshot() {
      const { review_token: revision, rows, empty_target: emptyTarget } = await transport.checkFolder(project);
      return {
        revision,
        emptyTarget,
        rows: rows.map((row) => row.kind === "deletedRemote" && emptyTarget
          ? { ...row, kind: "conflict", action: "skip", emptyTarget: true }
          : { ...row, action: defaultActions[row.kind] ?? "skip", emptyTarget: emptyTarget && !row.remote }),
      };
    },
    async read(path, revision) {
      const result = await transport.readFolderFile(project, path, revision);
      if (result.tooLarge) return { too_large: true };
      if (result.binary) return { binary: true };
      return { old: result.oldText, new: result.newText };
    },
    async apply(plan, { signal }) {
      const selected = new Set(plan.rows.map((row) => row.path));
      const leave = plan.snapshot.rows
        .filter((row) => row.kind === "conflict" && !selected.has(row.path))
        .map((row) => row.path);
      // The companion owns the operation after dispatch and can settle a
      // pending send even after the caller reloads.
      signal?.throwIfAborted();
      return remember(await transport.applyFolder(
        project, [...selected], plan.direction, plan.revision,
        plan.direction === "toProject" ? plan.message : "", plan.deletions, leave,
      ));
    },
    async retry(operationId, { signal }) {
      signal?.throwIfAborted();
      return remember(await transport.retryFolder(project, operationId));
    },
    history: history.list,
    recordHistory: (plan) => history.record(plan, root),
    readIgnore: () => transport.readFolderIgnore(project),
    saveIgnore: (text, revision) => transport.saveFolderIgnore(project, text, revision),
  };
}
