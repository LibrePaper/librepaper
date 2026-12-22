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
  const { name } = repositoryIdentity({ url: status.url });
  return { ...status, root: status.branch ? `${name} (${status.branch})` : name };
}

/** @param {{project: string, transport?: typeof desktopBranches, storage?: Pick<Storage, "getItem" | "setItem">}} context */
export function createBranchAdapter({ project, transport = desktopBranches, storage }) {
  return {
    ...createCompanionAdapter({
      project, storage, historyKey: "librepaper-branch-history", describe: named,
      ops: {
        status: (...args) => transport.branchStatus(...args),
        disconnect: (...args) => transport.disconnectBranch(...args),
        check: (...args) => transport.checkBranch(...args),
        file: (...args) => transport.readBranchFile(...args),
        apply: (...args) => transport.applyBranch(...args),
        retry: (...args) => transport.retryBranch(...args),
      },
      // Connecting again with another address or branch switches.
      connect: async (remember, { url, branch } = {}) => remember(await transport.connectBranch(project, url, branch)),
      // The message is the version name on a pull and the commit message on a push.
      message: (plan) => plan.message,
    }),
    branches: () => transport.listBranches(project),
  };
}
