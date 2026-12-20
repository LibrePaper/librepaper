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
        let read_only = progress.accept(
            sqlx::query_scalar::<_, String>("SHOW transaction_read_only")
                .fetch_one(catalog.pool())
                .await,
            false,
            Failure::Query,
        );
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
#[tokio::test]
#[ignore = "requires an isolated restored historical copy"]
async fn historical_copy_replays() {
    use std::os::unix::fs::PermissionsExt;

    // Running the ordinary drill's ignored tests must not require this fixture.
    let Some(socket) = std::env::var_os("LIBREPAPER_HISTORICAL_SOCKET") else {
        return;
    };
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
    replay(url.into(), work.join("restored-data"), false).await;
}
