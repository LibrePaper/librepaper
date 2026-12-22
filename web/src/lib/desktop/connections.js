// A web project's connection to a git repository, through the `connections`
// routes of the desktop app's local service. The desktop app keeps the clone
// on this computer, holds the sign-in and runs the commands; this file only
// sends. A refusal is a `Refused` error carrying `status` and the parsed
// `body`, which is where a pull says which paths changed and a sign-in
// failure says what git reported.
import { desktop, send } from "./client.js";
import { rangeOf, sinceMet } from "./negotiate.js";

/// What the desktop app answers to `login/complete` while the code it handed
/// out has not been approved yet. Any other 400 means the sign-in expired.
export const LOGIN_PENDING = "sign in and approve the code, then retry";

/// The wire version of the Git panel's end-to-end routes: to-repository and
/// to-project, the file and branch routes, and the incoming and outgoing lists
/// of the check.
const PANEL_SINCE = "3.5.0";
const PENDING_ID_SINCE = "3.7.0";

const route = (step = "") => `connections${step ? `/${step}` : ""}`;

// A project is named by its page address, `https://<site>/docs/<slug>`, in the
// query of the status and in the body of every other route.
const forProject = (project) => `${route()}?project=${encodeURIComponent(project)}`;

/** @typedef {{ connected: boolean, signed_in: boolean, local?: boolean, path?: string, url?: string, clone_path?: string, branch?: string, features?: number, missing?: boolean, merging?: null | { side: "project" | "repository", conflicts: string[] }, merge_review_token?: string | null }} ConnectionStatus */

/** Where the project stands with its repository. Until it is connected the
 * answer has no repository in it.
 * @param {string} project
 * A local repository has `local: true` and the folder's `path` in place of the
 * `url`; a folder that is gone has `missing: true` and no branch.
 * @returns {Promise<ConnectionStatus>} */
export async function connectionStatus(project) {
  const response = await send("GET", forProject(project));
  return response.json();
}

/** Connects the project to a repository: the desktop app clones it and links
 * the clone to the project. A repository linked to another project is refused
 * with `reason: "linked"` and `linked_to`; with `unlink` the other link is
 * dropped first.
 * @param {string} project @param {string} url @param {{ unlink?: boolean }} [options] */
export async function connectRepository(project, url, { unlink = false } = {}) {
  const response = await send("POST", route(), unlink ? { jsonBody: { project, url, unlink: true }, since: PANEL_SINCE } : { jsonBody: { project, url } });
  return response.json();
}

/** Connects the project to a git repository already on this computer. With a
 * `path`, the desktop app connects that folder: a folder just chosen with
 * `chooseLocalRepository` connects directly, and any other folder is confirmed
 * in the native folder chooser opened at it. Without one, the desktop app
 * shows the folder chooser itself and works in the chosen folder. A cancelled
 * chooser answers the status as it was. `unlink` drops a link to another
 * project first, as for `connectRepository`.
 * @param {string} project @param {string} [path] @param {{ unlink?: boolean }} [options] */
export async function connectLocalRepository(project, path = "", { unlink = false } = {}) {
  const body = path ? { project, path } : { project };
  const response = await send("POST", route("local"), unlink ? { jsonBody: { ...body, unlink: true }, since: PANEL_SINCE } : { jsonBody: body });
  return response.json();
}

/** Opens the desktop app's folder chooser for a git repository on this
 * computer. The folder picked is then connected with `connectLocalRepository`.
 * @param {string} project
 * @returns {Promise<{ path: string } | { cancelled: true }>} */
export async function chooseLocalRepository(project) {
  const response = await send("POST", route("local/choose"), { jsonBody: { project } });
  return response.json();
}

/** Takes in the repository's changes as named versions of the project. A
 * 409 with `reason: "pending"` means an earlier send to the project was
 * interrupted and `retryConnection` settles it first.
 * @param {string} project
 * @returns {Promise<{ status: object, pushed: { files: number } | { nothing: true } } | { stopped: "conflicts", status: object }>} */
export async function pullConnection(project, reviewToken = "") {
  const response = await send("POST", route("pull"), { jsonBody: { project, ...(reviewToken ? { review_token: reviewToken } : {}) } });
  return response.json();
}

/** Sends the project's named versions to the repository.
 * @param {string} project
 * @returns {Promise<{ status: object, pushed: "pushed" | "up-to-date" } | { stopped: "conflicts", status: object }>} */
export async function pushConnection(project, reviewToken = "") {
  const response = await send("POST", route("push"), { jsonBody: { project, ...(reviewToken ? { review_token: reviewToken } : {}) } });
  return response.json();
}

/** Settles a send to the project that was interrupted, and sends what the
 * copy changed since. It runs only that step: no pull comes first, because a
 * pull is refused while the send is unsettled.
 * @param {string} project
 * @returns {Promise<{ status: object, pushed: { files: number } | { nothing: true } }>} */
export async function retryConnection(project) {
  const response = await send("POST", route("retry"), { jsonBody: { project } });
  return response.json();
}

/** Keeps one side of the lines that conflict in a file during a merge.
 * `incoming` is the side being merged in and `current` is the branch; the
 * older `project` and `repository` keep their meaning.
 * @param {string} project @param {string} path @param {"project" | "repository" | "incoming" | "current"} keep @param {string} [revision] */
export async function resolveConnection(project, path, keep, revision) {
  const jsonBody = { project, path, keep, ...(revision ? { revision } : {}) };
  const needsPanel = keep === "incoming" || keep === "current" || Boolean(revision);
  const response = await send("POST", route("resolve"), needsPanel ? { jsonBody, since: PANEL_SINCE } : { jsonBody });
  return response.json();
}

/** Forgets the link. The repository, a local folder included, and the project
 * stay as they are. With `unlink`, a local folder also loses the refs the link
 * left in it.
 * @param {string} project @param {{ unlink?: boolean }} [options] */
export async function disconnectConnection(project, { unlink = false } = {}) {
  const response = await send("POST", route("disconnect"), unlink ? { jsonBody: { project, unlink: true }, since: PANEL_SINCE } : { jsonBody: { project } });
  return response.json();
}

/** @typedef {{ commit: string, short: string, subject: string, author: string, when: string }} Commit */
/** @typedef {{ path: string, change: "added" | "modified" | "deleted" | "renamed" }} Change */
/** One command a transfer ran: a git command line, or a `librepaper ...` pseudo command.
 * @typedef {{ command: string, ok: boolean, detail?: string }} Step */

/** Fetches what the repository and the project hold, without changing the
 * branch, and says what each transfer would do. `branch` is only for a
 * repository the app cloned that waits for its first sync: it switches the
 * clone to that branch and answers the first sync for it.
 * @param {string} project @param {string} [branch]
 * `branches` names the branches of the repository. `origin.incoming_files` and
 * `origin.outgoing_files` list the files each side would move.
 * @returns {Promise<{ status: object, review_token?: string, branches: string[], first_sync: null | { preview: { project_only: string[], local_only: string[], different: string[], equal: string[], blocked: { path: string, reason: string }[], excluded: string[] }, branches: string[], branch: string }, project: null | { versions: Commit[], versions_total: number, files: Change[] }, branch: null | { files: Change[], message: string, author: string | null }, origin: null | { upstream: boolean, incoming: Commit[], incoming_total: number, incoming_files: Change[], outgoing: Commit[], outgoing_total: number, outgoing_files: Change[] }, steps: Step[] }>} */
export async function checkConnection(project, branch = "") {
  const response = await send("POST", route("check"), { jsonBody: branch ? { project, branch } : { project }, since: PANEL_SINCE });
  return response.json();
}

/** Does the first sync, keeping the repository's files, the project's, or a
 * line by line merge where both have a file. `branch` picks the branch of a
 * cloned repository. It stops at conflicts, and is called again with
 * `keep: "merge"` once they are resolved.
 * @param {string} project @param {"repository" | "project" | "merge"} keep @param {string} [branch]
 * @returns {Promise<{ status: object, pushed: { files: number } | { nothing: true }, origin: "pushed" | "up-to-date" | null, steps: Step[] } | { stopped: "conflicts", status: object, steps: Step[] }>} */
export async function firstSyncConnection(project, keep, branch = "", reviewToken = "") {
  const response = await send("POST", route("first-sync"), { jsonBody: { project, keep, ...(branch ? { branch } : {}), ...(reviewToken ? { review_token: reviewToken } : {}) }, since: PANEL_SINCE });
  return response.json();
}

/** Pull from repository: sends the branch's changes to the project as one
 * version. For a remote the desktop app merges origin first, and merges the
 * project's versions when the project changed a file the version touches. A
 * local folder is refused instead, with the paths that changed.
 * @param {string} project @param {string} [message] the name of the version sent to the project
 * @param {string[]} [reviewedDeletions]
 * @returns {Promise<{ status: object, pushed: { files: number } | { nothing: true }, merged_project: boolean, steps: Step[] } | { stopped: "conflicts", status: object, steps: Step[] }>} */
export async function toProjectConnection(project, message = "", reviewToken = "", reviewedDeletions = []) {
  const response = await send("POST", route("to-project"), { jsonBody: { project, ...(message ? { message } : {}), review_token: reviewToken, reviewed_deletions: reviewedDeletions }, since: PANEL_SINCE });
  return response.json();
}

/** Merges the project's versions into the branch and, for a remote, merges
 * origin and pushes: to the branch, or to a review branch. A review push
 * answers `compare_url` for the pull request.
 * @param {string} project @param {"branch" | "review"} [target]
 * @param {string[]} [reviewedDeletions]
 * @returns {Promise<{ status: object, merged: "fast-forward" | "merged" | "up-to-date", pushed: "pushed" | "up-to-date" | null, target: "branch" | "review", compare_url: string | null, steps: Step[] } | { stopped: "conflicts", status: object, steps: Step[] }>} */
export async function toRepositoryConnection(project, target = "branch", reviewToken = "", reviewedDeletions = []) {
  const response = await send("POST", route("to-repository"), { jsonBody: { project, target, review_token: reviewToken, reviewed_deletions: reviewedDeletions }, since: PANEL_SINCE });
  return response.json();
}

/** Reads one file of a move, as the project or the repository would change it.
 * @param {string} project @param {string} path @param {"incoming" | "outgoing"} side
 * @returns {Promise<{ path: string, side: "incoming" | "outgoing", old: string | null, new: string | null, binary: boolean, too_large: boolean }>} */
export async function readFileConnection(project, path, side, reviewToken = "") {
  const response = await send("POST", route("file"), { jsonBody: { project, path, side, ...(reviewToken ? { review_token: reviewToken } : {}) }, since: PANEL_SINCE });
  return response.json();
}

/** Switches the repository's branch.
 * @param {string} project @param {string} branch
 * @returns {Promise<{ status: object }>} */
export async function switchBranchConnection(project, branch) {
  const response = await send("POST", route("branch"), { jsonBody: { project, branch }, since: PANEL_SINCE });
  return response.json();
}

/** Whether the desktop app has the Git panel's routes. Outside the desktop app
 * there is no app to be older than the panel, so it is true.
 * @returns {boolean} */
export function panelSupported() {
  const shell = desktop();
  return !shell || sinceMet(rangeOf(shell), PANEL_SINCE);
}

/** Whether this desktop service exposes the identity of a pending Git send. */
export function pendingIdSupported() {
  return sinceMet(rangeOf(desktop()), PENDING_ID_SINCE);
}

/** Abandons the merge that stopped at conflicts. Answers the status.
 * @param {string} project */
export async function abortConnection(project, reviewToken = "") {
  const response = await send("POST", route("abort"), { jsonBody: { project, ...(reviewToken ? { review_token: reviewToken } : {}) }, since: PANEL_SINCE });
  return response.json();
}

/** Commits the merge once every conflict is settled. A merge with conflicts
 * left is refused with a 409 `conflicts` and its `paths`; a hook or signing
 * failure leaves the merge as it is. Answers the status.
 * @param {string} project */
export async function commitConnection(project, reviewToken = "") {
  const response = await send("POST", route("commit"), { jsonBody: { project, ...(reviewToken ? { review_token: reviewToken } : {}) }, since: PANEL_SINCE });
  return response.json();
}

/** The connection's recent transfers, newest first, up to twenty.
 * @param {string} project
 * @returns {Promise<{ entries: { action: "to-repository" | "to-project" | "pull-project" | "push-project" | "sync-origin" | "first-sync" | "abort" | "commit" | "connect", ok: boolean, at: string, summary: object, error?: string, steps: { command: string, ok: boolean, detail?: string }[] }[] }>} */
export async function activityConnection(project) {
  const response = await send("POST", route("activity"), { jsonBody: { project }, since: PANEL_SINCE });
  return response.json();
}

/** Reads a conflicted file's three sides and the file with its markers. A file
 * that is not text is refused with a 400 `binary`.
 * @param {string} project @param {string} path
 * @returns {Promise<{ path: string, side: "project" | "repository", base: string | null, current: string | null, incoming: string | null, merged: string, revision: string }>} */
export async function readConflictConnection(project, path) {
  const response = await send("POST", route("conflict/read"), { jsonBody: { project, path }, since: PANEL_SINCE });
  return response.json();
}

/** Saves a conflicted file as the person edited it. Text that still has
 * conflict markers is refused with a 400 `markers`. Answers the status.
 * @param {string} project @param {string} path @param {string} text @param {string} revision */
export async function saveConflictConnection(project, path, text, revision) {
  const response = await send("POST", route("conflict/save"), { jsonBody: { project, path, text, revision }, since: PANEL_SINCE });
  return response.json();
}

const IGNORE_SINCE = "3.6.0";

/** Reads the linked repository's root .librepaperignore.
 * @param {string} project
 * @returns {Promise<{ text: string, revision: string }>} */
export async function readConnectionIgnore(project) {
  const response = await send("POST", route("ignore/read"), { jsonBody: { project }, since: IGNORE_SINCE });
  return response.json();
}

/** Saves the rules if the file and branch still match the read.
 * @param {string} project @param {string} text @param {string} revision
 * @returns {Promise<{ text: string, revision: string }>} */
export async function saveConnectionIgnore(project, text, revision) {
  const response = await send("POST", route("ignore/save"), { jsonBody: { project, text, revision }, since: IGNORE_SINCE });
  return response.json();
}

/** Opens the repository folder in the system file manager.
 * @param {string} project
 * @returns {Promise<{ ok: true }>} */
export async function revealConnection(project) {
  const response = await send("POST", route("reveal"), { jsonBody: { project }, since: PANEL_SINCE });
  return response.json();
}

/** Starts signing in to the web server. The desktop app answers at once with
 * a code to approve.
 * @param {string} project
 * @returns {Promise<{ authorization_id: string, user_code: string, verification_url?: string }>} */
export async function loginConnection(project) {
  const response = await send("POST", route("login"), { jsonBody: { project } });
  return response.json();
}

/** Finishes the sign-in once the code is approved. While the code is still
 * pending the desktop app refuses with a 400.
 * @param {string} project @param {string} authorizationId */
export async function loginConnectionComplete(project, authorizationId) {
  const response = await send("POST", route("login/complete"), { jsonBody: { project, authorization_id: authorizationId } });
  return response.json();
}
