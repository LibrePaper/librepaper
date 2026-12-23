import * as desktopBranches from "../desktop/branches.js";
import { repositoryIdentity } from "../git-url.js";
import { createCompanionAdapter } from "./companion.js";

/**
 * The repository and branch as one readable name, which is the target's identity
 * for history and for the panel.
 * @param {any} status
 */
function named(status) {
  if (!status?.connected || !status.url) return status;
  const { name } = repositoryIdentity(status.local ? { local: true, path: status.url } : { url: status.url });
  return { ...status, root: status.branch ? `${name} (${status.branch})` : name };
}

/** @param {{project: string, transport?: typeof desktopBranches, storage?: Pick<Storage, "getItem" | "setItem">}} context */
export function createBranchAdapter({ project, transport = desktopBranches, storage }) {
  return {
    ...createCompanionAdapter({
      project, storage, historyKey: "librepaper-branch-history", describe: named,
      ops: {
        status: transport.branchStatus,
        disconnect: transport.disconnectBranch,
        check: transport.checkBranch,
        file: transport.readBranchFile,
        apply: transport.applyBranch,
        retry: transport.retryBranch,
      },
      // Connecting again with another address or branch switches.
      connect: async (remember, options) => remember(await transport.connectBranch(project, options)),
      // The message is the version name on a pull and the commit message on a push.
      message: (plan) => plan.message,
    }),
    branches: () => transport.listBranches(project),
  };
}
