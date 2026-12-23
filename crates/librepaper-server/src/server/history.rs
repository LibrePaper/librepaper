//! The timeline routes: the manifest, one label, naming it, and restoring the
//! document to it.
//!
//! `document_versions` and `document_checkpoints` are gone (§8.2, §12): the
//! timeline is `document_labels`, a name and a moment -- vector, frontier and
//! projection digest -- with nothing eagerly rendered or archived beside it.
//! A label's content is read the same way the live head is, by asking the
//! sequencer to project at a frontier (§4.4); there is no separate "ready"
//! state to poll before that answer exists. What *is* produced on request is
//! a plain-source archive for export (§8.5), which `handle_label_read` asks
//! for on `?archive=1` rather than assuming a client wants one on every read.

use super::*;

#[cfg(test)]
#[path = "history_authorization_tests.rs"]
mod history_authorization_tests;

/// The longest a label's name may be, in characters. Long enough for
/// "submitted after review, second round" and short enough that the history
/// panel is a list of names rather than of paragraphs.
pub(super) const MAX_LABEL: usize = 120;

fn is_label_id(value: &str) -> bool {
    uuid::Uuid::parse_str(value).is_ok()
}

/// One entry of the live document, by id. A document can hold two texts at one
/// path, and a path entry can outlive its text, so the entries are listed per
/// id rather than per path.
struct LiveEntry {
    id: String,
    path: Option<String>,
    has_text: bool,
}

/// Every id that has a text or a path entry in `draft`, duplicates included.
fn live_entries(draft: &loro::LoroDoc) -> Vec<LiveEntry> {
    use librepaper_document::document::roots::Roots;
    let roots = Roots::new(draft);
    let ids: std::collections::BTreeSet<String> = roots
        .files()
        .keys()
        .chain(roots.paths().keys())
        .map(|key| key.to_string())
        .collect();
    ids.into_iter()
        .map(|id| LiveEntry {
            path: roots.path_of(&id),
            has_text: roots.text_by_id(&id).is_some(),
            id,
        })
        .collect()
}

/// Restore text bodies by stable Loro identity, working id by id.
///
/// Each saved text lands on one id: its own id, or, for a saved version that
/// carries no ids, the first live text at its path that no saved id claims, or
/// a fresh id. Every named live id not landing anywhere is removed, which takes
/// out duplicates and path entries whose text is gone. A text with no path is
/// not in any saved version and is left alone unless a saved id lands on it.
/// Then the ids that stay are moved to their saved paths and given their saved
/// bodies, and the missing ones are recreated. Paths are only assigned once every id that is going is
/// gone, so swaps and path reuse have the same semantics as a simultaneous
/// rename. The result is checked by id before the draft is used.
fn restore_texts(draft: &loro::LoroDoc, texts: &[(String, String, String)]) -> Result<(), String> {
    use librepaper_base::text::LineEnding;
    use librepaper_document::document::roots::Roots;
    use librepaper_document::document::session::{
        mint_id, put_text_body_by_id, put_text_with_id, remove_id, set_path_by_id,
    };
    let live = live_entries(draft);

    // The id each saved text lands on.
    let mut claimed: std::collections::HashSet<String> = texts
        .iter()
        .filter(|(_, _, id)| !id.is_empty())
        .map(|(_, _, id)| id.clone())
        .collect();
    let mut targets: Vec<String> = Vec::with_capacity(texts.len());
    for (path, _, id) in texts {
        if !id.is_empty() {
            targets.push(id.clone());
            continue;
        }
        let target = live
            .iter()
            .find(|entry| {
                entry.has_text
                    && entry.path.as_deref() == Some(path.as_str())
                    && !claimed.contains(&entry.id)
            })
            .map(|entry| entry.id.clone())
            .unwrap_or_else(mint_id);
        claimed.insert(target.clone());
        targets.push(target);
    }

    // Remove every named entry that is not kept, and the path entries of kept
    // ids whose text is gone, so their paths are free for the recreation below.
    let kept: std::collections::HashSet<&str> = targets.iter().map(String::as_str).collect();
    for entry in &live {
        let keep = kept.contains(entry.id.as_str()) && entry.has_text;
        if !keep && entry.path.is_some() {
            remove_id(draft, &entry.id);
        }
    }

    // Move the ids that stay and write their bodies.
    let roots = Roots::new(draft);
    let mut missing = Vec::new();
    for ((path, body, _), target) in texts.iter().zip(&targets) {
        if roots.text_by_id(target).is_some() {
            // An unchanged path is left alone, so a rename made at the same time survives.
            let placed = roots.path_of(target).as_deref() == Some(path.as_str())
                || set_path_by_id(draft, target, path);
            if !placed || !put_text_body_by_id(draft, target, body) {
                return Err(format!(
                    "could not restore text identity {target} at {path}"
                ));
            }
        } else {
            missing.push((path, body, target));
        }
    }

    // Recreate the missing ids, now that every kept id is at its saved path.
    for (path, body, target) in missing {
        if !put_text_with_id(draft, target, path, body) {
            return Err(format!(
                "could not recreate text identity {target} at {path}"
            ));
        }
    }

    // Check by id: one file per saved text, at its path, with its body, and no
    // two files at one path.
    let named: Vec<LiveEntry> = live_entries(draft)
        .into_iter()
        .filter(|entry| entry.has_text && entry.path.is_some())
        .collect();
    let mut seen_paths = std::collections::HashSet::new();
    let paths_unique = named
        .iter()
        .all(|entry| seen_paths.insert(entry.path.clone()));
    let roots = Roots::new(draft);
    let identities_match = texts.iter().zip(&targets).all(|((path, body, _), target)| {
        let expected = LineEnding::normalise(body);
        roots.path_of(target).as_deref() == Some(path.as_str())
            && roots
                .text_by_id(target)
                .is_some_and(|text| text.to_string() == expected.as_ref())
    });
    if named.len() != texts.len() || !paths_unique || !identities_match {
        return Err("restored text identity mapping did not match the saved version".into());
    }
    Ok(())
}

/// The digest that names a document's head, computed in one canonical order.
///
/// `VersionVector::encode` serializes an internal hash map, so two equal
/// vectors can encode to different bytes depending on how they were built or
/// unloaded. Hashing the entries sorted by peer, with the zero counters that
/// equality already ignores left out, gives the same head for the same vector
/// however it was reached.
fn head_digest(encoded: &[u8]) -> Result<String, loro::LoroError> {
    // Empty bytes are the empty vector, as `sequencer::decode_vector` reads them.
    let vector = if encoded.is_empty() {
        loro::VersionVector::default()
    } else {
        loro::VersionVector::decode(encoded)?
    };
    let mut entries: Vec<(u64, i32)> = vector
        .iter()
        .filter(|(_, counter)| **counter > 0)
        .map(|(peer, counter)| (*peer, *counter))
        .collect();
    entries.sort_unstable_by_key(|(peer, _)| *peer);
    let mut hash = Sha256::new();
    for (peer, counter) in entries {
        hash.update(peer.to_be_bytes());
        hash.update(counter.to_be_bytes());
    }
    Ok(hex::encode(hash.finalize()))
}

/// The prefix that spells a comment's own frontier rather than a named
/// label, shared with `web/src/lib/moment.js`'s `MOMENT`. A comment made
/// against the live draft has no label to fetch by (nothing writes a source
/// archive for a comment, §7.3), but its `OriginalAnchor.frontier` is a
/// position `with_fork_at` can reconstruct directly (§2.1, §8.2), so the
/// same `GET .../history/{sha}` route answers it too rather than needing a
/// second endpoint and a second client branch.
const MOMENT: &str = "frontier:";

/// The naming metadata a label carries and a comment's own frontier does
/// not: who wrote it, when, and under what name. Grouped so `projection_wire`
/// takes one bundle of "what this moment is called" alongside the moment
/// itself, rather than four positional strings a caller could transpose.
struct MomentMetadata<'a> {
    sha: &'a str,
    at: &'a str,
    by: &'a str,
    label: Option<&'a str>,
    reason: &'a str,
}

/// The JSON shape both a label and a comment's own frontier answer in, so a
/// client reading a historical passage does not need to know which one it
/// asked for.
fn projection_wire(
    metadata: MomentMetadata<'_>,
    storage_id: &str,
    source_format: &str,
    projected: librepaper_document::document::projection::Projected,
) -> Value {
    use librepaper_document::document::projection::VersionSnapshot;
    let MomentMetadata {
        sha,
        at,
        by,
        label,
        reason,
    } = metadata;
    let librepaper_document::document::projection::Projected {
        projection,
        mut texts,
        retained,
    } = projected;
    texts.retain(|path, _| {
        projection
            .files
            .get(path)
            .is_some_and(|entry| entry.kind == "text")
    });
    let snapshot = VersionSnapshot {
        sha: sha.to_string(),
        tree_sha: projection.digest().to_hex(),
        storage_id: storage_id.to_string(),
        at: at.to_string(),
        by: by.to_string(),
        label: label.map(str::to_string),
        reason: reason.to_string(),
        source_format: source_format.to_string(),
        files: projection.files,
        texts,
        retained,
    };
    serde_json::to_value(snapshot).expect("a snapshot serializes")
}

/// The projection at a frontier, with each text's pending suggestions undone
/// when `unsuggested` is set.
async fn projection_for(
    room: &Room,
    frontier: &loro::Frontiers,
    unsuggested: bool,
) -> Result<
    librepaper_document::document::projection::Projected,
    librepaper_engine::log::SequencerError,
> {
    if unsuggested {
        room.log().projection_at_unsuggested(frontier).await
    } else {
        room.log().projection_at(frontier).await
    }
}

/// A command's request id, cast to the number a batch's `client_seq` column
/// holds (§7.3). Nothing compares this to another peer's own sequence, so
/// the exact mapping does not matter -- only that it is stable across a
/// retry that reuses the same request id.
fn client_seq_of(id: uuid::Uuid) -> i64 {
    i64::from_be_bytes(id.as_bytes()[..8].try_into().expect("a uuid is 16 bytes"))
}

/// Restores the document to an earlier projection (§7.1: "restore |
/// `expected_frontier` equals the head frontier"). The precondition is what
/// keeps a restore from silently discarding a concurrent edit the caller
/// never saw: if the head has moved since the caller last looked, this
/// refuses rather than guessing which state was meant.
struct Restore {
    request_id: uuid::Uuid,
    document_id: uuid::Uuid,
    /// The version being restored, rechecked under the lock because a trim can
    /// delete it after the handler read it.
    label_id: uuid::Uuid,
    catalog: std::sync::Arc<librepaper_engine::storage::postgres::PostgresCatalog>,
    expected_frontier: Vec<u8>,
    /// Each restored text as `(path, body, original id)`. The id comes from
    /// the projection being restored and is what keeps a restore from
    /// severing identity: see `evaluate`.
    texts: Vec<(String, String, String)>,
    assets: Vec<(String, String)>,
    author_account_id: Option<uuid::Uuid>,
    author_label: String,
    /// The head's version vector when the restore was evaluated: the state
    /// the restore replaces, kept as a `superseded` version so that the
    /// work after the restored moment stays reachable from history.
    replaced_vector: Vec<u8>,
}

impl librepaper_engine::log::Command for Restore {
    type Output = ();

    fn name(&self) -> &'static str {
        "restore"
    }

    // §7.2: a retry with the same `request_id` finds the `document_labels`
    // row this command's transaction wrote and returns without merging
    // twice. Checked here, before the sequencer's lock is taken, because by
    // the time `transact` could look this up the sequencer has already
    // prepared a second copy of the restore and inserted the log row
    // carrying it.
    fn replay(
        &mut self,
    ) -> futures_util::future::BoxFuture<
        '_,
        std::result::Result<Option<Self::Output>, librepaper_engine::log::CommandError>,
    > {
        Box::pin(async move {
            self.catalog
                .label_by_request(self.document_id, self.request_id)
                .await
                .map(|found| found.map(|_| ()))
                .map_err(librepaper_engine::log::CommandError::Storage)
        })
    }

    fn evaluate(
        &mut self,
        head: &librepaper_engine::log::Head<'_>,
    ) -> std::result::Result<
        Option<librepaper_engine::log::PreparedSource>,
        librepaper_engine::log::CommandError,
    > {
        if head.frontier.encode() != self.expected_frontier {
            return Err(librepaper_engine::log::CommandError::Conflict(
                "the document changed since that moment; refresh before restoring".into(),
            ));
        }
        self.replaced_vector = head.vector.encode();
        let texts = &self.texts;
        let assets = &self.assets;
        let client_seq = client_seq_of(self.request_id);
        head.prepare(client_seq, move |draft| {
            let wanted_assets: std::collections::HashSet<&str> =
                assets.iter().map(|(path, _)| path.as_str()).collect();
            for path in librepaper_document::document::session::assets_of(draft).into_keys() {
                if !wanted_assets.contains(path.as_str()) {
                    librepaper_document::document::session::remove_asset(draft, &path);
                }
            }
            // Preserve saved Loro identities while restoring bodies and paths.
            restore_texts(draft, texts)?;
            for (path, digest) in assets {
                librepaper_document::document::session::put_asset(draft, path, digest);
            }
            Ok(())
        })
        .map_err(librepaper_engine::log::CommandError::Conflict)
    }

    fn transact<'a>(
        &'a mut self,
        tx: &'a mut sqlx::Transaction<'_, sqlx::Postgres>,
        evidence: &'a librepaper_engine::log::Evidence,
    ) -> futures_util::future::BoxFuture<
        'a,
        std::result::Result<Self::Output, librepaper_engine::log::CommandError>,
    > {
        Box::pin(async move {
            // Recheck the label and figures under the lock. A trim can delete both
            // after the handler read them but before this command locks the sequencer.
            if !self
                .catalog
                .label_exists_in_transaction(tx, self.document_id, self.label_id)
                .await
                .map_err(librepaper_engine::log::CommandError::Storage)?
            {
                return Err(librepaper_engine::log::CommandError::Conflict(
                    "that version was deleted by a history trim".to_string(),
                ));
            }
            let digests: Vec<Vec<u8>> = self
                .assets
                .iter()
                .filter_map(|(_, digest_hex)| hex::decode(digest_hex).ok())
                .collect();
            if !digests.is_empty()
                && self
                    .catalog
                    .missing_assets_in_transaction(tx, self.document_id, &digests)
                    .await
                    .map_err(librepaper_engine::log::CommandError::Storage)?
                    > 0
            {
                return Err(librepaper_engine::log::CommandError::Conflict(
                    "a figure that version names has been deleted".to_string(),
                ));
            }
            // What the restore replaces goes into history first, so that
            // everything written after the restored moment can be read and
            // restored in turn. Skipped when the newest version already
            // holds exactly this tree: a second row would say nothing new.
            let replaced_digest = hex::decode(&evidence.before_digest)
                .ok()
                .and_then(|bytes| <[u8; 32]>::try_from(bytes.as_slice()).ok());
            let newest: Option<Option<Vec<u8>>> = sqlx::query_scalar(
                "SELECT tree_digest FROM document_labels WHERE document_id=$1 \
                 ORDER BY sequence DESC LIMIT 1",
            )
            .bind(self.document_id)
            .fetch_optional(&mut **tx)
            .await
            .map_err(|error| librepaper_engine::log::CommandError::Storage(error.into()))?;
            let already_kept = replaced_digest.is_some()
                && newest.flatten().as_deref() == replaced_digest.as_ref().map(|d| d.as_slice());
            if !already_kept {
                self.catalog
                    .insert_label(
                        tx,
                        &librepaper_engine::storage::postgres::NewLabel {
                            id: uuid::Uuid::new_v4(),
                            document_id: self.document_id,
                            source_sequence: evidence.source_sequence,
                            vector: self.replaced_vector.clone(),
                            frontier: evidence.before_frontier.clone(),
                            tree_digest: replaced_digest,
                            label: None,
                            reason: "superseded".to_string(),
                            request_id: None,
                            author_account_id: self.author_account_id,
                            author_label: self.author_label.clone(),
                        },
                    )
                    .await
                    .map_err(librepaper_engine::log::CommandError::Storage)?;
            }
            let frontier = evidence
                .after_frontier
                .clone()
                .unwrap_or_else(|| evidence.before_frontier.clone());
            let digest_hex = evidence
                .after_digest
                .as_deref()
                .unwrap_or(&evidence.before_digest);
            let tree_digest = hex::decode(digest_hex)
                .ok()
                .and_then(|bytes| <[u8; 32]>::try_from(bytes.as_slice()).ok());
            self.catalog
                .insert_label(
                    tx,
                    &librepaper_engine::storage::postgres::NewLabel {
                        id: uuid::Uuid::new_v4(),
                        document_id: self.document_id,
                        source_sequence: evidence.source_sequence,
                        vector: evidence.vector.clone(),
                        frontier,
                        tree_digest,
                        label: None,
                        reason: self.name().to_string(),
                        request_id: Some(self.request_id),
                        author_account_id: self.author_account_id,
                        author_label: self.author_label.clone(),
                    },
                )
                .await
                .map_err(librepaper_engine::log::CommandError::Storage)?;
            Ok(())
        })
    }
}

/// What a trim leaves unreachable. Reads the head's figure digests in
/// `evaluate`, under the sequencer lock, and deletes in `transact`, inside the
/// same lock, so no edit can name a figure between the read and the delete.
struct TrimRetained {
    document_id: uuid::Uuid,
    catalog: std::sync::Arc<librepaper_engine::storage::postgres::PostgresCatalog>,
    referenced: Vec<Vec<u8>>,
    /// The ids in the room's chat buffer, read under the chat lock.
    buffered_chat: Vec<uuid::Uuid>,
    owner: Option<uuid::Uuid>,
}

impl librepaper_engine::log::Command for TrimRetained {
    type Output = librepaper_engine::storage::postgres::TrimOutcome;

    fn name(&self) -> &'static str {
        "history-trim"
    }

    fn authority(&self) -> librepaper_engine::log::sequencer::Rung {
        librepaper_engine::log::sequencer::Rung::Owner
    }

    fn evaluate(
        &mut self,
        head: &librepaper_engine::log::Head<'_>,
    ) -> std::result::Result<
        Option<librepaper_engine::log::PreparedSource>,
        librepaper_engine::log::CommandError,
    > {
        self.referenced = head
            .projection
            .projection
            .files
            .values()
            .filter(|file| file.kind != "text")
            .filter_map(|file| hex::decode(&file.digest).ok())
            .collect();
        Ok(None)
    }

    fn transact<'a>(
        &'a mut self,
        tx: &'a mut sqlx::Transaction<'_, sqlx::Postgres>,
        _evidence: &'a librepaper_engine::log::Evidence,
    ) -> futures_util::future::BoxFuture<
        'a,
        std::result::Result<Self::Output, librepaper_engine::log::CommandError>,
    > {
        Box::pin(async move {
            self.catalog
                .trim_retained_in_transaction(
                    tx,
                    self.document_id,
                    &self.referenced,
                    &self.buffered_chat,
                    self.owner,
                )
                .await
                .map_err(librepaper_engine::log::CommandError::from)
        })
    }
}

/// A label row, on the wire.
fn label_wire(row: &librepaper_engine::storage::postgres::LabelRecord) -> Value {
    let row = librepaper_document::document::projection::LabelRow {
        sha: row.id.to_string(),
        sequence: row.sequence,
        at: row
            .created_at
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap_or_default(),
        by: row.author_label.clone(),
        label: row.label.clone(),
        reason: row.reason.clone(),
        tree_sha: row.tree_digest.as_ref().map(hex::encode),
        frontier: librepaper_room::room::encode_update(&row.frontier),
        archive_status: if row.archive_key.is_some() {
            "ready"
        } else if row.archive_error.is_some() {
            "failed"
        } else if row.archive_requested_at.is_some() {
            "pending"
        } else {
            "none"
        }
        .to_string(),
    };
    serde_json::to_value(row).expect("a label row serializes")
}

impl Server {
    /// The document's manifest: every label, newest first, or only the named
    /// ones when `named=1` (or `named=true`) is in the query.
    ///
    /// Every page carries `head`, a digest of the accepted state with buffered
    /// updates included. Clients compare it by equality only, to skip reads
    /// when nothing has changed.
    ///
    /// Editor-only, as the manifest has always been: a label names a moment
    /// in the document's own past, which is information about the people
    /// writing it.
    pub(super) async fn handle_history(
        &self,
        headers: &HeaderMap,
        context: &RequestContext,
        slug: &str,
        query: Option<&str>,
    ) -> Reply {
        let arrival = &context.arrival;
        if !self.valid_slug(slug) {
            return plain(400, "bad slug");
        }
        if cross_site_refused(headers, arrival) {
            return write_json(403, &cross_site_refusal());
        }
        let entry = match self
            .authorize::<access::rung::Edit>(context, headers, slug, None)
            .await
        {
            Ok(auth) => auth.entry,
            Err(refusal) => return access::deny(&refusal),
        };
        // The room is not opened: its admission and anchor backfill are work
        // this read does not need, because the document id is all it wants.
        let Ok(document_id) = uuid::Uuid::parse_str(&entry.storage_id) else {
            return plain(404, "not found");
        };
        let (after, limit, named) = query
            .map(|raw| {
                let values: HashMap<_, _> = url::form_urlencoded::parse(raw.as_bytes())
                    .into_owned()
                    .collect();
                let after = values
                    .get("after")
                    .and_then(|value| value.parse::<i64>().ok());
                let limit = i64::from(pages::clamp_limit(
                    values.get("limit").map(String::as_str),
                    64,
                    200,
                ));
                let named = matches!(values.get("named").map(String::as_str), Some("1" | "true"));
                (after, limit, named)
            })
            .unwrap_or((None, 64, false));
        let page = if named {
            self.store
                .catalog
                .named_label_page(document_id, after, limit)
                .await
        } else {
            self.store
                .catalog
                .label_page(document_id, after, limit)
                .await
        };
        let rows = match page {
            Ok(rows) => rows,
            Err(error) => return refused("read the catalogue", &error.into()),
        };
        let next_cursor = (rows.len() as i64 == limit)
            .then(|| rows.last().map(|row| row.sequence))
            .flatten();
        let labels: Vec<_> = rows.iter().map(label_wire).collect();
        let head_vector = match self.rooms.registry().head_vector(document_id).await {
            Ok(vector) => vector,
            Err(error) => return refused("read the head", &error.into()),
        };
        let head = match head_digest(&head_vector) {
            Ok(head) => head,
            Err(error) => {
                return refused(
                    "read the head",
                    &librepaper_room::room::WriteError::Storage(error.to_string()),
                )
            }
        };
        let mut body = json!({
            "slug": entry.slug,
            "head": head,
            "labels": labels,
        });
        if let Some(next) = next_cursor {
            body["next_cursor"] = json!(next);
        }
        let mut response = write_json(200, &body);
        set(&mut response, "cache-control", "private, no-store");
        response
    }

    /// Who has written into this document, one row per Loro peer.
    ///
    /// A peer is a writer's identity inside the CRDT, and browser sessions
    /// get a fresh random one each time, so several rows can belong to the
    /// same person. Each row carries the name its writes were filed under
    /// when the server first saw that peer. Editors and owners only, the same
    /// as the history: who wrote what is information about the people writing
    /// the document, and a reader has no business with it.
    pub(super) async fn handle_authors(
        &self,
        headers: &HeaderMap,
        context: &RequestContext,
        slug: &str,
    ) -> Reply {
        let arrival = &context.arrival;
        if !self.valid_slug(slug) {
            return plain(400, "bad slug");
        }
        if cross_site_refused(headers, arrival) {
            return write_json(403, &cross_site_refusal());
        }
        let entry = match self
            .authorize::<access::rung::Edit>(context, headers, slug, None)
            .await
        {
            Ok(auth) => auth.entry,
            Err(refusal) => return access::deny(&refusal),
        };
        // The room is not opened: its admission and anchor backfill are work
        // this read does not need, because the document id is all it wants.
        let Ok(document_id) = uuid::Uuid::parse_str(&entry.storage_id) else {
            return plain(404, "not found");
        };
        let authors = match self.store.catalog.document_peer_authors(document_id).await {
            Ok(authors) => authors,
            Err(error) => return refused("read the catalogue", &error.into()),
        };
        // A peer is sent as a decimal string because a JavaScript number cannot
        // hold all of a u64 without losing the low bits.
        let rows: Vec<Value> = authors
            .iter()
            .map(|author| {
                json!({
                    "peer": author.peer.to_string(),
                    "name": author.name,
                    "account_id": author.account_id.map(|id| id.to_string()),
                    "agent": author.agent,
                    "first_seen": author
                        .first_seen
                        .format(&time::format_description::well_known::Rfc3339)
                        .unwrap_or_default(),
                })
            })
            .collect();
        let mut response = write_json(200, &json!({"authors": rows}));
        set(&mut response, "cache-control", "private, no-store");
        response
    }

    /// Whether anything is new since a pull, without opening the room.
    ///
    /// The hourly sync poll lands here: the room's admission and anchor
    /// backfill are far more work than a quiet poll deserves, so this reads
    /// the head vector and two label probes straight from storage. `head` is
    /// the string `handle_history` names; `newer` says a named label sits
    /// above `pulled`, and `base` says `pulled` still names a moment that
    /// exists. Same access as `handle_history`.
    pub(super) async fn handle_history_head(
        &self,
        headers: &HeaderMap,
        context: &RequestContext,
        slug: &str,
        query: Option<&str>,
    ) -> Reply {
        let arrival = &context.arrival;
        if !self.valid_slug(slug) {
            return plain(400, "bad slug");
        }
        if cross_site_refused(headers, arrival) {
            return write_json(403, &cross_site_refusal());
        }
        let entry = match self
            .authorize::<access::rung::Edit>(context, headers, slug, None)
            .await
        {
            Ok(auth) => auth.entry,
            Err(refusal) => return access::deny(&refusal),
        };
        let Some(pulled) = query.and_then(|raw| {
            url::form_urlencoded::parse(raw.as_bytes())
                .find(|(name, _)| name == "pulled")
                .and_then(|(_, value)| value.parse::<i64>().ok())
        }) else {
            return plain(400, "bad pulled");
        };
        let Ok(document_id) = uuid::Uuid::parse_str(&entry.storage_id) else {
            return plain(404, "not found");
        };
        let head_vector = match self.rooms.registry().head_vector(document_id).await {
            Ok(vector) => vector,
            Err(error) => return refused("read the head", &error.into()),
        };
        let head = match head_digest(&head_vector) {
            Ok(head) => head,
            Err(error) => {
                return refused(
                    "read the head",
                    &librepaper_room::room::WriteError::Storage(error.to_string()),
                )
            }
        };
        let (newer, base) = match self.store.catalog.label_marks(document_id, pulled).await {
            Ok(marks) => marks,
            Err(error) => return refused("read the catalogue", &error.into()),
        };
        let body = json!({
            "head": head,
            "newer": newer,
            "base": base,
        });
        let mut response = write_json(200, &body);
        set(&mut response, "cache-control", "private, no-store");
        response
    }

    /// The document at one position in its own history, and -- on
    /// `?archive=1` -- the state of a plain-source export of it (§8.5).
    ///
    /// Reading the texts needs nothing that is not already in the log: the
    /// projection at any frontier this document ever had is computed the
    /// same way the live head's is (§4.4), so there is no "not ready yet"
    /// for the ordinary read. The archive is the one part that is produced
    /// on request rather than always available, because it is bytes written
    /// to the object store rather than a read of the log.
    ///
    /// `?unsuggested=1` answers each text with the pending suggestions of
    /// that moment undone, which is the text a sync push is checked against.
    pub(super) async fn handle_label_read(
        &self,
        headers: &HeaderMap,
        context: &RequestContext,
        slug: &str,
        sha: &str,
        query: Option<&str>,
    ) -> Reply {
        let arrival = &context.arrival;
        if !self.valid_slug(slug) {
            return plain(400, "bad slug");
        }
        let moment = sha.strip_prefix(MOMENT);
        if moment.is_none() && uuid::Uuid::parse_str(sha).is_err() {
            return plain(404, "not found");
        }
        if cross_site_refused(headers, arrival) {
            return write_json(403, &cross_site_refusal());
        }
        let entry = match self
            .authorize::<access::rung::Edit>(context, headers, slug, None)
            .await
        {
            Ok(auth) => auth.entry,
            Err(refusal) => return access::deny(&refusal),
        };
        let room = match self.rooms.get(slug).await {
            Ok(room) => room,
            Err(error) => return refused("open the room", &error),
        };
        // `unsuggested=1` answers each text with its pending suggestions
        // undone, the text a sync change is checked against.
        let unsuggested = query.is_some_and(|raw| {
            url::form_urlencoded::parse(raw.as_bytes()).any(|(k, v)| k == "unsuggested" && v == "1")
        });
        if let Some(encoded) = moment {
            // A comment's own frontier, not a named label: there is no
            // archive to poll or request for it (§8.5 is label-keyed), and
            // there is no row to look up -- `with_fork_at` reads the state
            // directly, the same way it does for a label's own frontier a
            // few lines down.
            let wants_archive = query.is_some_and(|raw| {
                url::form_urlencoded::parse(raw.as_bytes()).any(|(k, v)| k == "archive" && v != "0")
            });
            if wants_archive {
                return write_json(
                    400,
                    &json!({"error": "a live moment has no archive to request"}),
                );
            }
            let Some(frontier_bytes) = librepaper_room::room::decode_update(encoded) else {
                return write_json(400, &json!({"error": "the frontier is not base64"}));
            };
            let Ok(frontier) = loro::Frontiers::decode(&frontier_bytes) else {
                return write_json(400, &json!({"error": "the frontier is unreadable"}));
            };
            let projected = match projection_for(&room, &frontier, unsuggested).await {
                Ok(projected) => projected,
                // Before the trim point: the trim dropped the history this
                // moment is rebuilt from, so it cannot come back.
                Err(librepaper_engine::log::SequencerError::Trimmed) => {
                    return write_json(
                        410,
                        &json!({"error": "history before the trim point is gone"}),
                    );
                }
                Err(error) => return sequencer_reply(&error),
            };
            let mut response = write_json(
                200,
                &projection_wire(
                    MomentMetadata {
                        sha,
                        at: "",
                        by: "",
                        label: None,
                        reason: "",
                    },
                    &entry.storage_id,
                    &entry.source_format,
                    projected,
                ),
            );
            set(&mut response, "cache-control", "private, no-store");
            return response;
        }
        let label_id = uuid::Uuid::parse_str(sha).expect("checked above");
        let mut label = match self.store.catalog.label(room.document_id, label_id).await {
            Ok(Some(label)) => label,
            Ok(None) => return plain(404, "not found"),
            Err(error) => return refused("read the catalogue", &error.into()),
        };
        let wants_archive = query.is_some_and(|raw| {
            url::form_urlencoded::parse(raw.as_bytes()).any(|(k, v)| k == "archive" && v != "0")
        });
        let retry_archive = query.is_some_and(|raw| {
            url::form_urlencoded::parse(raw.as_bytes()).any(|(k, v)| k == "retry" && v == "1")
        });
        if wants_archive {
            let should_request = label.archive_key.is_none()
                && ((label.archive_requested_at.is_none() && label.archive_error.is_none())
                    || (retry_archive && label.archive_error.is_some()));
            if should_request {
                if let Err(error) = self
                    .store
                    .catalog
                    .request_label_archive(room.document_id, label_id)
                    .await
                {
                    return write_json(
                        503,
                        &json!({"error": error.to_string(), "retryable": true}),
                    );
                }
                self.background
                    .ask(librepaper_engine::storage::worker::Task::Archive(label_id));
                // An explicit retry clears the old terminal error during
                // admission. Return the row after that write so the caller
                // sees pending (or a fast worker's ready result), not the
                // stale failed state it asked us to retry.
                label = match self.store.catalog.label(room.document_id, label_id).await {
                    Ok(Some(label)) => label,
                    Ok(None) => return plain(404, "not found"),
                    Err(error) => return refused("read the catalogue", &error.into()),
                };
            }
            let mut response = write_json(
                if label.archive_key.is_some() || label.archive_error.is_some() {
                    200
                } else {
                    202
                },
                &label_wire(&label),
            );
            set(&mut response, "cache-control", "private, no-store");
            return response;
        }
        let Ok(frontier) = loro::Frontiers::decode(&label.frontier) else {
            return write_json(
                500,
                &json!({"error": "that label's frontier is unreadable"}),
            );
        };
        let projected = match projection_for(&room, &frontier, unsuggested).await {
            Ok(projected) => projected,
            Err(error) => return sequencer_reply(&error),
        };
        let sha = label.id.to_string();
        let at = label
            .created_at
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap_or_default();
        let mut response = write_json(
            200,
            &projection_wire(
                MomentMetadata {
                    sha: &sha,
                    at: &at,
                    by: &label.author_label,
                    label: label.label.as_deref(),
                    reason: &label.reason,
                },
                &entry.storage_id,
                &entry.source_format,
                projected,
            ),
        );
        set(&mut response, "cache-control", "private, no-store");
        response
    }

    /// The bytes of a label's plain-source archive, once one exists (§8.5).
    /// `handle_label_read`'s `?archive=1` is what requests and polls it;
    /// this is only the download, and it is a 404 until `archive_key` is
    /// set, same as any object that has not been produced yet. `export --at`
    /// needs no CRDT decoder to read what comes back, because a plain-source
    /// tar never was one (§2.1).
    pub(super) async fn handle_label_archive(
        &self,
        headers: &HeaderMap,
        context: &RequestContext,
        slug: &str,
        sha: &str,
    ) -> Reply {
        let arrival = &context.arrival;
        if !self.valid_slug(slug) {
            return plain(400, "bad slug");
        }
        let Ok(label_id) = uuid::Uuid::parse_str(sha) else {
            return plain(404, "not found");
        };
        if cross_site_refused(headers, arrival) {
            return write_json(403, &cross_site_refusal());
        }
        if let Err(refusal) = self
            .authorize::<access::rung::Edit>(context, headers, slug, None)
            .await
        {
            return access::deny(&refusal);
        }
        let room = match self.rooms.get(slug).await {
            Ok(room) => room,
            Err(error) => return refused("open the room", &error),
        };
        let label = match self.store.catalog.label(room.document_id, label_id).await {
            Ok(Some(label)) => label,
            Ok(None) => return plain(404, "not found"),
            Err(error) => return refused("read the catalogue", &error.into()),
        };
        let Some(archive_key) = label.archive_key else {
            return plain(404, "not found");
        };
        crate::server::cost::blob_response(
            self.store.blobs.clone(),
            archive_key,
            &label_id.to_string(),
            headers,
            false,
        )
        .await
    }

    /// Names a label, or takes its name away.
    ///
    /// A `PATCH` because it changes the one field of a label that ever
    /// changes; unlike everything else in this file it needs no source and
    /// no fence beyond the writer epoch (see `PostgresCatalog::rename_label`).
    /// `sha == "current"` is the one exception: a virtual row the history
    /// panel uses to mean "name the document as it stands right now", which
    /// first has to become a real label before it can be named.
    pub(super) async fn handle_label(
        &self,
        request: Request<Body>,
        context: &RequestContext,
        slug: &str,
        sha: &str,
    ) -> Reply {
        let arrival = &context.arrival;
        if !self.valid_slug(slug) {
            return plain(400, "bad slug");
        }
        let current = sha == "current";
        if !current && !is_label_id(sha) {
            return plain(404, "not found");
        }
        if cross_site_refused(request.headers(), arrival) {
            return write_json(403, &cross_site_refusal());
        }
        let auth = match self
            .authorize::<access::rung::Edit>(context, request.headers(), slug, None)
            .await
        {
            Ok(auth) => auth,
            Err(refusal) => return access::deny(&refusal),
        };
        let Ok(body) = to_bytes(request.into_body(), 8 * 1024).await else {
            return write_json(413, &json!({"error": "that label is too long"}));
        };
        let asked: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
        let request_id = asked
            .get("request_id")
            .and_then(Value::as_str)
            .and_then(|value| uuid::Uuid::parse_str(value).ok());
        if current && request_id.is_none() {
            return write_json(
                400,
                &json!({"error": "a current label needs a stable request_id"}),
            );
        }
        let label = asked
            .get("label")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim();
        let label = librepaper_base::util::clean(label, MAX_LABEL);
        let label = label.split_whitespace().collect::<Vec<_>>().join(" ");
        let room = match self.rooms.get(slug).await {
            Ok(room) => room,
            Err(error) => return refused("open the room", &error),
        };
        // The body was an await boundary, so the label is written against a
        // fresh decision and the viewer it produced.
        let label = &label;
        let written = self
            .mutate(&auth, |who, _| {
                async move {
                    let Ok(authority) = who.authority(self.ceiling_for(&who.id)) else {
                        return write_json(403, &json!({"error": "access changed"}));
                    };
                    if current {
                        // `Room::take_label` rather than a second label command of this
                        // module's own: that one had no §7.2 replay lookup, so a retry
                        // of the same request wrote a second row naming the same state.
                        // Name the row in that same command: a replay must not rename it
                        // back over a later explicit rename by another editor.
                        match room
                            .take_label(
                                "label",
                                (!label.is_empty()).then(|| label.clone()),
                                who.attribution(),
                                &authority,
                                request_id,
                            )
                            .await
                        {
                            Ok(row) => write_json(
                                200,
                                &json!({"sha": row.id, "label": row.label.unwrap_or_default()}),
                            ),
                            Err(error) => refused("label a version", &error),
                        }
                    } else {
                        let label_id = uuid::Uuid::parse_str(sha).expect("checked by is_label_id");
                        let named = if label.is_empty() {
                            None
                        } else {
                            Some(label.as_str())
                        };
                        match self
                            .store
                            .catalog
                            .rename_label(room.document_id, label_id, named)
                            .await
                        {
                            Ok(true) => write_json(200, &json!({"sha": label_id, "label": label})),
                            Ok(false) => plain(404, "not found"),
                            Err(error) => write_json(
                                503,
                                &json!({"error": error.to_string(), "retryable": true}),
                            ),
                        }
                    }
                }
            })
            .await;
        match written {
            Ok(reply) => reply,
            Err(refusal) => access::deny(&refusal),
        }
    }

    /// Restores one label into the live document. The caller must be an
    /// editor, which includes an editor share link; readers can inspect the
    /// same label through GET but cannot change the document with it.
    pub(super) async fn handle_restore(
        &self,
        request: Request<Body>,
        context: &RequestContext,
        slug: &str,
    ) -> Reply {
        let headers = request.headers().clone();
        if !self.valid_slug(slug) {
            return plain(400, "bad slug");
        }
        if cross_site_refused(&headers, &context.arrival) {
            return write_json(403, &cross_site_refusal());
        }
        let auth = match self
            .authorize::<access::rung::Edit>(context, request.headers(), slug, None)
            .await
        {
            Ok(auth) => auth,
            Err(refusal) => return access::deny(&refusal),
        };
        let body = match to_bytes(request.into_body(), 16 * 1024).await {
            Ok(body) => body,
            Err(_) => return write_json(413, &json!({"error": "restore request too large"})),
        };
        let asked: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
        let requested = asked
            .get("sha")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim();
        let Ok(label_id) = uuid::Uuid::parse_str(requested) else {
            return write_json(400, &json!({"error": "a label ID is required"}));
        };
        // What the caller believes the head is right now: the restore's own
        // precondition (§7.1). Required, because a restore with nothing to
        // check itself against would silently discard whatever a concurrent
        // editor had just typed.
        let expected = asked
            .get("expected_frontier")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let Some(expected_frontier) = librepaper_room::room::decode_update(expected) else {
            return write_json(
                400,
                &json!({"error": "expected_frontier is required and must be base64"}),
            );
        };

        let room = match self.rooms.get(slug).await {
            Ok(room) => room,
            Err(error) => return refused("open the room", &error),
        };
        // A link may have been revoked, the session ended, or the account's
        // rights changed while the request body was being read, so the caller
        // is decided again before anything is looked up, and the restore is
        // written as the fresh viewer.
        let restored = self
            .mutate(&auth, |current_who, _| async move {
                let label = match self.store.catalog.label(room.document_id, label_id).await {
                    Ok(Some(label)) => label,
                    Ok(None) => return Err(plain(404, "not found")),
                    Err(error) => return Err(refused("read the catalogue", &error.into())),
                };
                let Ok(frontier) = loro::Frontiers::decode(&label.frontier) else {
                    return Err(write_json(
                        500,
                        &json!({"error": "that label's frontier is unreadable"}),
                    ));
                };
                let target = match room.log().projection_at(&frontier).await {
                    Ok(target) => target,
                    Err(error) => return Err(sequencer_reply(&error)),
                };
                let mut texts = Vec::new();
                let mut assets = Vec::new();
                for (path, file) in &target.projection.files {
                    if file.kind == "text" {
                        if let Some(body) = target.texts.get(path) {
                            texts.push((path.clone(), body.clone(), file.id.clone()));
                        }
                    } else {
                        assets.push((path.clone(), file.digest.clone()));
                    }
                }
                let Ok(authority) = current_who.authority(self.ceiling_for(&current_who.id)) else {
                    return Err(write_json(403, &json!({"error": "access changed"})));
                };
                let author_account_id = uuid::Uuid::parse_str(&current_who.id.id).ok();
                let mut command = Restore {
                    request_id: uuid::Uuid::new_v4(),
                    document_id: room.document_id,
                    label_id,
                    catalog: self.store.catalog.clone(),
                    expected_frontier,
                    texts,
                    assets,
                    author_account_id,
                    author_label: current_who.attribution().display().to_string(),
                    replaced_vector: Vec::new(),
                };
                match room.command(&authority, &mut command).await {
                    Ok(_) => Ok(label),
                    Err(error) => Err(command_reply("restore a version", error)),
                }
            })
            .await;
        let label = match restored {
            Ok(Ok(label)) => label,
            Ok(Err(reply)) => return reply,
            Err(refusal) => return access::deny(&refusal),
        };
        // The command wrote its own label for the moment the restore
        // produced; what a caller wants back here is what it asked to
        // restore, which is still `label` as read above.
        write_json(
            200,
            &json!({
                "sha": label_id,
                "label": label_wire(&label),
            }),
        )
    }

    /// Keeps the document as it is now and deletes everything before it: the
    /// editing history (a shallow snapshot replaces the log), every version and
    /// its archive, and every figure the current files do not name (figures
    /// uploaded in the last hour are kept). Comments stay and re-find their
    /// text. Refused while another editor is connected. The freed objects leave storage with the orphan sweep.
    pub(super) async fn handle_history_trim(
        &self,
        request: Request<Body>,
        context: &RequestContext,
        slug: &str,
    ) -> Reply {
        let headers = request.headers().clone();
        if !self.valid_slug(slug) {
            return plain(400, "bad slug");
        }
        if cross_site_refused(&headers, &context.arrival) {
            return write_json(403, &cross_site_refusal());
        }
        let auth = match self
            .authorize::<access::rung::Owner>(context, request.headers(), slug, None)
            .await
        {
            Ok(auth) => auth,
            Err(refusal) => return access::deny(&refusal),
        };
        let _body = match to_bytes(request.into_body(), 16 * 1024).await {
            Ok(body) => body,
            Err(_) => return write_json(413, &json!({"error": "trim request too large"})),
        };
        let room = match self.rooms.get(slug).await {
            Ok(room) => room,
            Err(error) => return refused("open the room", &error),
        };
        // A link may have been revoked, the session ended, or the account's
        // rights changed while the request body was being read, so the caller
        // is decided again, and the trim runs as the fresh viewer.
        let trimmed = self
            .mutate(&auth, |current_who, _| {
                async move {
                // Check if another editor has the document open. The caller's own tab
                // may hold one editor socket, which is why the bound is 1, not 0.
                if room.editors().await > 1 {
                    return write_json(
                        409,
                        &json!({"error": "another editor has this document open; ask them to close it first"}),
                    );
                }
                let Ok(authority) = current_who.authority(self.ceiling_for(&current_who.id)) else {
                    return write_json(403, &json!({"error": "access changed"}));
                };
                // A shallow snapshot keeps no history before the trim point, so a comment
                // on a passage deleted there could not be resolved again. Each attempt
                // heals the comment anchors to the text as it stands, and the healing
                // answers with the frontier it left, read under the sequencer's lock.
                // The snapshot is taken only against that frontier, so an edit that
                // lands in between makes the attempt start over with a fresh healing.
                // Ok(None) means the document moved, not that compaction succeeded.
                let mut after = None;
                for attempt in 0..3 {
                    let frontier = match room.heal_comment_anchors(&authority).await {
                        Ok((_, frontier)) => frontier,
                        Err(error) => return command_reply("heal comment anchors", error),
                    };
                    let result = librepaper_engine::storage::worker::compact_document(
                        &self.store.catalog,
                        &self.store.blobs,
                        self.rooms.registry(),
                        &self.background,
                        &self.config,
                        room.document_id,
                        Some((&authority, frontier.as_slice())),
                    )
                    .await;
                    match result {
                        Ok(Some(bytes)) => {
                            after = Some(bytes);
                            break;
                        }
                        Ok(None) => {
                            if attempt < 2 {
                                tokio::task::yield_now().await;
                            }
                        }
                        Err(message) => return write_json(503, &json!({"error": message})),
                    }
                }
                let after = match after {
                    Some(bytes) => bytes,
                    None => {
                        return write_json(
                            503,
                            &json!({"error": "the document changed while it was being trimmed; try again"}),
                        )
                    }
                };
                // The chat lock is held across the trim so a flush cannot write a
                // message between the delete and the buffer being dropped. The trim
                // never calls into the chat path.
                let mut chat = room.chat_lock().await;
                let mut command = TrimRetained {
                    document_id: room.document_id,
                    catalog: self.store.catalog.clone(),
                    referenced: Vec::new(),
                    buffered_chat: chat.ids(),
                    owner: current_who.account_id(),
                };
                let outcome = match room.command(&authority, &mut command).await {
                    Ok(outcome) => outcome,
                    Err(error) => return command_reply("trim history", error),
                };
                chat.discard();
                room.chat_discarded();
                room.broadcast_chat(None, &json!({"type": "chat-cleared"}))
                    .await;
                drop(chat);
                write_json(
                    200,
                    &json!({
                        "historyBytes": after,
                        "versions": outcome.versions,
                        "versionBytes": outcome.version_bytes,
                        "figures": outcome.figures,
                        "figureBytes": outcome.figure_bytes,
                        "chatMessages": outcome.chat_messages,
                        "chatBytes": outcome.chat_bytes
                    }),
                )
                }
            })
            .await;
        match trimmed {
            Ok(reply) => reply,
            Err(refusal) => access::deny(&refusal),
        }
    }

    /* -------------------------------------------------------------- assets */
}

#[cfg(test)]
mod head_digest_tests {
    use super::head_digest;
    use loro::VersionVector;

    /// Twenty peers with distinct, non-sequential ids and counters 1..=20.
    fn entries() -> Vec<(u64, i32)> {
        (1..=20_u64)
            .map(|index| (index.wrapping_mul(0x9e37_79b9_7f4a_7c15), index as i32))
            .collect()
    }

    #[test]
    fn insertion_order_does_not_change_the_head() {
        let items = entries();
        let mut forward = VersionVector::default();
        for (peer, counter) in &items {
            forward.insert(*peer, *counter);
        }
        let mut backward = VersionVector::default();
        for (peer, counter) in items.iter().rev() {
            backward.insert(*peer, *counter);
        }
        assert_eq!(forward, backward);
        assert_eq!(
            head_digest(&forward.encode()).unwrap(),
            head_digest(&backward.encode()).unwrap()
        );
    }

    #[test]
    fn a_decoded_vector_keeps_its_head() {
        let mut vector = VersionVector::default();
        for (peer, counter) in entries() {
            vector.insert(peer, counter);
        }
        let encoded = vector.encode();
        let decoded = VersionVector::decode(&encoded).unwrap();
        assert_eq!(
            head_digest(&encoded).unwrap(),
            head_digest(&decoded.encode()).unwrap()
        );
    }

    #[test]
    fn an_explicit_zero_entry_does_not_change_the_head() {
        let mut plain = VersionVector::default();
        let mut with_zero = VersionVector::default();
        for (peer, counter) in entries() {
            plain.insert(peer, counter);
            with_zero.insert(peer, counter);
        }
        with_zero.insert(7, 0);
        assert_eq!(plain, with_zero);
        assert_eq!(
            head_digest(&plain.encode()).unwrap(),
            head_digest(&with_zero.encode()).unwrap()
        );
    }
}

#[cfg(test)]
mod retained_wire_tests {
    use super::*;

    fn wire(retained: &[(&str, &str)]) -> Value {
        let projected = librepaper_document::document::projection::Projected {
            retained: retained
                .iter()
                .map(|(path, body)| (path.to_string(), body.to_string()))
                .collect(),
            ..Default::default()
        };
        projection_wire(
            MomentMetadata {
                sha: "label-1",
                at: "",
                by: "",
                label: None,
                reason: "",
            },
            "store",
            "markdown",
            projected,
        )
    }

    #[test]
    fn the_history_response_carries_retained_texts() {
        let body = wire(&[("analysis.R", "x <- 1")]);
        assert_eq!(body["retained"]["analysis.R"], "x <- 1");
    }

    #[test]
    fn the_history_response_omits_retained_when_there_are_none() {
        assert!(wire(&[]).get("retained").is_none());
    }
}

#[cfg(test)]
mod restore_identity_tests {
    use super::restore_texts;
    use librepaper_document::document::roots::Roots;
    use librepaper_document::document::session::{
        new_doc, paths_of, put_text, put_text_with_id, rename_path, text_ids_of, text_of,
    };
    use loro::{ExportMode, LoroDoc};

    fn saved(path: &str, body: &str, id: &str) -> (String, String, String) {
        (path.into(), body.into(), id.into())
    }

    /// Two files named `main.tex`, made as two people make them while apart:
    /// each creates one, then the documents merge. Returns the merged document
    /// and the ids of the first and the second file.
    fn two_main_files() -> (LoroDoc, String, String) {
        let mine = new_doc();
        let first = put_text(&mine, "main.tex", "first");
        let theirs = new_doc();
        let second = put_text(&theirs, "main.tex", "second");
        mine.import(&theirs.export(ExportMode::Snapshot).unwrap())
            .unwrap();
        (mine, first, second)
    }

    /// A live `main.tex` (id `y`) and a path entry for `x` left by a concurrent
    /// rename and delete: one side renamed `x` while the other deleted its text.
    fn orphaned_path_doc() -> LoroDoc {
        let base = new_doc();
        assert!(put_text_with_id(&base, "y", "main.tex", "main"));
        assert!(put_text_with_id(&base, "x", "old.tex", "old"));
        let renamer = base.fork();
        let deleter = base.fork();
        assert!(rename_path(&renamer, "old.tex", "new.tex"));
        Roots::new(&deleter).files().delete("x").unwrap();
        renamer
            .import(&deleter.export(ExportMode::Snapshot).unwrap())
            .unwrap();
        assert_eq!(
            paths_of(&renamer).get("x").map(String::as_str),
            Some("new.tex")
        );
        renamer
    }

    #[test]
    fn crlf_and_cr_bodies_restore_with_lf_line_endings() {
        for (body, expected) in [("a\r\nb\r\n", "a\nb\n"), ("a\rb\r", "a\nb\n")] {
            let doc = new_doc();
            assert!(put_text_with_id(&doc, "x", "main.tex", "old"));
            restore_texts(&doc, &[saved("main.tex", body, "x")]).unwrap();
            assert_eq!(text_of(&doc, "main.tex").as_deref(), Some(expected));
        }
    }

    #[test]
    fn crlf_body_restores_for_a_saved_version_without_ids() {
        let doc = new_doc();
        assert!(put_text_with_id(&doc, "x", "main.tex", "old"));
        restore_texts(&doc, &[saved("main.tex", "a\r\nb", "")]).unwrap();
        assert_eq!(text_of(&doc, "main.tex").as_deref(), Some("a\nb"));
        assert_eq!(text_ids_of(&doc).len(), 1);
    }

    #[test]
    fn two_files_at_one_path_keep_only_the_first_when_only_it_is_saved() {
        let (doc, first, second) = two_main_files();
        restore_texts(&doc, &[saved("main.tex", "kept", &first)]).unwrap();
        assert_eq!(
            paths_of(&doc),
            std::collections::HashMap::from([(first.clone(), "main.tex".into())])
        );
        assert!(Roots::new(&doc).text_by_id(&second).is_none());
        assert_eq!(text_of(&doc, "main.tex").as_deref(), Some("kept"));
    }

    #[test]
    fn two_files_at_one_path_keep_only_the_second_when_only_it_is_saved() {
        let (doc, first, second) = two_main_files();
        restore_texts(&doc, &[saved("main.tex", "kept", &second)]).unwrap();
        assert_eq!(
            paths_of(&doc),
            std::collections::HashMap::from([(second.clone(), "main.tex".into())])
        );
        assert!(Roots::new(&doc).text_by_id(&first).is_none());
        assert_eq!(text_of(&doc, "main.tex").as_deref(), Some("kept"));
    }

    #[test]
    fn two_files_at_one_path_keep_both_when_both_are_saved_under_their_names() {
        let (doc, first, second) = two_main_files();
        restore_texts(
            &doc,
            &[
                saved("main.tex", "one", &first),
                saved("main (2).tex", "two", &second),
            ],
        )
        .unwrap();
        assert_eq!(
            paths_of(&doc),
            std::collections::HashMap::from([
                (first.clone(), "main.tex".into()),
                (second.clone(), "main (2).tex".into()),
            ])
        );
        assert_eq!(text_of(&doc, "main.tex").as_deref(), Some("one"));
        assert_eq!(text_of(&doc, "main (2).tex").as_deref(), Some("two"));
    }

    #[test]
    fn two_saved_files_at_one_path_are_refused() {
        let (doc, first, second) = two_main_files();
        assert!(restore_texts(
            &doc,
            &[
                saved("main.tex", "one", &first),
                saved("main.tex", "two", &second),
            ],
        )
        .is_err());
    }

    #[test]
    fn an_orphaned_path_entry_is_removed_when_not_saved() {
        let doc = orphaned_path_doc();
        restore_texts(&doc, &[saved("main.tex", "main-saved", "y")]).unwrap();
        assert_eq!(
            paths_of(&doc),
            std::collections::HashMap::from([("y".into(), "main.tex".into())])
        );
    }

    #[test]
    fn an_orphaned_path_entry_is_recreated_when_saved() {
        let doc = orphaned_path_doc();
        restore_texts(
            &doc,
            &[
                saved("main.tex", "main-saved", "y"),
                saved("new.tex", "recreated", "x"),
            ],
        )
        .unwrap();
        assert_eq!(text_of(&doc, "new.tex").as_deref(), Some("recreated"));
        assert_eq!(
            text_ids_of(&doc).get("new.tex").map(String::as_str),
            Some("x")
        );
        assert_eq!(text_of(&doc, "main.tex").as_deref(), Some("main-saved"));
    }

    #[test]
    fn restores_old_identity_when_its_path_was_reused() {
        let doc = new_doc();
        assert!(put_text_with_id(&doc, "saved-A", "A.tex", "saved"));
        // A was renamed, then a new file reused the old name.
        assert!(librepaper_document::document::session::rename_path(
            &doc, "A.tex", "B.tex"
        ));
        assert!(put_text_with_id(&doc, "new-A", "A.tex", "new"));
        restore_texts(&doc, &[("A.tex".into(), "saved".into(), "saved-A".into())]).unwrap();
        assert_eq!(
            text_ids_of(&doc).get("A.tex").map(String::as_str),
            Some("saved-A")
        );
        assert_eq!(text_of(&doc, "A.tex").as_deref(), Some("saved"));
        assert_eq!(text_ids_of(&doc).len(), 1);
    }

    #[test]
    fn restores_swapped_paths_as_one_identity_mapping() {
        let doc = new_doc();
        assert!(put_text_with_id(&doc, "one", "A.tex", "one-old"));
        assert!(put_text_with_id(&doc, "two", "B.tex", "two-old"));
        assert!(librepaper_document::document::session::rename_path(
            &doc, "A.tex", "tmp.tex"
        ));
        assert!(librepaper_document::document::session::rename_path(
            &doc, "B.tex", "A.tex"
        ));
        assert!(librepaper_document::document::session::rename_path(
            &doc, "tmp.tex", "B.tex"
        ));
        restore_texts(
            &doc,
            &[
                ("A.tex".into(), "one-saved".into(), "one".into()),
                ("B.tex".into(), "two-saved".into(), "two".into()),
            ],
        )
        .unwrap();
        let ids = text_ids_of(&doc);
        assert_eq!(ids.get("A.tex").map(String::as_str), Some("one"));
        assert_eq!(ids.get("B.tex").map(String::as_str), Some("two"));
        assert_eq!(text_of(&doc, "A.tex").as_deref(), Some("one-saved"));
        assert_eq!(text_of(&doc, "B.tex").as_deref(), Some("two-saved"));
    }

    #[test]
    fn recreates_deleted_identity_and_removes_replacement() {
        let doc = new_doc();
        assert!(put_text_with_id(&doc, "saved", "A.tex", "original"));
        assert!(librepaper_document::document::session::remove_path(
            &doc, "A.tex"
        ));
        assert!(put_text_with_id(
            &doc,
            "replacement",
            "A.tex",
            "replacement"
        ));
        restore_texts(&doc, &[("A.tex".into(), "original".into(), "saved".into())]).unwrap();
        assert_eq!(
            text_ids_of(&doc).get("A.tex").map(String::as_str),
            Some("saved")
        );
        assert_eq!(text_of(&doc, "A.tex").as_deref(), Some("original"));
    }
}
