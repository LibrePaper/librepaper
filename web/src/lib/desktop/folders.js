// Native folder synchronization routes in the desktop companion. Like the
// Git connection adapter, this module only sends authenticated requests; the
// desktop app owns folder access and applies the reviewed changes.
import { send } from "./client.js";

const route = (step) => `folders/${step}`;
const FOLDER_SINCE = "3.7.0";
const post = async (step, jsonBody) => (await send("POST", route(step), { jsonBody, since: FOLDER_SINCE })).json();

/** Reads whether this project has a native folder connected.
 * @param {string} project the same project address used by the Git adapter
 * @returns {Promise<{ connected: boolean, root: string | null, pending: boolean, pending_id?: string, signed_in?: boolean, missing?: boolean, unlink_token?: string }>} */
export async function folderStatus(project) {
  return post("status", { project });
}

/** Opens the system folder chooser and connects the selected folder.
 * A cancelled chooser returns the current folder status.
 * @param {string} project
 * @returns {Promise<{ connected: boolean, root: string | null, pending: boolean, pending_id?: string }>} */
export async function chooseFolder(project) {
  return post("choose", { project });
}

/** Forgets the desktop selection and optionally clears the confirmed folder's CLI link.
 * @param {string} project
 * @param {string} [unlinkToken] */
export async function disconnectFolder(project, unlinkToken) {
  return post("disconnect", { project, unlink_token: unlinkToken });
}

/** Checks both sides and returns a review token with the rows to review.
 * @param {string} project
 * @returns {Promise<{ review_token: string, rows: { path: string, kind: "import" | "export" | "deletedLocal" | "deletedRemote" | "conflict" | "blocked", local: boolean, remote: boolean, choice_revision?: string }[], empty_target: boolean, unsynced?: { path: string, reason: "notUtf8" | "path" }[] }>} */
export async function checkFolder(project) {
  return post("check", { project });
}

/** Applies reviewed paths in the selected direction.
 * `leave` names paths the user explicitly chose to leave untouched.
 * @param {string} project
 * @param {string[]} paths
 * @param {"toProject" | "toTarget"} direction
 * @param {string} reviewToken
 * @param {string} [message]
 * @param {string[]} [reviewedDeletions]
 * @param {string[]} [leave]
 */
export async function applyFolder(project, paths, direction, reviewToken, message = "", reviewedDeletions = [], leave = []) {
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

/** Reads the project and folder sides of a file from the checked snapshot.
 * @param {string} project @param {string} path @param {string} reviewToken
 * @returns {Promise<{ oldText?: string | null, newText?: string | null, binary?: boolean, tooLarge?: boolean }>} */
export async function readFolderFile(project, path, reviewToken) {
  return post("file", { project, path, review_token: reviewToken });
}

/** Reads the folder's ignore rules. */
export async function readFolderIgnore(project) {
  return post("ignore/read", { project });
}

/** Saves ignore rules against the revision returned by readFolderIgnore. */
export async function saveFolderIgnore(project, text, revision) {
  return post("ignore/save", { project, text, revision });
}

/** Settles the identified folder operation left pending by an interrupted request.
 * @param {string} project @param {string} pendingId */
export async function retryFolder(project, pendingId) {
  return post("retry", { project, pending_id: pendingId });
}
