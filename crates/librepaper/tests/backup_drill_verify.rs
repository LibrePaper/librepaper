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

async fn replay(url: String, directory: PathBuf, synthetic: bool) -> BTreeMap<String, Value> {
    let catalog = Arc::new(
        PostgresCatalog::connect(PostgresOptions::new(url))
            .await
            .expect("connect to drill database"),
    );
    if !synthetic {
        let read_only: String = sqlx::query_scalar("SHOW transaction_read_only")
            .fetch_one(catalog.pool())
            .await
            .expect("read historical transaction mode");
        assert_eq!(read_only, "on", "historical replay must be read-only");
    }
    let blobs: Arc<dyn BlobStore> = Arc::new(FsStore::new(directory.join("objects"), false));
    let registry = Registry::new(
        catalog.clone(),
        blobs,
        Arc::new(Configuration::default()),
        "backup-drill-verifier".into(),
    );
    let documents: Vec<(Uuid, String)> =
        sqlx::query_as("SELECT id,slug FROM documents WHERE status='active' ORDER BY slug")
            .fetch_all(catalog.pool())
            .await
            .expect("read recovered documents");
    assert!(
        !documents.is_empty(),
        "recovery fixture must contain documents"
    );
    let mut result = BTreeMap::new();
    for (id, slug) in documents {
        let sequencer = registry.get(id, &slug).await.expect("admit document");
        let head = sequencer.projection().await.expect("replay document head");
        assert!(
            !synthetic || !head.texts.is_empty(),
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
        let labels: Vec<(i64, Vec<u8>)> = sqlx::query_as(
            "SELECT sequence,frontier FROM document_labels WHERE document_id=$1 ORDER BY sequence",
        )
        .bind(id)
        .fetch_all(catalog.pool())
        .await
        .expect("read history frontiers");
        assert!(
            !synthetic || !labels.is_empty(),
            "fixture must include source history"
        );
        let mut history = BTreeMap::new();
        for (sequence, bytes) in labels {
            let frontier = Frontiers::decode(&bytes).expect("decode recorded frontier");
            let projected = sequencer
                .projection_at(&frontier)
                .await
                .expect("replay historical source");
            history.insert(sequence, fingerprint(&projected));
        }
        result.insert(
            slug,
            json!({"head": fingerprint(&head), "history": history}),
        );
        sequencer.drop_cache().await;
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
    let replayed = replay(url.into(), work.join("restored-data"), false).await;
    println!("replayed historical documents: {}", replayed.len());
}
