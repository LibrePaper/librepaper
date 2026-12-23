import { createDropboxAdapter } from "../../lib/sync/dropbox.js";
import { createBranchAdapter } from "../../lib/sync/branch.js";
import { createFolderAdapter } from "../../lib/sync/folder.js";
import { m } from "../../lib/paraglide/messages.js";
import BranchConnection from "./BranchConnection.svelte";
import DropboxConnection from "./DropboxConnection.svelte";
import FolderConnection from "./FolderConnection.svelte";
import GitWeb from "./git/GitWeb.svelte";

// The places a project syncs with, in the order the picker lists them. Git has
// a panel of its own; the others share SyncFiles.svelte.

/** @typedef {{
 *   name?: () => string,
 *   changed: () => string,
 *   push: (inputs: {count: number}) => string,
 *   deleteThere: (inputs: {count: number}) => string,
 *   version: () => string,
 *   diff: () => string,
 *   empty: () => string,
 * }} Labels
 * `status` is merged into the target's status, where it can block the panel.
 * `stale` ends the comparison on screen.
 * @typedef {{message?: string, paths?: string[], status?: Record<string, any>, stale?: boolean}} Explanation
 * `connection` is drawn above the comparison. `explain` reads a failure.
 * `repeats` compares again by itself while the panel is open.
 * @typedef {{
 *   id: string,
 *   name: () => string,
 *   available: (context: {desktop: boolean, dropbox: boolean, linked: boolean}) => boolean,
 *   repeats?: boolean,
 *   createAdapter: (context: any) => import("../../lib/sync/contract.js").SyncAdapter,
 *   connection: import("svelte").Component<any>,
 *   explain: (failure: any) => Explanation | null,
 *   labels: Labels,
 * }} FileTarget
 * @typedef {{
 *   id: string,
 *   name: () => string,
 *   available: (context: {desktop: boolean, linked: boolean}) => boolean,
 *   component: import("svelte").Component<any>,
 * }} GitTarget
 */

/** @param {any} failure @returns {Explanation | null} */
function explainFolder(failure) {
  // The app does not match this page, and says so in its own words.
  if (failure?.name === "DesktopFeatureOutdated" || failure?.name === "DesktopMismatch") return { message: failure.message };
  if (failure?.status === 401) return { status: { signed_in: false } };
  const { reason, path, paths, pending_id } = failure?.body ?? {};
  switch (reason) {
    case "pending": return pending_id ? { status: { pending_id } } : null;
    case "missing": return { status: { missing: true } };
    case "review-stale":
    case "pending-stale":
    case "changed": return { stale: true, paths };
    case "suggestion": return { message: m.localfolder_suggestion({ path }) };
    case "folder-conflicts": return { message: m.localfolder_conflicts(), paths };
    case "folder-recovery": return { message: m.localfolder_unlink_recovery() };
    case "folder-empty": return { message: m.localfolder_empty_target() };
    case "repository": return { message: m.localfolder_repository() };
    case "linked": return { message: m.localfolder_already_linked() };
    case "folder": return { message: m.localfolder_choose_project_folder() };
    case "busy": return { message: m.localfolder_in_use() };
    default: return null;
  }
}

/** The folder's reasons, plus the ones only a branch has. @param {any} failure @returns {Explanation | null} */
function explainBranch(failure) {
  switch (failure?.body?.reason) {
    case "folder-empty": return { message: m.branchsync_empty_target() };
    case "dirty": return { message: m.gitactions_dirty_refusal(), paths: failure.body.paths };
    case "not-repository": return { message: m.branchsync_not_repository() };
    case "detached": return { message: m.branchsync_detached() };
    case "worktree-refused": return { message: m.branchsync_worktree_refused() };
    case "push-refused": return { message: m.branchsync_push_refused() };
    case "branch-missing": return { message: m.branchsync_branch_missing() };
    case "remote-not-allowed": return { message: m.branchsync_remote_not_allowed() };
    default: return explainFolder(failure);
  }
}

/** @param {any} failure @returns {Explanation | null} */
function explainDropbox(failure) {
  switch (failure?.tag) {
    case "expired": return { status: { signed_in: false } };
    case "not_found": return { status: { missing: true } };
    case "missing_scope": return { message: m.dropbox_folder_scope_error({ scope: failure.requiredScope || "files.metadata.read" }) };
    default: return null;
  }
}

/** @type {(GitTarget | FileTarget)[]} */
export const syncTargets = [
  // The older Git. The browser shows the last change it brought, and the desktop
  // app keeps it only for a project already connected with it (`linked`).
  { id: "git", name: m.panels_git, available: ({ desktop, linked }) => !desktop || linked, component: GitWeb },
  {
    id: "branch",
    name: m.panels_git,
    available: ({ desktop, linked }) => desktop && !linked,
    createAdapter: createBranchAdapter,
    connection: BranchConnection,
    explain: explainBranch,
    labels: {
      name: m.panels_git,
      changed: m.sync_changed_git,
      push: m.sync_push_git,
      deleteThere: m.gitsync_delete_repository,
      version: m.gitactivity_label_pulled,
      diff: m.gitfileworkspace_repository,
      empty: m.branchsync_empty_target,
    },
  },
  {
    id: "folder",
    name: m.localfolder_title,
    available: ({ desktop }) => desktop,
    repeats: true,
    createAdapter: createFolderAdapter,
    connection: FolderConnection,
    explain: explainFolder,
    labels: {
      changed: m.syncfolderchanges_changed,
      push: m.syncfolderchanges_push,
      deleteThere: m.syncfolderreview_delete,
      version: m.localfolder_version,
      diff: m.localfolder_diff,
      empty: m.localfolder_empty_target,
    },
  },
  {
    id: "dropbox",
    name: m.dropbox_title,
    available: ({ dropbox }) => dropbox,
    repeats: true,
    createAdapter: createDropboxAdapter,
    connection: DropboxConnection,
    explain: explainDropbox,
    labels: {
      changed: m.sync_changed_dropbox,
      push: m.sync_push_dropbox,
      deleteThere: m.dropbox_delete_there,
      version: m.sync_default_version,
      diff: m.dropbox_diff_remote,
      empty: m.sync_empty_target,
    },
  },
];
