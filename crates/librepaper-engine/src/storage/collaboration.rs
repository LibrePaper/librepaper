//! The compaction base: one compressed Loro snapshot under the log.
//!
//! The log itself is `document_updates`, which `storage::postgres::log`
//! writes and reads. What is here is the blob half: the base is too large for
//! a row, so it lives in the object store under a key the catalogue names,
//! and this is the only place that writes or reads it.
//!
//! A base is `ExportMode::Snapshot` rather than a bare update history,
//! because §8.4 step 4 proves coverage against the snapshot's own header
//! before deleting the rows behind it -- and a snapshot is what a cold build
//! wants to load anyway.
//!
//! The compressed base is bounded by the log quota. The expanded base is
//! bounded by the memory reservation the reader holds for it, and the
//! compressed size says nothing about it: a reader measures it with
//! [`expanded_length`] before it reserves.

use std::io::{Cursor, Read};
use std::sync::Arc;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use super::blob::{BlobError, BlobStore};
use super::postgres::{NewSnapshot, PostgresCatalog};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Database(#[from] super::postgres::Error),
    #[error(transparent)]
    Blob(#[from] BlobError),
    #[error("{0}")]
    Invalid(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

pub struct CollaborationStorage {
    catalog: Arc<PostgresCatalog>,
    blobs: Arc<dyn BlobStore>,
}

impl CollaborationStorage {
    pub fn new(catalog: Arc<PostgresCatalog>, blobs: Arc<dyn BlobStore>) -> Self {
        Self { catalog, blobs }
    }

    /// The compaction base of one document, verified and decompressed. Empty
    /// when the document has no base, which is every document that has never
    /// been compacted.
    pub async fn read_document_base(
        &self,
        document_id: Uuid,
        expanded_limit: u64,
    ) -> Result<Vec<u8>, Error> {
        let encoded = self.read_encoded_base(document_id).await?;
        decompress(&encoded, expanded_limit)
    }

    /// The compaction base as stored, verified and still compressed. What a
    /// cache build starts from, and what a join sends to a client that covers
    /// none of it (§4.3, §6.2). Empty when the document has no base.
    pub async fn read_encoded_base(&self, document_id: Uuid) -> Result<Vec<u8>, Error> {
        let Some(base) = self.catalog.log_base(document_id).await? else {
            return Ok(Vec::new());
        };
        let encoded = self.blobs.get(&base.snapshot_key).await?;
        if encoded.len() as i64 != base.snapshot_bytes
            || librepaper_base::digest::Digest::of(&encoded)
                .as_bytes()
                .as_slice()
                != base.snapshot_digest
        {
            return Err(Error::Invalid(
                "collaboration base failed integrity verification".into(),
            ));
        }
        Ok(encoded)
    }

    /// §8.4 step 5, first half: compress the proven snapshot and put it in
    /// the object store under a key nothing references yet.
    ///
    /// Separate from the activation that will reference it, because the two
    /// have to be held differently. This is compression and an object-store
    /// round trip over as much as the log quota, and the caller runs it with no
    /// lock held so typing is not stalled behind it; the activation is a
    /// short transaction the caller runs under the sequencer's compaction
    /// gate, so nothing can read the base and the rows in disagreement
    /// (`log::sequencer::Sequencer::compaction_gate`). A base written here
    /// and never activated is inert -- no row names it -- and the orphan
    /// sweep collects it.
    ///
    /// Nothing here checks coverage: the proof needs a Loro decoder and this
    /// module deliberately has none.
    pub async fn write_base(
        &self,
        document_id: Uuid,
        snapshot: &[u8],
        compressed_limit: usize,
    ) -> Result<NewSnapshot, Error> {
        let encoded = zstd::stream::encode_all(Cursor::new(snapshot), 3)?;
        if encoded.len() > compressed_limit {
            return Err(Error::Invalid(
                "collaboration base exceeds the log quota".into(),
            ));
        }
        let digest = *librepaper_base::digest::Digest::of(&encoded).as_bytes();
        let base_id = super::postgres::new_id();
        let key = format!("documents/{document_id}/collaboration/{base_id}.loro.zst");
        self.blobs
            .put_new(&key, encoded.clone(), "application/zstd")
            .await?;
        if self.blobs.length(&key).await? != encoded.len() as u64 {
            return Err(Error::Invalid(
                "collaboration base failed verification".into(),
            ));
        }
        Ok(NewSnapshot {
            key,
            digest,
            bytes: encoded.len() as i64,
        })
    }
}

/// When a base that compaction replaced stops being readable (§8.4 step 5).
/// A reader already downloading the old one is not cut off mid-stream.
pub fn superseded_base_deadline() -> OffsetDateTime {
    OffsetDateTime::now_utc() + Duration::days(7)
}

/// How long a compressed base is once expanded, or `None` past `limit`.
/// Streams into a sink, so it costs the decoder's window and no more, and
/// stops one byte past the limit.
pub fn expanded_length(encoded: &[u8], limit: u64) -> Result<Option<u64>, Error> {
    if encoded.is_empty() {
        return Ok(Some(0));
    }
    let mut decoder =
        zstd::stream::Decoder::new(Cursor::new(encoded))?.take(limit.saturating_add(1));
    let length = std::io::copy(&mut decoder, &mut std::io::sink())?;
    Ok((length <= limit).then_some(length))
}

pub fn decompress(encoded: &[u8], expanded_limit: u64) -> Result<Vec<u8>, Error> {
    let mut decoded = Vec::new();
    if encoded.is_empty() {
        return Ok(decoded);
    }
    zstd::stream::Decoder::new(Cursor::new(encoded))?
        .take(expanded_limit.saturating_add(1))
        .read_to_end(&mut decoded)?;
    if decoded.len() as u64 > expanded_limit {
        return Err(Error::Invalid(
            "expanded collaboration base exceeds its memory reservation".into(),
        ));
    }
    Ok(decoded)
}
