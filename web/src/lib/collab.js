// Browser adapter for the reusable project session. CodeMirror and Reader keep
// this compatibility API; editor integrations supply their own persistence,
// reference fetcher, and presence identity to project-session.js.
import { authHeaders } from "./api.js";
import { durableProjectPersistence } from "./offline-persistence.js";
import { projectIdentity, SUGGESTER_ACCESS } from "./project-identity.js";
import { presenceColour } from "./presence-colour.js";
import { createProjectSession, randomPresenceId } from "./project-session.js";
import { keyFor, rejoinKey, SERVER_FIRST_REJOIN } from "./storage.js";

export { uniquePresences } from "./project-session.js";

const TAB_PRESENCE_KEY = "librepaper-presence-tab";
let fallbackTabPresence = "";

function browserPresenceId() {
  try {
    const existing = sessionStorage.getItem(TAB_PRESENCE_KEY);
    if (existing) return existing;
    const id = randomPresenceId();
    sessionStorage.setItem(TAB_PRESENCE_KEY, id);
    return id;
  } catch {
    return fallbackTabPresence ||= randomPresenceId();
  }
}

// One local cache, keyed by project identity. A slug alone is not a safe key:
// a URL can be reused when a document is deleted and recreated, and the old
// document's CRDT must not become part of the new one. Identity carries the
// creation time and the origin, so it cannot collide that way -- and a project
// without one simply goes uncached rather than risking the wrong history.

/** Consume the Reader's one-shot server-first hydration request.
 * @param {string} slug
 */
function consumeServerFirstRetry(slug) {
  try {
    const key = rejoinKey(slug);
    if (sessionStorage.getItem(key) !== SERVER_FIRST_REJOIN) return false;
    sessionStorage.setItem(key, "1");
    return true;
  } catch {
    return false;
  }
}

function browserReferenceFetcher({ slug, key = "", fetcher = globalThis.fetch }) {
  return async (reference) => {
    const response = await fetcher(reference, {
      credentials: "same-origin",
      headers: authHeaders(key || keyFor(slug)),
    });
    if (!response.ok) {
      throw Object.assign(new Error("could not fetch the document"), { restartBaseline: response.status === 410 });
    }
    const expected = response.headers.get("x-librepaper-state-digest");
    if (!expected) throw new Error("document state response has no integrity identity");
    return new Uint8Array(await response.arrayBuffer());
  };
}

/** @typedef {Parameters<typeof createProjectSession>[0]} SessionOptions */
/** @typedef {{documentSession: ReturnType<typeof import("./document-session.js").createDocumentSession>, history: ReturnType<typeof import("./browser-edit-history.js").createBrowserEditHistory>, recovery: Map<string, any>}} BrowserEditingState */
/** @typedef {Omit<SessionOptions, "persistence"|"fetchReference"|"presenceId"|"presenceColour"> & {slug: string, documentId?: string, createdAt?: string, key?: string, openedLocally?: boolean, persistence?: NonNullable<SessionOptions["persistence"]> | null, fetchReference?: (reference: string) => Promise<Uint8Array>, presenceId?: SessionOptions["presenceId"], presenceColour?: SessionOptions["presenceColour"]}} JoinOptions */
/** @param {JoinOptions} options */
export function join({ slug, documentId = "", createdAt = "", key = "", openedLocally = false, persistence, fetchReference, ...options }) {
  const identity = documentId
    ? projectIdentity({ server: globalThis.location?.origin, documentId })
    : null;
  const legacyIdentity = slug && createdAt
    ? projectIdentity({ server: globalThis.location?.origin, slug, createdAt })
    : null;
  // A document known only by slug+createdAt (no documentId yet) still needs a
  // primary key to persist under -- fall back to legacyIdentity rather than
  // silently skipping local storage.
  const suggesterIdentity = identity ? { ...identity, access: SUGGESTER_ACCESS } : null;
  // A suggester can recover only a cache authored while suggestions were
  // required. Legacy keys lack an access scope, so they are editor-only.
  const primaryIdentity = options.suggestOnly ? suggesterIdentity : identity || legacyIdentity;
  const browserStore = persistence === undefined && primaryIdentity && options.mayEdit !== false
    && typeof indexedDB !== "undefined"
    ? durableProjectPersistence(primaryIdentity, globalThis.indexedDB,
      identity && !options.suggestOnly ? legacyIdentity : null,
      // Consume the request even when cached metadata is the only available
      // entry point. Offline startup needs the cache before any server join.
      options.suggestOnly ? null : suggesterIdentity, consumeServerFirstRetry(slug) && !openedLocally)
    : persistence;
  const project = createProjectSession({
    ...options,
    presenceId: options.presenceId || browserPresenceId,
    // Who it is decides the colour, so the same person is the same colour in
    // every tab of their own, and two people in one file are two colours.
    presenceColour: options.presenceColour || presenceColour,
    persistence: browserStore,
    fetchReference: fetchReference || browserReferenceFetcher({ slug, key }),
  });
  /** @type {BrowserEditingState | undefined} */
  let editing;
  let mounted = false;
  let left = false;

  function disposeEditing() {
    if (!left || mounted || !editing) return;
    editing.recovery.clear();
    editing.documentSession.destroy();
    editing = undefined;
  }

  const leaveProject = project.leave;
  return Object.assign(project, {
    // The factory belongs to the lazy Editor chunk. History begins on first
    // use and survives hiding the editor for a comparison or another pane.
    /** @param {() => BrowserEditingState} create */
    mountEditing(create) {
      // There is one editor binding per browser project.
      if (left || mounted) return null;
      const state = editing ||= create();
      mounted = true;
      return { state, release() {
        mounted = false;
        disposeEditing();
      } };
    },
    leave() {
      if (left) return;
      left = true;
      // A view may still be unmounting. Its Loro bindings must detach first.
      disposeEditing();
      leaveProject();
    },
  });
}
