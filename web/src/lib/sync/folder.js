import * as desktopFolders from "../desktop/folders.js";
import { createCompanionAdapter } from "./companion.js";

/** @param {{project: string, transport?: typeof desktopFolders, storage?: Pick<Storage, "getItem" | "setItem">}} context */
export function createFolderAdapter({ project, transport = desktopFolders, storage }) {
  return {
    ...createCompanionAdapter({
      project, storage, historyKey: "librepaper-folder-history",
      ops: {
        status: transport.folderStatus,
        disconnect: transport.disconnectFolder,
        check: transport.checkFolder,
        file: transport.readFolderFile,
        apply: transport.applyFolder,
        retry: transport.retryFolder,
      },
      connect: async (remember) => remember(await transport.chooseFolder(project)),
      message: (plan) => (plan.direction === "toProject" ? plan.message : ""),
    }),
    readIgnore: () => transport.readFolderIgnore(project),
    saveIgnore: (text, revision) => transport.saveFolderIgnore(project, text, revision),
  };
}
