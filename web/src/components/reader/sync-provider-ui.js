import { m } from "../../lib/paraglide/messages.js";
import { syncProviders } from "../../lib/sync/providers.js";
import DropboxConnection from "./DropboxConnection.svelte";
import FolderConnection from "./FolderConnection.svelte";
import GitWeb from "./git/GitWeb.svelte";

// What each target adds to the shared panel, SyncProvider.svelte. A target
// needs nothing here: every field has a generic default.

/** @typedef {{
 *   name?: () => string,
 *   changed?: () => string,
 *   push?: (inputs: {count: number}) => string,
 *   deleteThere?: (inputs: {count: number}) => string,
 *   version?: () => string,
 *   diff?: () => string,
 *   empty?: () => string,
 *   pendingMissing?: () => string,
 * }} Labels
 * `status` is merged into the target's status, where it can block the panel.
 * `stale` ends the comparison on screen.
 * @typedef {{message?: string, paths?: string[], status?: Record<string, any>, stale?: boolean}} Explanation
 * `component` replaces the whole panel. `connection` is drawn above the
 * comparison, in place of the Connect and Disconnect buttons.
 * @typedef {{
 *   component?: import("svelte").Component<any>,
 *   connection?: import("svelte").Component<any>,
 *   explain?: (failure: any) => Explanation | null,
 *   labels?: Labels,
 * }} SyncProviderUI
 * @typedef {import("../../lib/sync/providers.js").SyncProviderDefinition & SyncProviderUI} PanelSyncProvider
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

/** @param {any} failure @returns {Explanation | null} */
function explainDropbox(failure) {
  switch (failure?.tag) {
    case "expired": return { status: { signed_in: false } };
    case "not_found": return { status: { missing: true } };
    case "missing_scope": return { message: m.dropbox_folder_scope_error({ scope: failure.requiredScope || "files.metadata.read" }) };
    default: return null;
  }
}

/** @type {Map<string, SyncProviderUI>} */
const custom = new Map([
  ["git", { component: GitWeb, labels: { name: m.panels_git } }],
  ["folder", {
    connection: FolderConnection,
    explain: explainFolder,
    labels: {
      name: m.localfolder_title,
      changed: m.syncfolderchanges_changed,
      push: m.syncfolderchanges_push,
      deleteThere: m.syncfolderreview_delete,
      version: m.localfolder_version,
      diff: m.localfolder_diff,
      empty: m.localfolder_empty_target,
      pendingMissing: m.localfolder_pending_missing,
    },
  }],
  ["dropbox", {
    connection: DropboxConnection,
    explain: explainDropbox,
    labels: {
      name: m.dropbox_title,
      changed: m.sync_changed_dropbox,
      push: m.sync_push_dropbox,
      deleteThere: m.dropbox_delete_there,
      version: m.sync_default_version,
      diff: m.dropbox_diff_remote,
      empty: m.sync_empty_target,
    },
  }],
]);

/** @type {PanelSyncProvider[]} */
export const providersWithUI = syncProviders.map((entry) => ({ ...entry, ...custom.get(entry.id) }));

/** @param {PanelSyncProvider} entry */
export function providerLabels(entry) {
  const name = entry.labels?.name ?? (() => entry.name);
  return {
    id: entry.id,
    name,
    changed: () => m.syncfolderchanges_target_changed({ target: name() }),
    push: ({ count }) => m.syncfolderchanges_target_push({ count, target: name() }),
    deleteThere: ({ count }) => m.syncfolderreview_target_delete({ count, target: name() }),
    version: () => m.syncprovider_version({ target: name() }),
    diff: name,
    empty: () => m.syncprovider_empty_target({ target: name() }),
    pendingMissing: m.localfolder_pending,
    ...entry.labels,
  };
}
