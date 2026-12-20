//! Read-only application replay verification after tools/test/backup/drill.sh.

use std::{collections::BTreeMap, path::PathBuf, sync::Arc};

use librepaper::{
    config::Configuration,
    log::Registry,
    postgres::{PostgresCatalog, PostgresOptions},
    BlobStore, FsStore,
};
use loro::Frontiers;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[cfg(unix)]
#[path = "migration/editing.rs"]
mod editing;
#[cfg(unix)]
#[path = "migration/timeline.rs"]
mod timeline;

async fn transaction_read_only(catalog: &PostgresCatalog) -> Result<String, sqlx::Error> {
    sqlx::query_scalar("SHOW transaction_read_only")
        .fetch_one(catalog.pool())
        .await
}

#[derive(Default)]
struct ReplayProgress {
    heads: usize,
    labels: usize,
    admission: usize,
    projection: usize,
    decode: usize,
    history: usize,
    query: usize,
}

#[derive(Clone, Copy)]
enum Failure {
    Admission,
    Projection,
    Decode,
    History,
    Query,
}

impl ReplayProgress {
    fn project<T>(
        &mut self,
        result: Result<T, librepaper::log::SequencerError>,
        synthetic: bool,
        category: Failure,
    ) -> Option<T> {
        use librepaper::log::SequencerError::*;
        if let (false, Err(e)) = (synthetic, &result) {
            let kind = match e {
                Unreadable(_) => "unreadable",
                Busy => "busy",
                Storage(_) => "storage",
                Loro(_) => "loro",
                Fenced(_) => "fenced",
                Trimmed => "trimmed",
            };
            println!("\nhistorical_error {kind}");
        }
        self.accept(result, synthetic, category)
    }

    fn accept<T, E: std::fmt::Debug>(
        &mut self,
        result: Result<T, E>,
        synthetic: bool,
        category: Failure,
    ) -> Option<T> {
        match result {
            Ok(value) => Some(value),
            Err(error) if synthetic => panic!("synthetic replay failed: {error:?}"),
            Err(_) => {
                let count = match category {
                    Failure::Admission => &mut self.admission,
                    Failure::Projection => &mut self.projection,
                    Failure::Decode => &mut self.decode,
                    Failure::History => &mut self.history,
                    Failure::Query => &mut self.query,
                };
                *count += 1;
                None
            }
        }
    }

    fn finish(&self) {
        let Self {
            heads,
            labels,
            admission,
            projection,
            decode,
            history,
            query,
        } = self;
        println!("\nhistorical_replay {heads} {labels} {admission} {projection} {decode} {history} {query}");
        let failures = admission + projection + decode + history + query;
        assert_eq!(failures, 0, "historical replay failures");
    }
}

async fn replay(url: String, directory: PathBuf, synthetic: bool) -> BTreeMap<String, Value> {
    let mut progress = ReplayProgress::default();
    let Some(catalog) = progress.accept(
        PostgresCatalog::connect(PostgresOptions::new(url)).await,
        synthetic,
        Failure::Query,
    ) else {
        progress.finish();
        unreachable!();
    };
    let catalog = Arc::new(catalog);
    if !synthetic {
        let read_only =
            progress.accept(transaction_read_only(&catalog).await, false, Failure::Query);
        let Some(read_only) = read_only else {
            progress.finish();
            unreachable!();
        };
        assert_eq!(read_only, "on", "historical replay must be read-only");
    }
    let blobs: Arc<dyn BlobStore> = Arc::new(FsStore::new(directory.join("objects"), false));
    let registry = Registry::new(
        catalog.clone(),
        blobs,
        Arc::new(Configuration::default()),
        "backup-drill-verifier".into(),
    );
    let documents = progress.accept(
        sqlx::query_as::<_, (Uuid, String)>(
            "SELECT id,slug FROM documents WHERE status='active' ORDER BY slug",
        )
        .fetch_all(catalog.pool())
        .await,
        synthetic,
        Failure::Query,
    );
    let Some(documents) = documents else {
        progress.finish();
        unreachable!();
    };
    assert!(
        !documents.is_empty(),
        "recovery fixture must contain documents"
    );
    let mut result = BTreeMap::new();
    for (id, slug) in documents {
        let Some(sequencer) =
            progress.project(registry.get(id, &slug).await, synthetic, Failure::Admission)
        else {
            continue;
        };
        let head = progress.project(sequencer.projection().await, synthetic, Failure::Projection);
        if head.is_some() {
            progress.heads += 1;
        }
        assert!(
            !synthetic || head.as_ref().is_some_and(|head| !head.texts.is_empty()),
            "fixture must have actual source text"
        );
        let fingerprint = |projected: &librepaper::projection::Projected| {
            let body = serde_json::to_vec(&json!({
                "projection": projected.projection,
                "texts": projected.texts,
            }))
            .expect("serialize source projection");
            hex::encode(Sha256::digest(body))
        };
        let labels = progress.accept(sqlx::query_as::<_, (i64, Vec<u8>)>(
            "SELECT sequence,frontier FROM document_labels WHERE document_id=$1 ORDER BY sequence",
        )
        .bind(id)
        .fetch_all(catalog.pool())
        .await, synthetic, Failure::Query);
        let Some(labels) = labels else {
            sequencer.drop_cache().await;
            continue;
        };
        assert!(
            !synthetic || !labels.is_empty(),
            "fixture must include source history"
        );
        let mut history = BTreeMap::new();
        for (sequence, bytes) in labels {
            let Some(frontier) =
                progress.accept(Frontiers::decode(&bytes), synthetic, Failure::Decode)
            else {
                continue;
            };
            let Some(projected) = progress.project(
                sequencer.projection_at(&frontier).await,
                synthetic,
                Failure::History,
            ) else {
                continue;
            };
            progress.labels += 1;
            if synthetic {
                history.insert(sequence, fingerprint(&projected));
            }
        }
        if synthetic {
            result.insert(
                slug,
                json!({"head": head.as_deref().map(fingerprint), "history": history}),
            );
        }
        sequencer.drop_cache().await;
    }
    if !synthetic {
        progress.finish();
    }
    result
}

#[tokio::test]
#[ignore = "requires the preserved synthetic source and restored recovery drill"]
async fn restored_heads_and_history_replay_identically() {
    let var = |name| std::env::var(name).unwrap_or_else(|_| panic!("set {name}"));
    let source = replay(
        var("BACKUP_DRILL_SOURCE_URL"),
        var("BACKUP_DRILL_SOURCE_DATA").into(),
        true,
    )
    .await;
    let restored = replay(
        var("BACKUP_DRILL_RESTORE_URL"),
        var("BACKUP_DRILL_RESTORE_DATA").into(),
        true,
    )
    .await;
    assert_eq!(
        source, restored,
        "restored source/history differ from source"
    );
    println!(
        "{}",
        json!({"replayed_documents": restored.len(), "documents": restored})
    );
}

/// Replay only an isolated disposable restore; never accept a database URL.
#[cfg(unix)]
fn historical_fixture() -> Option<(String, PathBuf)> {
    use std::os::unix::fs::PermissionsExt;

    // Running the ordinary drill's ignored tests must not require this fixture.
    let socket = std::env::var_os("LIBREPAPER_HISTORICAL_SOCKET")?;
    let socket = PathBuf::from(socket);
    let canonical = socket
        .canonicalize()
        .expect("historical socket directory exists");
    assert_eq!(
        socket, canonical,
        "historical socket path must be canonical"
    );
    assert_eq!(socket.file_name().and_then(|s| s.to_str()), Some("socket"));
    let work = socket.parent().expect("historical workspace");
    let temporary = std::env::temp_dir()
        .canonicalize()
        .expect("temporary directory");
    assert_eq!(work.parent(), Some(temporary.as_path()));
    assert!(
        work.file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|name| {
                name.starts_with("librepaper-historical-")
                    && name.len() > "librepaper-historical-".len()
            }),
        "expected disposable historical workspace"
    );
    for directory in [work, socket.as_path()] {
        let metadata = directory.metadata().expect("private fixture directory");
        assert!(metadata.is_dir());
        assert_eq!(
            metadata.permissions().mode() & 0o077,
            0,
            "fixture must be private"
        );
    }
    let mut url =
        url::Url::parse("postgresql:///historical").expect("fixed historical database URL");
    url.query_pairs_mut()
        .append_pair(
            "host",
            socket.to_str().expect("UTF-8 historical socket path"),
        )
        .append_pair("user", "qualifier")
        .append_pair("options", "-c default_transaction_read_only=on");
    Some((url.into(), work.join("restored-data")))
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires an isolated restored historical copy"]
async fn historical_copy_replays() {
    if let Some((url, directory)) = historical_fixture() {
        replay(url, directory, false).await;
    }
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires an isolated restored historical copy"]
async fn migration_rehearsal() {
    use librepaper::projection::project;
    use librepaper_document::document::{paths::rules, projection::retained_digest};
    use loro::{ExportMode, LoroDoc, VersionVector};
    use timeline::LegacyDigest;

    let Some((url, directory)) = historical_fixture() else {
        return;
    };
    let seed = std::env::var("LIBREPAPER_MIGRATION_SEED").map_or_else(
        |error| match error {
            std::env::VarError::NotPresent => 0,
            std::env::VarError::NotUnicode(_) => panic!("invalid migration seed"),
        },
        |value| {
            value
                .parse::<u64>()
                .unwrap_or_else(|_| panic!("invalid migration seed"))
        },
    );
    let Ok(catalog) = PostgresCatalog::connect(PostgresOptions::new(url)).await else {
        panic!("migration database connection failed");
    };
    let catalog = Arc::new(catalog);
    assert!(
        matches!(transaction_read_only(&catalog).await.as_deref(), Ok("on")),
        "migration rehearsal must be read-only"
    );

    let config = Arc::new(Configuration::default());
    let registry = Registry::new(
        catalog.clone(),
        Arc::new(FsStore::new(directory.join("objects"), false)),
        config.clone(),
        "backup-drill-verifier".into(),
    );
    let rules = rules(&config);
    let legacy_config = timeline::legacy_extension_config();
    let Ok(documents) = sqlx::query_as::<_, (Uuid, String)>(
        "SELECT id,slug FROM documents WHERE status='active' ORDER BY slug,id",
    )
    .fetch_all(catalog.pool())
    .await
    else {
        panic!("migration document query failed");
    };
    assert!(
        !documents.is_empty(),
        "migration fixture must contain documents"
    );

    let mut aggregate = Sha256::new();
    let mut digest_mismatches = 0usize;
    let (mut legacy_main, mut legacy_extensions, mut legacy_both) = (0, 0, 0);
    let aggregate_retained = |aggregate: &mut Sha256, retained: Option<[u8; 32]>| {
        aggregate.update([u8::from(retained.is_some())]);
        if let Some(digest) = retained {
            aggregate.update(digest);
        }
    };
    let heads = documents.len();
    aggregate.update((heads as u64).to_be_bytes());
    let (mut labels, mut failed, mut recovered, mut edits, mut no_text) = (0, 0, 0, 0, 0);
    for (index, (id, slug)) in documents.into_iter().enumerate() {
        let Ok(sequencer) = registry.get(id, &slug).await else {
            panic!("migration document admission failed");
        };
        let Ok((digest, retained, vector, document_edits, final_text)) = sequencer
            .with_head(|doc| {
                let head = project(doc, &rules);
                let digest = *head.projection.digest().as_bytes();
                let retained = retained_digest(&head.retained).map(|digest| *digest.as_bytes());
                let vector = doc.oplog_vv();
                let Ok(snapshot) = doc.export(ExportMode::Snapshot) else {
                    panic!("migration snapshot export failed");
                };
                let restored = LoroDoc::new();
                assert!(
                    restored.import(&snapshot).is_ok(),
                    "migration snapshot import failed"
                );
                let restored_head = project(&restored, &rules);
                assert!(
                    restored.oplog_vv() == vector
                        && restored.state_vv() == vector
                        && restored_head.projection.digest().as_bytes() == &digest
                        && restored_head.texts == head.texts
                        && restored_head.retained == head.retained,
                    "migration snapshot roundtrip changed the head"
                );
                let document_seed = seed.wrapping_add(index as u64);
                let (document_edits, final_text) = editing::exercise(doc, document_seed)
                    .unwrap_or_else(|reason| panic!("migration editing exercise failed {reason}"));
                (digest, retained, vector, document_edits, final_text)
            })
            .await
        else {
            panic!("migration head replay failed");
        };
        edits += document_edits;
        no_text += usize::from(document_edits == 0);
        aggregate.update(id.as_bytes());
        aggregate.update(digest);
        aggregate_retained(&mut aggregate, retained);
        aggregate.update((final_text.len() as u64).to_be_bytes());
        aggregate.update(final_text.as_bytes());
        let mut entries: Vec<_> = vector.iter().collect();
        entries.sort_unstable_by_key(|(peer, _)| **peer);
        aggregate.update((entries.len() as u64).to_be_bytes());
        for (peer, counter) in entries {
            aggregate.update(peer.to_be_bytes());
            aggregate.update(counter.to_be_bytes());
        }

        let Ok(history) = sqlx::query_as::<_, (i64, Vec<u8>, Vec<u8>, Option<Vec<u8>>)>(
            "SELECT sequence,vector,frontier,tree_digest FROM document_labels WHERE document_id=$1 ORDER BY sequence",
        )
        .bind(id)
        .fetch_all(catalog.pool())
        .await else {
            panic!("migration history query failed");
        };
        aggregate.update((history.len() as u64).to_be_bytes());
        for (sequence, vector, frontier, saved) in history {
            let Ok(frontier) = Frontiers::decode(&frontier) else {
                panic!("migration label frontier decode failed");
            };
            let checkout =
                sequencer
                    .with_fork_at(&frontier, |fork| {
                        let projected = project(fork, &rules);
                        let digest = *projected.projection.digest().as_bytes();
                        let retained =
                            retained_digest(&projected.retained).map(|digest| *digest.as_bytes());
                        let legacy = saved.as_deref().filter(|expected| *expected != digest).map(
                            |expected| {
                                timeline::classify_legacy_digest(
                                    fork,
                                    &projected,
                                    expected,
                                    &legacy_config,
                                )
                            },
                        );
                        (digest, retained, legacy)
                    })
                    .await;
            let (digest, retained) = match checkout {
                Ok((digest, retained, legacy)) => {
                    labels += 1;
                    match legacy {
                        Some(LegacyDigest::OldMain) => legacy_main += 1,
                        Some(LegacyDigest::OldExtensions) => legacy_extensions += 1,
                        Some(LegacyDigest::Both) => legacy_both += 1,
                        Some(LegacyDigest::Unknown) => digest_mismatches += 1,
                        None => {}
                    }
                    (digest, retained)
                }
                Err(_) => {
                    failed += 1;
                    let Ok(vector) = VersionVector::decode(&vector) else {
                        panic!("migration label vector decode failed");
                    };
                    let Ok((digest, retained)) = sequencer
                        .with_head(|doc| {
                            let Ok(rebuilt) = timeline::rebuild(doc, &vector, &frontier) else {
                                panic!("migration forward replay failed");
                            };
                            let projected = project(&rebuilt, &rules);
                            let digest = *projected.projection.digest().as_bytes();
                            let retained = retained_digest(&projected.retained)
                                .map(|digest| *digest.as_bytes());
                            (digest, retained)
                        })
                        .await
                    else {
                        panic!("migration source unavailable for forward replay");
                    };
                    assert!(
                        saved.as_deref() == Some(digest.as_slice()),
                        "migration forward replay digest differs from saved digest"
                    );
                    recovered += 1;
                    (digest, retained)
                }
            };
            aggregate.update(sequence.to_be_bytes());
            aggregate.update(digest);
            aggregate_retained(&mut aggregate, retained);
        }
        sequencer.drop_cache().await;
    }
    let digest = hex::encode(aggregate.finalize());
    println!("\nmigration_legacy_main {legacy_main}");
    println!("\nmigration_legacy_extensions {legacy_extensions}");
    println!("\nmigration_legacy_both {legacy_both}");
    println!("\nmigration_mismatches {digest_mismatches}");
    println!("\nmigration_result {heads} {labels} {failed} {recovered} {edits} {no_text} {digest}");
    assert_eq!(digest_mismatches, 0, "history differs from stored digests");
}
