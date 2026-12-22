import { m } from "../../lib/paraglide/messages.js";
import { syncProviders } from "../../lib/sync/providers.js";
import Dropbox from "./Dropbox.svelte";
import GitWeb from "./git/GitWeb.svelte";
import LocalFolder from "./LocalFolder.svelte";

// Existing providers have their own onboarding and connection controls.
// An adapter that uses the shared controls only needs a headless registration.
/** @typedef {{name?: () => string, changed?: () => string, push?: (inputs: {count: number}) => string, deleteThere?: (inputs: {count: number}) => string}} Labels */
/** @typedef {{
 *   component?: import("svelte").Component<any>,
 *   setup?: import("svelte").Component<any>,
 *   controls?: import("svelte").Component<any>,
 *   labels?: Labels,
 * }} SyncProviderUI
 */
/** @typedef {import("../../lib/sync/providers.js").SyncProviderDefinition & SyncProviderUI} PanelSyncProvider */
/** @type {Map<string, SyncProviderUI>} */
const custom = new Map([
  ["git", { component: GitWeb, labels: { name: m.panels_git } }],
  ["folder", {
    component: LocalFolder,
    labels: {
      name: m.localfolder_title,
      changed: m.syncfolderchanges_changed,
      push: m.syncfolderchanges_push,
      deleteThere: m.syncfolderreview_delete,
    },
  }],
  ["dropbox", {
    component: Dropbox,
    labels: {
      name: m.dropbox_title,
      changed: m.sync_changed_dropbox,
      push: m.sync_push_dropbox,
      deleteThere: m.dropbox_delete_there,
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
    changed: entry.labels?.changed ?? (() => m.syncfolderchanges_target_changed({ target: name() })),
    push: entry.labels?.push ?? (({ count }) => m.syncfolderchanges_target_push({ count, target: name() })),
    deleteThere: entry.labels?.deleteThere ?? (({ count }) => m.syncfolderreview_target_delete({ count, target: name() })),
  };
}
