// A document as one client holds it.
//
// The source is a Loro document -- a CRDT -- so two people typing in the same
// sentence converge on the same text without either of them waiting for the
// other. What travels is a small binary update per change.
//
// The server is not a relay. It holds the same document, with `loro`, and it is
// the durable copy: the session outlives every socket, so a tab closed by
// mistake, a laptop that dies or a browser that restarts loses nothing. Three
// things follow, and they are the whole of what is new here.
//
// **Reading and editing join the same session.** A reader receives updates and
// sends none; the server drops anything a reader sends, and so does this,
// which is a courtesy rather than the enforcement.
//
// **Relaying is not durability.** An update is relayed the moment it lands.
// Nonempty batches are acknowledged after writing. `doc-ack` is transport
// bookkeeping; `pending` is based on the server's durable version vector, so
// the toolbar does not say "saved" merely because a socket happens to be open.
//
// **Nothing is lost to a disconnection.** A persistence adapter can retain the
// CRDT across client restarts; on reconnect the whole local state is sent and
// merged, so changes made on either side of the gap reach the other.

import { Cursor, LoroDoc, LoroMap, LoroText, EphemeralStore, VersionVector } from "loro-crdt";
import { setLoroClasses } from "./loro-classes.js";
import { checkPlacement, folderPaths, inside, parentPath, relocation, topEntries } from "./file-manager.js";
import { projectDirectory, projectPaths } from "./projection.js";
import { createGeneration } from "./generation.js";
import { AnchorIndex, MoveMemory } from "./anchors.js";
import { createReviewEdits } from "./review-edits.js";
import { toLf } from "./line-endings.js";
import { DIRECTORY_ORIGIN } from "./directory-origin.js";
import { m } from "./paraglide/messages.js";
import { personSeed } from "./presence-colour.js";

export { DIRECTORY_ORIGIN };

// Anchors and track changes read the Loro classes from a registry so that the
// reader can load them without the CRDT. Every editing path loads this module,
// which imports Loro anyway, so it fills the registry too: whichever build of
// Loro is in use here is the one those modules then see.
setLoroClasses({ Cursor, LoroMap });

/** @typedef {{ name?: string, color?: string, tab?: string, account?: string, file?: string, peer?: string, anchor?: Uint8Array, head?: Uint8Array }} PresenceState */
/** @typedef {{ type: string, [key: string]: unknown }} SessionMessage */
/** @typedef {{ local: boolean, pending: number, localPending: number, localError: string, secondaryError: string, unresolvedCache: boolean, joined: boolean, serverDurable: boolean, canCloseAfterHydrationFailure: boolean }} SessionState */
/** @typedef {{ hydrated: () => void, writing: (count?: number) => void, persisted: () => void, failed: (error: Error) => void }} PersistenceEvents */
/** @typedef {{ id: string, path: string, kind: "text" | "asset", sha?: string }} ProjectFile */
/** @typedef {ProjectFile | { kind: "folder", id: string, path: string }} ProjectEntry */
/** @typedef {{ texts: Record<string, string>, retained?: Record<string, string>, digests: Record<string, string>, files: Record<string, {kind: "text", id: string} | {kind: "asset", sha: string}> }} ProjectTree */
/** @typedef {{ text_extensions?: string[], asset_extensions?: string[], derived_extensions?: string[], max_path?: number, [key: string]: unknown }} ProjectRules */
/** @typedef {import("loro-crdt").LoroEvent} ProjectEvent */

// Keep each JSON WebSocket frame comfortably below the server's one-megabyte
// receive limit. Base64 expands the binary update by a third, and the JSON
// envelope adds a little more, so the chunk is deliberately smaller than the
// apparent limit. The server reassembles these chunks before applying them as
// one document update.
const UPDATE_CHUNK_BYTES = 600_000;

async function sha256Hex(bytes) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error(m.project_session_cannot_verify());
  const digest = new Uint8Array(await subtle.digest("SHA-256", bytes));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// A person's presence lives under this prefix and their tab's id: the store
// is shared and last-write-wins per key, so peers need a key each.
export const PRESENCE_PREFIX = "user:";

// The editor binding publishes each caret under `<peer id>` plus this suffix,
// as Loro cursors (vendor/loro-codemirror/ephemeral.ts). A presence record
// carries its peer id so the caret can be found from the person.
const CARET_SUFFIX = "-cm-cursor";

/// Whether `key` holds somebody's presence rather than, say, a caret.
const isPresence = (key) => String(key).startsWith(PRESENCE_PREFIX);

// Carets can change once per editor transaction. Awareness is ephemeral, so
// sending the latest state at this rate is enough for a smooth cursor while
// avoiding one room frame per keystroke.
const AWARENESS_THROTTLE_MS = 100;
// The store forgets an entry 30 s after its last write, on every peer, so the
// owner rewrites it at half that (the same pairing as Yjs awareness).
const PRESENCE_HEARTBEAT_MS = 15_000;
// How long to wait before resending work the server refused for want of room
// to hold it, and how far that wait is allowed to grow. The server is under
// pressure by definition when this fires, so the first retry is already a
// whole second out and every further refusal doubles it: a deployment whose
// database is slow must not be answered by every editor resending as fast as
// it can refuse them. The ceiling keeps a long outage from pushing the next
// attempt past the point where an editor would notice it never came.
const PRESSURE_RETRY_MS = 1000;
const PRESSURE_RETRY_MAX_MS = 30_000;

// Updates are binary and the room's socket carries JSON, so they travel
// base64-encoded. A keystroke is a few dozen bytes either way.
const encode = (bytes) => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};
const decode = (text) =>
  typeof Uint8Array.fromBase64 === "function"
    ? Uint8Array.fromBase64(text)
    : Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/// Splits a referenced rows blob into its batches: each is a `u32`
/// big-endian length followed by that many bytes. A blob that does not divide
/// exactly is refused, never partly imported.
function unpackRows(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const batches = [];
  let at = 0;
  while (at < bytes.length) {
    if (at + 4 > bytes.length) throw new Error(m.project_session_integrity());
    const length = view.getUint32(at);
    at += 4;
    if (at + length > bytes.length) throw new Error(m.project_session_integrity());
    batches.push(bytes.subarray(at, at + length));
    at += length;
  }
  return batches;
}


// An id for a file: twelve hex characters, which is what `session.rs` mints
// and enough randomness that two people creating a file at the same instant
// do not collide.
function mintId() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function randomPresenceId() {
  return crypto.randomUUID?.() || `${mintId()}${mintId()}`;
}

/** @param {Iterable<[string | number, { user?: { tab?: string } } | null | undefined]> | null | undefined} states
 * @param {{ localClient?: string | number | null, localTab?: string }} [options]
 */
export function uniquePresences(states, { localClient = null, localTab = "" } = {}) {
  const unique = new Map();
  for (const [client, state] of states || []) {
    if (client === localClient || !state?.user) continue;
    const tab = String(state.user.tab || "");
    if (localTab && tab === localTab) continue;
    unique.set(tab || `client:${client}`, { client, state });
  }
  return [...unique.entries()].map(([key, value]) => ({ key, ...value }));
}

/// Creates one client project session. `send` writes to its room transport;
/// `onPeers` is told how many people are in it; `onState` is told whenever the
/// answer to "is this browser's work safe" changes.
///
/// `mayEdit` is false for a reader, who joins to receive the text and never to
/// change it. `suggestOnly` is true for a suggester, who may change the text
/// only as tracked changes and may not change which files exist.
/** @param {{
 * send: (message: SessionMessage) => unknown,
 * onPeers?: (count: number) => void,
 * onState?: (state: SessionState) => void,
 * onUnjoinable?: (info: { empty: boolean, serverFirst?: true }) => void,
 * name?: string,
 * accountId?: string,
 * mayEdit?: boolean,
 * suggestOnly?: boolean,
 * standalone?: boolean,
 * persistence?: { open?: (doc: LoroDoc, events: PersistenceEvents) => { hydration?: unknown, flush?: () => Promise<unknown>, close?: () => void, discard?: () => Promise<unknown>, deferredScopes?: () => { pieces: Uint8Array[], applied: () => void }[], hydrationFacts?: () => { failed?: boolean, failedCopyPreserved?: boolean, secondaryError?: string, found?: boolean, snapshotBytes?: number, rows?: number, pendingPeers?: number, discarded?: boolean, deferredPieces?: number } } | null },
 * fetchReference?: (reference: string) => Promise<Uint8Array>,
 * presenceId?: () => string,
 * presenceColour?: (seed: string, taken: string[]) => string,
 * setTimer?: typeof setTimeout,
 * clearTimer?: typeof clearTimeout,
 * setRepeat?: typeof setInterval,
 * clearRepeat?: typeof clearInterval,
 * }} options
 */
export function createProjectSession({
  send,
  onPeers,
  onState,
  // Told once when a join is terminally short: waiting cannot complete it.
  // `empty` is true when this browser has applied nothing, so its offline
  // copy has been discarded and a fresh start can succeed; false when local
  // work exists and nothing destructive was done.
  onUnjoinable = () => {},
  name,
  accountId = "",
  mayEdit = true,
  suggestOnly = false,
  // A standalone session has no server. It is joined once its persistence has
  // hydrated, sends nothing, and its `pending` follows the persistence adapter
  // instead of a server acknowledgement.
  standalone = false,
  persistence = null,
  fetchReference,
  presenceId = randomPresenceId,
  presenceColour = () => "",
  setTimer = globalThis.setTimeout,
  clearTimer = globalThis.clearTimeout,
  setRepeat = globalThis.setInterval,
  clearRepeat = globalThis.clearInterval,
}) {
  const doc = new LoroDoc();
  // The Authors view dates each run of text from the change timestamps.
  doc.setRecordTimestamp(true);
  // A document is a directory: `files` holds one LoroText per file under an id
  // of its own, and `paths` says what each of them is called. Keying the texts
  // by id rather than by path is what makes a rename free -- the name moves and
  // the text stays where it is, so a keystroke made during a rename lands where
  // it was always going to land.
  const files = doc.getMap("files");
  const paths = doc.getMap("paths");
  // Path to digest. An asset's bytes are never in the shared document -- they
  // are in the store, under their own digest -- so what travels here is the
  // name somebody gave it and what is at that name.
  const assets = doc.getMap("assets");
  const meta = doc.getMap("meta");
  let projectionRules = null;
  // The last tree() build with the document version and rules it came from;
  // calls between changes reuse it.
  let treeCache = null;
  // Each text's body and UTF-8 size, keyed by file id, for tree() builds. Both
  // are O(file size) to produce, and a build made for every edit re-read every
  // text in the project: on a 704-note project that was ~25 ms after a
  // one-character edit, though only one text had changed. The subscription
  // below drops the entry of each text an event names, and clears everything
  // for an event it cannot attribute to one file (a file added or removed).
  // tree() builds without the cache while a transaction is pending: its
  // uncommitted edits are in the text but emit no event until committed, so
  // they must not be stored here.
  const bodyCache = new Map();
  // The four maps that are the directory itself. A change to any of them is a
  // change to the file list; a change under one of them is not, because a
  // file's text sits inside `files`.
  /** @type {Set<import("loro-crdt").ContainerID>} */
  const directory = new Set([files.id, paths.id, assets.id, meta.id]);
  let pathCache = null;

  /** @param {ProjectEvent[]} events */
  function directoryChanged(events) {
    return !Array.isArray(events) || events.some(event =>
      directory.has(event.target) || !Array.isArray(event.path));
  }

  /** @param {import("loro-crdt").Frontiers} a @param {import("loro-crdt").Frontiers} b */
  function sameFrontiers(a, b) {
    return a.length === b.length && a.every(({ peer, counter }, index) =>
      b[index].peer === peer && b[index].counter === counter);
  }

  function projectedPaths() {
    // Pending writes and a version the observer has not seen must read the
    // directory directly. An uncommitted projection never enters the cache.
    const pending = doc.getPendingTxnLength() > 0;
    const frontiers = doc.frontiers();
    if (!pending && pathCache && sameFrontiers(pathCache.frontiers, frontiers)) return pathCache;
    const byPath = projectPaths(doc, projectionRules).files;
    const byId = new Map();
    for (const [path, file] of byPath) {
      if (file.kind === "text") byId.set(file.id, path);
    }
    const paths = { frontiers, byPath, byId };
    if (!pending) pathCache = paths;
    return paths;
  }

  // Keeps `bodyCache` correct for the life of the session. An event whose path
  // starts at `files` with a file id names the one text that changed. Anything
  // else under `files` (the map itself, a key without an id) and any event
  // without a path clears the cache.
  const unsubscribeDirectory = doc.subscribe((batch) => {
    if (pathCache) {
      if (directoryChanged(batch.events)) pathCache = null;
      else if (sameFrontiers(pathCache.frontiers, batch.from)) pathCache.frontiers = batch.to;
    }
    for (const event of batch.events) {
      const path = event.path;
      if (event.target === files.id || !Array.isArray(path)) {
        bodyCache.clear();
        return;
      }
      if (path[0] !== "files") continue;
      if (typeof path[1] === "string") bodyCache.delete(path[1]);
      else {
        bodyCache.clear();
        return;
      }
    }
  });
  /** @type {EphemeralStore<{ [key: string]: PresenceState }>} */
  const store = new EphemeralStore(30000);
  // One presence key per person, not one key everybody writes to. The store is
  // last-write-wins per key, so while every peer announced itself under
  // `user`, the last to speak replaced everyone before it: a file with three
  // people in it listed none of them, and a browser could find its own
  // presence -- name, colour and all -- overwritten by somebody else's.
  const localTab = presenceId();
  const localKey = `${PRESENCE_PREFIX}${localTab}`;
  // The last record this browser wrote under `localKey`, kept so that an entry
  // the store has already expired (a throttled background tab, say) can be
  // written again rather than lost.
  let lastPresence = null;
  // Rewrites the local record on a timer while joined, so peers never expire it.
  let heartbeatTimer = null;
  function setLocalPresence(value) {
    lastPresence = value;
    store.set(localKey, value);
  }
  // Who this is, as their colour sees them. A signed-in person is seeded by
  // their account, so they are one colour everywhere the Authors tab shows
  // them, whatever name they go by. Anybody else is seeded by their name, and
  // by their tab until they have one.
  let person = { name: name || "", accountId: accountId || "" };
  const colourSeed = () => personSeed(person) || localTab;

  // The comment anchors of this document, resolved and kept current for the
  // whole session, whether or not an editor is open: the index follows imports
  // and undo from the document, and a file that arrives later is loaded when it
  // is first needed.
  const anchors = new AnchorIndex(doc);
  for (const [id, value] of files.entries()) if (value instanceof LoroText) anchors.load(id);
  const anchorMemory = new MoveMemory();
  const detachAnchors = anchors.attach(anchorMemory);

  // Sequence numbers the server has not yet retired with a doc-ack. Update
  // bytes live in the CRDT itself and reconnect exports them from there.
  const unacknowledged = new Set();
  let lastAckAt = null;
  // Where the last join got to, for the diagnostics report. Facts only.
  const createdAt = Date.now();
  let joinStage = "waiting";
  let joinError = "";
  let joinErrorAt = null;
  let openSentAt = null;
  let openVectorPeers = 0;
  let stateFrames = 0;
  let rowsFrames = 0;
  // Frames received since the current connection's open was built.
  let framesSinceOpen = 0;
  // Opens sent by a fetchVerified restartBaseline, counted only when the socket took them.
  let restartOpensSent = 0;
  let lastFrameAt = null;
  let lastStateShape = null;
  let lastStateUpdates = 0;
  let lastRowsShape = null;
  let lastRowsUpdates = 0;
  let hydration = "none";
  let hydrationMs = null;
  // The most peers left with changes that cannot apply yet, since the current connection's open.
  let importPending = 0;
  // importPending at the moment the join finished.
  let pendingAfterJoin = 0;
  // Whether a discarded offline copy was replayed after joining: "none", "applied" or "pending".
  let deferredReplayed = "none";
  // The most recent local persistence failure's message. Kept apart from hydration.
  let persistenceError = "";
  let shortCompare = null;
  let shortMissingPeers = null;
  // The newest local state this browser needs the server to durably cover.
  // Remote imports never move this target. Keep an owned copy of each vector:
  // Loro's WASM wrappers are mutable resources, and a later import must not
  // change a saved target under our feet.
  let saveTarget = null;
  let durableCoverage = null;
  let hydrationCaptured = !mayEdit;
  const remoteDuringHydration = [];
  let seq = 0;
  // Whether this browser has been given the server's copy since the socket
  // last came up. Until it has, what is here may be behind.
  let joined = false;
  // Once this session has a complete, usable local text graph, it remains
  // usable across a room disconnect. An unresolved local copy does not qualify.
  let usable = false;
  let presenceTimer = null;
  const pendingPresence = new Set();
  // The server refused an update because it had nowhere to keep it, and is
  // waiting to be asked again. `pressureTimer` is the one outstanding retry
  // -- one, never a queue: each refusal names the server's head, and a later
  // refusal's head is at least as new as an earlier one's, so a single
  // re-export from the newest covers every refused batch. `pressureDelay` is
  // how long the next one waits, doubling per refusal.
  let pressureTimer = null;
  let pressureDelay = 0;
  let pressureVector = null;
  // Which socket this session is on. A join is several awaits long -- local
  // hydration, a referenced base fetched over HTTP, the digest that binds it
  // -- and none of them stops the socket underneath from dropping or the
  // session from being left. Every join step captures the connection it was
  // scheduled under and asks, after each of those awaits, whether it is still
  // the current one. A step that is not imports nothing, sends nothing and
  // reports nothing: the connection it was answering is gone, and what it
  // would have done belongs to whatever replaced it.
  const connection = createGeneration();
  // Whether this browser has announced itself on the connection it is on.
  // Cleared when the socket drops, because the server it announced to is no
  // longer the server it is talking to.
  let announced = false;
  let left = false;

  // A join can arrive as `doc-state` alone, `doc-rows` alone, or `doc-state`
  // naming a base by reference followed by `doc-rows` (§6.2 steps 3-5). Each
  // is its own WebSocket frame and its own turn on the event loop, so nothing
  // about receiving them stops `doc-rows` from running while `start`'s
  // hydration wait or referenced-base fetch is still in flight -- `start` is
  // asynchronous and its caller does not block on it before the next message
  // is dispatched. `sequenceJoin` gives every step that imports into `doc` on
  // the way in a strict order: whichever one is in flight is awaited before
  // the next one imports anything or exports a catch-up, so the exported
  // vector never describes a document this browser has not finished
  // assembling, and a `doc-rows` frame that turns out to be the first frame
  // of a join still gets hydration awaited, the same as `start` gets it.
  let joinGate = Promise.resolve();
  // Ordering is owed only between steps that still speak for the same
  // connection. Leaving an obsolete step in the chain would make a fresh join
  // wait on a fetch nobody is waiting for any more: a base the server has
  // stopped offering can take as long to fail as the request is given, and
  // the join that replaced it would sit behind that for the whole of it. So
  // cancelling the connection empties the chain as well. The abandoned steps
  // still run their continuations, and still find themselves obsolete before
  // they touch `doc`, `send` or `onState`.
  function abandonQueuedJoins() {
    connection.cancel();
    joinGate = Promise.resolve();
  }
  // Fetches what a frame names by reference and checks it against the digest
  // the frame carries. Resolves to nothing when the connection has gone or a
  // vanished reference restarted the join; throws on any other failure.
  async function fetchVerified(frame, stale) {
    if (!fetchReference) throw new Error(m.project_session_cannot_fetch_reference());
    let referenced;
    try {
      referenced = await fetchReference(frame.ref);
    } catch (error) {
      // A failure belongs to the socket that asked. Asking again on a
      // connection that has gone would open a document nobody is
      // reading, and raising on one would hand the error to whoever is
      // now joining instead.
      if (!speaksForThisJoin(stale)) return undefined;
      if (error?.restartBaseline) {
        // The base this join named is gone. Steps queued behind this fetch belong to the
        // join being replaced: abandon them so they find themselves stale, rather than
        // importing rows without their base and reporting the retry as unjoinable.
        abandonQueuedJoins();
        const sent = /** @type {{ ok?: boolean } | undefined} */ (send(openMessage()));
        if (sent?.ok) restartOpensSent += 1;
        return undefined;
      }
      throw error;
    }
    if (!speaksForThisJoin(stale)) return undefined;
    const verified = Boolean(frame.digest) && await sha256Hex(referenced) === frame.digest;
    // Hashing is a turn of its own, and a long one for a large base.
    if (!speaksForThisJoin(stale)) return undefined;
    if (!verified) {
      throw new Error(m.project_session_integrity());
    }
    return referenced;
  }
  // Records where a join step failed, then rethrows: the failure still reaches
  // the caller. Only a step that still speaks for this join records it.
  function trackStep(stale, step) {
    return async () => {
      try {
        return await step();
      } catch (error) {
        if (speaksForThisJoin(stale)) {
          joinStage = "failed";
          joinError = error?.message || String(error);
          joinErrorAt = Date.now();
        }
        throw error;
      }
    };
  }
  // How many peers an ImportStatus leaves with changes that cannot apply yet.
  function pendingPeers(status) {
    const pending = status?.pending;
    if (!pending) return 0;
    return pending instanceof Map ? pending.size : Object.keys(pending).length;
  }
  function noteImport(status) {
    importPending = Math.max(importPending, pendingPeers(status));
  }
  function sequenceJoin(step) {
    const ran = joinGate.then(step, step);
    // The gate itself must never reject, or every join step queued behind a
    // failed one would be skipped; the failure still reaches this step's own
    // caller through `ran`.
    joinGate = ran.then(() => {}, () => {});
    return ran;
  }

  /// Whether join work that captured `stale` when it was scheduled still
  /// speaks for this session and for the socket it was scheduled on.
  const speaksForThisJoin = (stale) => !left && !stale();

  // Whether the document is in this client's own storage, which is what makes
  // a reload safe while the socket is down.
  let local = !mayEdit;
  let localPending = 0;
  let localError = "";

  function copyVector(vector) {
    return vector ? VersionVector.decode(vector.encode()) : new VersionVector(undefined);
  }

  // Version vectors from the server normally compare as prefixes. The
  // element-wise maximum also handles an old join frame racing a newer
  // doc-durable frame (and the undefined comparison for concurrent vectors)
  // without ever moving the known durable coverage backwards.
  function mergeVectors(first, second) {
    if (!first) return copyVector(second);
    if (!second) return copyVector(first);
    const merged = new Map(first.toJSON());
    for (const [peer, counter] of second.toJSON()) {
      if (Number(counter) > Number(merged.get(peer) || 0)) merged.set(peer, counter);
    }
    return VersionVector.parseJSON(merged);
  }

  function rememberLocalTarget(vector = doc.oplogVersion()) {
    if (!mayEdit) return;
    saveTarget = mergeVectors(saveTarget, vector);
  }

  function captureHydratedTarget() {
    if (hydrationCaptured || !mayEdit) return;
    // This is the last point before server join frames are imported. Include
    // any local edits made while hydration was in flight without replacing an
    // already captured target from an edit made during that wait.
    rememberLocalTarget();
    hydrationCaptured = true;
  }

  function flushRemoteDuringHydration() {
    // A live update can arrive while the persistence adapter is still
    // restoring its local copy. Apply those only after the conservative local
    // target has been captured, so a peer's update cannot become this target.
    for (const update of remoteDuringHydration.splice(0)) noteImport(doc.import(decode(update)));
  }

  function coveredByDurable() {
    if (!saveTarget || saveTarget.length() === 0) return true;
    if (!durableCoverage) return false;
    const relation = durableCoverage.compare(saveTarget);
    return relation === 0 || relation === 1;
  }

  function mergeDurableCoverage(encoded) {
    if (!encoded) return;
    const next = VersionVector.decode(decode(encoded));
    durableCoverage = mergeVectors(durableCoverage, next);
  }

  // A read-only client keeps nothing: it has no local changes to lose. An
  // editor can still work when storage is unavailable, but `local` remains
  // false so its UI does not call those changes safe on this device.
  let persister = null;
  // A session that has been left has no UI to report to. The persistence
  // adapter is not cancelled with it: an outstanding write still finishes,
  // because the bytes it is putting on disk are what makes the next reload
  // safe. What stops is the delivery, not the work.
  function report() {
    if (left) return;
    const covered = coveredByDurable();
    const cache = persister?.hydrationFacts?.();
    const liveTargetDurable = Boolean(mayEdit && !standalone && durableCoverage && covered && hydrationCaptured);
    const noReplayPending = deferredReplayed !== "pending" && deferredReplayed !== "failed";
    const secondaryError = cache?.secondaryError || "";
    const unresolvedCache = Boolean(hydration === "failed" || cache?.failed || secondaryError
      || cache?.deferredPieces || !noReplayPending);
    onState?.({
      // Keep this numeric for the existing toolbar truthiness checks. It is a
      // save signal, not a count of transport batches.
      pending: standalone ? localPending : Number(mayEdit && !covered),
      local,
      localPending,
      localError,
      secondaryError,
      unresolvedCache,
      joined,
      // A zero pending count also occurs before any server confirmation.
      // Deferred or unread cache data may contain work outside the target.
      serverDurable: liveTargetDurable && (hydration === "none" || hydration === "done")
        && !unresolvedCache,
      // The room covers live work and the unread copy remains on disk for retry.
      canCloseAfterHydrationFailure: liveTargetDurable && hydration === "failed"
        && cache?.failed === true && cache.failedCopyPreserved === true
        && !cache.secondaryError && cache.deferredPieces === 0 && noReplayPending,
    });
  }
  const openMessage = () => {
    const version = doc.oplogVersion();
    openSentAt = Date.now();
    // The open is built right before it is sent: the socket is up, and what
    // follows is the server's answer, not a dropped connection.
    joinStage = "opened";
    framesSinceOpen = 0;
    importPending = 0;
    // Zero means the server is asked for everything.
    openVectorPeers = version.toJSON().size;
    return {
      type: "doc-open",
      vector: encode(version.encode()),
      protocol: "librepaper.room.v3",
      // This browser can fetch a large `doc-rows` payload by reference.
      rowsRef: true,
    };
  };
  try {
    persister = persistence?.open?.(doc, {
      hydrated() {
        local = true;
        captureHydratedTarget();
        report();
      },
      writing(count = 1) {
        localPending = Math.max(0, Number(count) || 0);
        if (localPending) localError = "";
        report();
      },
      persisted() {
        local = true;
        localPending = 0;
        localError = "";
        report();
      },
      failed(error) {
        local = false;
        localPending = 0;
        // A write failing after hydration is not a hydration failure.
        if (hydration === "pending") hydration = "failed";
        persistenceError = error?.message || String(error || m.project_session_local_persistence_failed());
        localError = persistenceError;
        report();
      },
      // §6.3: nothing is persisted per batch and there is no replay cursor,
      // so there is no coverage confirmation to record here any more.
    }) || null;
  } catch (error) {
    hydration = "failed";
    localError = error?.message || String(error || m.project_session_local_persistence_failed());
  }
  if (persister?.hydration) {
    hydration = "pending";
    Promise.resolve(persister.hydration).then(() => {
      // A failure the persistence reported first stays a failure.
      if (hydration === "pending") hydration = "done";
      hydrationMs = Date.now() - createdAt;
      if (hydration === "done" && !persister?.hydrationFacts?.().deferredPieces && doc.oplogVersion().toJSON().size > 0) {
        usable = true;
      }
      report();
    }, () => {
      hydration = "failed";
      hydrationMs = Date.now() - createdAt;
      report();
    });
  }
  // Sessions without an asynchronous persistence adapter are hydrated at
  // construction. Mark that baseline before a socket can import remote data.
  if (!persister?.hydration) captureHydratedTarget();
  if (standalone) {
    const settle = () => {
      joined = true;
      report();
    };
    // `then` runs on a later turn even for a resolved promise, so a session
    // built without an adapter is joined in its constructor instead.
    if (persister?.hydration) Promise.resolve(persister.hydration).then(settle, settle);
    else joined = true;
  }
  report();

  // `color` is the wire spelling every peer already reads. It is the person's
  // colour rather than this session's: it comes from the name, and `rename`
  // asks for it again if the name arrives after the join.
  setLocalPresence({
    name: name || "Anonymous",
    // The Loro peer id, which names this browser's caret in the store.
    peer: doc.peerIdStr,
    // Their name, or -- for somebody who has not said who they are -- their
    // tab, which is theirs alone for as long as it is open. One shared
    // "Anonymous" would paint every reader in a file the same colour.
    color: presenceColour(colourSeed(), takenColours()),
    tab: localTab,
    // The account, so other browsers can show one avatar for someone open in
    // several tabs.
    account: accountId || "",
  });

  // Anything this browser changes is sent on and held until it is
  // acknowledged; subscribeLocalUpdates only fires for local changes, so the
  // origin check is not needed. An update out of indexeddb is this
  // browser's own past work, and is sent on for the same reason a keystroke
  // is: the server may never have seen it.
  function sendUpdate(update, mine) {
    if (update.byteLength <= UPDATE_CHUNK_BYTES) {
      send({ type: "doc-update", update: encode(update), seq: mine });
      return;
    }
    const chunks = Math.ceil(update.byteLength / UPDATE_CHUNK_BYTES);
    send({ type: "doc-update-start", seq: mine, size: update.byteLength, chunks });
    for (let index = 0; index < chunks; index++) {
      const from = index * UPDATE_CHUNK_BYTES;
      send({
        type: "doc-update-chunk",
        seq: mine,
        index,
        update: encode(update.subarray(from, Math.min(update.byteLength, from + UPDATE_CHUNK_BYTES))),
      });
    }
    send({ type: "doc-update-end", seq: mine });
  }

  if (mayEdit && !standalone) {
    doc.subscribeLocalUpdates((update) => {
      const mine = ++seq;
      unacknowledged.add(mine);
      // Capture the full vector, including dependencies visible at this edit.
      // Later remote imports do not call this subscription and therefore do
      // not move the save target.
      rememberLocalTarget();
      report();
      sendUpdate(update, mine);
    });
  }

  /// The colours the other people in this file are already drawn in.
  function takenColours() {
    const taken = [];
    for (const [key, state] of Object.entries(store.getAllStates())) {
      if (!isPresence(key) || key === localKey || !state?.color) continue;
      taken.push(state.color);
    }
    return taken;
  }

  /// Two people can still choose the same colour: they choose when they join,
  /// and neither can see somebody who has not arrived yet. So the choice is
  /// made again whenever presence arrives, and the one whose key sorts higher
  /// gives way. Both sides run the same comparison, so exactly one of them
  /// moves and it moves once -- the other stays where everybody already sees
  /// it, and somebody who was alone in the file keeps the colour they had.
  function settleColour() {
    const mine = store.get(localKey) || lastPresence;
    if (!mine?.color) return;
    const taken = [];
    let giveWay = false;
    for (const [key, state] of Object.entries(store.getAllStates())) {
      if (!isPresence(key) || key === localKey || !state?.color) continue;
      taken.push(state.color);
      if (state.color === mine.color && key < localKey) giveWay = true;
    }
    if (!giveWay) return;
    const next = presenceColour(colourSeed(), taken);
    if (next && next !== mine.color) setLocalPresence({ ...mine, color: next });
  }

  function clearPresenceTimer() {
    if (presenceTimer !== null) clearTimer(presenceTimer);
    presenceTimer = null;
  }

  function startHeartbeat() {
    if (heartbeatTimer !== null) return;
    heartbeatTimer = setRepeat(() => {
      if (left || !joined || !lastPresence) return;
      // The local subscription sends this through the usual throttle.
      setLocalPresence({ ...lastPresence });
    }, PRESENCE_HEARTBEAT_MS);
  }

  function stopHeartbeat() {
    if (heartbeatTimer !== null) clearRepeat(heartbeatTimer);
    heartbeatTimer = null;
  }

  function sendPresence(bytes) {
    if (!bytes.byteLength || left) return;
    send({ type: "doc-presence", update: encode(bytes) });
    announced = true;
  }

  function flushPresence() {
    presenceTimer = null;
    if (!pendingPresence.size || left) return;
    const keys = [...pendingPresence];
    pendingPresence.clear();
    // EphemeralStore encodings are complete messages, not byte streams that
    // may be concatenated. Send one latest message per changed key.
    for (const key of keys) {
      const keyBytes = store.encode(key);
      if (keyBytes) sendPresence(keyBytes);
    }
  }

  if (mayEdit) {
    store.subscribe((event) => {
      // Presence changes from peers (and expiry of stale peers) are for local
      // rendering only. Relaying them would create a broadcast echo loop.
      // People, not keys: a caret and a file are keys of their own, and
      // counting those said four people were here when two were.
      onPeers?.(Object.keys(store.getAllStates()).filter(isPresence).length);
      // The server relays presence without keeping it, so somebody who has
      // just arrived has heard from nobody already here. Each person already
      // here answers the first record from a key they have not seen. Only
      // `added` keys trigger this, never `updated`, so two people already
      // known to each other do not answer each other forever.
      if (
        !left && joined && event.by === "import"
        && event.added.some((key) => isPresence(key) && key !== localKey)
      ) {
        if (lastPresence && !store.get(localKey)) setLocalPresence({ ...lastPresence });
        const bytes = store.encode(localKey);
        if (bytes && bytes.byteLength) sendPresence(bytes);
      }
      if (left || event.by !== "local") return;

      const changed = event.added.concat(event.updated, event.removed);
      for (const key of changed) pendingPresence.add(key);

      // A departure must reach peers before a coalescing delay can hide it.
      if (event.removed.length) {
        clearPresenceTimer();
        flushPresence();
        return;
      }

      // Keep local changes made while disconnected for the next join, where the
      // current state is announced once the socket is usable.
      if (!joined || presenceTimer !== null) return;
      presenceTimer = setTimer(flushPresence, AWARENESS_THROTTLE_MS);
    });
  }

  function announcePresence() {
    if (!mayEdit || left) return;
    clearPresenceTimer();
    flushPresence();
    if (store.get(localKey) && !announced) {
      const bytes = store.encode(localKey) || new Uint8Array();
      sendPresence(bytes);
    }
  }

  /// Everything this browser has beyond `vector`, as one update. Sending it
  /// after a join (§6.2 step 6) is how the changes made while the socket was
  /// down reach the server: applying it is idempotent, so it costs nothing
  /// when there were none. The same export is what a `doc-gap` reply asks
  /// for (§5 step 4): the server refused a batch it could not place and
  /// dropped it rather than queueing it, so this is what makes that work
  /// reach the log.
  function catchUp(vector) {
    // What arrives on the wire is bytes, and what `from` wants is a version
    // vector, so it has to be decoded first. Handing `from` the bytes is not
    // an error, it just reads as an empty vector and resends the whole
    // history, which is correct but is the thing this decode exists to
    // avoid.
    //
    // Absent or empty bytes ARE the empty vector, and mean "send
    // everything": the server reads them the same way
    // (`sequencer::decode_vector`), and the two sides have to agree or a
    // document nobody has typed into yet cannot be joined at all.
    const from = vector ? VersionVector.decode(decode(vector)) : new VersionVector(undefined);
    const whole = doc.export({ mode: "update", from });
    const mine = ++seq;
    // Replace transmission bookkeeping with this export. The save target
    // survives independently, including work the head already covers.
    unacknowledged.clear();
    unacknowledged.add(mine);
    report();
    sendUpdate(whole, mine);
  }

  function clearPressureTimer() {
    if (pressureTimer !== null) clearTimer(pressureTimer);
    pressureTimer = null;
  }

  /// The server took something from this browser, so whatever was refusing it
  /// is refusing it less. The wait for the next refusal starts from the
  /// bottom again rather than from wherever the last outage pushed it.
  ///
  /// It deliberately does NOT cancel an armed retry, which is what it did
  /// first and what made the whole mechanism useless: `doc-ack` names batches
  /// the server took, and a flush of somebody else's work -- or of this
  /// browser's own earlier work -- acknowledges this peer while the refused
  /// edit is still refused. Cancelling on that left the one edit that needed
  /// resending as the one edit nothing would resend. An acknowledgement
  /// cannot say whether it covers the refused work; the retry itself can,
  /// because a re-export from the server's head is empty when there is
  /// nothing left to send and costs a frame the server answers without
  /// writing a row.
  function pressureEased() {
    pressureDelay = 0;
  }

  /// The server refused an update for want of room to hold it.
  ///
  /// Nothing is lost: the edit is in this browser's CRDT and, if storage is
  /// available, on this browser's disk. What is missing is anything that
  /// would send it again. The socket stays up, so there is no reconnect to
  /// carry it; the server's head did not move, so there is no `doc-gap` to
  /// ask for it; and `subscribeLocalUpdates` fires on edits, not on refusals,
  /// so it takes another keystroke -- which an editor who has stopped typing
  /// will not make.
  ///
  /// So this is what resends it, on a timer, from the head the refusal named.
  /// That export is the same one `catchUp` makes for a join or a gap, and it
  /// uses the latest durable coverage too: the refusal's head can become
  /// stale while a gap recovery or another connection saves this work.
  function retryAfterPressure(vector) {
    if (left || !mayEdit) return;
    pressureVector = vector ?? pressureVector;
    // One outstanding retry. A refusal arriving while a retry is already
    // armed lengthens nothing and schedules nothing: it is answered by the
    // attempt that is already coming.
    if (pressureTimer !== null) return;
    pressureDelay = pressureDelay
      ? Math.min(pressureDelay * 2, PRESSURE_RETRY_MAX_MS)
      : PRESSURE_RETRY_MS;
    pressureTimer = setTimer(() => {
      pressureTimer = null;
      // A socket that dropped meanwhile has its own catch-up on rejoin, and
      // sending into it would go nowhere.
      if (left || !joined) return;
      if (coveredByDurable()) return;
      const refusedHead = pressureVector ? VersionVector.decode(decode(pressureVector)) : new VersionVector(undefined);
      catchUp(encode(mergeVectors(refusedHead, durableCoverage).encode()));
    }, pressureDelay);
  }

  /// A join that ended short with no frame left to complete it. Nothing else
  /// retries, so the editor would hang with the socket open. If this browser
  /// has applied nothing, its offline copy is the poisoned thing and is
  /// discarded so a fresh start can succeed. A fully covered cache can instead
  /// retry with the server base loaded first while keeping its local copy. Reported at most once per session.
  let unjoinableReported = false;
  function reportUnjoinable() {
    if (unjoinableReported) return;
    unjoinableReported = true;
    // The live graph excludes deferred edits and any copy hydration could not inspect.
    const facts = persister?.hydrationFacts?.();
    const version = doc.oplogVersion();
    const hasState = version.toJSON().size > 0;
    const empty = !hasState
      && hydration !== "failed" && !facts?.failed && !facts?.secondaryError && !facts?.deferredPieces;
    const coverage = durableCoverage?.compare(version);
    const serverFirst = hasState && hydration === "done" && hydrationCaptured && facts?.found === true
      && local && localPending === 0 && !localError
      && !facts.failed && !facts.secondaryError && facts.deferredPieces === 0 && !facts.pendingPeers
      && deferredReplayed !== "pending" && deferredReplayed !== "failed"
      && (coverage === 0 || coverage === 1) && coveredByDurable();
    void (async () => {
      if (empty) {
        try {
          await persister?.discard?.();
        } catch {
          // The callback still runs: a reload is the next attempt either way.
        }
      }
      if (left) return;
      onUnjoinable(serverFirst ? { empty, serverFirst: true } : { empty });
    })();
  }

  /// What both `doc-state` and `doc-rows` do after applying their import
  /// (§6.2 step 6): finish the join only when the local graph covers the
  /// advertised server head, then announce and catch up any local work.
  function finishJoin(vector, durableVector, terminal = false) {
    // `vector` is the head used for catch-up. Durable coverage is a separate
    // signal and may arrive out of order with this join's asynchronous work.
    mergeDurableCoverage(durableVector);
    const advertised = vector ? VersionVector.decode(decode(vector)) : new VersionVector(undefined);
    const coverage = doc.oplogVersion().compare(advertised);
    // A base-only `doc-state` can advertise the complete joined vector even
    // though the `doc-rows` frame carrying operations after that base has not
    // arrived yet. Stay unjoined until the local graph covers that advertised
    // head; rows calls finishJoin again once those operations are imported.
    if (coverage !== 0 && coverage !== 1) {
      // Which peers the advertised head is ahead of, for the diagnostics.
      const localVersion = doc.oplogVersion().toJSON();
      let behind = 0;
      for (const [peer, counter] of advertised.toJSON()) {
        if (Number(counter) > Number(localVersion.get(peer) || 0)) behind += 1;
      }
      joinStage = "short";
      shortCompare = String(coverage);
      shortMissingPeers = behind;
      report();
      // Only a short that no further frame can complete is reported. A
      // `start` with a base or reference is followed by `doc-rows`, so its
      // short is not terminal and waits for those rows.
      if (terminal) reportUnjoinable();
      return false;
    }
    // A copy that could not load on its own may apply now that the server's base is here.
    const scopes = persister?.deferredScopes?.() || [];
    if (scopes.length) deferredReplayed = "applied";
    for (const { pieces, applied } of scopes) {
      try {
        // Pending bytes in one scope must stay out of the probe for the next.
        const status = doc.fork().importBatch(pieces);
        if (status?.pending?.size) {
          if (deferredReplayed !== "failed") deferredReplayed = "pending";
          continue;
        }
        noteImport(doc.importBatch(pieces));
        rememberLocalTarget();
        applied();
      } catch {
        deferredReplayed = "failed";
      }
    }
    pendingAfterJoin = importPending;
    joinStage = "joined";
    shortCompare = null;
    shortMissingPeers = null;
    joined = true;
    usable = true;
    if (mayEdit && !standalone) startHeartbeat();
    announcePresence();
    if (mayEdit) catchUp(vector);
    else report();
    return true;
  }

  function assertCanAddText() {
    if (!mayEdit) throw new Error(m.common_project_read_only());
    if (suggestOnly) throw new Error(m.common_project_suggest_only());
  }

  return {
    doc,
    files,
    paths,
    meta,
    ephemeral: store,
    /// The comment anchors of the document, and the memory of what the session
    /// deleted whole. Editors record their edits through both.
    anchors,
    anchorMemory,
    reviewEdits: createReviewEdits(doc, anchors, anchorMemory),

    /// This browser's own presence: the name on its caret and the colour it
    /// is drawn in. The store is shared, so a caller cannot reach for a
    /// well-known key -- every person in the file has one of their own.
    localPresence() {
      return store.get(localKey) || null;
    },
    get joined() {
      return joined;
    },
    get usable() {
      return usable;
    },

    /// When the server last acknowledged this browser's work, in epoch
    /// milliseconds, or null when it never has; and how much is still waiting.
    lastAcknowledgedAt() {
      return lastAckAt;
    },

    /// Where the last join got to, for the diagnostics report. Facts only, no document text.
    joinTrace() {
      const now = Date.now();
      // Facts only. The adapter's hydration facts are absent for sessions without one.
      const facts = persister?.hydrationFacts?.() || {};
      return {
        joinStage, joinError,
        joinErrorAgoMs: joinErrorAt === null ? null : now - joinErrorAt,
        openSentAgoMs: openSentAt === null ? null : now - openSentAt,
        openVectorPeers,
        stateFrames, rowsFrames, framesSinceOpen,
        restartOpensSent,
        lastStateShape, lastStateUpdates,
        lastRowsShape, lastRowsUpdates,
        lastFrameAgoMs: lastFrameAt === null ? null : now - lastFrameAt,
        hydration, hydrationMs,
        hydrationCaptured,
        remoteQueued: remoteDuringHydration.length,
        importPending, pendingAfterJoin, deferredReplayed,
        local, localError, persistenceError,
        shallow: doc.isShallow(),
        localVectorPeers: doc.oplogVersion().toJSON().size,
        sessionAgeMs: now - createdAt,
        storedFound: facts.found ?? null,
        storedSecondaryError: facts.secondaryError ?? null,
        storedSnapshotBytes: facts.snapshotBytes ?? null,
        storedRows: facts.rows ?? null,
        storedPendingPeers: facts.pendingPeers ?? null,
        storedDiscarded: facts.discarded ?? null,
        shortCompare, shortMissingPeers,
      };
    },
    unacknowledgedCount() {
      return unacknowledged.size;
    },

    /** @param {ProjectRules} rules */
    setRules(rules) {
      projectionRules = rules || {};
      pathCache = null;
      treeCache = null;
      bodyCache.clear();
    },

    /* --------------------------------------------------------- the directory */

    // Empty directories are metadata, never fake source files. Using one key
    // per path lets unrelated folder creations merge, and the existing server
    // metadata byte ceiling accounts for the names. Older clients ignore them.
    folders() {
      return [...meta.keys()].filter((key) => key.startsWith("folder:")).map((key) => key.slice(7));
    },

    addFolder(path, rules) {
      if (!mayEdit) throw new Error(m.common_project_read_only());
      if (suggestOnly) throw new Error(m.common_project_suggest_only());
      path = checkPlacement(rules, { kind: "folder", path }, this.list(), this.folders());
      meta.set(`folder:${path}`, true);
      doc.commit({ origin: DIRECTORY_ORIGIN });
      return path;
    },

    relocate(entries, destination, rules, rename = false) {
      if (!mayEdit) throw new Error(m.common_project_read_only());
      if (suggestOnly) throw new Error(m.common_project_suggest_only());
      const plan = relocation(this.list(), this.folders(), entries, destination, rules, rename);
      // Remove asset keys first, so a batch move never overwrites a source.
      for (const file of plan.files) if (file.kind === "asset") assets.delete(file.id);
      for (const file of plan.files) {
        if (file.kind === "asset") assets.set(file.path, file.sha);
        else paths.set(file.id, file.path);
      }
      for (const path of plan.oldFolders) meta.delete(`folder:${path}`);
      for (const path of [...plan.folders, ...plan.parents]) meta.set(`folder:${path}`, true);
      doc.commit({ origin: DIRECTORY_ORIGIN });
      return plan;
    },

    /** @param {ProjectEntry[]} entries */
    removeEntries(entries) {
      if (!mayEdit) throw new Error(m.common_project_read_only());
      if (suggestOnly) throw new Error(m.common_project_suggest_only());
      const roots = topEntries(entries);
      const current = this.list();
      const folders = folderPaths(current, this.folders());
      for (const entry of roots) {
        const exists = entry.kind === "folder" ? folders.includes(entry.path) : current.some((file) => file.id === entry.id && file.kind === entry.kind && file.path === entry.path);
        if (!exists) throw new Error(m.common_item_changed({ path: entry.path }));
      }
      const selected = (path) => roots.some((entry) => path === entry.path || (entry.kind === "folder" && inside(path, entry.path)));
      const removed = current.filter((file) => selected(file.path));
      for (const file of removed) {
        if (file.kind === "asset") assets.delete(file.id);
        else { files.delete(file.id); paths.delete(file.id); }
      }
      for (const path of this.folders()) if (selected(path)) meta.delete(`folder:${path}`);
      for (const entry of roots) {
        const parent = parentPath(entry.path);
        if (parent) meta.set(`folder:${parent}`, true);
      }
      doc.commit({ origin: DIRECTORY_ORIGIN });
    },

    /** @param {ProjectFile} entry @param {string} path @param {ProjectRules} rules */
    duplicateEntry(entry, path, rules) {
      if (!mayEdit) throw new Error(m.common_project_read_only());
      if (suggestOnly) throw new Error(m.common_project_suggest_only());
      const file = this.list().find((file) => file.kind === entry.kind && file.id === entry.id && file.path === entry.path);
      if (!file) throw new Error(m.project_session_file_changed());
      path = checkPlacement(rules, { ...file, path }, this.list(), this.folders());
      if (file.kind === "text") return this.addText(path, this.textOf(file.id).toString());
      assets.set(path, file.sha);
      doc.commit({ origin: DIRECTORY_ORIGIN });
      return path;
    },

    /// Every file in the document: its id and its path, sorted by path.
    /** @returns {ProjectFile[]} */
    list() {
      return [...projectedPaths().byPath.entries()].map(([path, file]) => ({
        id: file.source,
        path,
        ...(file.kind === "asset" ? { sha: file.digest } : {}),
        kind: file.kind,
      })).sort((a, b) => a.path.localeCompare(b.path));
    },

    /// The whole directory as a renderer takes it. Assets are the digests
    /// only: their bytes are not in the shared document, and whoever renders
    /// fetches them.
    /** @returns {ProjectTree} */
    tree() {
      const version = doc.oplogVersion();
      // Uncommitted operations are in the text but not yet in the version, so
      // a cached build could be stale until the commit: build afresh then.
      const pending = doc.getPendingTxnLength() > 0;
      if (pending || !treeCache || treeCache.rules !== projectionRules || treeCache.version.compare(version) !== 0) {
        const build = () => {
          const projection = projectDirectory(doc, projectionRules, { bodyCache: pending ? undefined : bodyCache });
          const texts = Object.create(null);
          const entries = Object.create(null);
          const digests = Object.create(null);
          for (const [path, file] of projection.files) {
            if (file.kind === "text") {
              texts[path] = projection.texts.get(path);
              entries[path] = { kind: "text", id: file.id };
            } else {
              digests[path] = file.digest;
              entries[path] = { kind: "asset", sha: file.digest };
            }
          }
          return { texts, digests, files: entries, retained: projection.retained };
        };
        treeCache = { version, rules: projectionRules, tree: build() };
      }
      // Callers get their own top-level maps, so none can change the cache.
      const { texts, digests, files, retained } = treeCache.tree;
      return {
        retained: { ...retained },
        texts: Object.assign(Object.create(null), texts),
        digests: Object.assign(Object.create(null), digests),
        files: Object.assign(Object.create(null), files),
      };
    },

    /// The text at a path, for the caller that has a path and not an id --
    /// which is what a diagnostic carries.
    /** @param {string} path */
    idOf(path) {
      return path ? projectedPaths().byPath.get(path)?.id || "" : "";
    },

    /** The validated path of a text file, including any collision suffix.
     * @param {string} id
     */
    pathOf(id) {
      return id ? projectedPaths().byId.get(id) ?? "" : "";
    },

    /** @param {string} id */
    textOf(id) {
      const text = files.get(id);
      return text instanceof LoroText ? text : null;
    },

    assertCanAddText,

    /// Makes a file. One transaction, so no peer ever sees a text without the
    /// name it is known by. The body is stored with LF line endings, see
    /// lib/line-endings.js.
    /** @param {string} path @param {string} [body] */
    addText(path, body = "") {
      assertCanAddText();
      body = toLf(body);
      const id = mintId();
      const text = new LoroText();
      if (body) {
        text.insert(0, body);
      }
      files.setContainer(id, text);
      paths.set(id, path);
      doc.commit({ origin: DIRECTORY_ORIGIN });
      return id;
    },

    /// Renames a file, which moves a string and leaves the words where they
    /// are. This is why the texts are keyed by an id: somebody typing into
    /// this file at this moment keeps what they typed.
    /** @param {string} id @param {string} path @param {"text" | "asset"} [kind] */
    renameFile(id, path, kind) {
      if (!mayEdit) throw new Error(m.common_project_read_only());
      if (suggestOnly) throw new Error(m.common_project_suggest_only());
      const asset = assets.get(id);
      if (kind === "asset" || (kind === undefined && asset !== undefined)) {
        if (asset === undefined) return;
        assets.delete(id);
        assets.set(path, asset);
        doc.commit({ origin: DIRECTORY_ORIGIN });
        return;
      }
      const currentPath = paths.get(id);
      if ((kind === "text" || (kind === undefined && currentPath !== undefined))
          && currentPath !== undefined && files.get(id) instanceof LoroText) {
        paths.set(id, path);
        doc.commit({ origin: DIRECTORY_ORIGIN });
      }
    },

    /// Removes a file, its name with it. Empty projects are valid.
    /** @param {string} id */
    removeFile(id) {
      if (!mayEdit) throw new Error(m.common_project_read_only());
      if (suggestOnly) throw new Error(m.common_project_suggest_only());
      files.delete(id);
      paths.delete(id);
      doc.commit({ origin: DIRECTORY_ORIGIN });
    },

    /** @param {string} path */
    removeAsset(path) {
      if (suggestOnly) throw new Error(m.common_project_suggest_only());
      assets.delete(path);
      doc.commit({ origin: DIRECTORY_ORIGIN });
    },

    /** @param {string} path @param {string} sha */
    putAsset(path, sha) {
      if (suggestOnly) throw new Error(m.common_project_suggest_only());
      assets.set(path, sha);
      doc.commit({ origin: DIRECTORY_ORIGIN });
    },

    /// Called whenever the directory changes -- a file added, renamed,
    /// or removed -- so the list can be redrawn.
    /**
     * The watcher also gets the batch's origin as its second argument: "local"
     * for this browser's own edits, "import" for a collaborator's, "checkout"
     * for a checkout of an earlier version. A caller can tell a remote edit
     * from its own.
     * @param {(events: ProjectEvent[], by: string) => void} watcher
     */
    onFiles(watcher) {
      // The watcher hears once per batch, not once per event. A rename moves a
      // path and a delete clears a digest in the same commit, and a file list
      // that redrew itself for each of those separately would show a state that
      // never existed.
      //
      // An event carries its absolute path from the root, so the first segment
      // says which of the four maps it happened under. Matching on that rather
      // than on the maps' own container ids is what makes this reach INSIDE a
      // file: typing into an included text is an event on that text, whose
      // path begins at `files`, and a reader that watched only the maps would
      // never repaint for it.
      const roots = new Set(["files", "paths", "assets", "meta"]);
      const unsub = doc.subscribe((eventBatch) => {
        const relevantEvents = eventBatch.events.filter(
          (event) => (typeof event.path?.[0] === "string" && roots.has(event.path[0])) || directory.has(event.target),
        );
        if (relevantEvents.length > 0) {
          watcher(relevantEvents, eventBatch.by);
        }
      });
      return unsub;
    },

    /// Whether a batch from `onFiles` moved the directory -- a file added,
    /// renamed, moved, a folder made, a figure stored -- rather than only the
    /// words inside a file, which arrive on the same subscription because a
    /// file's text is a container under `files`. Asked here rather than worked
    /// out by the caller: which containers are the directory is this module's
    /// to know, and a caller that guessed at one of them -- the reader watched
    /// `files` alone -- silently stopped redrawing for every rename and move,
    /// which are changes to `paths`.
    /** @param {ProjectEvent[]} events */
    directoryChanged,

    /// Says which file this browser's caret is in, so the file list can show
    /// who is where. The caret's own position is published by editor binding
    /// against the text it was made in, so it already paints in the right
    /// file; this is for the list.
    /** @param {string} id */
    inFile(id) {
      const user = store.get(localKey) || lastPresence || {};
      setLocalPresence({ ...user, file: id });
    },

    /// Who is in which file: an id to the initials of the people in it.
    whereEveryoneIs() {
      const by = new Map();
      const states = store.getAllStates();
      for (const [key, state] of Object.entries(states)) {
        // Everybody but this browser, and only those who have said which file
        // they are in.
        if (!isPresence(key) || key === localKey) continue;
        if (state?.file) {
          const name = state?.name || "?";
          const initials = name
            .split(/\s+/)
            .filter(Boolean)
            .slice(0, 2)
            .map((word) => word[0].toUpperCase())
            .join("");
          by.set(state.file, [...(by.get(state.file) || []), initials]);
        }
      }
      return by;
    },

    participants() {
      const states = store.getAllStates();
      // One entry per person: a signed-in account open in several tabs or
      // devices is listed once, and this browser's own other tabs are left out.
      const byGroup = new Map();
      for (const [key, state] of Object.entries(states)) {
        if (!isPresence(key) || key === localKey) continue;
        if (state?.account && state.account === person.accountId) continue;
        const group = state?.account ? `account:${state.account}` : (state?.tab || key);
        const entry = {
          key: group,
          name: state?.name || "Anonymous",
          // The colour they are drawing their own caret in, so the badge in
          // the presence strip and the caret in the text are the same person
          // in the same colour.
          colour: state?.color || "",
          // The file they said they are in, and their peer id for `caretOf`.
          file: state?.file || "",
          peer: state?.peer || "",
        };
        const seen = byGroup.get(group);
        // Keep the tab that has a file, so jump-to-cursor has somewhere to go.
        if (!seen || (!seen.file && entry.file)) byGroup.set(group, entry);
      }
      return [...byGroup.values()];
    },

    /// Where another person's caret is: the file it is in, and the UTF-16
    /// offsets of its anchor and head there. The caret is published as Loro
    /// cursors, which name the text they sit in, so the file is found from the
    /// cursor and not from the presence record. Null when they have no caret,
    /// or it points at a file that is gone. Reads only; nothing here moves a
    /// caret or a selection.
    /** @param {string} peer */
    caretOf(peer) {
      const published = peer ? store.get(`${peer}${CARET_SUFFIX}`) : null;
      if (!published?.anchor) return null;
      try {
        const anchor = Cursor.decode(published.anchor);
        const container = anchor.containerId();
        let file = "";
        for (const id of files.keys()) {
          if (/** @type {any} */ (files.get(id))?.id === container) { file = String(id); break; }
        }
        const text = file ? files.get(file) : null;
        if (!(text instanceof LoroText)) return null;
        // getCursorPos already answers in UTF-16 code units, the offsets the
        // editor uses, so no conversion is needed (a convertPos here would be
        // wrong after any astral character such as an emoji).
        const offsetOf = (cursor) => doc.getCursorPos(cursor)?.offset ?? null;
        const from = offsetOf(anchor);
        if (from == null) return null;
        const head = published.head ? offsetOf(Cursor.decode(published.head)) : from;
        return { file, anchor: from, head: head ?? from };
      } catch {
        return null;
      }
    },

    /// What to send to join, or to rejoin: what this browser already has, so
    /// the server answers with the rest and nothing more.
    open() {
      // A version vector is an object, not bytes. It has to be encoded before
      // it can be base64'd for the wire -- spreading it straight into the
      // encoder threw "not iterable", which is what made opening a document
      // fail before it had sent anything.
      return openMessage();
    },

    /// The server's answer to `doc-open`: either everything (§6.2 step 3),
    /// or the base -- inline or by reference -- for a join `doc-rows` (below)
    /// will finish (§6.2 steps 4-5). Sequenced through `joinGate` so a
    /// `doc-rows` frame that lands mid-fetch waits for this to finish
    /// importing before it touches `doc` itself.
    start(state) {
      stateFrames += 1;
      framesSinceOpen += 1;
      lastStateShape = state?.ref ? "ref" : state?.base ? "base" : "inline";
      lastStateUpdates = state?.updates?.length || 0;
      lastFrameAt = Date.now();
      // A reconnect starts a new source hydration window. Publish that
      // synchronously so the Reader sees the room as not yet joined.
      joined = false;
      report();
      const stale = connection.mark();
      return sequenceJoin(trackStep(stale, async () => {
        // The frame may have waited behind another join step long enough for
        // its own socket to go.
        if (!speaksForThisJoin(stale)) return;
        joinStage = "hydrating";
        // Disk recovery must win the race with the room handshake. Otherwise a
        // delayed import lands after catch-up and is never offered to the
        // server (hydration is intentionally not a local Loro update).
        await persister?.hydration;
        if (left) return;
        // The local baseline is this browser's, not the socket's. Capture it
        // even when the connection that prompted the join has since dropped,
        // or an offline edit made during hydration would stop counting as
        // work waiting for durable coverage.
        captureHydratedTarget();
        if (!speaksForThisJoin(stale)) return;
        if (state.protocol !== "librepaper.room.v3") {
          throw new Error(m.project_session_newer_version());
        }
        if (state.ref) {
          // Same origin, immutable, digest-bound, and short-lived. Whatever arrives during the
          // fetch is caught up by the state sent below, which is why the fetch
          // does not have to be atomic with anything.
          //
          // It carries what every other call to the API carries. The opaque
          // reference identifies bytes but does not authorize whoever holds
          // it, so the route asks again -- and asking means the
          // same-origin marker rule A turns on, and the link key a reader
          // arrived with. Without them a document too large to send inline was
          // refused, which is what the notebook examples were doing.
          joinStage = "fetching";
          const referenced = await fetchVerified(state, stale);
          if (!referenced) {
            if (speaksForThisJoin(stale)) joinStage = "abandoned";
            return;
          }
          joinStage = "importing";
          noteImport(doc.import(referenced));
        } else if (state.base) {
          joinStage = "importing";
          noteImport(doc.import(decode(state.base)));
        }
        // Two Loro updates concatenated are not one Loro update, so each row
        // is imported as its own entry in the batch rather than joined first.
        if (state.updates?.length) {
          joinStage = "importing";
          noteImport(doc.importBatch(state.updates.map(decode)));
        }
        flushRemoteDuringHydration();
        // A base or reference means `doc-rows` follows, so only a state with
        // neither can be terminally short.
        finishJoin(state.vector, state.durableVector, !state.base && !state.ref);
      }));
    },

    /// Rows the join's `doc-open` vector did not cover, sent after (or
    /// instead of, when the base alone was enough) `doc-state` (§6.2 steps
    /// 4-5). Importing is the same batch operation as above; catching up is
    /// the same operation as `start`, hence `finishJoin`. `doc-rows` can also
    /// arrive as the WHOLE join reply (step 4), so this awaits hydration
    /// itself rather than assuming `start` already did -- and `sequenceJoin`
    /// still lines it up behind a `start` that is mid-fetch for a referenced
    /// base, so the rows this frame carries are never caught up ahead of the
    /// base they build on.
    rows(frame) {
      rowsFrames += 1;
      framesSinceOpen += 1;
      lastRowsShape = frame?.ref ? "ref" : "inline";
      lastRowsUpdates = frame?.updates?.length || 0;
      lastFrameAt = Date.now();
      joined = false;
      report();
      const stale = connection.mark();
      return sequenceJoin(trackStep(stale, async () => {
        if (!speaksForThisJoin(stale)) return;
        joinStage = "hydrating";
        await persister?.hydration;
        if (left) return;
        captureHydratedTarget();
        if (!speaksForThisJoin(stale)) return;
        if (frame.protocol !== "librepaper.room.v3") {
          throw new Error(m.project_session_newer_version());
        }
        if (frame.ref) {
          // Same fetch, authority and checks as a referenced base, and in
          // the same order: it is sequenced behind that base's import.
          joinStage = "fetching";
          const referenced = await fetchVerified(frame, stale);
          if (!referenced) {
            if (speaksForThisJoin(stale)) joinStage = "abandoned";
            return;
          }
          const batches = unpackRows(referenced);
          if (batches.length) {
            joinStage = "importing";
            noteImport(doc.importBatch(batches));
          }
        } else if (frame.updates?.length) {
          joinStage = "importing";
          noteImport(doc.importBatch(frame.updates.map(decode)));
        }
        flushRemoteDuringHydration();
        // `doc-rows` is the last frame of every join that reaches it.
        finishJoin(frame.vector, frame.durableVector, true);
      }));
    },

    /// The server refused a batch because its start vector was not covered
    /// (§5 step 4): the batch was dropped, not queued, so this export from
    /// the vector the server actually holds is what makes that work reach
    /// the log. A reader never sends updates, so a `doc-gap` naming one
    /// should not reach it, but nothing here assumes that holds.
    gap(vector) {
      if (left || !mayEdit) return;
      // The server placed this batch's position, so whatever back pressure
      // was outstanding is not what is being answered here.
      pressureEased();
      catchUp(vector);
    },

    /// The server refused an update it could not find room to hold, and
    /// asked to be tried again later (`Ingested::Retryable` with
    /// `pressure`). `vector` is the server's head, which does not cover the
    /// refused work -- that is what makes re-exporting from it the right
    /// resend. See `retryAfterPressure`.
    ///
    /// Save status is untouched on purpose: `pending` is computed from
    /// durable coverage, and a refused edit is by definition not covered, so
    /// it goes on reading as unsaved until a row actually carries it.
    pressure(vector) {
      retryAfterPressure(vector);
    },

    apply(update) {
      if (left) return;
      if (!hydrationCaptured) {
        remoteDuringHydration.push(update);
        return;
      }
      doc.import(decode(update));
    },

    applyPresence(update) {
      if (left) return;
      store.apply(decode(update));
      // Somebody new may have arrived wearing this browser's colour.
      settleColour();
    },

    /// Retires transport bookkeeping through this client sequence number.
    /// This does not change save pending: durability is reported separately
    /// by `doc-durable`.
    acknowledge(upTo) {
      if (left) return;
      // An acknowledgement resets backoff, but cannot cancel a resend of
      // other work that this acknowledgement does not cover.
      pressureEased();
      for (const mine of unacknowledged) {
        if (mine <= upTo) {
          unacknowledged.delete(mine);
          lastAckAt = Date.now();
        }
      }
      report();
    },

    /// The server's durable log coverage. This is intentionally separate from
    /// `acknowledge`: an empty catch-up can be acknowledged while earlier work
    /// is still buffered in the server.
    durable(vector) {
      if (left || !vector) return;
      mergeDurableCoverage(vector);
      lastAckAt = Date.now();
      if (coveredByDurable()) {
        clearPressureTimer();
        pressureVector = null;
        pressureEased();
      }
      report();
    },

    /// The socket dropped. Nothing is thrown away: the next join exports the
    /// CRDT state beyond the server's vector and sends it again.
    disconnected() {
      joined = false;
      joinStage = "disconnected";
      announced = false;
      stopHeartbeat();
      // Whatever the old socket's join was still waiting on -- hydration, a
      // referenced base, its digest -- is no longer anybody's answer. The next
      // join starts from an empty gate and catches up on its own.
      abandonQueuedJoins();
      // Keep a pending local state for the next join, but do not leave a
      // timer running while the socket is unavailable. The refused work is
      // not abandoned by this: the next join's catch-up exports everything
      // the server's vector does not cover, which includes it.
      clearPresenceTimer();
      clearPressureTimer();
      report();
    },

    /// Says who this is, for the label on their caret, and -- when they are
    /// signed in -- which account they are, which is what the colour follows.
    /** @param {string} who @param {string} [account] */
    rename(who, account = "") {
      const user = store.get(localKey) || lastPresence || {};
      person = { name: who || "", accountId: account || "" };
      // The colour follows the person: a reader who signs in part way through
      // stops being their tab's colour and becomes their own, which is the
      // one everybody else already knows them by.
      setLocalPresence({ ...user, name: who, account: account || "", color: presenceColour(colourSeed(), takenColours()) });
      settleColour();
    },

    /// Resolves after the persistence adapter has committed the latest local
    /// state. A client without durable storage resolves immediately.
    persist() {
      return persister?.flush?.() || Promise.resolve();
    },

    leave() {
      stopHeartbeat();
      unsubscribeDirectory();
      pathCache = null;
      bodyCache.clear();
      clearPresenceTimer();
      clearPressureTimer();
      pendingPresence.clear();
      // The presence store expires peers on its own interval, which would
      // otherwise outlive the session.
      store.destroy();
      left = true;
      // `left` alone would be enough for the checks, but the gate has to be
      // released too: a caller that leaves one session and opens another on
      // the same transport should not find the new one queued behind a fetch
      // the old one abandoned.
      abandonQueuedJoins();
      detachAnchors();
      persister?.close?.();
    },
  };
}
