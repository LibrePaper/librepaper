//! The log, as PostgreSQL holds it.
//!
//! Four questions and two writes. The questions are what a sequencer asks on
//! admission (where is the head), what a join asks (which rows does this
//! client not cover), what a build asks (give me the base and the rows), and
//! what compaction asks (what is the backlog). The writes are the fenced
//! flush of §5.1 and the fenced base activation of §8.4.
//!
//! Nothing here decodes a Loro byte. `vector` arrives from the sequencer,
//! which merged it out of the batches' own headers, and leaves again the same
//! way.

use time::OffsetDateTime;
use uuid::Uuid;

#[cfg(test)]
#[path = "pending_log_reservation_tests.rs"]
mod pending_log_reservation_tests;
#[cfg(test)]
#[path = "snapshot_regression_tests.rs"]
mod snapshot_regression_tests;

use super::usage::{lock_storage_usage, usage_bytes, Sources, UsageScope};
use super::write_tx::{Fence, Lock};
use super::{Error, PostgresCatalog, Result};

/// How long a log reservation waits for its row locks (the document row and
/// the deployment-wide storage-usage row) before it gives up and the update
/// is refused as `storage_busy`. Long enough for an ordinary flush in another
/// document to finish and release the storage-usage lock, so that normal
/// contention never refuses anything. Short enough that a keystroke does not
/// hang when a flush is stalled behind a slow database: clients keep a
/// refused retryable update and resend it, so a refusal costs a delay, not
/// the edit.
pub const LOG_RESERVATION_LOCK_WAIT: std::time::Duration = std::time::Duration::from_secs(1);

/// SQLSTATE `lock_not_available`: PostgreSQL gave up waiting for a lock.
const LOCK_NOT_AVAILABLE: &str = "55P03";

/// One row of the log.
#[derive(Clone, Debug)]
pub struct LogRow {
    pub update_sequence: i64,
    pub update_bytes: Vec<u8>,
    pub vector: Vec<u8>,
    pub created_at: OffsetDateTime,
}

/// A row's identity and coverage, without its bytes. What a join scans
/// (§6.2 step 2): the answer is which rows to send, and reading their
/// payloads to decide that would read the whole log every time.
#[derive(Clone, Debug)]
pub struct RowCoverage {
    pub update_sequence: i64,
    pub vector: Vec<u8>,
    pub bytes: i64,
}

/// The compaction base: one full-history Loro export covering every row at or
/// below `through_update_sequence`.
#[derive(Clone, Debug)]
pub struct LogBase {
    pub document_id: Uuid,
    pub through_update_sequence: i64,
    pub vector: Vec<u8>,
    pub snapshot_key: String,
    pub snapshot_digest: Vec<u8>,
    pub snapshot_bytes: i64,
    pub updated_at: OffsetDateTime,
}

/// The durable result of activating a compaction base. The backlog counters
/// are read in the activation transaction, after covered rows are deleted,
/// so the caller never has to reconstruct in-memory state with a second
/// fallible read after commit.
pub struct ActivatedLogBase {
    pub base: LogBase,
    pub uncompacted_count: i64,
    pub uncompacted_bytes: i64,
}

/// The blob a compacted base was just written under, grouped so
/// `activate_log_base` takes one argument for it rather than three.
pub struct NewSnapshot {
    pub key: String,
    pub digest: [u8; 32],
    pub bytes: i64,
}

/// Where a sequencer starts: the head row, the vector the log covers through
/// it, and the backlog that decides whether compaction is due.
#[derive(Clone, Debug)]
pub struct LogHead {
    pub owner_id: Uuid,
    pub update_sequence: i64,
    /// The log vector: empty when the document has neither a base nor a row,
    /// which is a document nobody has typed into yet.
    pub vector: Vec<u8>,
    pub base_through: i64,
    pub uncompacted_count: i64,
    pub uncompacted_bytes: i64,
}

/// What a flush writes, and what it expects to find.
pub struct FlushRow<'a> {
    /// The row this flush follows. The document row must still name it, or
    /// somebody else advanced the log and this sequencer has lost the fence.
    pub expected_update_sequence: i64,
    pub update_bytes: &'a [u8],
    pub vector: &'a [u8],
    /// Written onto the document row when the flush changes it, so the
    /// listing and the reader route do not have to project to find out what a
    /// document is written in.
    pub source_format: Option<&'a str>,
    /// The number of files the project's directory holds, as the listing
    /// shows them. Written with the same COALESCE as `source_format`: `None`
    /// leaves the row alone.
    pub file_count: Option<i32>,
}

impl PostgresCatalog {
    /// The head of one document's log. Read once, when a sequencer is
    /// admitted; every later answer comes from the sequencer's own state.
    pub async fn log_head(&self, document_id: Uuid) -> Result<LogHead> {
        let document = sqlx::query!(
            "SELECT owner_id,update_sequence,uncompacted_update_count,uncompacted_update_bytes
             FROM documents WHERE id=$1",
            document_id,
        )
        .fetch_optional(&self.pool)
        .await?
        .ok_or(Error::NotFound)?;
        // The vector is the last row's, or -- when every row has been
        // compacted away -- the base's. Both are exact: a row's vector is
        // merged from the headers of the batches in it, and a base's was
        // proved against its own snapshot before the rows behind it went.
        let row = sqlx::query!(
            "SELECT vector FROM document_updates WHERE document_id=$1
             ORDER BY update_sequence DESC LIMIT 1",
            document_id,
        )
        .fetch_optional(&self.pool)
        .await?;
        let base = sqlx::query!(
            r#"SELECT through_update_sequence AS "through_update_sequence!",vector AS "vector!"
               FROM document_snapshots WHERE document_id=$1 AND delete_after IS NULL"#,
            document_id,
        )
        .fetch_optional(&self.pool)
        .await?;
        let vector = match row {
            Some(row) => row.vector,
            None => base
                .as_ref()
                .map(|base| base.vector.clone())
                .unwrap_or_default(),
        };
        Ok(LogHead {
            owner_id: document.owner_id,
            update_sequence: document.update_sequence,
            vector,
            base_through: base.map_or(0, |base| base.through_update_sequence),
            uncompacted_count: document.uncompacted_update_count,
            uncompacted_bytes: document.uncompacted_update_bytes,
        })
    }

    /// Every row's sequence, coverage and weight, oldest first. A join walks
    /// this backwards; compaction sums the weights.
    pub async fn log_coverage(&self, document_id: Uuid) -> Result<Vec<RowCoverage>> {
        sqlx::query!(
            r#"SELECT update_sequence AS "update_sequence!",vector AS "vector!",
                      octet_length(update_bytes)::bigint AS "bytes!"
               FROM document_updates WHERE document_id=$1 ORDER BY update_sequence"#,
            document_id,
        )
        .fetch_all(&self.pool)
        .await
        .map(|rows| {
            rows.into_iter()
                .map(|row| RowCoverage {
                    update_sequence: row.update_sequence,
                    vector: row.vector,
                    bytes: row.bytes,
                })
                .collect()
        })
        .map_err(Error::from)
    }

    /// The rows after `after`, in order. `through` bounds the far end so that
    /// a compaction pass reads exactly the rows it proved coverage for.
    pub async fn log_rows(
        &self,
        document_id: Uuid,
        after: i64,
        through: Option<i64>,
    ) -> Result<Vec<LogRow>> {
        if after < 0 {
            return Err(Error::Invalid("invalid log cursor".into()));
        }
        let through = through.unwrap_or(i64::MAX);
        sqlx::query!(
            r#"SELECT update_sequence AS "update_sequence!",update_bytes AS "update_bytes!",
                      vector AS "vector!",created_at AS "created_at!"
               FROM document_updates
               WHERE document_id=$1 AND update_sequence>$2 AND update_sequence<=$3
               ORDER BY update_sequence"#,
            document_id,
            after,
            through,
        )
        .fetch_all(&self.pool)
        .await
        .map(|rows| {
            rows.into_iter()
                .map(|row| LogRow {
                    update_sequence: row.update_sequence,
                    update_bytes: row.update_bytes,
                    vector: row.vector,
                    created_at: row.created_at,
                })
                .collect()
        })
        .map_err(Error::from)
    }

    pub async fn log_base(&self, document_id: Uuid) -> Result<Option<LogBase>> {
        sqlx::query_as!(
            LogBase,
            r#"SELECT document_id,
                      through_update_sequence AS "through_update_sequence!",vector AS "vector!",
                      snapshot_key,snapshot_digest AS "snapshot_digest!",
                      snapshot_bytes AS "snapshot_bytes!",updated_at AS "updated_at!"
               FROM document_snapshots WHERE document_id=$1 AND delete_after IS NULL"#,
            document_id,
        )
        .fetch_optional(&self.pool)
        .await
        .map_err(Error::from)
    }

    /// Every base this document has left behind and whose grace has not yet
    /// run out. Deletion needs all of them, because the blobs outlive the
    /// rows that name them by up to seven days (§8.4 step 5).
    pub async fn superseded_base_keys(&self, document_id: Uuid) -> Result<Vec<String>> {
        sqlx::query_scalar!(
            "SELECT snapshot_key FROM document_snapshots
             WHERE document_id=$1 AND delete_after IS NOT NULL",
            document_id,
        )
        .fetch_all(&self.pool)
        .await
        .map_err(Error::from)
    }

    /// Begins a fenced document transaction with no authorization check.
    ///
    /// A flush is not an authorized act: the work in the buffer was admitted
    /// while its author held authority, and revoking authority closes the
    /// socket rather than unsaying what was already relayed (§5.1). The lock
    /// order is the same one every other document transaction takes --
    /// deployment writer, then document -- so the two cannot deadlock against
    /// each other.
    pub(super) async fn begin_fenced_flush(
        &self,
        document_id: Uuid,
        expected_update_sequence: i64,
    ) -> Result<sqlx::Transaction<'static, sqlx::Postgres>> {
        let mut tx = self
            .begin_write(Fence::Required, &[Lock::Document(document_id)])
            .await?;
        Self::check_flush_sequence(&mut tx, document_id, expected_update_sequence).await?;
        Ok(tx.into_inner())
    }

    pub async fn check_fenced_flush(
        &self,
        tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
        document_id: Uuid,
        expected_update_sequence: i64,
    ) -> Result<()> {
        self.check_writer_epoch(tx).await?;
        sqlx::query("SELECT id FROM documents WHERE id=$1 FOR UPDATE")
            .bind(document_id)
            .fetch_optional(&mut **tx)
            .await?;
        Self::check_flush_sequence(tx, document_id, expected_update_sequence).await
    }

    /// Refuses a flush whose document is gone or inactive, or whose update
    /// sequence has moved. The caller already holds the document row lock.
    async fn check_flush_sequence(
        tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
        document_id: Uuid,
        expected_update_sequence: i64,
    ) -> Result<()> {
        use sqlx::Row as _;
        let row = sqlx::query("SELECT status,update_sequence FROM documents WHERE id=$1")
            .bind(document_id)
            .fetch_optional(&mut **tx)
            .await?
            .ok_or(Error::NotFound)?;
        let status: String = row.get(0);
        let sequence: i64 = row.get(1);
        if status != "active" {
            return Err(Error::NotFound);
        }
        if sequence != expected_update_sequence {
            return Err(Error::Conflict("document sequence changed".into()));
        }
        Ok(())
    }

    /// Begins a fenced, authorized transaction for a semantic command
    /// (§7 step 4).
    ///
    /// Unlike a flush, a command *is* an authorized act: it is checked at the
    /// commit boundary, under the same lock order -- deployment writer, actor
    /// account, document, then the authorization rows. Account erasure takes
    /// account before documents, so this cannot invert its locks.
    pub async fn begin_document_command(
        &self,
        document_id: Uuid,
        authority: &super::Authority,
        rung: crate::log::sequencer::Rung,
    ) -> Result<sqlx::Transaction<'static, sqlx::Postgres>> {
        let mut tx = self.begin_write(Fence::Required, &[]).await?;
        PostgresCatalog::authorize_mutation_rung(&mut tx, document_id, authority, rung).await?;
        Ok(tx.into_inner())
    }

    pub async fn check_document_command(
        &self,
        tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
        document_id: Uuid,
        authority: &super::Authority,
        rung: crate::log::sequencer::Rung,
    ) -> Result<()> {
        self.check_writer_epoch(tx).await?;
        PostgresCatalog::authorize_mutation_rung(tx, document_id, authority, rung).await
    }

    /// §5.1: one transaction, one row.
    ///
    /// Returns the sequence the row was written under. On an ambiguous
    /// outcome -- a lost response -- the caller re-reads `documents`
    /// (`log_sequence`) on a fresh connection and compares.
    pub async fn flush_log_row(&self, document_id: Uuid, row: FlushRow<'_>) -> Result<i64> {
        let mut tx = self
            .begin_fenced_flush(document_id, row.expected_update_sequence)
            .await?;
        let sequence = self.insert_log_row(&mut tx, document_id, row).await?;
        tx.commit().await?;
        Ok(sequence)
    }

    /// Writes the project's file count onto its document row. Called by the
    /// sequencer after a build, outside any flush, so it takes no fence: the
    /// count describes the head the sequencer just read, and a later flush
    /// stamps the count it computed itself. `IS DISTINCT FROM` keeps an
    /// unchanged count from writing a row.
    pub async fn stamp_file_count(&self, document_id: Uuid, count: i32) -> Result<()> {
        sqlx::query(
            "UPDATE documents SET file_count=$2 WHERE id=$1 AND file_count IS DISTINCT FROM $2",
        )
        .bind(document_id)
        .bind(count)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn flush_log_row_charged(
        &self,
        document_id: Uuid,
        row: FlushRow<'_>,
        reservation: Uuid,
        reserved_bytes: i64,
        scratch: crate::log::pending::Reservation,
    ) -> Result<(i64, Option<i64>)> {
        let mut connection = self.persistence_connection(scratch).await?;
        let mut tx = connection.begin().await?;
        self.check_fenced_flush(&mut tx, document_id, row.expected_update_sequence)
            .await?;
        let written = self
            .insert_log_row_drawn(&mut tx, document_id, row, reservation, reserved_bytes)
            .await?;
        tx.commit().await?;
        connection.complete();
        Ok(written)
    }

    /// The row itself, inside a transaction the caller opened and will
    /// commit. A semantic command writes its own rows beside this one and
    /// has to be able to abandon both together (§7 step 4).
    ///
    /// The caller is responsible for the fence. `begin_fenced_flush` and
    /// `begin_document_command` are the two that take it.
    pub async fn insert_log_row(
        &self,
        tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
        document_id: Uuid,
        row: FlushRow<'_>,
    ) -> Result<i64> {
        self.insert_log_row_reserved(tx, document_id, row, Uuid::nil(), 0)
            .await
    }

    pub async fn insert_log_row_reserved(
        &self,
        tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
        document_id: Uuid,
        row: FlushRow<'_>,
        reservation: Uuid,
        reserved_bytes: i64,
    ) -> Result<i64> {
        self.insert_log_row_drawn(tx, document_id, row, reservation, reserved_bytes)
            .await
            .map(|(sequence, _)| sequence)
    }

    /// `insert_log_row_reserved`, also returning what the reservation row
    /// holds after the drawdown (`None` when nothing was drawn). The
    /// sequencer resyncs its copy from that number rather than subtracting,
    /// because a reservation growth may have run before or after this
    /// transaction committed and subtracting is only right for the first.
    pub async fn insert_log_row_drawn(
        &self,
        tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
        document_id: Uuid,
        row: FlushRow<'_>,
        reservation: Uuid,
        reserved_bytes: i64,
    ) -> Result<(i64, Option<i64>)> {
        if row.update_bytes.is_empty() {
            return Err(Error::Invalid("a flush row holds no batches".into()));
        }
        if row.source_format.is_some_and(|format| {
            !matches!(
                format,
                "markdown" | "html" | "typst" | "latex" | "quarto" | "org"
            )
        }) {
            return Err(Error::Invalid("source identity is invalid".into()));
        }
        // Zero bytes means the flushed batches drew nothing from a
        // reservation (a row written at creation, say), whatever key the
        // sequencer holds; only a positive charge needs a real row.
        if reserved_bytes < 0 || (reservation.is_nil() && reserved_bytes > 0) {
            return Err(Error::Invalid("invalid pending log reservation".into()));
        }
        let owner_id: Uuid = sqlx::query_scalar("SELECT owner_id FROM documents WHERE id=$1")
            .bind(document_id)
            .fetch_one(&mut **tx)
            .await?;
        lock_storage_usage(tx).await?;
        let mut remaining = None;
        if reserved_bytes > 0 {
            // The sequencer reserves in chunks, so the row is shared by every
            // batch it has accepted and this flush takes its own batches'
            // charge off it. `bytes` must stay positive, so an exact
            // drawdown deletes the row. A missing row, or one holding less
            // than the flush charges, means the reservation was lost.
            let epoch = self.writer_epoch()?;
            let emptied = sqlx::query(
                "DELETE FROM pending_log_reservations \
                 WHERE reservation_id=$1 AND document_id=$2 AND writer_epoch=$3 AND bytes=$4",
            )
            .bind(reservation)
            .bind(document_id)
            .bind(epoch)
            .bind(reserved_bytes)
            .execute(&mut **tx)
            .await?
            .rows_affected();
            if emptied == 0 {
                let reduced: Option<i64> = sqlx::query_scalar(
                    "UPDATE pending_log_reservations SET bytes=bytes-$4 \
                     WHERE reservation_id=$1 AND document_id=$2 AND writer_epoch=$3 AND bytes>$4 \
                     RETURNING bytes",
                )
                .bind(reservation)
                .bind(document_id)
                .bind(epoch)
                .bind(reserved_bytes)
                .fetch_optional(&mut **tx)
                .await?;
                match reduced {
                    Some(bytes) => remaining = Some(bytes),
                    None => {
                        return Err(Error::Conflict("pending log reservation was lost".into()));
                    }
                }
            } else {
                remaining = Some(0);
            }
        }
        let owner_usage = usage_bytes(tx, UsageScope::Owner(owner_id), Sources::ALL).await?;
        let incoming = row.update_bytes.len().min(i64::MAX as usize) as i64;
        if owner_usage.saturating_add(incoming) > self.policy.owner_bytes {
            return Err(Error::Quota(super::QuotaScope::Owner));
        }
        let deployment_usage = usage_bytes(tx, UsageScope::Deployment, Sources::ALL).await?;
        if deployment_usage.saturating_add(incoming) > self.policy.deployment_bytes {
            return Err(Error::Quota(super::QuotaScope::Deployment));
        }
        let sequence: i64 = sqlx::query_scalar(
            "UPDATE documents SET update_sequence=update_sequence+1,
                 uncompacted_update_count=uncompacted_update_count+1,
                 uncompacted_update_bytes=uncompacted_update_bytes+octet_length($3::bytea),
                 source_format=COALESCE($4,source_format),
                 file_count=COALESCE($5,file_count),
                 updated_at=now()
               WHERE id=$1 AND update_sequence=$2 AND status='active'
               RETURNING update_sequence",
        )
        .bind(document_id)
        .bind(row.expected_update_sequence)
        .bind(row.update_bytes)
        .bind(row.source_format)
        .bind(row.file_count)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| Error::Conflict("document sequence changed".into()))?;
        sqlx::query!(
            "INSERT INTO document_updates(document_id,update_sequence,update_bytes,vector)
             VALUES($1,$2,$3,$4)",
            document_id,
            sequence,
            row.update_bytes,
            row.vector,
        )
        .execute(&mut **tx)
        .await?;
        Ok((sequence, remaining))
    }

    /// Grows the document's log reservation row `reservation_key` by up to
    /// `wanted` bytes, creating the row if needed, and returns the row's new
    /// total. It is called before a source batch is acknowledged and relayed,
    /// and only when the sequencer's in-memory headroom cannot cover the
    /// batch, so it runs once per chunk of typing rather than once per
    /// keystroke. It grants what the owner and deployment limits leave and
    /// refuses with a quota error when that is less than `minimum`.
    ///
    /// The row has the same shape as a chat reservation and shares its
    /// locking and limit checks. A flush takes its batches' charge off the
    /// row (`insert_log_row_reserved`), and the sequencer deletes what is
    /// left when the document goes idle.
    pub async fn reserve_pending_log_bytes(
        &self,
        document_id: Uuid,
        reservation_key: Uuid,
        wanted: i64,
        minimum: i64,
    ) -> Result<i64> {
        // A wait that runs out is `Busy`; any other failure is unchanged.
        self.reserve_bytes_waiting(
            document_id,
            reservation_key,
            wanted,
            minimum,
            Some(LOG_RESERVATION_LOCK_WAIT),
        )
        .await
        .map_err(|error| match error {
            Error::Database(sqlx::Error::Database(database))
                if database.code().as_deref() == Some(LOCK_NOT_AVAILABLE) =>
            {
                Error::Busy
            }
            other => other,
        })
    }

    /// Deletes the log reservation row `reservation_key`. A missing row is
    /// not an error.
    pub async fn release_pending_log_reservation(
        &self,
        document_id: Uuid,
        reservation_key: Uuid,
    ) -> Result<()> {
        self.release_chat_reservation(document_id, reservation_key)
            .await
    }

    pub async fn clear_stale_pending_log_reservations(&self) -> Result<()> {
        let epoch = self.writer_epoch()?;
        let mut tx = self.begin_write(Fence::Required, &[]).await?;
        sqlx::query("DELETE FROM pending_log_reservations WHERE writer_epoch <> $1")
            .bind(epoch)
            .execute(&mut **tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }

    /// The document's head sequence, read on its own. §5.1's ambiguous
    /// outcome asks this on a fresh connection.
    pub async fn log_sequence(&self, document_id: Uuid) -> Result<i64> {
        sqlx::query_scalar!(
            "SELECT update_sequence FROM documents WHERE id=$1",
            document_id
        )
        .fetch_optional(&self.pool)
        .await?
        .ok_or(Error::NotFound)
    }

    /// §8.4 step 5: activate the base, delete the rows it covers, and reset
    /// the counters to what arrived after `through`, in one fenced
    /// transaction.
    ///
    /// The caller has already proved that the snapshot covers `vector`
    /// exactly (§8.4 step 4). This refuses a base that claims more than the
    /// document has, and refuses to move a base backwards.
    pub async fn activate_log_base(
        &self,
        document_id: Uuid,
        through_update_sequence: i64,
        vector: &[u8],
        snapshot: NewSnapshot,
        predecessor_delete_after: OffsetDateTime,
        trim_owner: Option<&super::Authority>,
    ) -> Result<Option<ActivatedLogBase>> {
        use sqlx::Row as _;
        let NewSnapshot {
            key: snapshot_key,
            digest: snapshot_digest,
            bytes: snapshot_bytes,
        } = snapshot;
        if through_update_sequence < 0 || snapshot_bytes < 0 || snapshot_key.is_empty() {
            return Err(Error::Invalid("invalid collaboration base".into()));
        }
        // A shallow base removes history. Recheck ownership after the blob
        // upload, under the same locks as the log deletion.
        let mut tx = if let Some(actor) = trim_owner {
            let mut tx = self.begin_write(Fence::Required, &[]).await?;
            Self::authorize_mutation_rung(
                &mut tx,
                document_id,
                actor,
                crate::log::sequencer::Rung::Owner,
            )
            .await?;
            tx
        } else {
            self.begin_write(Fence::Required, &[Lock::Document(document_id)])
                .await?
        };
        let (head, owner_id) = sqlx::query_as::<_, (i64, Uuid)>(
            "SELECT update_sequence,owner_id FROM documents WHERE id=$1",
        )
        .bind(document_id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or(Error::NotFound)?;
        if through_update_sequence > head {
            return Err(Error::Conflict(
                "collaboration base is ahead of the durable log".into(),
            ));
        }
        // The document lock serializes activations, including the first base
        // when there is no snapshot row yet. A stale retry must not retire the
        // current snapshot or extend any predecessor's grace period. When
        // an owner trims a full base, only
        // a strictly greater current through is a no-op, so equal bases are replaced.
        let current_through = sqlx::query_scalar!(
            r#"SELECT through_update_sequence AS "through_update_sequence!"
               FROM document_snapshots WHERE document_id=$1 AND delete_after IS NULL"#,
            document_id,
        )
        .fetch_optional(&mut **tx)
        .await?;
        if current_through.is_some_and(|through| {
            if trim_owner.is_some() {
                through > through_update_sequence
            } else {
                through >= through_update_sequence
            }
        }) {
            tx.commit().await?;
            return Ok(None);
        }
        lock_storage_usage(&mut tx).await?;
        let owner_before = usage_bytes(&mut tx, UsageScope::Owner(owner_id), Sources::ALL).await?;
        let deployment_before = usage_bytes(&mut tx, UsageScope::Deployment, Sources::ALL).await?;
        sqlx::query!(
            "UPDATE document_snapshots SET delete_after=$2
             WHERE document_id=$1 AND delete_after IS NULL",
            document_id,
            predecessor_delete_after,
        )
        .execute(&mut **tx)
        .await?;
        let base = sqlx::query_as!(
            LogBase,
            r#"INSERT INTO document_snapshots
               (document_id,through_update_sequence,vector,snapshot_key,
                snapshot_digest,snapshot_bytes)
               VALUES($1,$2,$3,$4,$5,$6)
               RETURNING document_id,
                         through_update_sequence AS "through_update_sequence!",vector AS "vector!",
                         snapshot_key,snapshot_digest AS "snapshot_digest!",
                         snapshot_bytes AS "snapshot_bytes!",updated_at AS "updated_at!""#,
            document_id,
            through_update_sequence,
            vector,
            snapshot_key,
            snapshot_digest.as_slice(),
            snapshot_bytes,
        )
        .fetch_one(&mut **tx)
        .await?;
        sqlx::query!(
            "DELETE FROM document_updates WHERE document_id=$1 AND update_sequence <= $2",
            document_id,
            through_update_sequence,
        )
        .execute(&mut **tx)
        .await?;
        let counters = sqlx::query(
            "UPDATE documents d SET
               uncompacted_update_count=s.remaining_count,
               uncompacted_update_bytes=s.remaining_bytes
             FROM (SELECT count(*)::bigint remaining_count,
                          COALESCE(sum(octet_length(update_bytes)),0)::bigint remaining_bytes
                   FROM document_updates WHERE document_id=$1) s
             WHERE d.id=$1
             RETURNING d.uncompacted_update_count,d.uncompacted_update_bytes",
        )
        .bind(document_id)
        .fetch_one(&mut **tx)
        .await?;
        let uncompacted_count = counters.try_get("uncompacted_update_count")?;
        let uncompacted_bytes = counters.try_get("uncompacted_update_bytes")?;
        let owner_usage = usage_bytes(&mut tx, UsageScope::Owner(owner_id), Sources::ALL).await?;
        if owner_usage > self.policy.owner_bytes && owner_usage > owner_before {
            return Err(Error::Quota(super::QuotaScope::Owner));
        }
        let deployment_usage = usage_bytes(&mut tx, UsageScope::Deployment, Sources::ALL).await?;
        if deployment_usage > self.policy.deployment_bytes && deployment_usage > deployment_before {
            return Err(Error::Quota(super::QuotaScope::Deployment));
        }
        tx.commit().await?;
        Ok(Some(ActivatedLogBase {
            base,
            uncompacted_count,
            uncompacted_bytes,
        }))
    }

    /// When the next superseded compaction base may be deleted, if one is
    /// waiting.
    ///
    /// Compaction leaves the base it replaced in the store for seven days so
    /// a reader mid-download is not cut off (§8.4 step 5). Nothing else ever
    /// looks at that row again, so without the sweep the superseded blob
    /// would stay for good: one per compaction, forever.
    ///
    /// Asked twice -- by the startup scan and by the sweep, when it decides
    /// whether to arm itself again -- and so written once, here, rather than
    /// as the same statement in both. The rest of the maintenance SQL stays
    /// where it is: this one moved because it is the same question asked in
    /// two places, not because of where it lived.
    pub async fn superseded_base_due(&self) -> Result<Option<OffsetDateTime>> {
        sqlx::query_scalar::<_, Option<OffsetDateTime>>(
            "SELECT min(delete_after) FROM document_snapshots WHERE delete_after IS NOT NULL",
        )
        .fetch_one(&self.pool)
        .await
        .map_err(Error::from)
    }

    /// One keyset-paginated batch of documents whose backlog is over the
    /// compaction threshold, whose deletion has not finished, or whose
    /// archive was requested and never landed, plus the accounts still owed
    /// their erasure and whether a superseded base is due.
    pub async fn pending_background_work(
        &self,
        after: PendingWorkCursor,
        limit: i64,
    ) -> Result<PendingWork> {
        // Each kind asks for one row past the page. That row alone says the
        // kind goes on, so a page that is exactly full and last finishes it.
        let (compaction, compaction_next) = match after.compaction {
            None => (Vec::new(), None),
            Some(from) => {
                // Keep these literals aligned with COMPACTION_* in postgres/mod.rs;
                // the counters themselves were introduced by migration 0001_catalog.sql.
                let rows = sqlx::query_scalar::<_, Uuid>(
                    "SELECT id FROM documents WHERE status='active'
               AND (uncompacted_update_count >= 100 OR uncompacted_update_bytes >= 16777216)
               AND id > $1
             ORDER BY id LIMIT $2",
                )
                .bind(from)
                .bind(limit + 1)
                .fetch_all(&self.pool)
                .await?;
                split_ids(rows, limit)
            }
        };
        let (deleting, deleting_next) = match after.deleting {
            None => (Vec::new(), None),
            Some(from) => {
                let rows = sqlx::query_scalar::<_, Uuid>(
                    "SELECT id FROM documents WHERE status IN ('deleting','purging') AND id > $1
             ORDER BY id LIMIT $2",
                )
                .bind(from)
                .bind(limit + 1)
                .fetch_all(&self.pool)
                .await?;
                split_ids(rows, limit)
            }
        };
        let (archives, archives_next) = match after.archives {
            None => (Vec::new(), None),
            Some(from) => {
                let rows = sqlx::query_scalar::<_, Uuid>(
                    "SELECT id FROM document_labels
             WHERE archive_requested_at IS NOT NULL AND archive_key IS NULL
               AND id > $1
             ORDER BY id LIMIT $2",
                )
                .bind(from)
                .bind(limit + 1)
                .fetch_all(&self.pool)
                .await?;
                split_ids(rows, limit)
            }
        };
        // An account whose owner asked for it to be erased. The account row
        // saying `erasing` is the whole of the durable state that remembers
        // it, exactly as `documents.status='deleting'` is for a document,
        // and an account with no documents at all has nothing else that
        // could ever remind anyone: without this page the request marked the
        // row and no production caller ever came back to finish it.
        let (erasing, erasing_next) = match after.erasing {
            None => (Vec::new(), None),
            Some(from) => {
                let rows = sqlx::query_scalar::<_, Uuid>(
                    "SELECT id FROM accounts WHERE status='erasing' AND id > $1
             ORDER BY id LIMIT $2",
                )
                .bind(from)
                .bind(limit + 1)
                .fetch_all(&self.pool)
                .await?;
                split_ids(rows, limit)
            }
        };
        let superseded_base_due = self.superseded_base_due().await?;
        Ok(PendingWork {
            compaction,
            deleting,
            archives,
            erasing,
            next: PendingWorkCursor {
                compaction: compaction_next,
                deleting: deleting_next,
                archives: archives_next,
                erasing: erasing_next,
            },
            superseded_base_due,
        })
    }
}

/// What one bounded page of the startup scan found.
#[derive(Clone, Debug, Default)]
pub struct PendingWork {
    pub compaction: Vec<Uuid>,
    pub deleting: Vec<Uuid>,
    pub archives: Vec<Uuid>,
    /// Accounts marked `erasing` whose erasure has not been completed.
    pub erasing: Vec<Uuid>,
    /// Where each kind resumes, or `None` for a kind with nothing further.
    pub next: PendingWorkCursor,
    /// The next superseded compaction base deadline, if one exists.
    pub superseded_base_due: Option<OffsetDateTime>,
}

/// Where each kind of pending work resumes: after this id, or `None` once the
/// kind has no row past its last page.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct PendingWorkCursor {
    pub compaction: Option<Uuid>,
    pub deleting: Option<Uuid>,
    pub archives: Option<Uuid>,
    pub erasing: Option<Uuid>,
}

impl PendingWorkCursor {
    /// Whether any kind has a page left to read.
    pub fn continues(&self) -> bool {
        self.compaction.is_some()
            || self.deleting.is_some()
            || self.archives.is_some()
            || self.erasing.is_some()
    }
}

impl Default for PendingWorkCursor {
    fn default() -> Self {
        Self {
            compaction: Some(Uuid::nil()),
            deleting: Some(Uuid::nil()),
            archives: Some(Uuid::nil()),
            erasing: Some(Uuid::nil()),
        }
    }
}

/// The page of ids and the cursor after it, which exists only when the extra
/// row of a `LIMIT limit + 1` query came back.
fn split_ids(rows: Vec<Uuid>, limit: i64) -> (Vec<Uuid>, Option<Uuid>) {
    let (page, has_more) = crate::storage::split_page(rows, limit as u32);
    let next = page.last().copied().filter(|_| has_more);
    (page, next)
}
