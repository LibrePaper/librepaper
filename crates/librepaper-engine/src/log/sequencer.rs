//! The sequencer: one per resident document, and the only thing that decides
//! the order of anything.
//!
//! It owns the buffer, the sequence counter, the log vector, the subscriber
//! list and -- when there is one -- the cache entry. Everything else asks it.
//!
//! ## Why a lock and not a mailbox
//!
//! An actor with a message queue is the obvious design. What the rest of the
//! system actually depends on is narrower: while a semantic command runs, the
//! sequencer processes no other message. A fair `tokio::sync::Mutex` held
//! across a command gives exactly that ordering, in FIFO, and lets every caller
//! keep its own return type instead
//! of routing it through a reply channel and a universal message enum.
//!
//! The one place where holding the lock would be wrong is an ordinary flush:
//! Relay must continue while PostgreSQL is unavailable. So a flush
//! snapshots the buffer under the lock, releases it for the round trip, and
//! takes it again to retire what committed. That snapshot is the flush in
//! progress, and the count of batches it covers is the whole of its state.
//!
//! ## What it never does
//!
//! It never decides whether an update is allowed by its content. Ingest is a
//! header decode, a gap check, an append and a relay. Meaning is read
//! out of the cache, on demand, and the cache can be thrown away at any
//! moment and rebuilt from the log.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::future::BoxFuture;
use loro::{ContainerTrait, ExportMode, Frontiers, LoroDoc, LoroError, VersionVector};
use serde_json::json;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::budget::{estimate, Budget, Busy, Reservation};
use super::frame;
use crate::storage::blob::BlobStore;
use crate::storage::collaboration;
use crate::storage::outgoing::{Outgoing, Sender};
use crate::storage::postgres::{self, Authority, FlushRow, PostgresCatalog};
pub use librepaper_base::config::budget::{
    max_pending_charge, max_row_bytes, max_update_bytes, BUFFER_CEILING_BYTES, FLUSH_TRIGGER_BYTES,
};
use librepaper_base::config::Configuration;
use librepaper_document::document::roots::Roots;

/// A buffer non-empty for this long flushes even while somebody is still
/// typing, so the log is never further behind the screen than this.
pub const FLUSH_MAX_AGE: Duration = Duration::from_secs(30);
/// No batch for this long flushes, so somebody who stops typing is durable
/// shortly afterwards rather than at the max age.
pub const FLUSH_QUIET: Duration = Duration::from_secs(5);
/// At most one `source-changed` per document per second (§4.5).
pub const SOURCE_CHANGED_INTERVAL: Duration = Duration::from_secs(1);
/// How long a build may run before the document is marked unreadable (§9.3).
pub const BUILD_DEADLINE: Duration = Duration::from_secs(10);
/// Short tails are cheaper to import directly. Longer histories benefit
/// from Loro applying their combined state change once.
pub(super) const BATCHED_REPLAY_MIN_UPDATES: usize = 32;
/// How long a caller waits for memory before it answers `busy` (§9.2).
pub const RESERVE_PATIENCE: Duration = Duration::from_millis(250);
/// How often the housekeeping sweep may re-ask for a compaction that is
/// still due. `Handle::ask` coalesces full-queue wake-ups and the worker's
/// durable rescan recovers any task that could not enter the queue. But a
/// large compaction takes far longer than a housekeeping tick, so re-asking
/// every tick would push dozens of duplicate `Task::Compact` entries at a
/// 256-slot queue. A minute is long enough that a compaction in progress has
/// normally finished or cleared the counters, and short enough that a missed
/// wake-up costs a minute rather than a restart.
pub const COMPACTION_RECHECK_INTERVAL: Duration = Duration::from_secs(60);

/// What a subscriber may do, which decides what it is sent.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SubscriberClass {
    /// Receives relayed batches. Blind review depends on nobody else doing.
    Editor,
    /// Receives `source-changed {digest}` and nothing of the CRDT (§2.1).
    Reader,
}

/// The `changes` count of a snapshot exported behind the head, where the
/// change count at that version is not known without loading it. The version
/// vector checks of `prove_coverage` still apply.
pub const CHANGES_UNKNOWN: usize = usize::MAX;

/// What snapshot a compaction exports: full history or shallow state only.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SnapshotMode {
    /// A full snapshot with complete history.
    Full,
    /// A shallow snapshot keeping the state at the frontier and no history before it.
    Shallow,
}

#[cfg(test)]
pub(super) fn historical_fork_at(doc: &LoroDoc, frontier: &Frontiers) -> loro::LoroResult<LoroDoc> {
    match try_historical_fork_at(doc, frontier)? {
        Some(fork) => Ok(fork),
        None => replay_historical_fork(doc, frontier),
    }
}

/// Tries to reconstruct a historical version. `None` asks the caller to
/// replay the full operation prefix. For shallow history, checkout on an
/// independent fork preserves the shallow root and retained operations.
fn try_historical_fork_at(
    doc: &LoroDoc,
    frontier: &Frontiers,
) -> loro::LoroResult<Option<LoroDoc>> {
    let was_detached = doc.is_detached();
    if doc.is_shallow() {
        return if was_detached {
            doc.fork_at(frontier).map(Some)
        } else {
            let fork = doc.fork();
            fork.checkout(frontier)?;
            Ok(Some(fork))
        };
    }
    if was_detached {
        return Ok(None);
    }

    let before = doc.state_frontiers();
    let result = doc.fork_at(frontier);
    // Loro switches to detached mode before validating the checkout diff.
    // Restore the source attachment even when the error is unrelated to
    // missing container state.
    if result.is_err() {
        if doc.state_frontiers() != doc.oplog_frontiers() {
            doc.detach();
        }
        if doc.is_detached() {
            doc.try_checkout_to_latest()?;
        }
    }

    match result {
        Ok(fork) if !restores_file_text(doc, &fork) => Ok(Some(fork)),
        Ok(_) => Ok(None),
        Err(error) if doc.state_frontiers() == before && omitted_text_state(&error) => Ok(None),
        Err(error) => Err(error),
    }
}

// Older full snapshots can omit deleted text state while retaining its
// operations. A reverse diff can silently revive an empty container when
// the text had no edits between the requested version and its removal.
fn restores_file_text(source: &LoroDoc, historical: &LoroDoc) -> bool {
    let source = Roots::new(source);
    let historical = Roots::new(historical);
    historical.files().keys().any(|key| {
        historical.text_by_id(key.as_str()).is_some_and(|text| {
            source
                .text_by_id(key.as_str())
                .is_none_or(|current| current.id() != text.id())
        })
    })
}

fn omitted_text_state(error: &LoroError) -> bool {
    let LoroError::DecodeError(message) = error else {
        return false;
    };
    (message.starts_with("text diff retains ") || message.starts_with("text diff deletes "))
        && message.contains(" but state only has ")
}

fn replay_historical_fork(doc: &LoroDoc, frontier: &Frontiers) -> loro::LoroResult<LoroDoc> {
    let vv = doc
        .try_frontiers_to_vv(frontier)?
        .ok_or_else(|| LoroError::NotFoundError(format!("frontier {frontier:?}").into()))?;
    let updates = doc.export(ExportMode::updates_till(&vv))?;
    let fork = librepaper_document::document::session::new_doc();
    fork.try_set_memory_budget(doc.memory_budget())?;
    fork.set_decoded_value_cache_limit(doc.decoded_value_cache_limit());
    fork.import(&updates)?;
    if fork.oplog_vv() != vv || fork.state_frontiers() != *frontier {
        return Err(LoroError::DecodeError(
            "forward replay did not reach the requested historical version".into(),
        ));
    }
    Ok(fork)
}

#[cfg(test)]
mod historical_fork_tests {
    use super::*;
    use loro::{LoroText, ValueOrContainer};

    #[test]
    fn historical_fork_recovers_removed_and_replaced_file_text() {
        let doc = LoroDoc::new();
        let files = doc.get_map("files");
        let text = files.insert_container("removed", LoroText::new()).unwrap();
        text.insert(0, "début 🌱").unwrap();
        let text = files.insert_container("replaced", LoroText::new()).unwrap();
        text.insert(0, "original").unwrap();
        doc.commit();
        let frontier = doc.state_frontiers();
        let vv = doc.oplog_vv();

        files.delete("removed").unwrap();
        let text = files.insert_container("replaced", LoroText::new()).unwrap();
        text.insert(0, "replacement").unwrap();
        doc.commit();
        let head = doc.state_frontiers();

        let fork = historical_fork_at(&doc, &frontier).unwrap();
        assert_eq!(fork.state_frontiers(), frontier);
        assert_eq!(fork.oplog_vv(), vv);
        let Some(ValueOrContainer::Container(container)) = fork.get_map("files").get("removed")
        else {
            panic!("historical text container is missing");
        };
        assert_eq!(container.into_text().unwrap().to_string(), "début 🌱");
        assert_eq!(
            Roots::new(&fork)
                .text_by_id("replaced")
                .unwrap()
                .to_string(),
            "original"
        );
        assert_eq!(doc.state_frontiers(), head);
        assert!(!doc.is_detached());
        assert!(files.get("removed").is_none());
    }
}

/// Replay the base and the encoded updates in a private document. A failed
/// batch import can have applied some of its input, so discard the document
/// on an import error. Loro keeps updates with missing dependencies pending
/// so that later imports can apply them.
pub(super) fn replay_history(
    base: Option<Vec<u8>>,
    batches: &[Vec<u8>],
) -> std::result::Result<LoroDoc, String> {
    let doc = librepaper_document::document::session::new_doc();
    // Load the base separately to retain its snapshot state and shallow root.
    // Without a base, the opening update can itself be a large upload.
    let (opening, updates) = match (base.as_deref(), batches.split_first()) {
        (Some(base), _) => (Some(base), batches),
        (None, Some((first, rest))) => (Some(first.as_slice()), rest),
        (None, None) => (None, batches),
    };
    if let Some(opening) = opening {
        doc.import(opening).map_err(|error| error.to_string())?;
    }
    drop(base);
    if updates.len() >= BATCHED_REPLAY_MIN_UPDATES {
        doc.import_batch(updates)
            .map_err(|error| error.to_string())?;
    } else {
        for update in updates {
            doc.import(update).map_err(|error| error.to_string())?;
        }
    }
    Ok(doc)
}

struct Subscriber {
    tx: Sender,
    role: SubscriberClass,
    /// Which peer's acknowledgements this socket is owed.
    peer_key: String,
}

/// How much durable quota a sequencer reserves at a time. One reservation row
/// covers many batches, so typing costs a PostgreSQL write transaction (and its
/// storage-usage row lock) once per chunk rather than once per keystroke.
pub const LOG_RESERVATION_CHUNK: i64 = 64 * 1024;

/// One batch in the buffer: what arrived, from whom, what it covers, and the
/// deployment-wide reservation that admitted it.
///
/// Not `Clone`: the reservation is not, on purpose, because a copy of these
/// bytes is a second allocation that owes a second charge. The charge lives
/// here rather than in a counter beside the buffer so that it follows the
/// bytes exactly -- `Inner::retire` drains a prefix and those reservations
/// drop with it, a failed flush drains nothing and they all survive, and a
/// sequencer that is dropped while something else still holds an `Arc` to it
/// keeps paying until that last reference goes.
struct Pending {
    peer_key: String,
    client_seq: i64,
    bytes: Vec<u8>,
    end: VersionVector,
    /// What this batch's payload and framing cost the deployment. Released by
    /// `Drop`, so there is no path -- error, panic, cancellation -- on which
    /// removing the batch forgets to give the bytes back.
    charge: super::pending::Reservation,
    /// Durable quota this batch consumed from the sequencer's reservation
    /// row, taken before the batch was acknowledged to peers.
    durable_charge: i64,
    /// Identifies the batch for duplicate detection inside the buffer. It is
    /// not stored anywhere.
    durable_key: Uuid,
    durable_digest: [u8; 32],
}

/// A decoded document, held for as long as the budget allows. Dropping it
/// releases the reservation, which is why the two live in one struct.
struct Cache {
    doc: LoroDoc,
    reservation: Reservation,
}

/// Why a flush was asked for. Carried so a log line can say it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FlushReason {
    MaxAge,
    Quiet,
    Bytes,
    Barrier,
    LastSubscriberLeft,
    Shutdown,
    /// §10: somebody's access was withdrawn while their typing was still in
    /// the buffer. Distinct from `LastSubscriberLeft` because it fires
    /// whether or not anyone else is still connected: the person whose work
    /// this is has no way back in to reconcile it.
    AuthorityRevoked,
}

/// What ingest decided.
#[derive(Clone, Debug)]
pub enum Ingested {
    /// Appended and relayed.
    Accepted,
    /// The header's start vector is not covered. The client exports from the
    /// vector returned and sends that instead (§5 step 4).
    Gap { vector: Vec<u8> },
    /// Not a well-formed Loro update, checksum included. The socket is
    /// closed and the client reconciles on reconnect.
    Invalid(String),
    /// Refused for a reason the client can retry: the log quota, a buffer
    /// that has grown because PostgreSQL is unavailable, or the deployment's
    /// pending-source ceiling.
    Retryable(Retry),
    /// Refused for a reason retrying will not change.
    Refused(&'static str),
}

/// Everything a refused-but-retryable answer has to carry for the client to
/// actually recover from it.
///
/// A string was not enough, and the gap was not theoretical: the socket
/// handler turned every refusal into one generic `error` frame, the browser
/// showed a toast, and nothing anywhere resent the update. An editor who
/// stopped typing after a single refused keystroke kept that keystroke only
/// in their own browser until they typed again or the socket happened to
/// drop. So the refusal now says, in fields rather than in prose:
///
/// * `reason`, a stable code the client can branch on without parsing
///   English, and
/// * `vector`, the head as it stands. A refusal never merges the batch into
///   `head_vector` (every path returns before that merge), so re-exporting
///   from this vector is exactly the refused work plus anything since --
///   which is the same recovery `Gap` already asks for, just later.
///
/// `pressure` separates the two kinds of retryable refusal. A rate-limit or
/// quota refusal is about this client or this document and is what
/// `MAX_CONSECUTIVE_REFUSALS` exists to stop; back pressure is about the
/// deployment, and closing sockets over it turns a slow database into a
/// reconnect storm against the same slow database.
#[derive(Clone, Debug)]
pub struct Retry {
    pub why: &'static str,
    pub reason: &'static str,
    pub pressure: bool,
    pub vector: Vec<u8>,
}

impl std::fmt::Display for Retry {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.why)
    }
}

/// What a join is answered with (§6.2).
#[derive(Debug)]
pub struct Joined {
    /// The head vector: what the reply plus the buffer leaves the client at.
    pub vector: Vec<u8>,
    /// The durable log vector: what has actually reached storage. This can
    /// lag `vector` while the reply includes the in-memory buffer.
    pub durable_vector: Vec<u8>,
    /// The compaction base, when the client does not cover it. Sent by
    /// reference above the inline limit, which is the caller's decision.
    pub base: Option<Vec<u8>>,
    /// Rows the client's vector does not cover, then the buffer. Handed to
    /// the client as one `importBatch`, which is why they stay separate: a
    /// Loro update is a framed blob and two of them concatenated are not one.
    pub batches: Vec<Vec<u8>>,
    /// Whether any row was uncovered, which is what makes the reply
    /// `doc-rows` rather than `doc-state`.
    pub from_rows: bool,
}

/// What a semantic command is evaluated against (§7 step 2). Everything here
/// is the head as it stands, and nothing can move while the caller holds it:
/// the sequencer processes no other message meanwhile.
pub struct Head<'a> {
    doc: &'a LoroDoc,
    rules_owner: &'a Configuration,
    pub vector: VersionVector,
    pub frontier: Frontiers,
    pub projection: Arc<librepaper_document::document::projection::Projected>,
    /// What `prepare` reserves a fork against, and what it is reserved
    /// against (§9.2: "temporary forks, each reserving the parent's
    /// estimate"). Computed once by `Sequencer::command` from the same
    /// `resident_estimate` a build or `with_fork_at` uses, so every path
    /// that forks the resident document is judged by the same number.
    budget: Arc<Budget>,
    estimate: u64,
}

impl Head<'_> {
    /// The document itself, for a command that has to read more than the
    /// projection: an anchor to resolve, a branch to diff.
    pub fn doc(&self) -> &LoroDoc {
        self.doc
    }

    pub fn digest(&self) -> String {
        self.projection.projection.digest().to_hex()
    }

    /// The path rules of this deployment.
    pub fn rules(&self) -> librepaper_base::paths::Rules<'_> {
        librepaper_document::document::paths::rules(self.rules_owner)
    }

    /// The most files a document may hold in this deployment.
    pub fn max_files(&self) -> usize {
        self.rules_owner.max_files
    }

    /// §7.3: a command that produces source prepares it on a fork, so a
    /// failed transaction cannot have changed the document anybody is
    /// looking at. The edit runs against `draft`; what comes back is the
    /// batch to put in the row, with the identity it leaves behind.
    pub fn prepare(
        &self,
        client_seq: i64,
        edit: impl FnOnce(&LoroDoc) -> std::result::Result<(), String>,
    ) -> std::result::Result<Option<PreparedSource>, String> {
        // §9.2: a fork reserves the parent's estimate before it is taken,
        // the same as `with_fork_at` and `build` do. `prepare` runs
        // synchronously, with the sequencer's lock held and inside
        // `Command::evaluate`'s own synchronous signature, so this cannot
        // await the patient `Budget::reserve` the way those two do; every
        // caller in this crate converts `prepare`'s `Err(String)` straight
        // into `CommandError::Conflict` (there is nowhere else in that
        // signature to put a distinct busy variant), so failing over that
        // patience window would just make an operation that could have
        // succeeded a moment later report the wrong kind of failure to the
        // caller. `try_reserve` answers at once instead: room now, or not.
        let _reservation = self.budget.try_reserve_now(self.estimate).map_err(|_| {
            "this deployment has no memory to prepare that edit right now; retry".to_string()
        })?;
        let draft = self.doc.fork();
        // Server edits carry timestamps like browser edits do, so history
        // shows when an agent or a restore made a change.
        draft.set_record_timestamp(true);
        edit(&draft)?;
        draft.commit();
        let batch = draft
            .export(ExportMode::Updates {
                from: std::borrow::Cow::Borrowed(&self.vector),
            })
            .map_err(|error| error.to_string())?;
        // `Updates` export is never a zero-length `Vec<u8>`, even when there
        // are no ops to carry: the format writes its header and encoding
        // envelope regardless, and that alone is dozens of bytes. `batch`
        // being non-empty says nothing about whether the fork actually
        // diverged from `self.vector`; `ImportBlobMetadata::change_num` is
        // what the format itself uses to say "this covers zero changes",
        // and that is what a no-op edit -- one whose closure decided there
        // was nothing to do -- must be judged by, or every idempotent retry
        // of a source-producing command would re-export an empty-but-non-
        // empty-bytes batch and grow the log on every replay.
        let header =
            LoroDoc::decode_import_blob_meta(&batch, true).map_err(|error| error.to_string())?;
        if header.change_num == 0 {
            return Ok(None);
        }
        let projected = librepaper_document::document::projection::project(
            &draft,
            &librepaper_document::document::paths::rules(self.rules_owner),
        );
        Ok(Some(PreparedSource {
            batch,
            end: header.partial_end_vv,
            after_frontier: draft.oplog_frontiers(),
            after_digest: projected.projection.digest().to_hex(),
            after_projection: Arc::new(projected),
            client_seq,
            // Moved out of the local, not released at the end of `prepare`:
            // the fork's memory is `draft`, and `draft` outlives `prepare`
            // only through the export above -- but the reservation is meant
            // to cover the fork itself, which is why it is taken before
            // `self.doc.fork()` and must not be dropped before whatever
            // holds `batch`/`after_projection` (the actual resident cost
            // after import) is done with them. Held on `PreparedSource` and
            // released by its own `Drop`, whether the command later
            // succeeds or its transaction rolls back and the value is
            // simply discarded (§7 step 5).
            _reservation,
        }))
    }
}

/// Source a command produced, prepared transaction-locally (§7.3).
#[derive(Debug)]
pub struct PreparedSource {
    pub batch: Vec<u8>,
    end: VersionVector,
    pub after_frontier: Frontiers,
    pub after_digest: String,
    pub after_projection: Arc<librepaper_document::document::projection::Projected>,
    client_seq: i64,
    /// §9.2's fork reservation, released when this is dropped (§7 step 5,
    /// success or failure alike).
    _reservation: Reservation,
}

/// What state a command's rows are written against (§7 step 4).
#[derive(Clone, Debug)]
pub struct Evidence {
    /// The row that made the head durable: the row this command's flush
    /// wrote, or the last row when the buffer was empty and nothing was
    /// produced.
    pub source_sequence: i64,
    pub vector: Vec<u8>,
    /// The head frontier this command was evaluated against.
    pub before_frontier: Vec<u8>,
    pub before_digest: String,
    /// Where the source this command produced leaves the document, when it
    /// produced any.
    pub after_frontier: Option<Vec<u8>>,
    pub after_digest: Option<String>,
}

/// Which rung of access a command needs.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Rung {
    /// May leave a comment or a reply. Also satisfied by an
    /// editor, and by anyone at all on a document whose ownership mode is
    /// `open`.
    Commenter,
    /// May propose a tracked change.
    Suggester,
    /// May change what the document says.
    Editor,
    /// May permanently delete the project's history.
    Owner,
}

/// One semantic command: anything that writes relational state whose meaning
/// depends on the source (§7).
///
/// Two halves, because they run in two places. `evaluate` is synchronous
/// against the head with the sequencer locked; `transact` runs inside the
/// fenced transaction, after the flush row that made that head durable.
pub trait Command {
    type Output: Send;

    /// A name for logs and refusals.
    fn name(&self) -> &'static str;

    /// What the caller must be allowed to do, checked at the commit boundary
    /// in the same transaction as the write.
    ///
    /// It is per-command and not per-document, because different rungs write
    /// the same tables: a commenter may leave a comment on a document they
    /// cannot edit, and the comment lands in `annotations` exactly as an
    /// editor's would. A single editor check here would refuse every
    /// commenter, and a single commenter check would let one restore a
    /// document. The default requires editor access, so a command that
    /// forgets to say is refused rather than admitted.
    fn authority(&self) -> Rung {
        Rung::Editor
    }

    /// Step 0: has this command already happened?
    ///
    /// §7.2 promises that "a retry with the same `request_id` finds the row
    /// and returns its result". That cannot be checked in `transact`, which
    /// is where the `document_labels` row is written and read: by the time
    /// `transact` runs, the sequencer has already prepared a second copy of
    /// the edit and inserted the log row carrying it. The retry would return
    /// the right label and still have grown the log by a duplicate batch.
    ///
    /// So a command that writes a retry record answers here instead, before
    /// anything is prepared and before any row is written. It returns the
    /// recorded result, and the sequencer stops.
    ///
    /// The default is "no record, go ahead", which is right for every
    /// command that is idempotent by primary key instead: a create carries
    /// a client UUID and a transition is conditional on a version, and
    /// neither needs this (§7.2). A create whose `evaluate` prepares source,
    /// such as a passage comment, answers here, because its own batch moves
    /// the evidence a retry would be checked against.
    fn replay(&mut self) -> BoxFuture<'_, std::result::Result<Option<Self::Output>, CommandError>> {
        Box::pin(async { Ok(None) })
    }

    /// Step 1a: the relational state `evaluate` needs, read under the
    /// sequencer lock.
    ///
    /// `evaluate` is synchronous (§7 step 2) and so cannot reach Postgres,
    /// which pushes any row a command needs out to its caller, where it is
    /// read before the lock is taken and can be stale by the time `transact`
    /// runs. That is a real hole for a command whose prepared source depends
    /// on rows other commands write: two decisions on the same row, each
    /// prepared from a snapshot taken before the other landed, would both
    /// act on stale state. Rereading here closes it, because the lock is held from
    /// this point through `transact` and no other command runs meanwhile.
    ///
    /// The default is "nothing to read", which is right for every command
    /// whose evaluation depends only on head and on what the client sent.
    fn load(&mut self) -> BoxFuture<'_, std::result::Result<(), CommandError>> {
        Box::pin(async { Ok(()) })
    }

    /// Step 2 and step 3. Read what the command needs from the head, check
    /// its preconditions, and -- for a source-producing command -- prepare
    /// the batch with [`Head::prepare`]. A failed precondition is an error
    /// here and nothing is written.
    fn evaluate(
        &mut self,
        head: &Head<'_>,
    ) -> std::result::Result<Option<PreparedSource>, CommandError>;

    /// Step 4. The command's own rows, in the transaction that wrote the
    /// row naming the state it was evaluated against.
    fn transact<'a>(
        &'a mut self,
        tx: &'a mut sqlx::Transaction<'_, sqlx::Postgres>,
        evidence: &'a Evidence,
    ) -> BoxFuture<'a, std::result::Result<Self::Output, CommandError>>;
}

/// Why a command did not happen. A conflict is the caller's to resolve and
/// carries what it needs to do so.
#[derive(Debug, thiserror::Error)]
pub enum CommandError {
    /// A precondition failed at head. Nothing was written.
    #[error("{0}")]
    Conflict(String),
    /// A rendered selection was made against a projection that is no longer
    /// the head one (§7.1). The current digest comes back with it.
    #[error("the document moved under that selection")]
    StaleSelection { digest: String },
    #[error(transparent)]
    Storage(#[from] postgres::Error),
    #[error(transparent)]
    Sequencer(#[from] SequencerError),
}

impl From<sqlx::Error> for CommandError {
    fn from(error: sqlx::Error) -> Self {
        Self::Storage(postgres::Error::from(error))
    }
}

#[derive(Debug, thiserror::Error)]
pub enum SequencerError {
    /// The document cannot be read: a build breached a bound (§9.3). Ingest
    /// and flush continue; projections and commands answer 503.
    #[error("this document cannot be read: {0}")]
    Unreadable(String),
    /// The memory budget had no room. Retryable.
    #[error("this deployment is at its memory budget; retry")]
    Busy,
    #[error(transparent)]
    Storage(#[from] postgres::Error),
    #[error("{0}")]
    Loro(String),
    /// The fence was lost; this sequencer must stop and be re-admitted.
    #[error("writer ownership lost: {0}")]
    Fenced(String),
    /// The moment is before the trim point. A shallow document keeps no history
    /// before its root, so the moment cannot be rebuilt.
    #[error("that moment is before the trim point")]
    Trimmed,
}

pub type Result<T> = std::result::Result<T, SequencerError>;

/// What the sequencer asks of storage: the log reads and writes of §5 and
/// §6, and the base blob a build needs. Nothing about ingest, the flush
/// triggers or the buffer is here, because none of that is a storage
/// question (§14.2 tests those against a fake that never has these methods
/// called).
///
/// This exists so `Sequencer` can hold `Arc<dyn LogCatalog>` instead of
/// `Arc<PostgresCatalog>`. `admit` is still the only production caller and
/// still takes a concrete `PostgresCatalog`; the trait object is an internal
/// seam, not a new public surface.
pub trait LogCatalog: Send + Sync {
    fn log_coverage(
        &self,
        document_id: Uuid,
    ) -> BoxFuture<'_, postgres::Result<Vec<postgres::RowCoverage>>>;
    fn log_rows(
        &self,
        document_id: Uuid,
        after: i64,
        through: Option<i64>,
    ) -> BoxFuture<'_, postgres::Result<Vec<postgres::LogRow>>>;
    fn flush_log_row<'a>(
        &'a self,
        document_id: Uuid,
        row: FlushRow<'a>,
        reservation: Uuid,
        reserved_bytes: i64,
        scratch: super::pending::Reservation,
    ) -> BoxFuture<'a, postgres::Result<(i64, Option<i64>)>>;
    /// Grows this document's quota reservation row by up to `wanted` bytes
    /// and returns the row's new total, refusing when less than `minimum`
    /// fits. Called by ingest only when the in-memory headroom is spent, so
    /// once per chunk of typing. The default grants everything, for a fake
    /// that has no quota.
    fn reserve_log_bytes<'a>(
        &'a self,
        document_id: Uuid,
        reservation_key: Uuid,
        wanted: i64,
        minimum: i64,
    ) -> BoxFuture<'a, postgres::Result<i64>> {
        let _ = (document_id, reservation_key, minimum);
        Box::pin(async move { Ok(wanted) })
    }
    /// Deletes the reservation row, giving back what no flush consumed.
    fn release_log_reservation<'a>(
        &'a self,
        document_id: Uuid,
        reservation_key: Uuid,
    ) -> BoxFuture<'a, postgres::Result<()>> {
        let _ = (document_id, reservation_key);
        Box::pin(async { Ok(()) })
    }
    /// Stamps the project's file count on its document row. Called after a
    /// build, outside any flush. The default does nothing, for a fake that
    /// keeps no document row.
    fn stamp_file_count(
        &self,
        document_id: Uuid,
        count: i32,
    ) -> BoxFuture<'_, postgres::Result<()>> {
        let _ = (document_id, count);
        Box::pin(async { Ok(()) })
    }
    fn persistence_connection(
        &self,
        scratch: super::pending::Reservation,
    ) -> BoxFuture<'_, postgres::Result<postgres::PersistenceConnection>>;
    fn log_sequence(&self, document_id: Uuid) -> BoxFuture<'_, postgres::Result<i64>>;
    fn begin_document_command<'a>(
        &'a self,
        connection: &'a mut postgres::PersistenceConnection,
        document_id: Uuid,
        authority: &'a Authority,
        rung: Rung,
    ) -> BoxFuture<'a, postgres::Result<sqlx::Transaction<'a, sqlx::Postgres>>>;
    fn insert_log_row<'a>(
        &'a self,
        tx: &'a mut sqlx::Transaction<'_, sqlx::Postgres>,
        document_id: Uuid,
        row: FlushRow<'a>,
        reservation: Uuid,
        reserved_bytes: i64,
    ) -> BoxFuture<'a, postgres::Result<i64>>;
    /// The compaction base, read through the object store (§4.3), still
    /// compressed: the caller measures what it expands to and reserves that
    /// before expanding it. Returns a plain string error because that is all
    /// any caller here does with it.
    fn read_encoded_base(
        &self,
        document_id: Uuid,
        blobs: Arc<dyn BlobStore>,
    ) -> BoxFuture<'_, std::result::Result<Vec<u8>, String>>;
    /// §8.4's two compaction triggers, as rows and as bytes.
    ///
    /// Asked of storage rather than hard-coded here so that the flush
    /// trigger and the startup scan of §8.6 cross the same line. They are
    /// two halves of one rule: an operator who lowers the threshold and
    /// moves only one of them gets a scan that enqueues a document every
    /// restart and a flush that never asks, or the reverse.
    fn compaction_thresholds(&self) -> (i64, i64);
}

impl LogCatalog for PostgresCatalog {
    fn log_coverage(
        &self,
        document_id: Uuid,
    ) -> BoxFuture<'_, postgres::Result<Vec<postgres::RowCoverage>>> {
        Box::pin(self.log_coverage(document_id))
    }

    fn log_rows(
        &self,
        document_id: Uuid,
        after: i64,
        through: Option<i64>,
    ) -> BoxFuture<'_, postgres::Result<Vec<postgres::LogRow>>> {
        Box::pin(self.log_rows(document_id, after, through))
    }

    fn flush_log_row<'a>(
        &'a self,
        document_id: Uuid,
        row: FlushRow<'a>,
        reservation: Uuid,
        reserved_bytes: i64,
        scratch: super::pending::Reservation,
    ) -> BoxFuture<'a, postgres::Result<(i64, Option<i64>)>> {
        Box::pin(self.flush_log_row_charged(document_id, row, reservation, reserved_bytes, scratch))
    }

    fn reserve_log_bytes<'a>(
        &'a self,
        document_id: Uuid,
        reservation_key: Uuid,
        wanted: i64,
        minimum: i64,
    ) -> BoxFuture<'a, postgres::Result<i64>> {
        Box::pin(self.reserve_pending_log_bytes(document_id, reservation_key, wanted, minimum))
    }

    fn stamp_file_count(
        &self,
        document_id: Uuid,
        count: i32,
    ) -> BoxFuture<'_, postgres::Result<()>> {
        Box::pin(self.stamp_file_count(document_id, count))
    }

    fn release_log_reservation<'a>(
        &'a self,
        document_id: Uuid,
        reservation_key: Uuid,
    ) -> BoxFuture<'a, postgres::Result<()>> {
        Box::pin(self.release_pending_log_reservation(document_id, reservation_key))
    }

    fn persistence_connection(
        &self,
        scratch: super::pending::Reservation,
    ) -> BoxFuture<'_, postgres::Result<postgres::PersistenceConnection>> {
        Box::pin(self.persistence_connection(scratch))
    }

    fn log_sequence(&self, document_id: Uuid) -> BoxFuture<'_, postgres::Result<i64>> {
        Box::pin(self.log_sequence(document_id))
    }

    fn begin_document_command<'a>(
        &'a self,
        connection: &'a mut postgres::PersistenceConnection,
        document_id: Uuid,
        authority: &'a Authority,
        rung: Rung,
    ) -> BoxFuture<'a, postgres::Result<sqlx::Transaction<'a, sqlx::Postgres>>> {
        Box::pin(async move {
            let mut tx = connection.begin().await?;
            self.check_document_command(&mut tx, document_id, authority, rung)
                .await?;
            Ok(tx)
        })
    }

    fn insert_log_row<'a>(
        &'a self,
        tx: &'a mut sqlx::Transaction<'_, sqlx::Postgres>,
        document_id: Uuid,
        row: FlushRow<'a>,
        reservation: Uuid,
        reserved_bytes: i64,
    ) -> BoxFuture<'a, postgres::Result<i64>> {
        Box::pin(self.insert_log_row_reserved(tx, document_id, row, reservation, reserved_bytes))
    }

    fn read_encoded_base(
        &self,
        document_id: Uuid,
        blobs: Arc<dyn BlobStore>,
    ) -> BoxFuture<'_, std::result::Result<Vec<u8>, String>> {
        // `CollaborationStorage` wants an owned `Arc<PostgresCatalog>`.
        // Cloning one is cheap: the pool inside is itself reference counted.
        Box::pin(async move {
            crate::storage::collaboration::CollaborationStorage::new(Arc::new(self.clone()), blobs)
                .read_encoded_base(document_id)
                .await
                .map_err(|error| error.to_string())
        })
    }

    fn compaction_thresholds(&self) -> (i64, i64) {
        self.compaction_thresholds()
    }
}

/// Everything the sequencer owns, behind one lock.
struct Inner {
    /// The sequence the next flush will write.
    next_sequence: i64,
    /// What the base plus every row covers.
    log_vector: VersionVector,
    /// The log vector plus the buffer. Never stored.
    head_vector: VersionVector,
    buffer: Vec<Pending>,
    /// The id of this sequencer's quota reservation row in
    /// `pending_log_reservations`. Fixed for the sequencer's life; the row is
    /// created by the first growth and recreated after a release.
    reservation_key: Uuid,
    /// Bytes the reservation row holds, as far as this sequencer knows.
    /// Always at least `durable_buffered`: headroom is the difference.
    reserved: i64,
    /// The sum of the buffered batches' `durable_charge`: what the row holds
    /// that a flush has yet to take off it.
    durable_buffered: i64,
    /// The payload bytes in the buffer. What the resident estimate is taken
    /// from, because framing is not part of what a decoded document costs.
    buffer_bytes: usize,
    /// What the buffer is charged against the deployment pending pool:
    /// payload plus framing, which is also exactly the row those batches
    /// would encode to minus its one version byte. The per-document ceiling
    /// and the flush's scratch reservation are both taken from this.
    charged_bytes: usize,
    oldest_arrival: Option<tokio::time::Instant>,
    last_arrival: Option<tokio::time::Instant>,
    subscribers: HashMap<u64, Subscriber>,
    cache: Option<Cache>,
    /// The projection of the cache at its current version, so a poll that
    /// changes nothing costs nothing. Cleared whenever the cache moves.
    projection: Option<Arc<librepaper_document::document::projection::Projected>>,
    /// Why this document cannot be read, when it cannot (§9.3).
    unreadable: Option<String>,
    /// Set when this process has lost the writer lease (§10): "this
    /// sequencer must stop and be re-admitted". Distinct from `unreadable`,
    /// which is about THIS DOCUMENT's own resources -- a build that breached
    /// a bound, where retrying later may work once the log is smaller or the
    /// budget is freed. `fenced` is about THIS PROCESS: another writer holds
    /// the log now, so nothing this process does to this document again can
    /// be correct, no matter what is retried, and a client that reconnects
    /// (through the load balancer, to whichever process holds the lease)
    /// reaches a sequencer that is not fenced. Conflating them would tell a
    /// client "retry me" for a condition retrying this process can never
    /// fix.
    fenced: Option<String>,
    /// When `source-changed` last went out, for the coalescing in §4.5.
    last_source_changed: Option<Instant>,
    /// Whether a digest is owed because one was suppressed or could not be
    /// computed without a cache.
    source_changed_owed: bool,
    /// When the housekeeping sweep last asked for this document's
    /// compaction, so a retry is rate limited rather than repeated every
    /// tick. Deliberately a timestamp and not an "already asked" flag: an
    /// ask that the worker queue dropped would leave such a flag set with
    /// nothing ever clearing it, and the retry would never fire.
    last_compaction_ask: Option<Instant>,
    /// What the base weighs, and what every row after it weighs. The two
    /// together are the log, which is what the quota and the resident
    /// estimate are both taken from.
    base_bytes: u64,
    row_bytes: u64,
    /// How many rows stand above the base, mirroring
    /// `documents.uncompacted_update_count`. The row half of §8.4's
    /// compaction trigger, as `row_bytes` is the byte half; kept here rather
    /// than derived from `next_sequence` because the sequence counter never
    /// resets and the base's `through` is not held in this struct.
    uncompacted_count: i64,
    /// What the base covers, so a join can tell a client that already holds
    /// it from one that needs it.
    base_vector: VersionVector,
    has_base: bool,
}

/// The clock the per-principal limiter reads. Governor's own in production;
/// a hand-stepped one in tests, so that time passing and time not passing
/// can both be asserted without sleeping.
#[cfg(not(test))]
type RateClock = governor::clock::DefaultClock;
#[cfg(test)]
type RateClock = governor::clock::FakeRelativeClock;

/// §9.1's per-principal bound: one GCRA cell per principal, bursting to the
/// whole per-minute allowance and refilling continuously.
type PrincipalRate = governor::RateLimiter<
    String,
    governor::state::keyed::DashMapStateStore<String>,
    RateClock,
    governor::middleware::NoOpMiddleware<<RateClock as governor::clock::Clock>::Instant>,
>;

impl Inner {
    /// Refuses a caller when this process no longer holds the writer lease.
    ///
    /// The two states are kept apart deliberately and both are answered from
    /// here rather than at each caller: `fenced` means somebody else is
    /// writing this document and reconnecting reaches them (§10), while
    /// `unreadable` means this document breached a resource bound and cannot
    /// be built (§9.3) -- ingest and flush continue through the second and
    /// not through the first.
    fn writable(&self) -> Result<()> {
        match &self.fenced {
            Some(why) => Err(SequencerError::Fenced(why.clone())),
            None => Ok(()),
        }
    }

    /// The same, for a caller that also needs the document built.
    fn readable(&self) -> Result<()> {
        self.writable()?;
        match &self.unreadable {
            Some(why) => Err(SequencerError::Unreadable(why.clone())),
            None => Ok(()),
        }
    }

    /// Marks this sequencer fenced and closes every socket on it.
    ///
    /// Idempotent: the second call finds no subscribers to close. Both
    /// callers -- `Sequencer::close_fenced`, which holds the lock, and
    /// `Entry::fence`, which owns the whole `Inner` -- had the same three
    /// lines, and the message a browser reads on the close frame was written
    /// out twice.
    fn fence(&mut self, why: String) {
        self.fenced = Some(why.clone());
        let payload = format!("fenced: {why}; reconnect");
        for (_, subscriber) in self.subscribers.drain() {
            let _ = subscriber.tx.force_close(payload.clone());
        }
    }

    /// What the first `take` batches are charged, which is also what they
    /// encode to once the row's version byte is added.
    fn charge_of(&self, take: usize) -> usize {
        self.buffer[..take]
            .iter()
            .map(|pending| pending.charge.bytes() as usize)
            .sum()
    }

    /// The row those batches make, encoded straight out of the buffer.
    ///
    /// Not through a `Vec<Batch>`: that intermediate copied every payload,
    /// which on a backed-up document is megabytes of transient allocation
    /// nothing accounted for and nothing needed. The lock is held while this
    /// runs -- it is a memcpy of at most one document's buffer, not I/O, and
    /// the round trip it feeds is still made with the lock released.
    fn encode_prefix(&self, take: usize) -> Vec<u8> {
        let mut row = frame::begin(self.charge_of(take));
        self.append_prefix(&mut row, take);
        row
    }

    fn append_prefix(&self, row: &mut Vec<u8>, take: usize) {
        for pending in &self.buffer[..take] {
            frame::append(row, &pending.peer_key, pending.client_seq, &pending.bytes);
        }
    }

    /// Who is owed an acknowledgement for the first `take` batches, and up to
    /// which of their own sequence numbers.
    ///
    /// Separate from the row because acknowledgement needs no payload at all,
    /// only attribution -- which is what lets the row be encoded once, under
    /// the lock, and dropped as soon as it is written, while the (tiny) ack
    /// list survives the round trip.
    fn ack_prefix(&self, take: usize) -> Vec<(String, i64)> {
        self.buffer[..take]
            .iter()
            .map(|pending| (pending.peer_key.clone(), pending.client_seq))
            .collect()
    }

    /// The vector the log would cover if the first `take` batches flushed.
    fn vector_through(&self, take: usize) -> VersionVector {
        let mut vector = self.log_vector.clone();
        for pending in &self.buffer[..take] {
            vector.merge(&pending.end);
        }
        vector
    }

    fn log_bytes(&self) -> u64 {
        self.base_bytes.saturating_add(self.row_bytes)
    }

    fn resident_estimate(&self, expansion: u64) -> u64 {
        estimate(
            self.log_bytes().saturating_add(self.buffer_bytes as u64),
            expansion,
        )
    }

    fn retire(
        &mut self,
        take: usize,
        written: i64,
        vector: VersionVector,
        row_bytes: usize,
        reserved_bytes: i64,
        reserved_after: Option<i64>,
    ) {
        // The flush took its batches' charge off the reservation row in the
        // same transaction as the row, so the sequencer's copy follows.
        //
        // An ordinary flush runs without `inner`, so a reservation growth can
        // land between its commit and this call. Whether that growth's total
        // still included the flushed charge depends on which side of the
        // commit it ran, and subtracting is only right for one of them: the
        // other double-counts and drives headroom negative. So the flush
        // hands back what the row held right after its drawdown and the copy
        // is set to that. When a growth ran after the commit this can be
        // lower than the row (by at most that growth), never higher; a low
        // copy only means the next ingest asks for a little more, and the
        // reply to that resyncs it exactly. `None` is a caller holding
        // `inner` across the whole write (a semantic command), where
        // subtracting is exact.
        self.reserved = match reserved_after {
            Some(after) => after.max(0),
            None => self.reserved.saturating_sub(reserved_bytes),
        };
        self.next_sequence = written + 1;
        self.log_vector = vector;
        // Draining is what releases the pending charge: each `Pending` owns
        // its own reservation and gives it back as it drops. Only the
        // committed prefix goes, so edits that arrived while the row was
        // being written stay buffered and stay charged.
        self.buffer.drain(..take);
        self.buffer_bytes = self.buffer.iter().map(|pending| pending.bytes.len()).sum();
        self.durable_buffered = self
            .buffer
            .iter()
            .map(|pending| pending.durable_charge)
            .fold(0_i64, i64::saturating_add);
        self.charged_bytes = self.charge_of(self.buffer.len());
        self.row_bytes = self.row_bytes.saturating_add(row_bytes as u64);
        self.uncompacted_count = self.uncompacted_count.saturating_add(1);
        self.oldest_arrival = (!self.buffer.is_empty()).then(tokio::time::Instant::now);
    }

    /// §8.4's opening sentence: whether this document's backlog has reached
    /// either trigger.
    fn compaction_due(&self, thresholds: (i64, i64)) -> bool {
        let (count, bytes) = thresholds;
        self.uncompacted_count >= count || self.row_bytes >= bytes.max(0) as u64
    }
}

/// One document's log, live.
pub struct Sequencer {
    pub document_id: Uuid,
    pub slug: String,
    inner: Arc<tokio::sync::Mutex<Inner>>,
    catalog: Arc<dyn LogCatalog>,
    blobs: Arc<dyn BlobStore>,
    config: Arc<Configuration>,
    budget: Arc<Budget>,
    /// The deployment's one pending-source authority, shared with every other
    /// sequencer this registry admitted.
    pending: Arc<super::pending::PendingBudget>,
    /// Only one flush or command transaction at a time per document.
    transaction: tokio::sync::Mutex<()>,
    /// The peer key server-authored source is written under (§7.3).
    deployment_peer_key: String,
    /// Whether `ingest` refuses a batch whose start vector is not covered.
    /// Every ingest call reads this, in production and in a test alike -- it
    /// is always `true` in production, because nothing calls
    /// `set_gap_check_enforced(false)` outside the negative control, which
    /// exists to show what the check prevents by turning off the one
    /// production path that enforces it, rather than by a `#[cfg(test)]`
    /// shortcut that would let a test see something the running server cannot.
    gap_check: std::sync::atomic::AtomicBool,
    /// What each principal has left of its update allowance (§5 step 2),
    /// or `None` when the configured allowance is zero and every update is
    /// refused. Keyed by `ingest`'s `principal_key` and not by its
    /// `peer_key`: the bound is on whoever is behind the socket, so one
    /// person with four tabs open, or one reconnecting in a loop, is still
    /// one person.
    rate: Option<PrincipalRate>,
    /// The limiter's clock, which a test steps by hand.
    #[cfg(test)]
    rate_clock: RateClock,
    /// Where §8.4's "the sequencer schedules compaction on the in-process
    /// worker" goes.
    ///
    /// A cell rather than a field because the worker is built FROM the
    /// registry (it needs to reach the sequencers it compacts) and so cannot
    /// exist when the registry that admits this sequencer is built. The same
    /// shape as `Budget::evicts_through`, and for the same reason. Shared
    /// with the registry, so a sequencer admitted before the worker was
    /// wired still finds it afterwards rather than being deaf for the life
    /// of the process.
    ///
    /// Empty in the tests that build a sequencer with no deployment around
    /// it, which is the honest reading of "nothing is listening".
    compaction: Arc<std::sync::OnceLock<crate::storage::worker::Handle>>,
}

impl Sequencer {
    /// Admits a document: reads the head of its log, and nothing else. No
    /// document is built, because typing does not need one (§1).
    // Every argument is a distinct collaborator this sequencer keeps for
    // life, the same reason `from_parts` below carries the same allow;
    // grouping them into a struct would name the same list twice.
    #[allow(clippy::too_many_arguments)]
    pub async fn admit(
        document_id: Uuid,
        slug: String,
        catalog: Arc<PostgresCatalog>,
        blobs: Arc<dyn BlobStore>,
        config: Arc<Configuration>,
        budget: Arc<Budget>,
        pending: Arc<super::pending::PendingBudget>,
        deployment_peer_key: String,
        compaction: Arc<std::sync::OnceLock<crate::storage::worker::Handle>>,
    ) -> Result<Self> {
        // Admission's own two reads, made against the concrete catalogue.
        // They happen before the upcast because they happen only here:
        // putting them in `LogCatalog` put two methods in the trait that
        // every test double had to answer and nothing else ever called.
        let head = catalog.log_head(document_id).await?;
        let base = catalog.log_base(document_id).await?;
        // Upcast once, here: every other method sees only the questions and
        // writes in `LogCatalog`, not the concrete catalog, which is what
        // lets `from_parts` build a sequencer without one (§14.2).
        let catalog: Arc<dyn LogCatalog> = catalog;
        let log_vector = decode_vector(&head.vector)?;
        let base_vector = match &base {
            Some(base) => decode_vector(&base.vector)?,
            None => VersionVector::default(),
        };
        Ok(Self::from_parts(
            document_id,
            slug,
            catalog,
            blobs,
            config,
            budget,
            pending,
            deployment_peer_key,
            head.update_sequence + 1,
            log_vector,
            base.as_ref()
                .map_or(0, |base| base.snapshot_bytes.max(0) as u64),
            head.uncompacted_bytes.max(0) as u64,
            head.uncompacted_count.max(0),
            base_vector,
            base.is_some(),
            compaction,
        ))
    }

    /// Assembles a sequencer from state `admit` already read, doing no I/O
    /// of its own. `admit` is the only production caller; §14.2's ingest,
    /// flush-trigger, buffer and join tests are the other one, and construct
    /// a sequencer this way with a fake `LogCatalog` so exercising them
    /// never needs PostgreSQL.
    #[allow(clippy::too_many_arguments)]
    pub fn from_parts(
        document_id: Uuid,
        slug: String,
        catalog: Arc<dyn LogCatalog>,
        blobs: Arc<dyn BlobStore>,
        config: Arc<Configuration>,
        budget: Arc<Budget>,
        pending: Arc<super::pending::PendingBudget>,
        deployment_peer_key: String,
        next_sequence: i64,
        log_vector: VersionVector,
        base_bytes: u64,
        row_bytes: u64,
        uncompacted_count: i64,
        base_vector: VersionVector,
        has_base: bool,
        compaction: Arc<std::sync::OnceLock<crate::storage::worker::Handle>>,
    ) -> Self {
        let rate_clock = RateClock::default();
        let rate = std::num::NonZeroU32::new(
            u32::try_from(config.session.updates_per_minute.max(0)).unwrap_or(u32::MAX),
        )
        .map(|per_minute| {
            governor::RateLimiter::new(
                governor::Quota::per_minute(per_minute),
                governor::state::keyed::DashMapStateStore::default(),
                rate_clock.clone(),
            )
        });
        Self {
            document_id,
            slug,
            inner: Arc::new(tokio::sync::Mutex::new(Inner {
                next_sequence,
                head_vector: log_vector.clone(),
                log_vector,
                buffer: Vec::new(),
                reservation_key: Uuid::now_v7(),
                reserved: 0,
                durable_buffered: 0,
                buffer_bytes: 0,
                charged_bytes: 0,
                oldest_arrival: None,
                last_arrival: None,
                subscribers: HashMap::new(),
                cache: None,
                projection: None,
                unreadable: None,
                fenced: None,
                last_source_changed: None,
                source_changed_owed: false,
                last_compaction_ask: None,
                base_bytes,
                row_bytes,
                uncompacted_count,
                base_vector,
                has_base,
            })),
            catalog,
            blobs,
            config,
            budget,
            pending,
            transaction: tokio::sync::Mutex::new(()),
            deployment_peer_key,
            gap_check: std::sync::atomic::AtomicBool::new(true),
            rate,
            #[cfg(test)]
            rate_clock,
            compaction,
        }
    }

    /// Turns the gap check in `ingest` on or off. See the field doc on
    /// `gap_check`: this is the seam the negative control uses, and the only
    /// caller of it anywhere in this crate is that test.
    pub fn set_gap_check_enforced(&self, enforced: bool) {
        self.gap_check
            .store(enforced, std::sync::atomic::Ordering::Relaxed);
    }

    /// Moves the rate limiter's clock forward, so a test can spend an
    /// allowance and then let a chosen amount of time refill it.
    #[cfg(test)]
    pub fn advance_rate_clock(&self, by: Duration) {
        self.rate_clock.advance(by);
    }

    /// Drops the principals whose allowance has refilled. A refilled
    /// principal is indistinguishable from one never seen, so nothing is
    /// lost. Takes no lock on `inner`; the registry's sweep calls it.
    pub fn prune_rate_limiter(&self) {
        if let Some(rate) = &self.rate {
            rate.retain_recent();
        }
    }

    // -- section 5: the typing path -------------------------------------

    /// Header check, gap check, append, relay, opportunistic cache import.
    ///
    /// Nothing here looks at what the bytes say.
    pub async fn ingest(
        &self,
        socket: u64,
        peer_key: &str,
        principal_key: &str,
        client_seq: i64,
        bytes: Vec<u8>,
    ) -> Ingested {
        if bytes.is_empty() {
            return Ingested::Invalid("an update with no bytes".into());
        }
        if bytes.len() > max_update_bytes(self.config.log_quota_bytes) {
            return Ingested::Refused("that update is larger than this deployment accepts");
        }
        // A peer key wider than the frame can carry would encode a length
        // `frame::decode` refuses, so the row would be written and then be
        // unreadable by replay -- silent loss, discovered only on the next
        // cold build. Refused here instead, where it is one comparison, and
        // permanently: nothing about retrying makes the key shorter.
        if peer_key.len() > frame::MAX_PEER_KEY {
            return Ingested::Refused("that editor's identity is too long to record");
        }
        let header = match LoroDoc::decode_import_blob_meta(&bytes, true) {
            Ok(header) => header,
            Err(error) => return Ingested::Invalid(error.to_string()),
        };

        let mut inner = self.inner.lock().await;

        // §10: a fenced sequencer has lost the writer lease. Nothing it
        // appends could ever reach the durable log again, so ingest is
        // refused rather than buffered; the socket that sent this is closed
        // separately, by whatever marked `fenced` (see `close_fenced`).
        if inner.fenced.is_some() {
            return Ingested::Refused("this server no longer holds this document; reconnect");
        }

        let digest = *librepaper_base::digest::Digest::of(&bytes).as_bytes();
        let durable_key = durable_reservation_key(self.document_id, peer_key, client_seq, &digest);
        if let Some(previous) = inner
            .buffer
            .iter()
            .find(|pending| pending.durable_key == durable_key)
        {
            if previous.durable_digest == digest {
                return Ingested::Accepted;
            }
        }

        // A batch that carries no changes is not work, and appending it
        // would put a row in the log for nothing.
        //
        // This is not hypothetical and it is not rare: §6.2 step 6 has every
        // client export `Updates { from: vector }` and send it as catch-up
        // on every single join, and a client that was already up to date
        // exports exactly this -- a well-formed batch of 22 bytes holding
        // zero changes, because a Loro `Updates` export always writes its
        // header and envelope. One reconnect would otherwise cost one row,
        // which is the same size as a minute of somebody typing (§5.2).
        //
        // It is acknowledged rather than dropped silently. The client is
        // holding it in its unacknowledged map, where this acknowledgement
        // retires transmission bookkeeping; it does not claim that the
        // document's durable vector advanced. Nothing is relayed, because
        // there is nothing to relay.
        if header.change_num == 0 {
            acknowledge_peer(&mut inner, peer_key, client_seq);
            return Ingested::Accepted;
        }

        // §5 step 2: the sender is within its per-principal rate. This is
        // the one bound of the three that is about a person rather than
        // about bytes, and it is the one that stops a client stuck in a
        // resend loop from filling the buffer faster than the flush drains
        // it. A refusal is retryable: the bucket refills continuously, so
        // waiting admits them again.
        //
        // Keyed on `principal_key` and never on `peer_key`: a peer key names
        // one connection, so charging it would hand a fresh allowance to
        // every reconnect -- and reconnecting is precisely what the client
        // this bound exists for does. What the caller passes as the
        // principal is what decides how much a rotation is worth, and
        // `run_socket` chooses it there.
        let admitted = match &self.rate {
            Some(rate) => rate.check_key(&principal_key.to_string()).is_ok(),
            None => false,
        };
        if !admitted {
            return retryable(
                &inner,
                "too many updates; slow down and they will be accepted",
                "rate",
                false,
            );
        }

        if inner.log_bytes() >= self.config.log_quota_bytes as u64 {
            return retryable(
                &inner,
                "this document's log is at its quota and is waiting to be compacted",
                "log_quota",
                false,
            );
        }
        // What this batch will cost the deployment if it is accepted: its
        // payload and the framing the row will spend on it.
        let charge = bytes.len().saturating_add(frame::overhead(peer_key));
        // The per-document ceiling, on the charge rather than the payload.
        // An empty buffer always admits one update whatever it weighs
        // (max_pending_charge), or a single maximum-size update would be
        // refused forever by its own framing.
        if !inner.buffer.is_empty()
            && inner.charged_bytes.saturating_add(charge) > BUFFER_CEILING_BYTES
        {
            return retryable(
                &inner,
                "sync_delayed: this server cannot save work right now",
                "document_buffer",
                true,
            );
        }
        if self.gap_check.load(std::sync::atomic::Ordering::Relaxed)
            && !covers(&inner.head_vector, &header.partial_start_vv)
        {
            return Ingested::Gap {
                vector: inner.head_vector.encode(),
            };
        }

        // The deployment-wide ceiling, taken BEFORE the
        // update is accepted into the document. Order matters and is the
        // whole of what makes this a memory bound rather than a memory
        // report: the charge is held first, and only a charge that was
        // granted goes on to move the head, append to the buffer, import
        // into the cache or relay to anybody.
        //
        // A refusal here leaves this document exactly as it was. The rate
        // token spent above is not given back, which is deliberate: the
        // allowance bounds attempts, and an attempt was made.
        let charge = match self.pending.try_retain(charge as u64) {
            Ok(charge) => charge,
            Err(_) => {
                return retryable(
                    &inner,
                    "sync_delayed: this deployment is holding all the unsaved work it can",
                    "pending_budget",
                    true,
                );
            }
        };

        let durable_charge = charge
            .bytes()
            .saturating_add(frame::ROW_HEADER_BYTES as u64) as i64;
        // Durable quota, reserved BEFORE the batch is accepted and relayed so
        // that no other consumer can take the space and make the flush fail
        // later. The reservation is one row held in chunks: a batch that fits
        // the headroom already reserved is consumed in memory, and only a
        // batch that outgrows it costs a PostgreSQL transaction -- one per
        // 64 KiB of typing, not one per keystroke. The chunk is asked for in
        // full; if the quota cannot fit it, the row grows by exactly the
        // shortfall, so a batch is refused only when it genuinely does not
        // fit, as it would be with a reservation per batch.
        let headroom = inner.reserved.saturating_sub(inner.durable_buffered);
        if headroom < durable_charge {
            let minimum = durable_charge - headroom;
            match self
                .catalog
                .reserve_log_bytes(
                    self.document_id,
                    inner.reservation_key,
                    LOG_RESERVATION_CHUNK.max(minimum),
                    minimum,
                )
                .await
            {
                Ok(total) => inner.reserved = total,
                // The reservation could not get its locks in time, which
                // happens while a flush elsewhere is stalled behind a slow
                // database. Nothing was reserved or accepted; the client
                // keeps the edit and resends it. It is back pressure from
                // the deployment, not misbehaviour, so it is exempt from the
                // consecutive-refusal close (`pressure`).
                Err(postgres::Error::Busy) => {
                    return retryable(
                        &inner,
                        "the server is busy saving; this edit will be sent again",
                        "storage_busy",
                        true,
                    );
                }
                Err(_) => {
                    return retryable(
                        &inner,
                        "this account's storage is full",
                        "storage_quota",
                        false,
                    );
                }
            }
        }
        inner.durable_buffered = inner.durable_buffered.saturating_add(durable_charge);

        // A warm document grows synchronously below. Extend its reservation
        // before importing; if the budget cannot cover the growth, evict
        // this cache and leave the accepted update in the buffer for a
        // properly reserved cold build later.
        let wanted = estimate(
            inner
                .log_bytes()
                .saturating_add(inner.buffer_bytes as u64)
                .saturating_add(bytes.len() as u64),
            self.budget.expansion(),
        );
        let cache_growth_failed = inner
            .cache
            .as_mut()
            .is_some_and(|cache| cache.reservation.try_grow_to(wanted).is_err());
        if cache_growth_failed {
            inner.cache = None;
            inner.projection = None;
        }

        inner.head_vector.merge(&header.partial_end_vv);
        let now = tokio::time::Instant::now();
        if inner.oldest_arrival.is_none() {
            inner.oldest_arrival = Some(now);
        }
        inner.last_arrival = Some(now);
        inner.buffer_bytes = inner.buffer_bytes.saturating_add(bytes.len());
        inner.charged_bytes = inner.charged_bytes.saturating_add(charge.bytes() as usize);
        if let Some(cache) = &inner.cache {
            // Opportunistic: a warm entry stays at head so a projection is
            // free. A failure is not the sender's problem -- the bytes are
            // accepted and about to be buffered -- so the entry is dropped
            // and rebuilt rather than the update refused.
            if cache.doc.import(&bytes).is_err() {
                inner.cache = None;
            }
            inner.projection = None;
        }
        relay(&mut inner, Some(socket), &bytes);
        // Moved into the buffer rather than cloned into it. `ingest` owns
        // these bytes; keeping a second copy alive only until the end of the
        // call doubled what a keystroke costs, and the import and the relay
        // above are the only readers that needed the original. Both run
        // first, under the same lock, so nothing observes a different order.
        inner.buffer.push(Pending {
            peer_key: peer_key.to_string(),
            client_seq,
            bytes,
            end: header.partial_end_vv,
            // Moved, not copied: the charge taken above now belongs to these
            // bytes and is released when they are retired or the sequencer
            // holding them is dropped.
            charge,
            durable_charge,
            durable_key,
            durable_digest: digest,
        });
        self.note_source_changed(&mut inner);
        Ingested::Accepted
    }

    /// Gives back the durable quota this sequencer reserved and no flush has
    /// consumed, by deleting its reservation row. Does nothing while batches
    /// are buffered: they still own their share of the row. Called when the
    /// document goes idle and at shutdown, so an idle document holds no
    /// quota. A failure is logged and leaves the row, and the in-memory
    /// headroom, as they were: the row is still real, and a crash or restart
    /// clears it (`clear_stale_pending_log_reservations`).
    /// Returns whether the sequencer now holds nothing, so a caller that
    /// means to drop it can tell a failed release (false) from a done one.
    pub async fn release_reservation(&self) -> bool {
        let mut inner = self.inner.lock().await;
        if !inner.buffer.is_empty() {
            return false;
        }
        // No early return on `reserved <= 0`: after a flush whose reply was
        // lost the copy is set to zero, an underestimate, while the row may
        // still hold bytes. Deleting a row that is already gone is harmless.
        match self
            .catalog
            .release_log_reservation(self.document_id, inner.reservation_key)
            .await
        {
            Ok(()) => {
                inner.reserved = 0;
                true
            }
            Err(error) => {
                tracing::warn!(
                    "could not release the log reservation of {}: {error}",
                    self.slug
                );
                false
            }
        }
    }

    /// Whether a flush is due, and why. The sequencer keeps no timer of its
    /// own: a document nobody is touching should cost nothing, and the
    /// caller's housekeeping sweep already runs.
    pub async fn flush_due(&self) -> Option<FlushReason> {
        let inner = self.inner.lock().await;
        if inner.buffer.is_empty() {
            return None;
        }
        if inner.buffer_bytes >= FLUSH_TRIGGER_BYTES {
            return Some(FlushReason::Bytes);
        }
        if inner
            .oldest_arrival
            .is_some_and(|at| at.elapsed() >= FLUSH_MAX_AGE)
        {
            return Some(FlushReason::MaxAge);
        }
        if inner
            .last_arrival
            .is_some_and(|at| at.elapsed() >= FLUSH_QUIET)
        {
            return Some(FlushReason::Quiet);
        }
        None
    }

    /// Re-ask for a compaction that is still due.
    ///
    /// `flush` and `command_reporting_replay` ask the moment the counters
    /// cross. A full worker queue coalesces the wake-up into the worker's
    /// durable rescan, so a document that is resident but no longer edited
    /// still gets recovered without relying on another edit or a restart.
    /// This is the event that is left: the sweep itself, rate limited by
    /// `COMPACTION_RECHECK_INTERVAL`.
    ///
    /// One lock and an integer compare, no query, so §14.2's idle gate is
    /// untouched (`idle_deployment_issues_no_queries_beyond_the_lease_keepalive`).
    pub async fn recheck_compaction(&self) {
        let mut inner = self.inner.lock().await;
        if !inner.compaction_due(self.catalog.compaction_thresholds()) {
            return;
        }
        if inner
            .last_compaction_ask
            .is_some_and(|at| at.elapsed() < COMPACTION_RECHECK_INTERVAL)
        {
            return;
        }
        // Stamped only when there is a worker to ask. Before the handle is
        // wired there is nothing to rate limit, and stamping anyway would
        // make the first real sweep after startup wait out the interval.
        let Some(handle) = self.compaction.get() else {
            return;
        };
        inner.last_compaction_ask = Some(Instant::now());
        drop(inner);
        handle.ask(crate::storage::worker::Task::Compact(self.document_id));
    }

    /// §5.1. One transaction writing one row, then acknowledgements.
    ///
    /// The buffer is snapshotted under the lock and the lock released for the
    /// round trip, so relay continues while the row is written. Returns the
    /// sequence written, or `None` when there was nothing to write.
    pub async fn flush(&self, reason: FlushReason) -> Result<Option<i64>> {
        let _transaction = self.transaction.lock().await;
        let guaranteed_scratch = if matches!(
            reason,
            FlushReason::Shutdown | FlushReason::Barrier | FlushReason::AuthorityRevoked
        ) {
            Some(
                self.pending
                    .reserve_scratch(super::pending::scratch_for(max_row_bytes(
                        self.config.log_quota_bytes,
                    ) as u64))
                    .await
                    .map_err(|_| SequencerError::Busy)?,
            )
        } else {
            None
        };
        let (
            take,
            reservation_key,
            reserved_bytes,
            acknowledged,
            encoded,
            mut scratch,
            vector,
            expected,
            identity,
            file_count,
        ) = {
            let mut inner = self.inner.lock().await;
            // §10: once fenced, this sequencer's view of the log can never
            // be made durable again by writing more to it. Fail fast rather
            // than round-tripping to PostgreSQL only to be told the same
            // thing again.
            inner.writable()?;
            let take = inner.buffer.len();
            if take == 0 {
                return Ok(None);
            }
            // The row about to be built, and the copy the
            // driver will make of it on the way to the wire, are reserved
            // BEFORE either exists. The size is known exactly rather than
            // estimated: a row is one version byte over the buffer's own
            // charge, which is what `charge_of` already holds.
            //
            // A refusal here is a deferral and nothing more. The buffer is
            // untouched, its charges stand, and the next housekeeping pass
            // -- one second later -- asks again. It cannot be a deadlock:
            // scratch is a separate pool that `ingest` never spends, and the
            // configuration is refused unless it can hold one maximum-size
            // row (`Configuration::validate_pending`).
            let row_bytes = frame::ROW_HEADER_BYTES.saturating_add(inner.charge_of(take)) as u64;
            let scratch = match guaranteed_scratch.map(Ok).unwrap_or_else(|| {
                self.pending
                    .try_scratch(super::pending::scratch_for(row_bytes))
            }) {
                Ok(scratch) => scratch,
                Err(_) => {
                    tracing::warn!(
                        "deferring the flush of {}: no persistence scratch right now",
                        self.slug
                    );
                    return Err(SequencerError::Busy);
                }
            };
            // Computed on its own line: it takes `inner` mutably, which the
            // tuple below would otherwise have to share with its borrows.
            let file_count = self.file_count_of(&mut inner);
            (
                take,
                inner.reservation_key,
                inner.buffer[..take]
                    .iter()
                    .map(|pending| pending.durable_charge)
                    .fold(0_i64, i64::saturating_add),
                inner.ack_prefix(take),
                inner.encode_prefix(take),
                scratch,
                inner.vector_through(take),
                inner.next_sequence - 1,
                self.identity_of(&inner),
                file_count,
            )
        };

        let driver_scratch =
            scratch.split(super::pending::driver_scratch_for(encoded.len() as u64));
        let (written, remaining) = match self
            .catalog
            .flush_log_row(
                self.document_id,
                FlushRow {
                    expected_update_sequence: expected,
                    update_bytes: &encoded,
                    vector: &vector.encode(),
                    source_format: identity.as_deref(),
                    file_count,
                },
                reservation_key,
                reserved_bytes,
                driver_scratch,
            )
            .await
        {
            Ok(sequence) => sequence,
            Err(error) => match self
                .resolve_ambiguous_flush(expected, &vector.encode(), error)
                .await
            {
                // The response was lost, so what the row holds now is not
                // known. Zero is the safe underestimate: the next ingest
                // reserves afresh and learns the real total.
                Ok(sequence) => (sequence, None),
                Err(SequencerError::Fenced(why)) => {
                    self.close_fenced(why.clone()).await;
                    return Err(SequencerError::Fenced(why));
                }
                Err(other) => return Err(other),
            },
        };

        let row_bytes = encoded.len();
        // The row has reached storage and nothing reads these bytes again.
        // Dropped here rather than at the end of the function so the scratch
        // is back in the pool before the acknowledgements go out.
        drop(encoded);
        drop(scratch);
        let mut inner = self.inner.lock().await;
        let reserved_after = (reserved_bytes > 0).then(|| remaining.unwrap_or(0));
        inner.retire(
            take,
            written,
            vector,
            row_bytes,
            reserved_bytes,
            reserved_after,
        );
        let compaction_due = inner.compaction_due(self.catalog.compaction_thresholds());
        acknowledge(&mut inner, &acknowledged);
        notify_durable(&mut inner);
        // A digest the coalescing window suppressed goes out on the flush,
        // which is the floor §4.5 promises a reader.
        if inner.source_changed_owed {
            self.emit_source_changed(&mut inner);
        }
        tracing::debug!(
            "flushed {} batches for {} as row {written} ({reason:?})",
            acknowledged.len(),
            self.slug
        );
        drop(inner);

        // §8.4's first sentence. This is the only thing that schedules
        // compaction during ordinary editing: the scan of §8.6 runs once, at
        // startup, and nothing polls afterwards. Without it a log grows
        // until §9.1's quota refuses updates with "waiting to be compacted"
        // and nothing ever compacts it, which is a document that can never
        // be written to again.
        //
        // Asked here rather than from the housekeeping sweep so that no
        // clock is involved: the moment a row lands is the moment the
        // counters can cross, and a deployment with nothing resident asks
        // nothing because nothing flushes. The queue is bounded and drops
        // what it cannot take, which is why this is safe to ask on every
        // flush once over the line: the durable counters still say so, and
        // the next flush -- or the next startup scan -- asks again.
        if compaction_due {
            if let Some(handle) = self.compaction.get() {
                handle.ask(crate::storage::worker::Task::Compact(self.document_id));
            }
        }
        Ok(Some(written))
    }

    /// §5.1, ambiguous outcome. If the database response was lost the row may
    /// have committed anyway, and writing it again would duplicate it.
    async fn resolve_ambiguous_flush(
        &self,
        expected: i64,
        attempted: &[u8],
        error: postgres::Error,
    ) -> Result<i64> {
        let current = match self.catalog.log_sequence(self.document_id).await {
            Ok(current) => current,
            // The re-read failed too, so nothing is known. Retry is the safe
            // answer: the sequence check in the flush refuses a duplicate.
            Err(_) => return Err(error.into()),
        };
        if current == expected {
            // Nothing was written. Retry later with the same buffer.
            return Err(error.into());
        }
        if current != expected + 1 {
            return Err(SequencerError::Fenced(format!(
                "the log is at {current} and this server expected {expected}"
            )));
        }
        // The sequence advanced by exactly one -- but that alone does NOT
        // mean it advanced because of THIS write. A semantic command's
        // transaction writes a row the same way, and if its own commit
        // response was lost the sequencer's `next_sequence` is a row behind
        // reality; the next flush then computes the same `expected`, is
        // refused, lands here, sees `expected + 1`, and would conclude its
        // own write had committed. It would then retire batches that are
        // nowhere in the log and acknowledge them to their authors as
        // durable, which is silent loss of somebody's work from a single
        // dropped network response.
        //
        // So the row itself is asked. Its `vector` is exactly what this
        // flush tried to write, and it is written once and never updated,
        // so comparing them is decisive.
        let rows = match self
            .catalog
            .log_rows(self.document_id, expected, Some(expected + 1))
            .await
        {
            Ok(rows) => rows,
            Err(_) => return Err(error.into()),
        };
        match rows.first() {
            Some(row) if row.vector == attempted => Ok(expected + 1),
            Some(_) => Err(SequencerError::Fenced(
                "another writer holds this document's log".into(),
            )),
            None => Err(error.into()),
        }
    }

    /// The format this flush stamps on the document row, taken from the file
    /// the project opens on, when a warm cache can say it without a build. A
    /// cold document leaves it alone: the row still holds what the last
    /// flush said.
    fn identity_of(&self, inner: &Inner) -> Option<String> {
        let cache = inner.cache.as_ref()?;
        let opening = librepaper_document::document::session::opening_path(&cache.doc)?;
        let format = librepaper_document::document::render::document_format(&opening)?;
        Some(format.to_string())
    }

    /// The count the listing shows: the placed files of the projection.
    /// Retained texts with refused extensions are not files, so they are not
    /// counted. A cold document yields `None` and the row is left alone, the
    /// same as `identity_of`. The projection is cached on `inner` so a flush
    /// does not project twice.
    fn file_count_of(&self, inner: &mut Inner) -> Option<i32> {
        let cache = inner.cache.as_ref()?;
        if inner.projection.is_none() {
            inner.projection = Some(Arc::new(
                librepaper_document::document::projection::project(
                    &cache.doc,
                    &librepaper_document::document::paths::rules(&self.config),
                ),
            ));
        }
        let projection = inner.projection.as_ref()?;
        i32::try_from(projection.projection.files.len()).ok()
    }

    // -- section 6: join -------------------------------------------------

    /// Registers a subscriber and computes its reply in one step, so no batch
    /// falls between the reply and the first relay (§6.2).
    pub async fn join(
        &self,
        socket: u64,
        role: SubscriberClass,
        peer_key: &str,
        tx: Sender,
        client_vector: Option<&[u8]>,
    ) -> Result<Joined> {
        let client = match client_vector {
            Some(bytes) if !bytes.is_empty() => decode_vector(bytes)?,
            _ => VersionVector::default(),
        };
        // Neither step needs a document (§6.2). Reading the coverage is I/O
        // and cannot be done under `inner`, so this holds the TRANSACTION
        // gate for the whole join instead: no flush and no command can
        // interleave, which is what makes the coverage read still true when
        // the reply is assembled.
        //
        // An earlier version took no gate and reasoned that a row written
        // meanwhile would reach this subscriber by relay, because
        // registration and the reply happen together under `inner`. That
        // was wrong, and wrong in the direction that loses data. A flush
        // DRAINS the batches it writes out of the buffer. So a row flushed
        // between the coverage read and the lock is in neither place: not
        // in the stale coverage list this join scans, and no longer in the
        // buffer the reply carries. The client would be handed a `vector`
        // that claims those operations and none of their bytes, and §6.2
        // step 6 has it trust that vector as the baseline for its own
        // catch-up export -- so it would believe itself synced and never
        // ask again. Nothing would resend them.
        //
        // Ingest is deliberately NOT blocked by this gate: a batch that
        // arrives during a join stays in the buffer and the reply carries
        // it, which is correct, and typing must not wait on somebody else's
        // reconnect.
        let _gate = self.transaction.lock().await;
        let coverage = self.catalog.log_coverage(self.document_id).await?;

        // Step 2: the earliest row the client does not cover, scanning
        // stored vectors backwards from the head.
        let mut first_uncovered: Option<i64> = None;
        for row in coverage.iter().rev() {
            if covers(&client, &decode_vector(&row.vector)?) {
                break;
            }
            first_uncovered = Some(row.update_sequence);
        }

        let mut inner = self.inner.lock().await;
        inner.writable()?;
        inner.subscribers.insert(
            socket,
            Subscriber {
                tx,
                role,
                peer_key: peer_key.to_string(),
            },
        );
        let vector = inner.head_vector.encode();
        let durable_vector = inner.log_vector.encode();
        // A document with no base is covered by definition: there is nothing
        // under the rows. A base whose vector is empty is a different thing
        // and must NOT read as covered -- every vector covers the empty one,
        // so the test would pass for every client and a cold join would be
        // answered with rows alone, on top of a base it never received. That
        // cannot happen through `activate_log_base`, which writes the vector
        // compaction proved (§8.4 step 4), but the failure mode is silent
        // data loss and the guard costs one comparison.
        let base_covered = match (inner.has_base, inner.base_vector.is_empty()) {
            (false, _) => true,
            (true, true) => false,
            (true, false) => covers(&client, &inner.base_vector),
        };
        let buffer: Vec<Vec<u8>> = inner
            .buffer
            .iter()
            .map(|pending| pending.bytes.clone())
            .collect();
        let base_bytes = inner.base_bytes;
        drop(inner);

        let mut batches: Vec<Vec<u8>> = Vec::new();
        // A client that does not cover the base is sent every row, because
        // the base it is about to import ends before the first of them.
        let from = if base_covered {
            first_uncovered
        } else {
            coverage.first().map(|row| row.update_sequence)
        };
        if let Some(from) = from {
            for row in self
                .catalog
                .log_rows(self.document_id, from - 1, None)
                .await?
            {
                for batch in frame::decode(&row.update_bytes)
                    .map_err(|error| SequencerError::Loro(error.to_string()))?
                {
                    batches.push(batch.bytes);
                }
            }
        }
        batches.extend(buffer);

        let base = if base_covered {
            None
        } else {
            let estimate =
                super::budget::estimate(base_bytes, super::budget::BUILD_TRANSIENT_EXPANSION);
            let mut transient_reservation = self
                .budget
                .reserve(estimate, RESERVE_PATIENCE)
                .await
                .map_err(|Busy| SequencerError::Busy)?;
            let (encoded, expanded) = self.read_base().await?;
            if expanded > transient_reservation.bytes() {
                // Released before asking for more, so that two readers never
                // wait on each other's smaller reservation.
                drop(transient_reservation);
                transient_reservation = self
                    .budget
                    .reserve(expanded, RESERVE_PATIENCE)
                    .await
                    .map_err(|Busy| SequencerError::Busy)?;
            }
            let base_result = expand_base(&encoded, expanded)?;
            drop(transient_reservation);
            Some(base_result)
        };
        Ok(Joined {
            vector,
            durable_vector,
            base,
            batches,
            from_rows: base_covered && first_uncovered.is_some(),
        })
    }

    /// Whether this was the last subscriber, which is one of the flush
    /// triggers in §5 step 6.
    pub async fn unsubscribe(&self, socket: u64) -> bool {
        let mut inner = self.inner.lock().await;
        inner.subscribers.remove(&socket);
        inner.subscribers.is_empty()
    }

    pub async fn subscribers(&self) -> usize {
        self.inner.lock().await.subscribers.len()
    }

    pub async fn editors(&self) -> usize {
        self.inner
            .lock()
            .await
            .subscribers
            .values()
            .filter(|subscriber| subscriber.role == SubscriberClass::Editor)
            .count()
    }

    /// Sends one frame to every subscriber of a role, except one.
    pub async fn broadcast(
        &self,
        role: Option<SubscriberClass>,
        skip: Option<u64>,
        payload: &serde_json::Value,
    ) {
        // One shared buffer for every recipient; cloning it is a reference
        // count, not a copy of the text.
        let frame = Outgoing::shared_text(payload.to_string());
        let mut inner = self.inner.lock().await;
        fan_out(&mut inner, false, |id, subscriber| {
            let wanted = Some(id) != skip && role.is_none_or(|wanted| wanted == subscriber.role);
            wanted.then(|| frame.clone())
        });
    }

    // -- section 7: semantic commands ------------------------------------

    /// §7, all five steps.
    ///
    /// The lock is held from step 1 to step 5, so nothing the command was
    /// evaluated against can move underneath it: the state the row captured
    /// is the state the command saw, because no ingest interleaved.
    pub async fn command<C: Command>(
        &self,
        authority: &Authority,
        command: &mut C,
    ) -> std::result::Result<C::Output, CommandError> {
        self.command_reporting_replay(authority, command)
            .await
            .map(|(output, _)| output)
    }

    /// The recorded result of a command that already happened, or `None`.
    /// It runs only the command's step 0 and commits nothing, so a caller can
    /// answer a retry without admitting new work.
    pub async fn recorded_result<C: Command>(
        &self,
        command: &mut C,
    ) -> std::result::Result<Option<C::Output>, CommandError> {
        let _transaction = self.transaction.lock().await;
        command.replay().await
    }

    /// [`Self::command`], and also whether §7.2's retry record answered it
    /// instead of a fresh commit.
    ///
    /// Callers that speak to a client over a request/response protocol want
    /// this: the whole point of the retry contract is that a client whose
    /// response was lost can ask again and be told its first attempt
    /// landed. A caller told only the result cannot tell that apart from
    /// having just made a second change, and the MCP surface used to say
    /// `"replay": false` unconditionally, which is a lie on exactly the
    /// request the contract exists for.
    pub async fn command_reporting_replay<C: Command>(
        &self,
        authority: &Authority,
        command: &mut C,
    ) -> std::result::Result<(C::Output, bool), CommandError> {
        let _transaction = self.transaction.lock().await;

        // 0. Has this already happened? §7.2's retry record is checked
        //    before the lock is taken and before anything is prepared,
        //    because preparing a second copy of the edit and writing the row
        //    that carries it is exactly what a retry must not do.
        if let Some(recorded) = command.replay().await? {
            return Ok((recorded, true));
        }

        // 1a. Whatever relational state the synchronous `evaluate` will need,
        //     read now that the lock is held rather than by the caller before
        //     it was.
        command.load().await?;

        let mut inner = self.inner.lock().await;

        // §10: a fenced sequencer refuses commands the same as ingest, for
        // the same reason -- nothing it writes now can become durable.
        if let Some(why) = &inner.fenced {
            return Err(CommandError::Sequencer(SequencerError::Fenced(why.clone())));
        }

        // 1. Materialize head.
        if let Some(why) = &inner.unreadable {
            return Err(CommandError::Sequencer(SequencerError::Unreadable(
                why.clone(),
            )));
        }
        if inner.cache.is_none() {
            let cache = self.build(&mut inner).await?;
            inner.cache = Some(cache);
        }
        if inner.projection.is_none() {
            let projected = {
                let cache = inner.cache.as_ref().expect("a cache was just built");
                Arc::new(librepaper_document::document::projection::project(
                    &cache.doc,
                    &librepaper_document::document::paths::rules(&self.config),
                ))
            };
            inner.projection = Some(projected);
        }

        // 2 and 3. Evaluate against head, and prepare any source.
        //
        // The estimate is `inner`'s, computed before the cache reference is
        // taken below, on the same formula `build` and `with_fork_at` use:
        // a fork of this document is expected to cost what the resident
        // document itself is estimated to cost (§9.2).
        let estimate = inner.resident_estimate(self.budget.expansion());
        let prepared = {
            let cache = inner.cache.as_ref().expect("a cache is resident");
            let head = Head {
                doc: &cache.doc,
                rules_owner: &self.config,
                vector: inner.head_vector.clone(),
                frontier: cache.doc.oplog_frontiers(),
                projection: inner.projection.clone().expect("a projection is resident"),
                budget: self.budget.clone(),
                estimate,
            };
            let prepared = command.evaluate(&head)?;
            (prepared, head.frontier.encode(), head.digest())
        };
        let (prepared, before_frontier, before_digest) = prepared;

        // 3. Assemble the row: the buffer as it stands, plus the prepared
        //    batch. The buffer itself is not modified.
        let take = inner.buffer.len();
        let mut acknowledged = inner.ack_prefix(take);
        let mut vector = inner.vector_through(take);
        // What this row will weigh, before it exists. The
        // buffered prefix is charged already and its size is known exactly;
        // the prepared batch is not in the buffer and so has to be added,
        // framing and all.
        let mut row_bytes = frame::ROW_HEADER_BYTES.saturating_add(inner.charge_of(take));
        if let Some(source) = &prepared {
            vector.merge(&source.end);
            acknowledged.push((self.deployment_peer_key.clone(), source.client_seq));
            row_bytes = row_bytes
                .saturating_add(frame::overhead(&self.deployment_peer_key))
                .saturating_add(source.batch.len());
        }
        // Reserved before the row is encoded, and refused through §7's
        // ordinary precondition failure -- which runs before the transaction
        // is opened, so nothing is rolled back and no effect was committed.
        // `Conflict` is what every other temporary refusal inside a command
        // uses (`Head::prepare`'s own memory refusal included), and it is
        // what the caller already turns into a retryable answer.
        let scratch = self
            .pending
            .try_scratch(super::pending::scratch_for(row_bytes as u64))
            .map_err(|_| {
                CommandError::Conflict(
                    "this deployment is holding all the unsaved work it can; retry".to_string(),
                )
            })?;
        let expected = inner.next_sequence - 1;
        let identity = self.identity_of(&inner);
        let file_count = self.file_count_of(&mut inner);

        // The connection owns scratch through commit, rollback or cancellation.
        let mut connection = self.catalog.persistence_connection(scratch).await?;
        // 4. Transact.
        let mut tx = self
            .catalog
            .begin_document_command(
                &mut connection,
                self.document_id,
                authority,
                command.authority(),
            )
            .await?;
        // The row itself, built once. The buffered prefix is encoded straight
        // out of the buffer, the prepared batch appended to it: no
        // intermediate `Vec<Batch>` copying every payload, and -- unlike
        // before -- no second `frame::encode` of the same batches after the
        // commit just to learn the row's length. The length is `encoded.len()`
        // and was already known from the reservation above.
        let encoded = if acknowledged.is_empty() {
            Vec::new()
        } else {
            frame::encode_slices(
                inner.buffer[..take]
                    .iter()
                    .map(|pending| {
                        (
                            pending.peer_key.as_str(),
                            pending.client_seq,
                            pending.bytes.as_slice(),
                        )
                    })
                    .chain(prepared.iter().map(|source| {
                        (
                            self.deployment_peer_key.as_str(),
                            source.client_seq,
                            source.batch.as_slice(),
                        )
                    })),
            )
        };
        let row_bytes = encoded.len();
        // The buffered prefix's share of the reservation row. The row this
        // command writes consumes it in the same transaction, exactly as an
        // ordinary flush does.
        let reserved_bytes = if acknowledged.is_empty() {
            0
        } else {
            inner.buffer[..take]
                .iter()
                .map(|pending| pending.durable_charge)
                .fold(0_i64, i64::saturating_add)
        };
        let source_sequence = if acknowledged.is_empty() {
            expected
        } else {
            let written = self
                .catalog
                .insert_log_row(
                    &mut tx,
                    self.document_id,
                    FlushRow {
                        expected_update_sequence: expected,
                        update_bytes: &encoded,
                        vector: &vector.encode(),
                        source_format: identity.as_deref(),
                        file_count,
                    },
                    inner.reservation_key,
                    reserved_bytes,
                )
                .await?;
            written
        };
        // Attribute the peers this command wrote, in the same transaction as
        // the row that carries them, so an attribution exists exactly when the
        // source it describes does. Browser batches are attributed on the
        // websocket path instead.
        if let Some(command_source) = &prepared {
            // The link digest is recorded only for automation writes, which
            // is where an agent token presents itself. A browser link names a
            // share, not a person, so its digest is left out.
            let link_hash = match (&authority.link_hash, authority.automation) {
                (Some(hash), true) => Some(hash.as_slice()),
                _ => None,
            };
            // The model label is recorded only alongside an agent link hash,
            // so only automation writes carry one.
            let label = if link_hash.is_some() {
                authority.agent_label.as_str()
            } else {
                ""
            };
            PostgresCatalog::record_document_peers_tx(
                &mut tx,
                self.document_id,
                &super::peers::peers_in_update(&command_source.batch),
                authority.account_id,
                link_hash,
                label,
            )
            .await?;
        }
        let evidence = Evidence {
            source_sequence,
            vector: vector.encode(),
            before_frontier,
            before_digest,
            after_frontier: prepared
                .as_ref()
                .map(|source| source.after_frontier.encode()),
            after_digest: prepared.as_ref().map(|source| source.after_digest.clone()),
        };
        let outcome = command.transact(&mut tx, &evidence).await;
        let outcome = match outcome {
            Ok(outcome) => outcome,
            Err(error) => {
                // 5, the failure half. Nothing between step 1 and here
                // changed the buffer or the cache, so there is nothing to put
                // back: the prepared batch is dropped with the transaction.
                let _ = tx.rollback().await;
                return Err(error);
            }
        };
        tx.commit().await?;
        // The row has reached storage and nothing reads these bytes again.
        // Released here rather than at the end of the call, so the scratch is
        // back in the pool before the relay and the acknowledgements. On
        // every other exit -- a precondition failure, a rollback, a
        // cancelled future -- the same bytes are released by `Drop` instead.
        drop(encoded);
        connection.complete();
        drop(connection);

        // 5. Retire the flushed batches, install the prepared batch, relay
        //    it, and acknowledge.
        //
        // `row_bytes` is the length of the row written above, kept from the
        // one encoding rather than recomputed. It used to re-encode the whole
        // batch list here purely to measure it -- a second full copy of every
        // buffered payload, allocated after the transaction had already
        // committed, for a number the first encoding knew.
        let wrote_a_row = !acknowledged.is_empty();
        if wrote_a_row {
            inner.retire(
                take,
                source_sequence,
                vector,
                row_bytes,
                reserved_bytes,
                None,
            );
        }
        if let Some(source) = &prepared {
            inner.head_vector.merge(&source.end);
            if let Some(cache) = &inner.cache {
                if cache.doc.import(&source.batch).is_err() {
                    inner.cache = None;
                }
            }
            inner.projection = if inner.cache.is_some() {
                Some(source.after_projection.clone())
            } else {
                None
            };
            relay(&mut inner, None, &source.batch);
            self.note_source_changed(&mut inner);
        }
        acknowledge(&mut inner, &acknowledged);
        if wrote_a_row {
            notify_durable(&mut inner);
        }
        let compaction_due = inner.compaction_due(self.catalog.compaction_thresholds());
        drop(inner);

        // §8.4, the same trigger `flush` carries and for the same reason: a
        // command's row is a row. A document edited only by commands -- an
        // agent patching it, a restore, a tracked pass -- may never
        // reach an ordinary flush, and its backlog would then cross the
        // threshold with nothing watching.
        if compaction_due {
            if let Some(handle) = self.compaction.get() {
                handle.ask(crate::storage::worker::Task::Compact(self.document_id));
            }
        }
        Ok((outcome, false))
    }

    // -- sections 4.3 and 9: the cache ----------------------------------

    /// The projection at head, building a cache entry if there is not one.
    pub async fn projection(
        &self,
    ) -> Result<Arc<librepaper_document::document::projection::Projected>> {
        let mut inner = self.inner.lock().await;
        inner.readable()?;
        if let Some(projection) = &inner.projection {
            return Ok(projection.clone());
        }
        if inner.cache.is_none() {
            let cache = self.build(&mut inner).await?;
            inner.cache = Some(cache);
        }
        let projected = {
            let cache = inner.cache.as_ref().expect("a cache was just built");
            Arc::new(librepaper_document::document::projection::project(
                &cache.doc,
                &librepaper_document::document::paths::rules(&self.config),
            ))
        };
        inner.projection = Some(projected.clone());
        Ok(projected)
    }

    /// The projection at a named frontier: a fork of the entry, discarded
    /// after use (§4.3).
    pub async fn projection_at(
        &self,
        frontier: &Frontiers,
    ) -> Result<librepaper_document::document::projection::Projected> {
        self.with_fork_at(frontier, |fork| {
            librepaper_document::document::projection::project(
                fork,
                &librepaper_document::document::paths::rules(&self.config),
            )
        })
        .await
    }

    /// The projection at a frontier with each text's pending suggestions
    /// undone, read from the same fork. The tree keeps the digests of the
    /// stored texts.
    pub async fn projection_at_unsuggested(
        &self,
        frontier: &Frontiers,
    ) -> Result<librepaper_document::document::projection::Projected> {
        self.with_fork_at(frontier, |fork| {
            let mut projected = librepaper_document::document::projection::project(
                fork,
                &librepaper_document::document::paths::rules(&self.config),
            );
            librepaper_document::document::track::unsuggest_texts(fork, &mut projected);
            projected
        })
        .await
    }

    /// A document as it stood at a cut, for as long as the closure runs.
    /// The fork reserves the parent's estimate and is discarded after use.
    pub async fn with_fork_at<T>(
        &self,
        frontier: &Frontiers,
        read: impl FnOnce(&LoroDoc) -> T,
    ) -> Result<T> {
        let mut inner = self.inner.clone().lock_owned().await;
        inner.readable()?;
        if inner.cache.is_none() {
            let cache = self.build(&mut inner).await?;
            inner.cache = Some(cache);
        }
        let fork_estimate = inner.resident_estimate(self.budget.expansion());
        let reservation = self
            .budget
            .reserve(fork_estimate, RESERVE_PATIENCE)
            .await
            .map_err(|Busy| SequencerError::Busy)?;
        let cache = inner.cache.as_ref().expect("a cache was just built");
        match try_historical_fork_at(&cache.doc, frontier) {
            Ok(Some(fork)) => return Ok(read(&fork)),
            Ok(None) => {}
            Err(error) => {
                // A shallow document has no history before its root.
                if cache.doc.is_shallow() {
                    return Err(SequencerError::Trimmed);
                }
                // A failed checkout and failed reattach can leave the head
                // unable to apply later imports to its visible state.
                if cache.doc.is_detached()
                    || cache.doc.state_frontiers() != cache.doc.oplog_frontiers()
                {
                    inner.cache = None;
                    inner.projection = None;
                }
                return Err(SequencerError::Loro(error.to_string()));
            }
        }

        let transient_estimate = inner.resident_estimate(super::budget::BUILD_TRANSIENT_EXPANSION);
        let transient = self
            .budget
            .reserve(transient_estimate, RESERVE_PATIENCE)
            .await
            .map_err(|Busy| SequencerError::Busy)?;
        let turn = super::admission::heavy().await;
        let frontier = frontier.clone();
        // Keep the source cache locked and both reservations live even if
        // the waiting request is cancelled during the blocking replay.
        let (fork, _inner, _reservation) = tokio::task::spawn_blocking(move || {
            let _turn = turn;
            let _transient = transient;
            let cache = inner.cache.as_ref().expect("a cache was just built");
            let fork = replay_historical_fork(&cache.doc, &frontier)?;
            Ok::<_, LoroError>((fork, inner, reservation))
        })
        .await
        .map_err(|error| SequencerError::Loro(error.to_string()))?
        .map_err(|error| SequencerError::Loro(error.to_string()))?;
        Ok(read(&fork))
    }

    /// The head document *and* its projection, under one acquisition of the
    /// lock.
    ///
    /// A caller that wanted both asked for them separately, and the two
    /// answers were about two different moments: an edit landing between the
    /// `projection()` call and the `with_head` call gave a caller a digest
    /// naming one revision and text from another, which is exactly the
    /// mismatch a stale-selection check exists to catch and would instead
    /// have caused. Holding the lock across both also means the projection
    /// is built once and cached, rather than recomputed per comment page.
    pub async fn with_projected_head<T>(
        &self,
        read: impl FnOnce(&LoroDoc, &librepaper_document::document::projection::Projected) -> T,
    ) -> Result<T> {
        let mut inner = self.inner.lock().await;
        inner.readable()?;
        if inner.cache.is_none() {
            let cache = self.build(&mut inner).await?;
            inner.cache = Some(cache);
        }
        if inner.projection.is_none() {
            let cache = inner.cache.as_ref().expect("a cache was just built");
            inner.projection = Some(Arc::new(
                librepaper_document::document::projection::project(
                    &cache.doc,
                    &librepaper_document::document::paths::rules(&self.config),
                ),
            ));
        }
        let projected = inner.projection.clone().expect("just built");
        let cache = inner.cache.as_ref().expect("a cache was just built");
        Ok(read(&cache.doc, &projected))
    }

    /// The head document, for a caller that has to read more than the
    /// projection and is not writing anything.
    pub async fn with_head<T>(&self, read: impl FnOnce(&LoroDoc) -> T) -> Result<T> {
        let mut inner = self.inner.lock().await;
        inner.readable()?;
        if inner.cache.is_none() {
            let cache = self.build(&mut inner).await?;
            inner.cache = Some(cache);
        }
        let cache = inner.cache.as_ref().expect("a cache was just built");
        Ok(read(&cache.doc))
    }

    /// Builds an entry: the base, then every row, then the buffer.
    ///
    /// The Loro work is synchronous and cannot be interrupted once started,
    /// so the reservation is taken before it begins and the deadline is a
    /// signal to stop scheduling rather than a way to reclaim a thread
    /// (§9.2, §9.3).
    async fn build(&self, inner: &mut Inner) -> Result<Cache> {
        let build_started = Instant::now();
        let estimate = inner.resident_estimate(self.budget.expansion());
        let mut reservation = self
            .budget
            .reserve(estimate, RESERVE_PATIENCE)
            .await
            .map_err(|Busy| SequencerError::Busy)?;
        // A cold build costs more than the resident figure while it is
        // actually running (`BUILD_TRANSIENT_EXPANSION` in budget.rs
        // documents the measurement). This second reservation covers that
        // peak; it is a local and is never moved into `Cache`, so it drops
        // -- and gives its bytes back -- the moment `build` returns, which
        // is before the caller puts the entry in `inner.cache`. What
        // outlives `build` is the resident-only reservation above.
        let transient_estimate = super::budget::estimate(
            inner.log_bytes().saturating_add(inner.buffer_bytes as u64),
            super::budget::BUILD_TRANSIENT_EXPANSION,
        );
        let mut transient_reservation = self
            .budget
            .reserve(transient_estimate, RESERVE_PATIENCE)
            .await
            .map_err(|Busy| SequencerError::Busy)?;
        let base = if inner.has_base {
            let (encoded, expanded) = self.read_base().await?;
            // The estimates above were taken from the compressed base, and
            // cover it at ordinary ratios. Text that compresses better than
            // that is charged from its measured length instead: once for the
            // cached copy, twice more while it is built. Both are capped, so
            // that a base that fits the budget can always be built.
            if expanded > reservation.bytes() {
                let limit = self.budget.limit();
                let resident = expanded
                    .min(limit / 2)
                    .min(limit.saturating_sub(transient_reservation.bytes()))
                    .max(reservation.bytes());
                let transient = expanded
                    .saturating_mul(2)
                    .min(limit.saturating_sub(resident))
                    .max(transient_reservation.bytes());
                // Released first and retaken in one step: a builder that held
                // one share while waiting for another could stall a second
                // builder doing the same.
                drop(reservation);
                drop(transient_reservation);
                reservation = self
                    .budget
                    .reserve(resident.saturating_add(transient), RESERVE_PATIENCE)
                    .await
                    .map_err(|Busy| SequencerError::Busy)?;
                transient_reservation = reservation.split_off(transient);
            }
            Some(expand_base(&encoded, expanded)?)
        } else {
            None
        };
        let rows = self.catalog.log_rows(self.document_id, 0, None).await?;
        let mut batches: Vec<Vec<u8>> = Vec::new();
        for row in rows {
            for batch in frame::decode(&row.update_bytes)
                .map_err(|error| SequencerError::Loro(error.to_string()))?
            {
                batches.push(batch.bytes);
            }
        }
        for pending in &inner.buffer {
            batches.push(pending.bytes.clone());
        }
        // §9.3: the import below is uninterruptible CPU work, so the
        // permit is taken here rather than at the top of `build`. The reads
        // above are I/O and waiting on them holds nothing back.
        let _turn = super::admission::heavy().await;
        let started = Instant::now();
        let config = self.config.clone();
        let built = tokio::task::spawn_blocking(
            move || -> std::result::Result<(LoroDoc, Option<i32>), String> {
                let doc = replay_history(base, &batches)?;
                drop(batches);
                // The file count the listing shows, projected here because it is
                // CPU work too; `build` stamps it on the row below.
                let count = i32::try_from(
                    librepaper_document::document::projection::project(
                        &doc,
                        &librepaper_document::document::paths::rules(&config),
                    )
                    .projection
                    .files
                    .len(),
                )
                .ok();
                Ok((doc, count))
            },
        )
        .await
        .map_err(|error| SequencerError::Loro(error.to_string()))?;
        let (doc, count) = match built {
            Ok(built) => built,
            Err(error) => {
                inner.unreadable = Some(error.clone());
                self.budget.note_build_failed();
                return Err(SequencerError::Unreadable(error));
            }
        };
        if started.elapsed() > BUILD_DEADLINE {
            let why = format!(
                "reading it took {}s, past the {}s this deployment allows",
                started.elapsed().as_secs(),
                BUILD_DEADLINE.as_secs()
            );
            inner.unreadable = Some(why.clone());
            self.budget.note_build_failed();
            return Err(SequencerError::Unreadable(why));
        }
        self.budget.note_built(build_started.elapsed());
        // Backfills projects written before the column existed: the first
        // time anything opens one, its count is stamped. Fire and forget; a
        // failure is logged and never fails the build.
        if let Some(count) = count {
            let catalog = self.catalog.clone();
            let document_id = self.document_id;
            let slug = self.slug.clone();
            tokio::spawn(async move {
                if let Err(error) = catalog.stamp_file_count(document_id, count).await {
                    tracing::warn!("could not stamp the file count of {slug}: {error}");
                }
            });
        }
        drop(transient_reservation);
        Ok(Cache { doc, reservation })
    }

    /// Drops the decoded document and gives its memory back. Typing is
    /// unaffected: nothing on the ingest path needs one, which is what lets
    /// §9.2 evict an entry that still has subscribers.
    pub async fn drop_cache(&self) {
        let mut inner = self.inner.lock().await;
        inner.cache = None;
        inner.projection = None;
    }

    /// What this sequencer is worth evicting, and the eviction itself, but
    /// only if its lock is free right now.
    ///
    /// `Budget::reserve` calls `build`, which its callers run with `inner`
    /// ALREADY LOCKED. An eviction pass that awaited `inner` would therefore
    /// deadlock against the very task that asked for the memory:
    /// `tokio::sync::Mutex` is not reentrant, the task would never
    /// resolve, the lock would never be released, and the reservation its
    /// cache already holds would never be returned -- one stuck document
    /// permanently eating the process budget, and every later ingest,
    /// join and flush on it blocked behind the same lock.
    ///
    /// `try_lock` makes that structurally impossible. Skipping a busy
    /// sequencer is also the right answer on its own terms: a sequencer
    /// whose lock is held is a sequencer somebody is using, and §9.2 asks
    /// for the COLDEST entries first.
    pub(super) fn try_evict(&self) -> Option<u64> {
        let mut inner = self.inner.try_lock().ok()?;
        inner.cache.as_ref()?;
        let bytes = inner.log_bytes();
        inner.cache = None;
        inner.projection = None;
        Some(bytes)
    }

    /// Whether anybody is subscribed, for eviction's cold-first ordering.
    /// `None` when the lock is busy, for the reason in [`Self::try_evict`].
    pub(super) fn try_subscribers(&self) -> Option<usize> {
        self.inner
            .try_lock()
            .ok()
            .map(|inner| inner.subscribers.len())
    }

    pub async fn is_warm(&self) -> bool {
        self.inner.lock().await.cache.is_some()
    }

    pub async fn unreadable(&self) -> Option<String> {
        self.inner.lock().await.unreadable.clone()
    }

    /// Clears the unreadable mark. An operator does this after raising a
    /// limit; it also happens naturally after the owner trims the document.
    pub async fn recover(&self) {
        self.inner.lock().await.unreadable = None;
    }

    /// Whether this sequencer has lost the writer lease (§10). What
    /// `Registry::housekeep` polls to know which sequencers to drop from
    /// `resident`, so the next `get` re-admits from storage instead of
    /// reaching this stale instance again.
    pub async fn fenced(&self) -> Option<String> {
        self.inner.lock().await.fenced.clone()
    }

    /// §10: "refuse ingest and commands, close sockets; a new owner loads
    /// sequencers from the log". Marks the sequencer so `ingest` and
    /// `command` refuse from here on, then closes every subscriber's socket
    /// directly -- there is no need to wait for that socket's own next
    /// message to discover the fence, and a client left open would sit
    /// believing itself synced against a process that can no longer make
    /// anything durable for it.
    ///
    /// Idempotent: called from `flush`, which may be retried by
    /// `Registry::housekeep` before the sequencer is dropped from
    /// `resident`, and calling it twice just re-sends `Close` to whatever
    /// subscribers (normally none, the second time) remain.
    async fn close_fenced(&self, why: String) {
        self.inner.lock().await.fence(why);
    }

    /// The log as it stands, for compaction and for the cost report.
    pub async fn log_state(&self) -> LogState {
        let inner = self.inner.lock().await;
        LogState {
            next_sequence: inner.next_sequence,
            log_vector: inner.log_vector.encode(),
            head_vector: inner.head_vector.encode(),
            buffered: inner.buffer.len(),
            buffered_charge: inner.charged_bytes,
            log_bytes: inner.log_bytes(),
            subscribers: inner.subscribers.len(),
            warm: inner.cache.is_some(),
        }
    }

    /// §8.4 step 2: an entry whose `oplog_vv()` equals the log vector -- a
    /// warm entry at head with an empty buffer -- and the snapshot exported
    /// from it. An entry that is ahead is not used; the caller waits for the
    /// next opportunity.
    ///
    /// The last element says whether the decoded entry is itself shallow,
    /// which is the case after a trim; a full export of such an entry is
    /// shallow again.
    pub async fn snapshot_at_log_vector(
        &self,
        mode: SnapshotMode,
    ) -> Result<Option<(i64, Vec<u8>, Vec<u8>, usize, bool)>> {
        self.snapshot_at_log_vector_expecting(mode, None).await
    }

    /// The same, but refusing to snapshot a head whose oplog frontier is not
    /// `expected_frontier`. A caller that healed the document and then read its
    /// frontier passes that frontier here. An edit that entered the head after
    /// that read would otherwise be exported in a snapshot the healing never
    /// checked. `None` skips the check.
    ///
    /// A refusal is `Ok(None)`, the same answer a head that is ahead of its log
    /// gets. It captures and writes nothing.
    pub async fn snapshot_at_log_vector_expecting(
        &self,
        mode: SnapshotMode,
        expected_frontier: Option<&[u8]>,
    ) -> Result<Option<(i64, Vec<u8>, Vec<u8>, usize, bool)>> {
        let mut inner = self.inner.lock().await;
        inner.writable()?;
        let buffered = !inner.buffer.is_empty();
        if let Some(why) = &inner.unreadable {
            return Err(SequencerError::Unreadable(why.clone()));
        }
        if inner.cache.is_none() {
            let cache = self.build(&mut inner).await?;
            inner.cache = Some(cache);
        }
        let through = inner.next_sequence - 1;
        let log_vector = inner.log_vector.clone();
        let cache = inner.cache.as_ref().expect("a cache was just built");
        // An edit can land between the caller's flush and this call. It is in
        // the head and in the buffer, but in no row, so the head is ahead of
        // the log. Refusing then starves compaction under steady typing.
        // Instead the snapshot is exported at the log vector: exactly the
        // rows `<= through`, which is what the caller deletes. The later edit
        // stays in the buffer and lands as a row above `through`. Only a
        // full snapshot of an untrimmed head with no frontier check takes
        // this path; every other combination keeps the old refusal.
        let head_vector = cache.doc.oplog_vv();
        let ahead = buffered
            && head_vector != log_vector
            && matches!(
                head_vector.partial_cmp(&log_vector),
                Some(std::cmp::Ordering::Greater)
            )
            && mode == SnapshotMode::Full
            && expected_frontier.is_none()
            && !cache.doc.is_shallow();
        if !ahead && (buffered || head_vector != log_vector) {
            return Ok(None);
        }
        // Checked under the same lock as the export. Anything that entered the
        // head after the caller's read is already in this document, so a
        // snapshot of it would hold an edit the caller never checked.
        if let Some(expected) = expected_frontier {
            if cache.doc.oplog_frontiers().encode().as_slice() != expected {
                return Ok(None);
            }
        }
        let changes = if ahead {
            CHANGES_UNKNOWN
        } else {
            cache.doc.len_changes()
        };
        let at = ahead.then(|| cache.doc.vv_to_frontiers(&log_vector));
        // §9.3 counts a compaction export against the same bound as a
        // build: it is the same uninterruptible Loro work over the same
        // decoded document, and a deployment compacting four documents at
        // once has no cores left for anything else. `inner` is still held,
        // which is what keeps the cloned handle at the vector just read:
        // nothing can import into this entry until this returns.
        let doc = cache.doc.clone();
        let entry_is_shallow = doc.is_shallow();
        let _turn = super::admission::heavy().await;
        let snapshot = tokio::task::spawn_blocking(move || match mode {
            SnapshotMode::Full => match at {
                Some(at) => doc.export(ExportMode::SnapshotAt {
                    version: std::borrow::Cow::Owned(at),
                }),
                None => doc.export(ExportMode::Snapshot),
            },
            SnapshotMode::Shallow => doc.export(ExportMode::ShallowSnapshot(
                std::borrow::Cow::Owned(doc.oplog_frontiers()),
            )),
        })
        .await
        .map_err(|error| SequencerError::Loro(error.to_string()))?
        .map_err(|error| SequencerError::Loro(error.to_string()))?;
        Ok(Some((
            through,
            snapshot,
            log_vector.encode(),
            changes,
            entry_is_shallow,
        )))
    }

    /// §8.4 step 5's lock. Everything that reads the base and the rows
    /// together is held off until the returned guard is dropped.
    ///
    /// Activating a base is two writes that must look like one: the
    /// catalogue's transaction (new base row, rows `<= through` deleted,
    /// counters recomputed) and this sequencer's own copy of what the base
    /// covers and weighs. Between them the two disagree, and both readers
    /// that mix them break on exactly that disagreement:
    ///
    /// * `join` reads the row coverage from storage, then this sequencer's
    ///   `has_base`/`base_vector`, then the rows. A base activated in
    ///   between leaves it reading a coverage list whose rows are gone and a
    ///   `has_base` that is still false, so it answers a fresh client with
    ///   the head vector, no base and no rows -- the client believes itself
    ///   synced and never asks again. This is the same loss the comment in
    ///   `join` already describes for a concurrent flush.
    /// * `build` reads `has_base`, then the base, then the rows, and would
    ///   cache a document missing everything the deleted rows held.
    ///
    /// So both locks are taken, in the order every other writer takes them
    /// (`transaction`, then `inner`): `join` and `command` are held off by
    /// the first, `build` and every other cache path by the second. Nothing
    /// under this guard may await anything that wants either lock again, and
    /// in particular nothing may reach `Budget::reserve` -- `build` runs with
    /// `inner` held and evicts through it, which is the deadlock shape
    /// `try_evict` documents.
    ///
    /// The blob is deliberately NOT written under this: it is compression
    /// and an object-store round trip over as much as 32 MiB, and typing
    /// would stall for the whole of it. A base nothing points at yet is
    /// inert, so the caller writes it first and activates it here.
    /// Exposed for the whole-stack benchmarks, like `prove_coverage`.
    pub async fn compaction_gate(&self) -> CompactionGate<'_> {
        let transaction = self.transaction.lock().await;
        let inner = self.inner.lock().await;
        CompactionGate {
            _transaction: transaction,
            inner,
            slug: &self.slug,
        }
    }

    /// The compressed base and the length it expands to, measured without
    /// expanding it. A base larger than the whole memory budget is refused
    /// here. It is not marked on the document, so a deployment given more
    /// memory reads it again.
    async fn read_base(&self) -> Result<(Vec<u8>, u64)> {
        let encoded = self
            .catalog
            .read_encoded_base(self.document_id, self.blobs.clone())
            .await
            .map_err(SequencerError::Loro)?;
        let expanded = collaboration::expanded_length(&encoded, self.budget.limit())
            .map_err(|error| SequencerError::Loro(error.to_string()))?
            .ok_or_else(|| {
                SequencerError::Unreadable(
                    "it is larger than this deployment's whole memory budget".into(),
                )
            })?;
        Ok((encoded, expanded))
    }
}

fn expand_base(encoded: &[u8], expanded: u64) -> Result<Vec<u8>> {
    collaboration::decompress(encoded, expanded)
        .map_err(|error| SequencerError::Loro(error.to_string()))
}

/// Both of a sequencer's locks, held for the whole of §8.4 step 5. See
/// [`Sequencer::compaction_gate`].
pub struct CompactionGate<'a> {
    _transaction: tokio::sync::MutexGuard<'a, ()>,
    inner: tokio::sync::MutexGuard<'a, Inner>,
    slug: &'a str,
}

impl CompactionGate<'_> {
    /// Moves the sequencer's accounting onto the base the caller just
    /// activated, before either lock is released.
    ///
    /// `row_bytes` and `uncompacted_count` are NOT zeroed here. Compaction
    /// is not atomic with the log
    /// (§8.4): it flushes, takes `through`, builds and proves a snapshot,
    /// writes a blob, and only then activates the base. Typing continues
    /// throughout by design, so rows above `through` can and do land in the
    /// meantime. `activate_log_base` deletes only rows `<= through` and
    /// recomputes `documents.uncompacted_update_bytes` in SQL from what is
    /// left, which is the only place that count can be read correctly --
    /// this sequencer has no way to tell, from in here, which of the rows
    /// landed after `through` was taken. The activation transaction returns
    /// both recomputed counters to the caller, which passes them here rather
    /// than doing a separate post-commit read or assuming zero. Getting this wrong would
    /// under-report `log_bytes()` from this moment on, compounding across
    /// compactions, which under-enforces the §9.1 log quota and reserves too
    /// little for a build under the §9.2 budget.
    pub fn note_compacted(
        &mut self,
        through: i64,
        vector: &[u8],
        base_bytes: u64,
        row_bytes: u64,
        uncompacted_count: i64,
    ) {
        if let Ok(vector) = decode_vector(vector) {
            self.inner.base_vector = vector;
        }
        self.inner.has_base = true;
        self.inner.base_bytes = base_bytes;
        self.inner.row_bytes = row_bytes;
        self.inner.uncompacted_count = uncompacted_count;
        tracing::debug!("{} compacted through {through}", self.slug);
    }

    /// Prevents this instance from serving state when an activation may
    /// have committed but its durable result cannot be read back.
    pub fn fence(&mut self, why: String) {
        self.inner.fence(why);
    }

    /// Rebuilds the resident document from a shallow base, dropping the cache
    /// and closing every subscriber so it rejoins from that base.
    ///
    /// The resident document still holds the history the base no longer has,
    /// so it is dropped and rebuilt from the shallow base, and every subscriber
    /// rejoins from that base.
    pub fn reset_after_trim(&mut self, why: &str) {
        self.inner.cache = None;
        self.inner.projection = None;
        let payload = format!("{why}; reconnect");
        for (_, subscriber) in self.inner.subscribers.drain() {
            let _ = subscriber.tx.force_close(payload.clone());
        }
    }
}

impl Sequencer {
    fn note_source_changed(&self, inner: &mut Inner) {
        let due = inner
            .last_source_changed
            .is_none_or(|at| at.elapsed() >= SOURCE_CHANGED_INTERVAL);
        if due {
            self.emit_source_changed(inner);
        } else {
            inner.source_changed_owed = true;
        }
    }

    /// §4.5: a reader is told the digest, never the bytes. The digest is
    /// computed only from a cache that is already resident, and is `null`
    /// otherwise -- §5 and §4.3 keep the typing path header-only, so `ingest`
    /// must never build a `LoroDoc` to fill this in.
    ///
    /// Deviation from the spec text, stated deliberately: §4.5 says a reader
    /// "otherwise receives it on flush", and this notifies on the ordinary
    /// throttled path as well. The reason for deferring was the digest
    /// computation, and when the document is cold there is no longer one to
    /// defer. Deferring instead means never: per §9.2 an evicted, reader-only
    /// document is the steady state, so the old early return left exactly the
    /// readers who most need the notification with none, on ingest and on
    /// flush alike. `note_source_changed`'s one-per-second coalescing still
    /// bounds the frame rate, and the first refetch a notified reader makes
    /// warms the cache, so later frames carry a real digest.
    ///
    /// §9.2 lists "projection output buffers" as one of the four things the
    /// budget accounts for, and this runs on ordinary typing traffic
    /// (throttled to once a second by `note_source_changed`, but still: no
    /// semantic command gates it). It takes no reservation of its own on
    /// purpose. The `map` below only ever calls `project` on `cache.doc`,
    /// and a cache only exists holding the reservation `build` took for it
    /// (`Cache::reservation`); when there is no cache nothing is projected
    /// at all. So the buffer this allocates is a transient
    /// view derived from, and bounded above by, a document whose own
    /// resident cost the budget already charged -- there is no path here
    /// that manufactures projection output the budget has not already
    /// admitted. A separate reservation would double-count that cost rather
    /// than add a real one.
    fn emit_source_changed(&self, inner: &mut Inner) {
        // Set unconditionally: keeping this on the success path alone meant a
        // cold document never engaged the one-per-second throttle, so every
        // ingest called in and bailed.
        inner.last_source_changed = Some(Instant::now());
        inner.source_changed_owed = false;
        // The frame goes to readers only, and a reader that joins later does
        // not get a digest from here: it fetches the projection. So with no
        // reader there is nobody to tell, and projecting every text file just
        // to hash it would be wasted work under the lock.
        if !inner
            .subscribers
            .values()
            .any(|subscriber| subscriber.role == SubscriberClass::Reader)
        {
            return;
        }
        // A resident projection is current whenever it is `Some` (ingest
        // clears it before this runs), so reuse it rather than project again.
        let digest: Option<String> = match (&inner.projection, &inner.cache) {
            (Some(projected), Some(_)) => Some(projected.projection.digest().to_hex()),
            (_, Some(cache)) => Some(
                librepaper_document::document::projection::project(
                    &cache.doc,
                    &librepaper_document::document::paths::rules(&self.config),
                )
                .projection
                .digest()
                .to_hex(),
            ),
            _ => None,
        };
        let frame =
            Outgoing::shared_text(json!({"type": "source-changed", "digest": digest}).to_string());
        fan_out(inner, false, |_, subscriber| {
            (subscriber.role == SubscriberClass::Reader).then(|| frame.clone())
        });
    }
}

/// What the log looks like from outside, for compaction, eviction and the
/// cost report.
#[derive(Clone, Debug)]
pub struct LogState {
    pub next_sequence: i64,
    pub log_vector: Vec<u8>,
    /// The log vector plus the buffer: what this document would be at if
    /// every buffered batch were written. A refused update is never merged
    /// into it, which is what lets a test say "nothing was accepted" by
    /// comparing this across the refusal.
    pub head_vector: Vec<u8>,
    pub buffered: usize,
    /// What the buffer costs the deployment pending pool: payload and
    /// framing.
    pub buffered_charge: usize,
    pub log_bytes: u64,
    pub subscribers: usize,
    pub warm: bool,
}

/// §4.5, "a subscriber whose queue overflows is closed and reconnects", and
/// §10, "subscriber too slow: closed; reconnects and reconciles".
///
/// Every subscriber removal in this file has the same cause: the queue would
/// not take the frame. Dropping the subscription alone is not what the spec
/// asks for, and it is the worst outcome available -- the socket stays open
/// and goes on answering pings while it receives no relay and no
/// acknowledgements, so the person sees a connected editor that has quietly
/// stopped collaborating. Nothing on the socket side would notice either:
/// §12 deleted the per-socket housekeeping tick that used to re-check room
/// membership and cut the transport, so the close has to originate here.
///
/// The close goes through `force_close`, which bypasses the queue budget and
/// lands in the slot reserved for it, so termination is guaranteed rather
/// than best-effort: the frame that stops a drowning subscriber must not have
/// to win admission against the traffic that drowned it.
///
/// Guaranteed is not instant. The close is FIFO behind whatever real backlog
/// the subscriber has already accepted, and it reaches the wire only once the
/// writer has worked through it -- each of those items bounded in turn by
/// `SOCKET_WRITE_TIMEOUT`, so the wait is bounded, not open-ended.
fn drop_slow(inner: &mut Inner, closed: Vec<u64>) {
    for id in closed {
        let Some(subscriber) = inner.subscribers.remove(&id) else {
            continue;
        };
        let _ = subscriber.tx.force_close("subscriber too slow; reconnect");
    }
}

/// Sends one frame to every subscriber `frame` produces one for, and closes
/// the ones whose queue is full.
///
/// Every fan-out in this module had this loop, and each had its own copy of
/// the slow-peer collection and the `drop_slow` that goes with it. Missing
/// either leaves a peer that has stopped reading holding a socket for good,
/// which is exactly the failure a bounded queue exists to prevent.
///
/// `durable` picks the send: a frame the peer must not miss -- an
/// acknowledgement, a durability announcement -- goes through
/// `try_send_durable`, which is admitted past the ordinary queue budget.
fn fan_out(inner: &mut Inner, durable: bool, frame: impl Fn(u64, &Subscriber) -> Option<Outgoing>) {
    let mut closed = Vec::new();
    for (id, subscriber) in inner.subscribers.iter() {
        let Some(outgoing) = frame(*id, subscriber) else {
            continue;
        };
        let sent = if durable {
            subscriber.tx.try_send_durable(outgoing)
        } else {
            subscriber.tx.try_send(outgoing)
        };
        if sent.is_err() {
            closed.push(*id);
        }
    }
    drop_slow(inner, closed);
}

/// Copies one frame to every editor but the sender.
fn relay(inner: &mut Inner, skip: Option<u64>, bytes: &[u8]) {
    use base64::Engine as _;
    let frame = Outgoing::shared_text(
        json!({
            "type": "doc-update",
            "update": base64::engine::general_purpose::STANDARD.encode(bytes),
        })
        .to_string(),
    );
    fan_out(inner, false, |id, subscriber| {
        (Some(id) != skip && subscriber.role == SubscriberClass::Editor).then(|| frame.clone())
    });
}

/// `doc-ack {upTo}` to one peer, for a batch that never reached the buffer
/// because it held no changes. Every socket that peer has open is told, the
/// same as an ordinary acknowledgement: the map being cleared is the
/// person's, not the socket's.
fn acknowledge_peer(inner: &mut Inner, peer_key: &str, up_to: i64) {
    let payload = json!({"type": "doc-ack", "upTo": up_to}).to_string();
    let mut closed = Vec::new();
    for (id, subscriber) in inner.subscribers.iter() {
        if subscriber.peer_key != peer_key {
            continue;
        }
        if subscriber
            .tx
            .try_send_durable(Outgoing::Text(payload.clone()))
            .is_err()
        {
            closed.push(*id);
        }
    }
    drop_slow(inner, closed);
}

/// `doc-ack {upTo}` to each peer whose batches were in the row, where `upTo`
/// is that peer's highest `client_seq` in it. Acknowledgements cover a
/// contiguous prefix of a peer's session, and not because a refusal ends the
/// session: `Retryable` and `Refused` leave the socket open (only
/// `MAX_CONSECUTIVE_REFUSALS` of them closes it), so the peer goes on
/// sending. It holds because a refused batch is never merged into
/// `head_vector` -- `ingest` returns before that merge -- so the peer's next
/// batch starts from a vector the head does not cover and comes back `Gap`
/// rather than being appended past the hole. The peer recovers by
/// re-exporting from the vector the gap reports, under a new `client_seq`,
/// and it is that batch a row can hold (§5.1).
fn acknowledge(inner: &mut Inner, acknowledged: &[(String, i64)]) {
    let highest = ack_targets(
        acknowledged
            .iter()
            .map(|(peer_key, client_seq)| (peer_key.as_str(), *client_seq)),
    );
    fan_out(inner, true, |_, subscriber| {
        let up_to = highest.get(subscriber.peer_key.as_str())?;
        Some(Outgoing::Text(
            json!({"type": "doc-ack", "upTo": up_to}).to_string(),
        ))
    });
}

/// Announces the vector through the row that has just committed. This is
/// separate from `doc-ack`: acknowledgements retire a sender's transmission
/// bookkeeping, while this frame confirms that the document's durable log
/// reached this vector. It goes to every editor, including the
/// editor whose batches were in the row; readers receive source projections
/// rather than source-log state.
fn notify_durable(inner: &mut Inner) {
    use base64::Engine as _;
    let frame = Outgoing::shared_text(
        json!({
            "type": "doc-durable",
            "vector": base64::engine::general_purpose::STANDARD.encode(inner.log_vector.encode()),
        })
        .to_string(),
    );
    fan_out(inner, true, |_, subscriber| {
        (subscriber.role == SubscriberClass::Editor).then(|| frame.clone())
    });
}

/// Each peer's highest `client_seq` among the batches: what a single
/// `doc-ack` names for that peer. A row commonly holds several batches from
/// the same session, and one `upTo` covers all of them, which is the whole
/// of what "acknowledgements name a contiguous prefix" means (§5.1, §14.2).
/// Pulled out of `acknowledge` so that claim can be checked without a
/// subscriber or a database: nothing here is I/O.
/// Takes attribution alone, not whole batches: acknowledgement never needs a
/// payload, which is what lets a flush drop the encoded row -- and give its
/// scratch back -- before the acknowledgements go out.
pub fn ack_targets<'a>(
    acknowledged: impl IntoIterator<Item = (&'a str, i64)>,
) -> HashMap<&'a str, i64> {
    let mut highest: HashMap<&str, i64> = HashMap::new();
    for (peer_key, client_seq) in acknowledged {
        let entry = highest.entry(peer_key).or_insert(i64::MIN);
        *entry = (*entry).max(client_seq);
    }
    highest
}

/// A retryable refusal, with the head vector the client should re-export
/// from.
///
/// Every caller is a path that returns BEFORE merging the batch into
/// `head_vector`, which is what makes that vector the right answer: exporting
/// from it resends exactly the refused work. Taking it here, in one place,
/// is also how that invariant stays true -- a future refusal added after the
/// merge would have to reach past this helper to get the vector wrong.
fn retryable(inner: &Inner, why: &'static str, reason: &'static str, pressure: bool) -> Ingested {
    Ingested::Retryable(Retry {
        why,
        reason,
        pressure,
        vector: inner.head_vector.encode(),
    })
}

fn covers(holder: &VersionVector, wanted: &VersionVector) -> bool {
    matches!(
        holder.partial_cmp(wanted),
        Some(std::cmp::Ordering::Greater | std::cmp::Ordering::Equal)
    )
}

/// Stable across retries of the same batch. Client sequence and payload
/// digest both participate, so the same sequence may carry distinct updates.
/// The key is the first 16 bytes of a SHA-256 in a version 8 UUID. It only
/// recognises a resent batch still in the buffer; it is never stored.
fn durable_reservation_key(
    document_id: Uuid,
    peer_key: &str,
    client_seq: i64,
    digest: &[u8; 32],
) -> Uuid {
    let mut hash = Sha256::new();
    hash.update(document_id.as_bytes());
    hash.update((peer_key.len() as u64).to_be_bytes());
    hash.update(peer_key.as_bytes());
    hash.update(client_seq.to_be_bytes());
    hash.update(digest);
    let digest = hash.finalize();
    let mut bytes = [0_u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    Uuid::new_v8(bytes)
}

pub(super) fn decode_vector(bytes: &[u8]) -> Result<VersionVector> {
    if bytes.is_empty() {
        return Ok(VersionVector::default());
    }
    VersionVector::decode(bytes).map_err(|error| SequencerError::Loro(error.to_string()))
}

/// §9.2: "temporary forks, each reserving the parent's estimate." Exercised
/// here, against a bare `Head` and a `Budget`, rather than through
/// `Sequencer::command`, because `command` needs a real
/// `sqlx::Transaction` to reach `Head::prepare` at all (§7 steps 2 to 4 run
/// in one call) -- there is no fake for that, and adding one would end up
/// testing the transaction plumbing instead of the reservation. Building a
/// `Head` by hand is possible only from inside this module, because its
/// non-`pub` fields are module-private; that is also why this lives here
/// and not in `log::tests`, which is a sibling module of `sequencer`, not a
/// descendant of it.
#[cfg(test)]
mod prepare_budget_tests {
    use super::*;

    fn head_for<'a>(
        doc: &'a LoroDoc,
        config: &'a Configuration,
        budget: &Arc<Budget>,
        estimate: u64,
    ) -> Head<'a> {
        Head {
            doc,
            rules_owner: config,
            vector: doc.oplog_vv(),
            frontier: doc.oplog_frontiers(),
            projection: Arc::new(librepaper_document::document::projection::project(
                doc,
                &librepaper_document::document::paths::rules(config),
            )),
            budget: budget.clone(),
            estimate,
        }
    }

    #[test]
    fn prepare_reserves_the_parents_estimate_and_releases_it_only_when_the_prepared_source_drops() {
        let config = Configuration::default();
        let doc = librepaper_document::document::session::new_doc();
        let budget = Budget::new(1000, 1);
        // Reserve everything but exactly the fork's estimate first, so the
        // assertion below proves `prepare` asked for `estimate` (not some
        // other number, and not nothing).
        let other = budget
            .try_reserve(900)
            .expect("room for the other reservation");
        let head = head_for(&doc, &config, &budget, 100);

        let prepared = head
            .prepare(1, |draft| {
                librepaper_document::document::session::put_text(draft, "a.txt", "hello");
                Ok(())
            })
            .expect("the edit itself does not fail")
            .expect("a real edit produces a batch, so prepare returns Some");
        assert_eq!(
            budget.used(),
            1000,
            "the fork's reservation (100) sits on top of the unrelated one (900)"
        );
        drop(prepared);
        assert_eq!(
            budget.used(),
            900,
            "dropping the prepared source releases exactly the fork's reservation, \
             not before it is dropped and not more than it took"
        );
        drop(other);
    }

    #[test]
    fn prepare_refuses_rather_than_forking_when_there_is_no_room_for_the_estimate() {
        let config = Configuration::default();
        let doc = librepaper_document::document::session::new_doc();
        let budget = Budget::new(100, 1);
        let _held = budget
            .try_reserve(100)
            .expect("room for the only reservation");
        let head = head_for(&doc, &config, &budget, 50);

        let error = head
            .prepare(1, |draft| {
                librepaper_document::document::session::put_text(draft, "a.txt", "hello");
                Ok(())
            })
            .expect_err("no room is left for the fork's reservation");
        assert!(
            error.contains("memory"),
            "the refusal should say why, not just that it failed: {error}"
        );
    }

    #[test]
    fn a_no_op_edit_still_reserves_and_releases_rather_than_skipping_the_budget() {
        // §9.2's reservation covers the fork itself, which exists (and
        // costs memory) whether or not the edit inside it turns out to
        // change anything. An idempotent retry of a source-producing
        // command is exactly this case (see the `Head::prepare` doc
        // comment on `ImportBlobMetadata::change_num`), and it must not be
        // a free way to fork the document.
        let config = Configuration::default();
        let doc = librepaper_document::document::session::new_doc();
        let budget = Budget::new(1000, 1);
        let head = head_for(&doc, &config, &budget, 100);

        let prepared = head
            .prepare(1, |_draft| Ok(()))
            .expect("a no-op edit is not an error");
        assert!(
            prepared.is_none(),
            "nothing changed, so there is no batch to carry"
        );
        assert_eq!(
            budget.used(),
            0,
            "the reservation taken for the fork was released when it dropped at the end of \
             prepare, along with the fork itself"
        );
    }
}
