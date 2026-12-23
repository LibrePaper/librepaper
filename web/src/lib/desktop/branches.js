// Experimental Git branch synchronization routes in the desktop companion. The
// project syncs with one branch of a remote repository as a set of files, the
// way it syncs with a local folder. Like folders.js, this module only sends
// authenticated requests; the desktop app owns the repository and its cache.
import { send } from "./client.js";

const route = (step) => `branch/${step}`;
const BRANCH_SINCE = "3.8.0";
const post = async (step, jsonBody) => (await send("POST", route(step), { jsonBody, since: BRANCH_SINCE })).json();

/** Reads whether this project has a branch connected.
 * @param {string} project the same project address used by the folder adapter
 * @returns {Promise<{ connected: boolean, pending: boolean, signed_in?: boolean, url?: string, branch?: string, pending_id?: string, missing?: boolean, local?: boolean }>} */
export async function branchStatus(project) {
  return post("status", { project });
}

/** Connects a repository, switches to another one or another branch, or restores a lost copy.
 * `url` is a remote address. `folder: true` opens the app's folder chooser. Neither
 * means the connected repository again. Without a branch the app picks the remote's
 * default, or the branch checked out in the folder.
 * @param {string} project
 * @param {{ url?: string, folder?: boolean, branch?: string }} [options] */
export async function connectBranch(project, { url, folder, branch } = {}) {
  return post("connect", {
    project,
    ...(url ? { url } : {}),
    ...(folder ? { folder: true } : {}),
    ...(branch ? { branch } : {}),
  });
}

/** Lists the branches of the connected remote.
 * @param {string} project
 * @returns {Promise<{ branches: string[], default: string | null }>} */
export async function listBranches(project) {
  return post("branches", { project });
}

/** @param {string} project */
export async function disconnectBranch(project) {
  return post("disconnect", { project });
}

/** Fetches, then returns a review token with the rows to review.
 * @param {string} project
 * @returns {Promise<{ review_token: string, rows: { path: string, kind: "import" | "export" | "deletedLocal" | "deletedRemote" | "conflict" | "blocked" | "combined", local: boolean, remote: boolean, reason?: string, choice_revision?: string }[], empty_target: boolean, uncommitted?: string[], unsynced?: { path: string, reason: "notUtf8" | "path" }[] }>} */
export async function checkBranch(project) {
  return post("check", { project });
}

/** Reads both sides of a file from the checked snapshot, without the network.
 * @param {string} project @param {string} path @param {string} reviewToken
 * @returns {Promise<{ oldText?: string | null, newText?: string | null, mergedText?: string | null, conflicts?: any, binary?: boolean, tooLarge?: boolean }>} */
export async function readBranchFile(project, path, reviewToken) {
  return post("file", { project, path, review_token: reviewToken });
}

/** Applies reviewed paths in the selected direction. `message` names the
 * version on a pull and is the commit message on a push; empty means a default.
 * @param {string} project
 * @param {string[]} paths
 * @param {"toProject" | "toTarget"} direction
 * @param {string} reviewToken
 * @param {string} [message]
 * @param {string[]} [reviewedDeletions]
 * @param {string[]} [leave] */
export async function applyBranch(project, paths, direction, reviewToken, message = "", reviewedDeletions = [], leave = []) {
  return post("apply", {
    project,
    review_token: reviewToken,
    paths,
    direction,
    message,
    reviewed_deletions: reviewedDeletions,
    leave,
  });
}

/** Settles the identified operation left pending by an interrupted request.
 * @param {string} project @param {string} pendingId */
export async function retryBranch(project, pendingId) {
  return post("retry", { project, pending_id: pendingId });
}
