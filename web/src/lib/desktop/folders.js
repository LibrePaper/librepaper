// Native folder synchronization routes in the desktop companion. Like the
// Git connection adapter, this module only sends authenticated requests; the
// desktop app owns folder access and applies the reviewed changes.
import { send } from "./client.js";

const route = (step) => `folders/${step}`;
const FOLDER_SINCE = "3.7.0";

/** Reads whether this project has a native folder connected.
 * @param {string} project the same project address used by the Git adapter
 * @returns {Promise<{ connected: boolean, root?: string, pending?: object | null }>} */
export async function folderStatus(project) {
  const response = await send("POST", route("status"), { jsonBody: { project }, since: FOLDER_SINCE });
  return response.json();
}

/** Opens the system folder chooser and connects the selected folder.
 * A cancelled chooser returns the current folder status.
 * @param {string} project
 * @returns {Promise<{ connected: boolean, root?: string, pending?: object | null }>} */
export async function chooseFolder(project) {
  const response = await send("POST", route("choose"), { jsonBody: { project }, since: FOLDER_SINCE });
  return response.json();
}

/** Forgets the connected folder link.
 * @param {string} project */
export async function disconnectFolder(project) {
  const response = await send("POST", route("disconnect"), { jsonBody: { project }, since: FOLDER_SINCE });
  return response.json();
}

/** Checks both sides and returns a review token with the rows to review.
 * @param {string} project
 * @returns {Promise<{ status: object, review_token?: string, rows: { path: string, kind: "import" | "export" | "deletedLocal" | "deletedRemote" | "conflict" | "blocked", local: boolean, remote: boolean }[], empty_target?: boolean }>} */
export async function checkFolder(project) {
  const response = await send("POST", route("check"), { jsonBody: { project }, since: FOLDER_SINCE });
  return response.json();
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
  const response = await send("POST", route("apply"), {
    jsonBody: {
      project,
      review_token: reviewToken,
      paths,
      direction,
      message,
      reviewed_deletions: reviewedDeletions,
      leave,
    },
    since: FOLDER_SINCE,
  });
  return response.json();
}

/** Reads the project and folder sides of a file from the checked snapshot.
 * @param {string} project @param {string} path @param {string} reviewToken
 * @returns {Promise<{ oldText?: string | null, newText?: string | null, binary?: boolean }>} */
export async function readFolderFile(project, path, reviewToken) {
  const response = await send("POST", route("file"), { jsonBody: { project, path, review_token: reviewToken }, since: FOLDER_SINCE });
  return response.json();
}

/** Reads the folder's ignore rules. */
export async function readFolderIgnore(project) {
  const response = await send("POST", route("ignore/read"), { jsonBody: { project }, since: FOLDER_SINCE });
  return response.json();
}

/** Saves ignore rules against the revision returned by readFolderIgnore. */
export async function saveFolderIgnore(project, text, revision) {
  const response = await send("POST", route("ignore/save"), { jsonBody: { project, text, revision }, since: FOLDER_SINCE });
  return response.json();
}

/** Settles a folder operation left pending by an interrupted request. */
export async function retryFolder(project) {
  const response = await send("POST", route("retry"), { jsonBody: { project }, since: FOLDER_SINCE });
  return response.json();
}
