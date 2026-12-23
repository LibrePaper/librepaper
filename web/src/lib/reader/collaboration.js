// Owns one room and one Loro collaboration session. Reader keeps the domain
// callbacks and rendering state; this module owns sockets, retries, metadata
// checks, and all observers attached to the session.
//
// Who owns what, and in what order it is given up:
//
// - This module owns the room, the reconnect attempt, the metadata and
//   capability check that gates a rejoin, and the identity of the *current*
//   session. Nothing else decides which session Reader is looking at.
// - `project-session.js` owns the CRDT, the presence store, local persistence
//   status and durable coverage. It alone decides whether this browser's work
//   is safe; an acknowledgement or an empty send queue never establishes that.
// - `Editor.svelte` owns the editor instance and its subscriptions, and
//   `reader/render-coordinator.js` owns preview work. Both outlive individual
//   join frames and are torn down by their own mount/unmount.
//
// Teardown runs outwards. `disposeSession` cancels the session generation
// first, so every callback below stops being delivered before anything is
// actually released; then the retry timer, then the observers this module
// registered, then `session.leave()`. `close()` does the same and adds the
// room. A session that has been left still finishes an outstanding local
// persistence write -- cancelling delivery to a disposed UI is not the same
// as cancelling recoverable work -- but it reports nothing when it lands.
//
// `collab` is handed in rather than imported. It is the only door to
// loro-crdt, and loro-crdt is three megabytes of wasm: importing it here would
// put the CRDT on the critical path of every reader, including the ones who
// have a published document and no source room to join at all. The caller
// loads it -- with a dynamic `import()` -- on the one path that needs it, so
// everything below stays synchronous and the bytes stay off a reader's first
// paint.
import { openRoom as defaultOpenRoom } from "../room.js";
import { keyHeaders } from "../api.js";
import { assertSameProject, projectIdentity } from "../project-identity.js";
import { createGeneration } from "../generation.js";

/** @typedef {{ document_id?: string, created_at?: string, commenting_as?: string, role?: string, can_edit?: boolean, can_moderate?: boolean, can_see_sharing?: boolean, [key: string]: unknown }} CollaborationDocument */
/** @typedef {{ type?: string, [key: string]: unknown }} RoomMessage */
/** @typedef {Parameters<typeof import("../collab.js").join>[0]} JoinOptions */
/** @typedef {ReturnType<typeof import("../project-session.js").createProjectSession>} ReaderSession */
/** @typedef {Parameters<Parameters<ReaderSession["onFiles"]>[0]>[0]} DirectoryEvents */
/** @typedef {typeof import("../collab.js")} CollaborationModule */
/** @typedef {Parameters<NonNullable<Parameters<typeof import("../project-session.js").createProjectSession>[0]["onState"]>>[0]} CollaborationState */

// Records saved before can_moderate and can_see_sharing were kept lack them;
// a field the saved document does not have is unknown, so it cannot differ.
const CAPABILITY_FIELDS = ["role", "can_edit", "can_moderate", "can_see_sharing"];
const capabilityChanged = (saved, latest) => CAPABILITY_FIELDS.some((field) => saved?.[field] != null
  && saved[field] !== latest?.[field]);

/** @param {{
 * slug: string, key?: string, fetcher?: typeof fetch,
 * openRoom?: typeof defaultOpenRoom,
 * collab?: CollaborationModule | null,
 * getIdentity?: () => string, getAccountId?: () => string, getCanEdit?: () => boolean,
 * getSuggestOnly?: () => boolean,
 * onMessage?: (message: RoomMessage) => void, onConnected?: (up: boolean) => void,
 * onPeers?: (count: number) => void, onState?: (state: CollaborationState) => void,
 * onSession?: (session: ReaderSession) => void,
 * onDocumentChanged?: (reason: string, latest?: CollaborationDocument) => void,
 * onUnjoinable?: (info: { empty: boolean, serverFirst?: true }) => void,
 * onJoinFailed?: () => void,
 * onFiles?: (events: DirectoryEvents, session: ReaderSession, by?: string) => void,
 * onAwareness?: (session: ReaderSession) => void,
 * sourceSync?: boolean, standalone?: boolean, retryMs?: number, setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout,
 * }} options
 */
export function createReaderCollaboration({
  slug,
  key = "",
  fetcher = globalThis.fetch,
  openRoom = defaultOpenRoom,
  collab,
  getIdentity = () => "",
  getAccountId = () => "",
  getCanEdit = () => false,
  getSuggestOnly = () => false,
  onMessage = () => {},
  onConnected = () => {},
  onPeers = () => {},
  onState = () => {},
  onSession = () => {},
  onDocumentChanged = () => {},
  onFiles = () => {},
  onAwareness = () => {},
  onUnjoinable = () => {},
  onJoinFailed = () => {},
  sourceSync = true,
  // A standalone session is the demo sandbox: no room, no storage.
  standalone = false,
  retryMs = 1000,
  setTimer = globalThis.setTimeout,
  clearTimer = globalThis.clearTimeout,
}) {
  let room = null;
  let session = null;
  let document_ = null;
  let disposed = false;
  let closed = false;
  let invalidated = false;
  // The document was fetched moments ago by the boot that started this
  // collaboration, so the first time the socket comes up there is nothing to
  // re-check. A document restored from the offline copy gets no shortcut (it
  // may have been replaced meanwhile), and any drop clears it: later opens
  // are genuine reconnects.
  let firstOpen = true;
  // Diagnostics for the report: whether the open came from a saved local copy,
  // what the reconnect document check is doing, and how many opens were sent.
  let openedLocally = false;
  let documentCheck = "none";
  let documentCheckAt = null;
  let documentCheckFailures = 0;
  let opensSent = 0;
  const reconnects = createGeneration();
  // Which session is the current one. A session that has been replaced or
  // left can still have work in flight -- a persistence write completing, a
  // join step that has not noticed yet -- and none of it may reach a UI that
  // has moved on.
  const sessions = createGeneration();
  let retryTimer = null;
  let joinRetryTimer = null;
  let joinFailures = 0;
  let filesCleanup = null;
  // EphemeralStore hands back an unsubscribe function rather than taking a
  // handler it can be asked to forget later, so what is kept is the way out.
  let presenceCleanup = null;

  function clearRetry() {
    if (retryTimer !== null) clearTimer(retryTimer);
    retryTimer = null;
  }

  function clearJoinRetry() {
    if (joinRetryTimer !== null) clearTimer(joinRetryTimer);
    joinRetryTimer = null;
  }

  // A join step failed with the socket still open. Replacing the socket runs
  // the ordinary reconnect, so no frame of the failed join can reach the new
  // one. Local edits stay in the session and the new join exports them.
  function rejoin() {
    joinRetryTimer = null;
    if (disposed || invalidated || !room || !session) return;
    reconnects.cancel();
    clearRetry();
    session.disconnected();
    onConnected(false);
    room.close();
    room = null;
    connect();
  }

  function joinFailed() {
    if (disposed || invalidated || joinRetryTimer !== null) return;
    onJoinFailed();
    // Retried for as long as the page is open: after 2, 4, 8 and 16 times
    // `retryMs`, then every 30.
    joinFailures += 1;
    joinRetryTimer = setTimer(rejoin, retryMs * Math.min(2 ** joinFailures, 30));
  }

  /** @param {RoomMessage} message */
  function send(message) {
    if (disposed || invalidated) return undefined;
    // Updates made while a socket is reconnecting remain in the local
    // document. The join catches them up after the server identity check.
    if (message.type?.startsWith("doc-update") && !session?.joined) return undefined;
    return room?.send(message);
  }

  function disposeSession() {
    sessions.cancel();
    clearRetry();
    clearJoinRetry();
    joinFailures = 0;
    filesCleanup?.();
    filesCleanup = null;
    presenceCleanup?.();
    presenceCleanup = null;
    session?.leave();
    session = null;
  }

  /** @param {CollaborationDocument} nextDocument */
  function join(nextDocument) {
    disposeSession();
    document_ = nextDocument;
    if (!sourceSync) return null;
    const canEdit = Boolean(getCanEdit());
    // Begun before `collab.join`, because the session reports its initial
    // state from inside its own constructor.
    const replaced = sessions.begin();
    const live = () => !disposed && !replaced();
    session = collab.join({
      send,
      onPeers: (count) => { if (live()) onPeers(count); },
      onState: (state) => {
        if (!live()) return;
        if (state?.joined) {
          clearJoinRetry();
          joinFailures = 0;
        }
        onState(state);
      },
      onJoinFailed: () => { if (live()) joinFailed(); },
      onUnjoinable: (info) => { if (live()) onUnjoinable(info); },
      // Empty rather than "Anonymous": the session names them that itself,
      // and a literal here would make every unnamed reader the same person
      // as far as the colour is concerned.
      name: getIdentity() || nextDocument.commenting_as || "",
      // The account a signed-in person's colour is drawn from; empty otherwise.
      accountId: getAccountId(),
      slug,
      documentId: nextDocument.document_id,
      createdAt: nextDocument.created_at,
      openedLocally: Boolean(nextDocument.local_copy),
      key,
      mayEdit: canEdit,
      // A suggester's session takes the text as tracked changes only.
      suggestOnly: canEdit && Boolean(getSuggestOnly()),
      // Only a standalone session opts out of IndexedDB; `undefined` keeps the default.
      ...(standalone ? { standalone: true, persistence: null } : {}),
    });
    const active = session;
    filesCleanup = active.onFiles((events, by) => { if (live()) onFiles(events, active, by); });
    presenceCleanup = active.ephemeral.subscribe(() => { if (live()) onAwareness(active); });
    onSession(active);
    return active;
  }

  /** @param {string} value */
  function setDocumentCheck(value) {
    documentCheck = value;
    documentCheckAt = Date.now();
  }

  /** @param {string} reason @param {CollaborationDocument} [latest] */
  function changed(reason, latest) {
    invalidated = true;
    clearRetry();
    clearJoinRetry();
    setDocumentCheck(`changed:${reason}`);
    onDocumentChanged(reason, latest);
  }

  /** @param {boolean} up */
  async function reconnect(up) {
    if (disposed || invalidated) return;
    const stale = reconnects.begin();
    clearRetry();
    // A socket that dropped or came back brings its own join.
    clearJoinRetry();
    if (!up) {
      firstOpen = false;
      joinFailures = 0;
      session?.disconnected();
      onConnected(false);
      // A revoked editor link may be rejected before the room handshake. Check
      // metadata while down, but do not open or retry until the room reconnects.
      if (!sourceSync || !session || !getCanEdit()) return;
    }
    const active = session;
    if ((sourceSync && !active) || disposed) return;
    if (up) active?.disconnected();
    if (firstOpen) {
      firstOpen = false;
      setDocumentCheck("skipped");
      if (sourceSync && room?.send(active.open())?.ok) opensSent += 1;
      onConnected(true);
      return;
    }
    try {
      setDocumentCheck("pending");
      const response = await fetcher(`/api/documents/${slug}`, { headers: keyHeaders(key) });
      if (disposed || stale() || session !== active) return;
      if (!response.ok) {
        // A transient metadata outage cannot establish a loss of access.
        if (response.status >= 500 || response.status === 429) throw new Error("metadata unavailable");
        return changed("document");
      }
      const latest = await response.json();
      if (disposed || stale() || session !== active) return;
      if (document_.document_id || latest.document_id) {
        try {
          assertSameProject(
            projectIdentity({ server: globalThis.location?.origin, documentId: document_.document_id }),
            projectIdentity({ server: globalThis.location?.origin, documentId: latest.document_id }),
          );
        } catch {
          return changed("document");
        }
      } else if ((document_.created_at || latest.created_at)
          && document_.created_at !== latest.created_at) {
        return changed("document");
      }
      if (capabilityChanged(document_, latest)) return changed("capability", latest.document_id ? latest : undefined);
      setDocumentCheck("ok");
      if (!up) return;
      if (sourceSync && room?.send(active.open())?.ok) opensSent += 1;
      onConnected(true);
    } catch {
      if (disposed || stale() || session !== active) return;
      documentCheckFailures += 1;
      setDocumentCheck("failed");
      if (!up) return;
      clearRetry();
      retryTimer = setTimer(() => {
        retryTimer = null;
        if (!disposed && !stale() && session === active) void reconnect(true);
      }, retryMs);
    }
  }

  /** @param {CollaborationDocument} nextDocument */
  function openLocal(nextDocument) {
    if (disposed) return null;
    if (session) return session;
    document_ = nextDocument;
    openedLocally = Boolean(nextDocument.local_copy);
    firstOpen = !nextDocument.local_copy;
    return join(nextDocument);
  }

  function connect() {
    if (disposed || room) return session;
    if (!document_) throw new Error("open the document before connecting");
    room = openRoom(slug, {
      onMessage: (event) => { if (!disposed) onMessage(event); },
      onConnected: reconnect,
      key,
    });
    // The first `doc-open` goes out from the socket's open handler
    // (`reconnect`): the room drops `doc-*` messages while it is connecting.
    return session;
  }

  /** @param {CollaborationDocument} nextDocument */
  function start(nextDocument) {
    openLocal(nextDocument);
    if (!standalone) connect();
    return session;
  }

  function close() {
    if (closed) return;
    // Gate callbacks immediately. Retain any resources whose cleanup threw
    // so the next close can retry them.
    disposed = true;
    reconnects.cancel();
    disposeSession();
    room?.close();
    room = null;
    closed = true;
  }

  return {
    start,
    close,
    send,
    /// Socket and acknowledgement facts for the diagnostics report.
    syncStatus() {
      const at = session?.lastAcknowledgedAt?.() ?? null;
      return {
        ...room?.status?.(),
        lastAckAgoMs: at === null ? null : Date.now() - at,
        openedLocally,
        documentCheck,
        documentCheckAgoMs: documentCheckAt === null ? null : Date.now() - documentCheckAt,
        documentCheckFailures,
        opensSent,
        ...session?.joinTrace?.(),
      };
    },
    sendLive(message) {
      return (!disposed && room?.sendLive?.(message)) || { ok: false, error: new Error("room is closed") };
    },
  };
}
