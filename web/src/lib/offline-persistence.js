import { LoroDoc, VersionVector } from "loro-crdt";
import { m } from "./paraglide/messages.js";
import { projectIdentityKey } from "./project-identity.js";
import { openOfflineDatabase, requestResult, STATES, transactionDone, UPDATES } from "./offline-projects.js";

// Every stored delta row is one Loro import when the project reopens offline,
// and compaction re-exports the whole history on the main thread. Typing can
// write up to three commits per keystroke with tiny deltas, so the row count
// is the bound that fires first; 256 keeps a reopen to at most 256 small
// imports after the snapshot and compacts about every 85 to 256 keystrokes.
// Large deltas are capped by bytes instead.
const COMPACT_AFTER_UPDATES = 256;
const COMPACT_AFTER_BYTES = 4 * 1024 * 1024;
// The offline copy is written after a short pause rather than on every
// keystroke, so typing does not export the document and open an IndexedDB
// transaction each time. At most this much typing can be missing from the
// offline copy if the tab dies; the server has it anyway.
const WRITE_DELAY = 250;
// A page frozen mid-write can hold the database's lock, and then a read
// neither succeeds nor fails. All of hydration's reads share this limit.
const READ_DEADLINE = 10_000;

// Marked so the caller can tell a missed deadline from other read failures.
function deadlineError() {
  return Object.assign(new Error(m.project_session_local_persistence_failed()), { deadlineMissed: true });
}

// Rejects if the promise is still pending at `expires`. A late result is
// dropped by the caller, and a late rejection is swallowed so it is never unhandled.
function withinDeadline(promise, expires) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(deadlineError()), Math.max(0, expires - Date.now()));
  });
  promise.catch(() => {});
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

export function loadStoredCopy(saved, rows) {
  const legacy = saved && saved.version !== 2 && saved.version !== 3;
  const snapshot = legacy ? saved : saved?.snapshot;
  const pieces = [];
  if (snapshot) pieces.push(new Uint8Array(snapshot));
  for (const update of saved?.updates || []) pieces.push(new Uint8Array(update));
  for (const row of rows) pieces.push(new Uint8Array(row.update));
  const scratch = new LoroDoc();
  // The first piece must import alone: Loro loads a shallow snapshot
  // into an empty graph, and ignores its state inside importBatch.
  const first = pieces.length ? scratch.import(pieces[0]) : null;
  const rest = pieces.length > 1 ? scratch.importBatch(pieces.slice(1)) : null;
  return { legacy, snapshotBytes: snapshot?.byteLength || 0, pieces, scratch,
    unresolved: Math.max(first?.pending?.size || 0, rest?.pending?.size || 0) };
}

export function durableProjectPersistence(identity, indexedDB_ = globalThis.indexedDB, legacyIdentity = null, suggesterIdentity = null, deferUntilJoin = false) {
  const key = projectIdentityKey(identity);
  const legacyKey = legacyIdentity ? projectIdentityKey(legacyIdentity) : null;
  const suggesterKey = suggesterIdentity ? projectIdentityKey(suggesterIdentity) : null;
  return {
    open(doc, events) {
      let database;
      let closed = false;
      let dirty = false;
      let writing = false;
      let stored = false;
      let record = null;
      let persistedVector = null;
      // Bytes of delta rows not yet folded into the snapshot, kept in memory
      // so a steady-state write never has to read them back.
      let pendingBytes = 0;
      let compactScheduled = false;
      let compactionFailed = false;
      // Set when hydration found a stored copy that cannot be joined. The
      // first write after replay replaces it with a snapshot of the live document.
      let replaceStored = false;
      // The stored pieces of a copy that could not be loaded on its own, kept
      // so the session can replay them once it has joined the server's base.
      let deferred = [];
      const localRetryUpdates = [];
      let deferredSuggestions = [];
      let hydrationError;
      const facts = { failed: false, failedCopyPreserved: false, deadlineMissed: false, secondaryError: "", found: false, snapshotBytes: 0, rows: 0, pendingPeers: 0, discarded: false, deferredPieces: 0 };
      // Set by close() so the final write can run after `closed` is true,
      // including the re-runs that writes and compaction chain onto themselves.
      let finishing = false;
      let writeTimer = null;
      let pendingFlush = Promise.resolve();
      let unsubscribe;
      let unsubscribeLocal;
      let hydrating = true;
      const tab = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
      let batch = 0;

      const updateId = () => `${tab}:${String(batch += 1).padStart(12, "0")}`;

      function updatesFor(transaction, project = key) {
        return requestResult(transaction.objectStore(UPDATES).index("project").getAll(project));
      }

      async function putState() {
        if (facts.failed || (closed && !finishing) || writing || !dirty) return pendingFlush;
        if ((deferUntilJoin || (replaceStored && deferred.length)) && doc.oplogVersion().length() === 0) return pendingFlush;
        if (deferUntilJoin && deferred.length && !localRetryUpdates.length) return pendingFlush;
        dirty = false;
        writing = true;
        events.writing(1);
        pendingFlush = (async () => {
          try {
            database ||= await openOfflineDatabase(indexedDB_);
            const version = doc.oplogVersion().encode();
            if (deferUntilJoin && deferred.length) {
              // A partial room import can sit on a newer shallow base. Keep
              // the original copy intact and persist only this tab's edits.
              const count = localRetryUpdates.length;
              const transaction = database.transaction(UPDATES, "readwrite");
              const done = transactionDone(transaction);
              const updates = transaction.objectStore(UPDATES);
              for (const update of localRetryUpdates.slice(0, count)) {
                updates.add({ project: key, id: updateId(), update, vector: version, bytes: update.byteLength });
              }
              await done;
              localRetryUpdates.splice(0, count);
              writing = false;
              if (dirty) return putState();
              events.persisted();
              return;
            }
            // Keep the original bytes and append live edits until replay succeeds.
            const recovering = deferred.length > 0;
            // A delta row is exported from persistedVector, so that vector must
            // cover the shallow root. If not, the row depends on trimmed history
            // and the stored copy is replaced instead.
            if (!replaceStored && doc.isShallow()
                && !(persistedVector && [0, 1].includes(VersionVector.decode(persistedVector).compare(doc.shallowSinceVV())))) {
              replaceStored = true;
            }
            const update = replaceStored && !recovering ? null : doc.export({
              mode: "update",
              ...(persistedVector ? { from: VersionVector.decode(persistedVector) } : {}),
            });
            if (recovering || (!replaceStored && record?.version === 3 && record.snapshot)) {
              // Steady state: the snapshot record is untouched, so write only
              // the new delta row. The row count is read from the index
              // (no values), so rows other tabs added or compacted away are
              // still counted correctly.
              const transaction = database.transaction(UPDATES, "readwrite");
              const done = transactionDone(transaction);
              const updates = transaction.objectStore(UPDATES);
              const counted = requestResult(updates.index("project").count(key));
              updates.add({ project: key, id: updateId(), update, vector: version, bytes: update.byteLength });
              const count = (await counted) + 1;
              await done;
              pendingBytes += update.byteLength;
              persistedVector = version;
              stored = true;
              writing = false;
              if (!recovering && (count >= COMPACT_AFTER_UPDATES || pendingBytes >= COMPACT_AFTER_BYTES)) scheduleCompaction();
              if (dirty) return putState();
              events.persisted();
              return;
            }
            const transaction = database.transaction([STATES, UPDATES], "readwrite");
            const done = transactionDone(transaction);
            done.catch(() => {});
            const states = transaction.objectStore(STATES);
            const updates = transaction.objectStore(UPDATES);
            const [current, pending] = await Promise.all([
              requestResult(states.get(key)),
              updatesFor(transaction),
            ]);
            const replacing = replaceStored;
            const count = pending.length + 1;
            const bytes = pending.reduce((sum, item) => sum + Number(item.bytes || item.update?.byteLength || 0), 0)
              + (update?.byteLength || 0);
            let compacted = false;
            let next;
            if (replacing) {
              // A concurrent tab may have changed the persisted scope.
              // Replace it only when the live graph covers all its operations.
              const storedCopy = loadStoredCopy(current, pending);
              let diskVersion = storedCopy.scratch.oplogVersion();
              if (storedCopy.unresolved) {
                const probe = doc.fork();
                if (probe.importBatch(storedCopy.pieces)?.pending?.size) throw new Error(m.project_session_local_persistence_failed());
                diskVersion = probe.oplogVersion();
              }
              const coverage = doc.oplogVersion().compare(diskVersion);
              if (coverage !== 0 && coverage !== 1) throw new Error(m.project_session_local_persistence_failed());
              // The discarded copy and its delta rows are dropped; the live
              // document already holds everything they would have added.
              next = { version: 3, snapshot: doc.export({ mode: "snapshot" }), vector: version };
              for (const item of pending) updates.delete([key, item.id]);
              compacted = true;
            } else {
              const entry = { project: key, id: updateId(), update, vector: version, bytes: update.byteLength };
              updates.add(entry);
              next = current;
              if (current?.version !== 3 || !current.snapshot || count >= COMPACT_AFTER_UPDATES || bytes >= COMPACT_AFTER_BYTES) {
                const rows = [...pending, entry];
                // A new scope needs a snapshot, since an update from a
                // shallow document may require history the row cannot carry.
                const seed = current || { version: 3, snapshot: doc.export({ mode: "snapshot" }) };
                const { scratch, unresolved } = loadStoredCopy(seed, rows);
                if (!unresolved) {
                  next = { version: 3, snapshot: scratch.export({ mode: "snapshot" }), vector: scratch.oplogVersion().encode() };
                  for (const item of rows) updates.delete([key, item.id]);
                  compacted = true;
                } else if (!current) {
                  // Retain the new snapshot alongside the unresolved rows.
                  next = seed;
                }
              }
            }
            if (next !== current) states.put(next, key);
            await done;
            replaceStored = false;
            localRetryUpdates.length = 0;
            record = next;
            pendingBytes = compacted ? 0 : bytes;
            persistedVector = version;
            stored = true;
            writing = false;
            if (dirty) return putState();
            events.persisted();
          } catch (error) {
            writing = false;
            events.failed(error);
            throw error;
          }
        })();
        pendingFlush.catch(() => {});
        return pendingFlush;
      }

      function scheduleCompaction() {
        if (compactScheduled || closed) return;
        compactScheduled = true;
        const run = () => { compactScheduled = false; void compact(); };
        if (typeof globalThis.requestIdleCallback === "function") globalThis.requestIdleCallback(run, { timeout: 5000 });
        else setTimeout(run, 200);
      }

      // Folds the stored deltas into the snapshot off the typing path.
      function compact(retry = false) {
        if (closed || facts.failed) return;
        if (writing) { scheduleCompaction(); return; }
        writing = true;
        pendingFlush = (async () => {
          try {
            database ||= await openOfflineDatabase(indexedDB_);
            const transaction = database.transaction([STATES, UPDATES], "readwrite");
            const done = transactionDone(transaction);
            done.catch(() => {});
            const states = transaction.objectStore(STATES);
            const updates = transaction.objectStore(UPDATES);
            const [current, pending] = await Promise.all([requestResult(states.get(key)), updatesFor(transaction)]);
            if (current?.version === 3 && current.snapshot) {
              const { scratch, unresolved } = loadStoredCopy(current, pending);
              if (unresolved) throw new Error(m.project_session_local_persistence_failed());
              const next = { version: 3, snapshot: scratch.export({ mode: "snapshot" }), vector: scratch.oplogVersion().encode() };
              for (const item of pending) updates.delete([key, item.id]);
              states.put(next, key);
              await done;
              record = next;
              pendingBytes = 0;
            } else {
              await done;
            }
          } catch (error) {
            compactionFailed = true;
            events.failed(error);
            writing = false;
            if (dirty) return putState();
            if (retry) throw error;
            return;
          }
          const recovered = compactionFailed;
          compactionFailed = false;
          writing = false;
          if (recovered && !dirty) events.persisted();
          // Chained through the returned promise, not `void` in a finally, so
          // close() waits for a change that arrived during compaction too.
          if (dirty) return putState();
        })();
        pendingFlush.catch(() => {});
        return pendingFlush;
      }

      // The offline copy is a recovery point, not merely an outbox. Persist
      // imports from the room as well as local edits so an explicitly flushed
      // document is exactly the document that will open offline. The saved
      // state itself is imported before this subscription is installed, which
      // is the sole update that must not dirty the record again.
      function changed() {
        if (closed || hydrating || (deferUntilJoin && deferred.length)) return;
        scheduleWrite();
      }

      function scheduleWrite() {
        // The previous local copy no longer covers this edit during the debounce.
        if (!dirty) events.writing(1);
        dirty = true;
        if (writeTimer === null) {
          writeTimer = setTimeout(() => { writeTimer = null; void putState(); }, WRITE_DELAY);
        }
      }

      // Browsers can discard a hidden tab without running timers, so a pending
      // write starts as the page hides instead of waiting for the pause.
      function pageHidden() {
        if (!dirty) return;
        clearTimeout(writeTimer);
        writeTimer = null;
        void putState();
      }

      function readCopy(project) {
        const transaction = database.transaction([STATES, UPDATES], "readonly");
        return Promise.all([
          requestResult(transaction.objectStore(STATES).get(project)),
          updatesFor(transaction, project),
        ]);
      }

      async function readSuggestions() {
        if (!suggesterKey || suggesterKey === key) return [];
        const [saved, pending] = await readCopy(suggesterKey);
        if (!saved) return pending.map(item => new Uint8Array(item.update));
        const { scratch, unresolved, pieces } = loadStoredCopy(saved, pending);
        if (unresolved) return pieces;
        const coverage = doc.oplogVersion().compare(scratch.oplogVersion());
        if (coverage === 0 || coverage === 1) return [];
        // Replay operations against the joined server base. A standalone
        // snapshot may have trimmed history that another snapshot cannot merge.
        return [scratch.export({ mode: "update", ...(scratch.isShallow() ? { from: scratch.shallowSinceVV() } : {}) })];
      }

      const hydration = (async () => {
        let migrationInFlight = false;
        const expires = Date.now() + READ_DEADLINE;
        try {
          const opening = openOfflineDatabase(indexedDB_);
          try {
            database = await withinDeadline(opening, expires);
          } catch (error) {
            // An open that succeeds after the deadline must not leak its handle.
            opening.then(late => late.close(), () => {});
            throw error;
          }
          let saved, pending;
          if (deferUntilJoin) {
            [saved, pending] = await withinDeadline(readCopy(key), expires);
          } else {
            saved = await withinDeadline(requestResult(database.transaction(STATES, "readonly").objectStore(STATES).get(key)), expires);
          }
          // A retry follows a healthy hydration, which already migrated any
          // legacy copy. Never open the old identity a second time here.
          if (!deferUntilJoin && !saved && legacyKey && legacyKey !== key) {
            saved = await withinDeadline(requestResult(database.transaction(STATES, "readonly").objectStore(STATES).get(legacyKey)), expires);
            if (saved) {
              // Move the snapshot and old identity's delta rows together.
              const migration = database.transaction([STATES, UPDATES], "readwrite");
              const done = transactionDone(migration);
              done.catch(() => {});
              const oldRows = await updatesFor(migration, legacyKey);
              migrationInFlight = true;
              const updates = migration.objectStore(UPDATES);
              for (const item of oldRows) {
                updates.add({ ...item, project: key });
                updates.delete([legacyKey, item.id]);
              }
              migration.objectStore(STATES).put(saved, key);
              migration.objectStore(STATES).delete(legacyKey);
              await done;
              migrationInFlight = false;
            }
          }
          if (closed) return;
          if (saved || pending?.length) {
            facts.found = true;
            pending ??= await withinDeadline(updatesFor(database.transaction(UPDATES, "readonly")), expires);
            // Validate the disk copy before deciding when its bytes enter
            // the live graph.
            const { legacy, snapshotBytes, pieces, scratch, unresolved } = loadStoredCopy(saved, pending);
            facts.snapshotBytes = snapshotBytes;
            facts.rows = pending.length;
            facts.pendingPeers = unresolved;
            if (unresolved) {
              facts.discarded = true;
              replaceStored = true;
              deferred = pieces;
              facts.deferredPieces = pieces.length;
            } else if (deferUntilJoin) {
              // Rebase retries must let the room import its new shallow
              // snapshot into an empty graph. Replay only operations from the
              // previous copy, and replace the on-disk snapshot after replay.
              replaceStored = true;
              deferred = [scratch.export({
                mode: "update", ...(scratch.isShallow() ? { from: scratch.shallowSinceVV() } : {}),
              })];
              facts.deferredPieces = deferred.length;
            } else {
              stored = true;
              doc.import(scratch.export({ mode: "snapshot" }));
              // The live graph may already include local edits. Only the
              // scratch graph describes operations present on disk.
              persistedVector = scratch.oplogVersion().encode();
              record = legacy
                ? { version: 2, snapshot: new Uint8Array(saved), updates: [], bytes: saved.byteLength, vector: persistedVector }
                : saved;
              pendingBytes = pending.reduce((sum, item) => sum + Number(item.bytes || item.update?.byteLength || 0), 0);
            }
          }
        } catch (error) {
          // The cache may still hold edits we could not inspect. Keep this
          // handle read-only until a fresh session can hydrate the copy.
          facts.failed = true;
          // Outside a migration transaction, hydration only reads the stored copy.
          facts.failedCopyPreserved = !migrationInFlight;
          hydrationError = error;
          // The shared deadline is spent, so the suggestion read would fail at once.
          facts.deadlineMissed = error?.deadlineMissed === true;
        }

        if (database && !closed) {
          try {
            if (!facts.deadlineMissed) deferredSuggestions = await withinDeadline(readSuggestions(), expires);
            if (closed) return;
            // A failed primary read must still make the separate suggester
            // copy available for replay against the joined server base.
            if (!deferUntilJoin && !facts.failed && deferredSuggestions.length && doc.oplogVersion().length() > 0
                && !doc.fork().importBatch(deferredSuggestions)?.pending?.size) {
              doc.importBatch(deferredSuggestions);
              deferredSuggestions = [];
            }
          } catch (error) {
            // The promoted copy remains on disk independently of this handle's writes.
            facts.secondaryError = error?.message || String(error);
          }
          facts.deferredPieces += deferredSuggestions.length;
        }

        hydrating = false;
        if (closed) return;
        if (facts.failed) {
          events.failed(hydrationError);
          return;
        }
        unsubscribe = doc.subscribe(changed);
        if (deferUntilJoin && deferred.length) {
          // The retry starts empty and remote imports wait for hydration.
          // Anything already in this graph is a local edit made meanwhile.
          if (doc.oplogVersion().length()) localRetryUpdates.push(doc.export({ mode: "update" }));
          unsubscribeLocal = doc.subscribeLocalUpdates(update => {
            if (closed || !deferred.length) return;
            localRetryUpdates.push(update);
            scheduleWrite();
          });
        }
        if (closed) {
          unsubscribe();
          unsubscribeLocal?.();
          unsubscribe = undefined;
          return;
        }
        if (typeof globalThis.addEventListener === "function") globalThis.addEventListener("pagehide", pageHidden);
        events.hydrated();
        if (localRetryUpdates.length) scheduleWrite();
        // The subscription missed commits made during the first read. With
        // no primary copy, every operation in the live graph still needs saving.
        else if (!facts.found && doc.oplogVersion().length()) changed();
        else if (persistedVector && doc.oplogVersion().compare(VersionVector.decode(persistedVector)) !== 0) changed();
      })();

      return {
        hydration,
        hydrationFacts() {
          return { ...facts };
        },
        /// The bytes of a stored copy that could not be loaded on its own. The
        /// session replays them once it has joined; acknowledgement follows a successful replay.
        deferredScopes() {
          const scopes = [];
          if (deferred.length) scopes.push({
            pieces: deferred.slice(),
            applied() {
              facts.deferredPieces -= deferred.length;
              deferred = [];
              if (deferUntilJoin) changed();
            },
          });
          if (deferredSuggestions.length) scopes.push({
            pieces: deferredSuggestions.slice(),
            applied() {
              facts.deferredPieces -= deferredSuggestions.length;
              deferredSuggestions = [];
              if (deferUntilJoin) changed();
            },
          });
          return scopes;
        },
        async flush() {
          await hydration;
          if (facts.failed) throw hydrationError;
          // An explicit flush writes now, so the pending pause is not needed.
          clearTimeout(writeTimer);
          writeTimer = null;
          if (deferUntilJoin && deferred.length) {
            if (localRetryUpdates.length) dirty = true;
          } else if (!stored || !persistedVector || doc.oplogVersion().compare(VersionVector.decode(persistedVector)) !== 0) {
            // Equal vectors can encode their peers in different orders.
            dirty = true;
          }
          if (!closed) {
            if (dirty) await putState();
            else if (compactionFailed && !writing) await compact(true);
          }
          await pendingFlush;
        },
        // Deletes this project's offline copy: the snapshot record and every
        // delta row for it, in one transaction. Nothing may write after this,
        // so `closed` is set first; an in-flight write is waited out before
        // the delete so it cannot recreate the record.
        async discard() {
          await hydration;
          if (deferUntilJoin) return;
          closed = true;
          clearTimeout(writeTimer);
          writeTimer = null;
          await pendingFlush.catch(() => {});
          database ||= await openOfflineDatabase(indexedDB_);
          const transaction = database.transaction([STATES, UPDATES], "readwrite");
          const done = transactionDone(transaction);
          const states = transaction.objectStore(STATES);
          const updates = transaction.objectStore(UPDATES);
          const pending = await updatesFor(transaction);
          for (const item of pending) updates.delete([key, item.id]);
          states.delete(key);
          await done;
        },
        // There is no `confirm(coverage)` any more, and there is no stored
        // coverage to confirm. The server used to send the Loro vector it
        // had durably covered on every acknowledgement, and this kept it so
        // a restart could tell which of its own updates were already safe.
        // The log removes it: nothing is persisted per
        // batch and no replay cursor exists, so there is no ordering between
        // cursor persistence and update persistence to get wrong. What is
        // here is the whole document, and reconnecting exports whatever the
        // server's vector says it is missing.
        close() {
          // The final write has to start before `closed` stops new writes, and
          // it must not be skipped while the hydration is still running.
          finishing = true;
          clearTimeout(writeTimer);
          writeTimer = null;
          if (dirty && !hydrating) void putState();
          closed = true;
          unsubscribe?.();
          unsubscribeLocal?.();
          if (typeof globalThis.removeEventListener === "function") globalThis.removeEventListener("pagehide", pageHidden);
          void pendingFlush.catch(() => {}).finally(() => database?.close());
        },
      };
    },
  };
}
