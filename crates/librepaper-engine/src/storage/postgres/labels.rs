//! Labels: named moments, and the retry record of every command that
//! produced source.
//!
//! One table for both, because they are the same row. A label somebody asked
//! for names a state by vector, frontier and projection digest; a restore, an
//! agent patch or a whole-project replacement names exactly the same three
//! things, plus the `request_id` that makes a retry return the first answer
//! instead of doing the work again.
//!
//! Nothing writes one on a timer. Every row here is a deliberate act.

use time::OffsetDateTime;
use uuid::Uuid;

use super::chat::ChatCleared;
use super::usage::{lock_storage_usage, usage_bytes, Sources, UsageScope};
use super::write_tx::{Fence, Lock};
use super::{Error, PostgresCatalog, Result};

/// A row to write. `sequence` is assigned here, under the document lock, so
/// two commands cannot claim one.
#[derive(Clone, Debug)]
pub struct NewLabel {
    pub id: Uuid,
    pub document_id: Uuid,
    /// The log row that made this state durable (§7 step 4).
    pub source_sequence: i64,
    pub vector: Vec<u8>,
    pub frontier: Vec<u8>,
    pub tree_digest: Option<[u8; 32]>,
    pub label: Option<String>,
    /// `label` for one somebody named, or the command's own name.
    pub reason: String,
    /// The idempotency key of a source-producing command, when there is one.
    pub request_id: Option<Uuid>,
    pub author_account_id: Option<Uuid>,
    pub author_label: String,
}

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct LabelRecord {
    pub id: Uuid,
    pub document_id: Uuid,
    pub sequence: i64,
    pub source_sequence: i64,
    pub vector: Vec<u8>,
    pub frontier: Vec<u8>,
    pub tree_digest: Option<Vec<u8>>,
    pub label: Option<String>,
    pub reason: String,
    pub request_id: Option<Uuid>,
    pub author_account_id: Option<Uuid>,
    pub author_label: String,
    pub created_at: OffsetDateTime,
    pub archive_requested_at: Option<OffsetDateTime>,
    pub archive_key: Option<String>,
    pub archive_bytes: Option<i64>,
    pub archive_error: Option<String>,
}

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct ArchiveObject {
    pub document_id: Uuid,
    pub storage_key: String,
    pub tree_digest: Option<Vec<u8>>,
    pub content_digest: Option<Vec<u8>>,
    pub byte_length: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArchiveAttach {
    Attached,
    AlreadyAttached,
    RefusedQuota,
}

/// What a history trim deleted besides the history itself.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TrimOutcome {
    pub versions: i64,
    pub version_bytes: i64,
    pub figures: i64,
    pub figure_bytes: i64,
    pub chat_messages: i64,
    pub chat_bytes: i64,
    /// The buffered chat ids that were already stored, which the caller must
    /// not credit again from its buffer.
    pub chat_stored_buffered: Vec<Uuid>,
    /// Whether the chat was deleted. It is false when the trimming account
    /// did not own the document, in which case the chat fields stay empty.
    pub chat_cleared: bool,
}

const SELECT: &str = "SELECT l.id,l.document_id,l.sequence,l.source_sequence,l.vector,l.frontier,l.tree_digest,\
     l.label,l.reason,l.request_id,l.author_account_id,l.author_label,l.created_at,l.archive_requested_at,\
     l.archive_key,a.byte_length AS archive_bytes,l.archive_error FROM document_labels l \
     LEFT JOIN document_archives a ON a.document_id=l.document_id AND a.storage_key=l.archive_key";

impl PostgresCatalog {
    /// Writes a label inside a transaction the caller owns, which is how it
    /// becomes atomic with the source it names (§7 step 4).
    ///
    /// A retry with the same `request_id` finds the existing row and returns
    /// it: `ON CONFLICT DO NOTHING RETURNING` yields nothing, and the select
    /// after it yields the first answer.
    pub async fn insert_label(
        &self,
        tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
        input: &NewLabel,
    ) -> Result<LabelRecord> {
        if input.reason.is_empty() || input.author_label.len() > 500 {
            return Err(Error::Invalid("invalid label".into()));
        }
        if let Some(request_id) = input.request_id {
            if let Some(existing) = sqlx::query_as::<_, LabelRecord>(sqlx::AssertSqlSafe(format!(
                "{SELECT} WHERE l.document_id=$1 AND l.request_id=$2"
            )))
            .bind(input.document_id)
            .bind(request_id)
            .fetch_optional(&mut **tx)
            .await?
            {
                return Ok(existing);
            }
        }
        let sequence: i64 = sqlx::query_scalar(
            "SELECT COALESCE(max(sequence),0)+1 FROM document_labels WHERE document_id=$1",
        )
        .bind(input.document_id)
        .fetch_one(&mut **tx)
        .await?;
        sqlx::query_as::<_, LabelRecord>(
            "INSERT INTO document_labels\
             (id,document_id,sequence,source_sequence,vector,frontier,tree_digest,label,reason,\
              request_id,author_account_id,author_label)\
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)\
             RETURNING id,document_id,sequence,source_sequence,vector,frontier,tree_digest,label,\
              reason,request_id,author_account_id,author_label,created_at,archive_requested_at,\
              archive_key,NULL::bigint AS archive_bytes,archive_error",
        )
        .bind(input.id)
        .bind(input.document_id)
        .bind(sequence)
        .bind(input.source_sequence)
        .bind(&input.vector)
        .bind(&input.frontier)
        .bind(input.tree_digest.as_ref().map(|digest| digest.as_slice()))
        .bind(&input.label)
        .bind(&input.reason)
        .bind(input.request_id)
        .bind(input.author_account_id)
        .bind(&input.author_label)
        .fetch_one(&mut **tx)
        .await
        .map_err(Error::from)
    }

    /// Finds the label a previous attempt at this request left behind, if
    /// any (§7.2). A plain, un-transacted read: this is what a command's
    /// `replay` step calls before the sequencer's lock is even taken, so
    /// there is no transaction to run it inside yet, and nothing here needs
    /// one -- a stale answer only means the retry does a little more work,
    /// never that it writes a wrong one, because `insert_label` still makes
    /// the same check again, atomically, inside the transaction that would
    /// write a second row.
    pub async fn label_by_request(
        &self,
        document_id: Uuid,
        request_id: Uuid,
    ) -> Result<Option<LabelRecord>> {
        sqlx::query_as::<_, LabelRecord>(sqlx::AssertSqlSafe(format!(
            "{SELECT} WHERE l.document_id=$1 AND l.request_id=$2"
        )))
        .bind(document_id)
        .bind(request_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(Error::from)
    }

    pub async fn label(&self, document_id: Uuid, id: Uuid) -> Result<Option<LabelRecord>> {
        sqlx::query_as::<_, LabelRecord>(sqlx::AssertSqlSafe(format!(
            "{SELECT} WHERE l.document_id=$1 AND l.id=$2"
        )))
        .bind(document_id)
        .bind(id)
        .fetch_optional(&self.pool)
        .await
        .map_err(Error::from)
    }

    /// One page of the timeline, newest first.
    pub async fn label_page(
        &self,
        document_id: Uuid,
        after: Option<i64>,
        limit: i64,
    ) -> Result<Vec<LabelRecord>> {
        self.label_page_filtered(document_id, after, limit, false)
            .await
    }

    /// One page of the named moments only (labels with a name), newest first.
    pub async fn named_label_page(
        &self,
        document_id: Uuid,
        after: Option<i64>,
        limit: i64,
    ) -> Result<Vec<LabelRecord>> {
        self.label_page_filtered(document_id, after, limit, true)
            .await
    }

    /// Shared body of `label_page` and `named_label_page`.
    async fn label_page_filtered(
        &self,
        document_id: Uuid,
        after: Option<i64>,
        limit: i64,
        named: bool,
    ) -> Result<Vec<LabelRecord>> {
        if !(1..=200).contains(&limit) {
            return Err(Error::Invalid("label page limit must be 1..=200".into()));
        }
        let named_only = if named {
            " AND l.label IS NOT NULL"
        } else {
            ""
        };
        sqlx::query_as::<_, LabelRecord>(sqlx::AssertSqlSafe(format!(
            "{SELECT} WHERE l.document_id=$1 AND l.sequence < COALESCE($2,9223372036854775807){named_only} \
             ORDER BY l.sequence DESC LIMIT $3"
        )))
        .bind(document_id)
        .bind(after)
        .bind(limit)
        .fetch_all(&self.pool)
        .await
        .map_err(Error::from)
    }

    /// What a quiet poll asks about the labels, in one statement: whether a
    /// named label sits above `pulled`, and whether any label sits at or
    /// below it. Two `EXISTS` probes on the `(document_id, sequence)` index,
    /// so the answer costs no page of rows.
    pub async fn label_marks(&self, document_id: Uuid, pulled: i64) -> Result<(bool, bool)> {
        sqlx::query_as::<_, (bool, bool)>(
            "SELECT \
               EXISTS (SELECT 1 FROM document_labels \
                       WHERE document_id=$1 AND sequence > $2 AND label IS NOT NULL), \
               EXISTS (SELECT 1 FROM document_labels \
                       WHERE document_id=$1 AND sequence <= $2)",
        )
        .bind(document_id)
        .bind(pulled)
        .fetch_one(&self.pool)
        .await
        .map_err(Error::from)
    }

    /// Renames one. Naming a moment does not move the document, so unlike
    /// every other write here this one needs no source and no fence beyond
    /// the writer epoch.
    pub async fn rename_label(
        &self,
        document_id: Uuid,
        id: Uuid,
        label: Option<&str>,
    ) -> Result<bool> {
        let mut tx = self.begin_write(Fence::Required, &[]).await?;
        let changed =
            sqlx::query("UPDATE document_labels SET label=$3 WHERE document_id=$1 AND id=$2")
                .bind(document_id)
                .bind(id)
                .bind(label)
                .execute(&mut **tx)
                .await?
                .rows_affected()
                == 1;
        tx.commit().await?;
        Ok(changed)
    }

    /// §8.5: asking for an archive is durable state, not a queued row. The
    /// startup scan finds a label with `archive_requested_at` and no
    /// `archive_key` and produces it.
    pub async fn request_label_archive(&self, document_id: Uuid, id: Uuid) -> Result<bool> {
        let mut tx = self
            .begin_write(Fence::Required, &[Lock::Document(document_id)])
            .await?;
        let owner: Option<Uuid> =
            sqlx::query_scalar("SELECT owner_id FROM documents WHERE id=$1 AND status='active'")
                .bind(document_id)
                .fetch_optional(&mut **tx)
                .await?;
        let Some(owner) = owner else {
            tx.commit().await?;
            return Ok(false);
        };
        let label_tree: Option<Option<Vec<u8>>> = sqlx::query_scalar(
            "SELECT tree_digest FROM document_labels WHERE document_id=$1 AND id=$2 \
             AND archive_key IS NULL",
        )
        .bind(document_id)
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?;
        let Some(tree_digest) = label_tree else {
            tx.commit().await?;
            return Ok(false);
        };
        // A NULL digest leaves the projection key unknown until the
        // worker reads the label. Defer quota admission in that case: the
        // serialized attachment check can still determine whether the
        // encoded archive reuses an existing object or adds bytes.
        let identity_known = tree_digest.is_some();
        let has_existing_object = if let Some(tree_digest) = tree_digest.as_deref() {
            let storage_key = format!(
                "documents/{document_id}/labels/{}.tar.zst",
                hex::encode(tree_digest)
            );
            sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT 1 FROM document_archives WHERE document_id=$1 AND storage_key=$2)",
            )
            .bind(document_id)
            .bind(storage_key)
            .fetch_one(&mut **tx)
            .await?
        } else {
            false
        };
        // Admission is deliberately only an early check: the final archive
        // size is unknown until encoding and is checked again at attachment.
        lock_storage_usage(&mut tx).await?;
        let owner_usage = usage_bytes(&mut tx, UsageScope::Owner(owner), Sources::ALL).await?;
        let deployment_usage = usage_bytes(&mut tx, UsageScope::Deployment, Sources::ALL).await?;
        let refused = identity_known
            && !has_existing_object
            && (owner_usage >= self.policy.owner_bytes
                || deployment_usage >= self.policy.deployment_bytes);
        let changed = if refused {
            sqlx::query(
                "UPDATE document_labels SET archive_requested_at=NULL,archive_error='storage quota exceeded' \
                 WHERE document_id=$1 AND id=$2 AND archive_key IS NULL",
            )
            .bind(document_id)
            .bind(id)
            .execute(&mut **tx)
            .await?
            .rows_affected()
                == 1
        } else {
            sqlx::query(
                "UPDATE document_labels SET archive_requested_at=now(),archive_error=NULL \
                 WHERE document_id=$1 AND id=$2 AND archive_key IS NULL",
            )
            .bind(document_id)
            .bind(id)
            .execute(&mut **tx)
            .await?
            .rows_affected()
                == 1
        };
        tx.commit().await?;
        if refused && changed {
            return Err(Error::Quota(if owner_usage >= self.policy.owner_bytes {
                super::QuotaScope::Owner
            } else {
                super::QuotaScope::Deployment
            }));
        }
        Ok(changed)
    }

    /// The archive landed. Key and weight move together so the storage
    /// trigger has a number for the object it is counting.
    pub async fn attach_label_archive(
        &self,
        id: Uuid,
        object: &ArchiveObject,
    ) -> Result<ArchiveAttach> {
        if object.storage_key.is_empty()
            || object.byte_length < 0
            || object
                .tree_digest
                .as_ref()
                .is_some_and(|value| value.len() != 32)
            || object
                .content_digest
                .as_ref()
                .is_some_and(|value| value.len() != 32)
        {
            return Err(Error::Invalid("invalid label archive".into()));
        }
        let mut tx = self.begin_write(Fence::Required, &[]).await?;
        let document_id: Option<Uuid> = sqlx::query_scalar(
            "SELECT document_id FROM document_labels WHERE id=$1 AND archive_key IS NULL",
        )
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?;
        let Some(document_id) = document_id else {
            tx.commit().await?;
            return Ok(ArchiveAttach::AlreadyAttached);
        };
        if document_id != object.document_id {
            return Err(Error::Invalid("archive belongs to another document".into()));
        }
        let document = sqlx::query(
            "SELECT owner_id FROM documents WHERE id=$1 AND status='active' FOR UPDATE",
        )
        .bind(document_id)
        .fetch_optional(&mut **tx)
        .await?;
        let Some(document) = document else {
            tx.commit().await?;
            return Ok(ArchiveAttach::AlreadyAttached);
        };
        let owner_id: Uuid = sqlx::Row::try_get(&document, "owner_id")?;
        let still_pending: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM document_labels WHERE id=$1 AND document_id=$2 \
             AND archive_key IS NULL AND archive_requested_at IS NOT NULL FOR UPDATE",
        )
        .bind(id)
        .bind(document_id)
        .fetch_optional(&mut **tx)
        .await?;
        if still_pending.is_none() {
            tx.commit().await?;
            return Ok(ArchiveAttach::AlreadyAttached);
        }
        // Keep the global accounting mutex after the document lock, matching
        // asset completion's lock order across documents.
        lock_storage_usage(&mut tx).await?;
        let already_catalogued: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM document_archives WHERE storage_key=$1)",
        )
        .bind(&object.storage_key)
        .fetch_one(&mut **tx)
        .await?;
        let delta = if already_catalogued {
            0
        } else {
            object.byte_length
        };
        if !already_catalogued && (object.tree_digest.is_none() || object.content_digest.is_none())
        {
            return Err(Error::Invalid(
                "new archives require SHA-256 digests".into(),
            ));
        }
        let owner_usage = usage_bytes(&mut tx, UsageScope::Owner(owner_id), Sources::ALL).await?;
        let deployment_usage = usage_bytes(&mut tx, UsageScope::Deployment, Sources::ALL).await?;
        let refused = delta > 0
            && (owner_usage.saturating_add(delta) > self.policy.owner_bytes
                || deployment_usage.saturating_add(delta) > self.policy.deployment_bytes);
        if refused {
            sqlx::query(
                "UPDATE document_labels SET archive_requested_at=NULL,archive_error='storage quota exceeded' \
                 WHERE id=$1 AND archive_key IS NULL",
            )
            .bind(id)
            .execute(&mut **tx)
            .await?;
            tx.commit().await?;
            return Ok(ArchiveAttach::RefusedQuota);
        }
        // Existing catalog metadata is authoritative: duplicate labels adopt
        // it without comparing the current encoder's size or version.
        sqlx::query(
            "INSERT INTO document_archives (storage_key,document_id,tree_digest,content_digest,byte_length) \
             VALUES($1,$2,$3,$4,$5) ON CONFLICT(storage_key) DO NOTHING",
        )
        .bind(&object.storage_key)
        .bind(document_id)
        .bind(object.tree_digest.as_deref())
        .bind(object.content_digest.as_deref())
        .bind(object.byte_length)
        .execute(&mut **tx)
        .await?;
        let stored: ArchiveObject = sqlx::query_as(
            "SELECT document_id,storage_key,tree_digest,content_digest,byte_length \
             FROM document_archives WHERE storage_key=$1",
        )
        .bind(&object.storage_key)
        .fetch_one(&mut **tx)
        .await?;
        if stored.document_id != document_id {
            return Err(Error::Conflict(
                "archive key belongs to another document".into(),
            ));
        }
        let changed = sqlx::query(
            "UPDATE document_labels SET archive_key=$2,archive_error=NULL,archive_requested_at=NULL \
             WHERE id=$1 AND archive_key IS NULL",
        )
        .bind(id)
        .bind(&object.storage_key)
        .execute(&mut **tx)
        .await?
        .rows_affected()
            == 1;
        tx.commit().await?;
        Ok(if changed {
            ArchiveAttach::Attached
        } else {
            ArchiveAttach::AlreadyAttached
        })
    }

    pub async fn archive_object(
        &self,
        document_id: Uuid,
        storage_key: &str,
    ) -> Result<Option<ArchiveObject>> {
        sqlx::query_as(
            "SELECT document_id,storage_key,tree_digest,content_digest,byte_length \
             FROM document_archives WHERE document_id=$1 AND storage_key=$2",
        )
        .bind(document_id)
        .bind(storage_key)
        .fetch_optional(&self.pool)
        .await
        .map_err(Error::from)
    }

    /// It did not. `archive_requested_at` is left in place, so the startup
    /// scan tries again (§8.5).
    pub async fn note_label_archive_error(&self, id: Uuid, message: &str) -> Result<()> {
        let mut tx = self.begin_write(Fence::Required, &[]).await?;
        sqlx::query(
            "UPDATE document_labels SET archive_error=$2 WHERE id=$1 AND archive_key IS NULL",
        )
        .bind(id)
        .bind(message)
        .execute(&mut **tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Every archive key the deployment holds, for the backup enumerator and
    /// the orphan sweeper (§8.5).
    pub async fn label_archive_keys(&self, after: Option<&str>, limit: i64) -> Result<Vec<String>> {
        if !(1..=1000).contains(&limit) {
            return Err(Error::Invalid(
                "archive key page limit must be 1..=1000".into(),
            ));
        }
        sqlx::query_scalar(
            "SELECT storage_key FROM document_archives \
             WHERE storage_key > COALESCE($1,'') ORDER BY storage_key LIMIT $2",
        )
        .bind(after)
        .bind(limit)
        .fetch_all(&self.pool)
        .await
        .map_err(Error::from)
    }
}

impl PostgresCatalog {
    /// One label by id alone, for the background worker: the startup scan
    /// returns ids, and the row itself says which document it belongs to.
    pub async fn label_by_id(&self, id: Uuid) -> Result<Option<LabelRecord>> {
        sqlx::query_as::<_, LabelRecord>(sqlx::AssertSqlSafe(format!("{SELECT} WHERE l.id=$1")))
            .bind(id)
            .fetch_optional(&self.pool)
            .await
            .map_err(Error::from)
    }

    /// Deletes every label and archive of the document, and every asset row
    /// whose digest is not in `referenced` and that is older than the one-hour
    /// upload grace. The grace exists because an upload records its row before
    /// the edit that names it in the document arrives, so a fresh unnamed figure
    /// may be about to be named. Note that 0001_catalog.sql's "nothing deletes
    /// from this table" on document_assets now has this one exception besides
    /// the document's own cascade. Runs inside the caller's fenced command
    /// transaction. The chat is deleted too, but only when `chat_owner` is the
    /// account that owns the document, checked here under a row lock.
    pub async fn trim_retained_in_transaction(
        &self,
        tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
        document_id: Uuid,
        referenced: &[Vec<u8>],
        buffered_chat: &[Uuid],
        chat_owner: Option<Uuid>,
    ) -> Result<TrimOutcome> {
        // Labels first: document_labels has an FK (document_id, archive_key) ->
        // document_archives ON DELETE CASCADE, so deleting labels first lets
        // rows_affected count every label.
        let versions = sqlx::query("DELETE FROM document_labels WHERE document_id=$1")
            .bind(document_id)
            .execute(&mut **tx)
            .await?
            .rows_affected() as i64;
        let archive_bytes: Vec<i64> = sqlx::query_scalar(
            "DELETE FROM document_archives WHERE document_id=$1 RETURNING byte_length",
        )
        .bind(document_id)
        .fetch_all(&mut **tx)
        .await?;
        let figure_bytes: Vec<i64> = sqlx::query_scalar(
            "DELETE FROM document_assets WHERE document_id=$1 \
             AND NOT (digest = ANY($2::bytea[])) \
             AND created_at < now() - interval '1 hour' \
             RETURNING byte_length",
        )
        .bind(document_id)
        .bind(referenced.to_vec())
        .fetch_all(&mut **tx)
        .await?;
        let mut chat_cleared = false;
        let mut chat = ChatCleared::default();
        if let Some(trimmer) = chat_owner {
            let owner: Option<Uuid> =
                sqlx::query_scalar("SELECT owner_id FROM documents WHERE id=$1 FOR UPDATE")
                    .bind(document_id)
                    .fetch_optional(&mut **tx)
                    .await?;
            if owner == Some(trimmer) {
                chat = self
                    .clear_chat_in_transaction(tx, document_id, buffered_chat)
                    .await?;
                chat_cleared = true;
            }
        }
        Ok(TrimOutcome {
            versions,
            version_bytes: archive_bytes.iter().sum(),
            figures: figure_bytes.len() as i64,
            figure_bytes: figure_bytes.iter().sum(),
            chat_messages: chat.rows,
            chat_bytes: chat.bytes,
            chat_stored_buffered: chat.stored_buffered,
            chat_cleared,
        })
    }

    /// Checks whether a label still exists, under the caller's transaction lock.
    pub async fn label_exists_in_transaction(
        &self,
        tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
        document_id: Uuid,
        label_id: Uuid,
    ) -> Result<bool> {
        sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM document_labels WHERE id=$1 AND document_id=$2)",
        )
        .bind(label_id)
        .bind(document_id)
        .fetch_one(&mut **tx)
        .await
        .map_err(Error::from)
    }
}
