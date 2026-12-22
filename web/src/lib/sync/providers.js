import { configured as dropboxConfigured } from "../dropbox/api.js";
import { createDropboxAdapter } from "./dropbox.js";
import { createFolderAdapter } from "./folder.js";
import { createGitAdapter } from "./git.js";
import { createSync } from "./orchestrator.js";

// Definitions without a custom UI use the panel's shared provider controls.
/** @typedef {{
 *   id: string,
 *   name: string,
 *   createAdapter: (context: any) => import("./contract.js").SyncAdapter,
 *   available?: (context: any) => boolean,
 *   preferred?: (context: any) => boolean,
 *   keepMounted?: boolean,
 * }} SyncProviderDefinition
 */

/** @type {SyncProviderDefinition[]} */
export const syncProviders = [
  { id: "git", name: "Git", createAdapter: createGitAdapter },
  {
    id: "folder",
    name: "Local folder",
    available: ({ desktop }) => desktop,
    keepMounted: true,
    createAdapter: createFolderAdapter,
  },
  {
    id: "dropbox",
    name: "Dropbox",
    available: () => dropboxConfigured,
    preferred: ({ desktop }) => !desktop,
    keepMounted: true,
    createAdapter: createDropboxAdapter,
  },
];

/** @template {SyncProviderDefinition} Provider
 * @param {readonly Provider[]} definitions @param {any} context
 */
export function availableSyncProviders(definitions, context) {
  return definitions.filter(({ available }) => !available || available(context));
}

/** @template {SyncProviderDefinition} Provider
 * @param {readonly Provider[]} available @param {string} wanted @param {any} context
 */
export function selectSyncProvider(available, wanted, context) {
  return available.find(({ id }) => id === wanted)
    ?? available.find(({ preferred }) => preferred?.(context))
    ?? available[0];
}

/** @param {SyncProviderDefinition} definition @param {any} context */
export function createProviderSync(definition, context) {
  return createSync(definition.createAdapter(context));
}
