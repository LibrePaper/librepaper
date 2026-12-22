import * as desktopFolders from "../desktop/folders.js";
import { createCompanionAdapter } from "./companion.js";

/** @param {{project: string, transport?: typeof desktopFolders, storage?: Pick<Storage, "getItem" | "setItem">}} context */
export function createFolderAdapter({ project, transport = desktopFolders, storage }) {
  return {
    ...createCompanionAdapter({
      project, storage, historyKey: "librepaper-folder-history",
      ops: {
        status: (...args) => transport.folderStatus(...args),
        disconnect: (...args) => transport.disconnectFolder(...args),
        check: (...args) => transport.checkFolder(...args),
        file: (...args) => transport.readFolderFile(...args),
        apply: (...args) => transport.applyFolder(...args),
        retry: (...args) => transport.retryFolder(...args),
      },
      connect: async (remember) => remember(await transport.chooseFolder(project)),
      message: (plan) => (plan.direction === "toProject" ? plan.message : ""),
    }),
    readIgnore: () => transport.readFolderIgnore(project),
    saveIgnore: (text, revision) => transport.saveFolderIgnore(project, text, revision),
  };
}
