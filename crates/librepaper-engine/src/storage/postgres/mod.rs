//! PostgreSQL persistence for catalog v3.
//!
//! This module owns connection pooling and migrations. Product operations are
//! split into focused repository modules by domain.

use std::sync::atomic::AtomicI64;
use std::sync::Arc;
use std::time::Duration;

use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{ConnectOptions, PgPool, Postgres, Row};

mod access;
pub mod annotations;

mod chat;
mod commit;
mod document_log;
mod labels;
mod marks;
mod meter;
mod moderation;
mod operation_outcomes;
mod ownership;
pub use operation_outcomes::OperationReceipt;
mod persistence;
pub use persistence::PersistenceConnection;
mod peers;
pub use peers::PeerAuthor;
mod repository;
mod results;
#[cfg(test)]
#[path = "sharing_save_tests.rs"]
mod sharing_save_tests;
mod tags;
mod usage;
mod write_tx;

#[cfg(test)]
#[path = "schema_regression_tests.rs"]
mod schema_regression_tests;

#[cfg(test)]
#[path = "deployment_setup_tests.rs"]
mod deployment_setup_tests;

pub use chat::{
    chat_now, ChatCleared, ChatInserted, ChatRecord, CHAT_RESERVATION_CHUNK,
    CHAT_ROW_OVERHEAD_BYTES,
};
pub use commit::Authority;
pub use document_log::{FlushRow, LogRow, NewSnapshot, PendingWorkCursor, RowCoverage};
pub use labels::{ArchiveAttach, ArchiveObject, LabelRecord, NewLabel, TrimOutcome};
pub use moderation::{
    AccountUsage, AuditEntry, BannedHandle, BlockOutcome, BlockedAccount, HiddenProject,
    ModerationAction, ModerationAfter, ModerationCursor, ModerationMore, ModerationOverview,
    MODERATION_LIST_PAGE, MODERATION_RECENT_PAGE,
};
pub use ownership::WriterLease;
pub use repository::{
    AccountRecord, AssetRecord, DocumentRecord, DocumentStorage, NewAccount, NewAsset, NewDocument,
};
pub use results::{ResultsBlob, ResultsRecord, ResultsRoom, ResultsWrite};
pub use tags::{built_in_refusal, DocumentTagRecord, TagRecord, FAVORITES_COLOUR, FAVORITES_NAME};

static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations/postgres");

#[derive(Clone, Debug)]
pub struct PostgresOptions {
    pub url: String,
    pub max_connections: u32,
    pub acquire_timeout: Duration,
    pub log_statements: bool,
    pub policy: StoragePolicy,
}

#[derive(Clone, Copy, Debug)]
pub struct StoragePolicy {
    pub owner_bytes: i64,
    pub deployment_bytes: i64,
    pub asset_uploads_per_hour: i64,
}

impl Default for StoragePolicy {
    fn default() -> Self {
        Self {
            owner_bytes: 50 * 1024 * 1024,
            deployment_bytes: 5 * 1024 * 1024 * 1024,
            asset_uploads_per_hour: 30,
        }
    }
}

/// A document is queued for compaction once its rows since the last base exceed this count.
pub const COMPACTION_UPDATE_THRESHOLD: i64 = 100;

/// A document is queued for compaction once its bytes since the last base exceed this many.
pub const COMPACTION_BYTE_THRESHOLD: i64 = 16 * 1024 * 1024;

impl PostgresOptions {
    pub fn new(url: impl Into<String>) -> Self {
        Self {
            url: url.into(),
            max_connections: 20,
            acquire_timeout: Duration::from_secs(5),
            log_statements: false,
            policy: StoragePolicy::default(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct PostgresCatalog {
    pool: PgPool,
    policy: StoragePolicy,
    writer_epoch: Arc<AtomicI64>,
    /// What the pool is doing, so an operator can tell a wait for a
    /// connection from a slow statement. See [`meter`].
    meter: Arc<meter::PoolMeter>,
    /// What the pool was configured with. `PgPool` reports the connections
    /// it has opened, not the ceiling it may open to, and the difference is
    /// exactly the question "was the pool the constraint".
    max_connections: u32,
}

impl PostgresCatalog {
    pub async fn connect(options: PostgresOptions) -> std::result::Result<Self, sqlx::Error> {
        let mut connect: PgConnectOptions = options.url.parse()?;
        connect = connect.log_statements(if options.log_statements {
            log::LevelFilter::Debug
        } else {
            log::LevelFilter::Off
        });
        let pool = PgPoolOptions::new()
            .max_connections(options.max_connections)
            .acquire_timeout(options.acquire_timeout)
            .connect_with(connect)
            .await?;
        Ok(Self {
            pool,
            policy: options.policy,
            writer_epoch: Arc::new(AtomicI64::new(0)),
            meter: Arc::new(meter::PoolMeter::default()),
            max_connections: options.max_connections,
        })
    }

    pub fn pool(&self) -> &PgPool {
        &self.pool
    }

    pub fn max_connections(&self) -> u32 {
        self.max_connections
    }

    /// How many document flushes this deployment runs at once.
    ///
    /// The periodic sweep used to write one document's row at a time for the
    /// whole deployment, which made durable acknowledgement latency a
    /// function of how many *other* documents were being edited: a
    /// deployment-wide serialization between documents that share nothing.
    /// It is bounded rather than unbounded because the pool is. A sweep that
    /// asked for more connections than exist would convert the serialization
    /// into `acquire_timeout` failures, which is worse.
    ///
    /// Half the pool to leave headroom for opening documents, comments and
    /// sign-in. This is a sweep limit, not a reservation: mixed load can
    /// still exhaust the shared pool. The lease connection
    /// (`claim_writer`) never returns to the pool, so it is subtracted
    /// first.
    pub fn flush_concurrency(&self) -> usize {
        flush_concurrency(self.max_connections)
    }

    /// One transaction, timed, with a note of whether the pool had anything
    /// free when it was asked. Every write path opens its transaction here.
    /// Single-statement reads go straight to the pool as an executor and are
    /// not counted, so the snapshot does not cover them.
    async fn begin_metered(&self) -> Result<sqlx::Transaction<'static, Postgres>> {
        let contended = self.pool.num_idle() == 0 && self.pool.size() >= self.max_connections;
        let attempt = meter::PoolMeter::attempt(contended);
        let begun = self.pool.begin().await;
        self.meter.record(attempt, begun.is_ok());
        Ok(begun?)
    }

    /// The pool's own numbers, for the operator cost snapshot.
    pub fn pool_snapshot(&self) -> serde_json::Value {
        self.meter
            .snapshot(self.pool.size(), self.pool.num_idle(), self.max_connections)
    }

    /// §8.4's compaction triggers -- rows, then bytes -- used by this deployment.
    ///
    /// `pending_background_work` finds documents already over these lines at
    /// startup; a sequencer reads them so the flush that crosses one asks for
    /// compaction at the same moment (§8.4, §8.6). Nowhere else should decide
    /// what "over the threshold" means.
    pub fn compaction_thresholds(&self) -> (i64, i64) {
        (COMPACTION_UPDATE_THRESHOLD, COMPACTION_BYTE_THRESHOLD)
    }

    pub async fn migrate(&self) -> std::result::Result<(), sqlx::migrate::MigrateError> {
        // Migrations are serialized across application processes. The lock is
        // session-scoped, so keeping this one pooled connection checked out
        // also keeps ownership unambiguous until migration completes.
        let mut connection = self.pool.acquire().await?;
        const MIGRATION_LOCK: i64 = 0x4c_50_43_41_54_56_33; // "LPCATV3"
        sqlx::query!("SELECT pg_advisory_lock($1)", MIGRATION_LOCK)
            .fetch_one(&mut *connection)
            .await?;
        let result = MIGRATOR.run(&mut *connection).await;
        let unlock = sqlx::query!("SELECT pg_advisory_unlock($1)", MIGRATION_LOCK)
            .fetch_one(&mut *connection)
            .await;
        match (result, unlock) {
            (Err(error), _) => Err(error),
            (Ok(()), Err(error)) => Err(error.into()),
            (Ok(()), Ok(_)) => Ok(()),
        }
    }

    /// Whether this catalogue has durable application state. Empty tables
    /// installed by a migration-only first boot do not make it an existing
    /// deployment; the first application start still needs to create its key.
    /// The peer marker survives document and account cleanup, so it preserves
    /// that decision even after all user data is gone.
    pub async fn has_deployment_state(&self) -> Result<bool> {
        for table in ["accounts", "documents", "server_runtime_state"] {
            let exists: bool = sqlx::query_scalar("SELECT to_regclass($1) IS NOT NULL")
                .bind(table)
                .fetch_one(&self.pool)
                .await?;
            if exists {
                let has_rows: bool = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
                    "SELECT EXISTS (SELECT 1 FROM {table})"
                )))
                .fetch_one(&self.pool)
                .await?;
                if has_rows {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    /// Check that an application database has exactly the successful schema
    /// this binary knows how to use. This is read-only: runtime roles can
    /// refuse an outdated or incompatible schema without gaining DDL rights.
    pub async fn validate_schema(&self) -> std::result::Result<(), String> {
        let table_exists: bool =
            sqlx::query_scalar("SELECT to_regclass('_sqlx_migrations') IS NOT NULL")
                .fetch_one(&self.pool)
                .await
                .map_err(|error| {
                    format!("could not inspect PostgreSQL migration history: {error}")
                })?;
        if !table_exists {
            return Err(
                "PostgreSQL schema is not initialized; run `librepaper admin migrate --config <PATH>` first"
                    .into(),
            );
        }
        let applied = sqlx::query(
            "SELECT version, description, checksum, success FROM _sqlx_migrations ORDER BY version",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(|error| {
            format!(
                "could not read PostgreSQL migration history; grant SELECT on _sqlx_migrations to the runtime role: {error}"
            )
        })?;
        let mut applied_versions = std::collections::HashSet::new();
        for row in applied {
            let version: i64 = row
                .try_get("version")
                .map_err(|error| format!("invalid PostgreSQL migration history: {error}"))?;
            let description: String = row
                .try_get("description")
                .map_err(|error| format!("invalid PostgreSQL migration history: {error}"))?;
            let checksum: Vec<u8> = row
                .try_get("checksum")
                .map_err(|error| format!("invalid PostgreSQL migration history: {error}"))?;
            let success: bool = row
                .try_get("success")
                .map_err(|error| format!("invalid PostgreSQL migration history: {error}"))?;
            let Some(expected) = MIGRATOR.iter().find(|migration| {
                migration.version == version && !migration.migration_type.is_down_migration()
            }) else {
                return Err(format!(
                    "PostgreSQL schema contains unknown migration version {version}; use a compatible LibrePaper release or restore a matching database backup"
                ));
            };
            if !success {
                return Err(format!(
                    "PostgreSQL migration {version} did not complete; run `librepaper admin migrate --config <PATH>` after resolving the migration error"
                ));
            }
            if description != expected.description.as_ref()
                || checksum.as_slice() != expected.checksum.as_ref()
            {
                return Err(format!(
                    "PostgreSQL migration {version} does not match this LibrePaper binary; use the matching release or restore a matching backup"
                ));
            }
            applied_versions.insert(version);
        }
        let missing = MIGRATOR
            .iter()
            .filter(|migration| !migration.migration_type.is_down_migration())
            .filter(|migration| !applied_versions.contains(&migration.version))
            .map(|migration| migration.version.to_string())
            .collect::<Vec<_>>();
        if !missing.is_empty() {
            return Err(format!(
                "PostgreSQL schema is missing migration version(s) {}; run `librepaper admin migrate --config <PATH>` before starting this binary",
                missing.join(", ")
            ));
        }
        Ok(())
    }

    pub async fn close(&self) {
        self.pool.close().await;
    }
}

/// See [`PostgresCatalog::flush_concurrency`]. Separated from the catalogue
/// so the arithmetic can be pinned without a database: the two ends are what
/// matter, and both are reachable through configuration
/// (`--database-connections` takes 1..=200).
fn flush_concurrency(max_connections: u32) -> usize {
    ((max_connections.saturating_sub(1) / 2) as usize).max(1)
}

#[cfg(test)]
mod flush_concurrency_tests {
    #[test]
    fn it_is_never_zero_and_never_asks_for_the_whole_pool() {
        // Never return zero: for_each_concurrent treats zero as unbounded.
        // A one-connection pool cannot serve writes while its lease is held.
        assert_eq!(super::flush_concurrency(1), 1);
        assert_eq!(super::flush_concurrency(2), 1);
        // The lease connection is subtracted, then the rest is split with
        // the paths a person is waiting on.
        assert_eq!(super::flush_concurrency(20), 9);
        assert_eq!(super::flush_concurrency(200), 99);
        for connections in 1..=200u32 {
            let concurrency = super::flush_concurrency(connections);
            assert!(concurrency >= 1);
            assert!(
                concurrency < connections.max(2) as usize,
                "{connections} connections must not all go to one sweep"
            );
        }
    }
}

pub fn new_id() -> uuid::Uuid {
    uuid::Uuid::now_v7()
}

/// What a save compares of one live sharing row: token hash, role, label,
/// expiry in whole epoch seconds (`None` for no expiry), comment budget, kind,
/// owner generation and the anonymous flag. A caller builds one per row it
/// read; the save builds the same from the table under the document lock.
pub type LinkState = (
    Vec<u8>,
    String,
    String,
    Option<i64>,
    Option<i64>,
    String,
    String,
    bool,
);

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("PostgreSQL: {0}")]
    Database(#[from] sqlx::Error),
    #[error("{0}")]
    Invalid(String),
    /// The row moved under the caller; reload and try again. The text is
    /// human context and nothing may match on it.
    #[error("{0}")]
    Conflict(String),
    /// The document's sharing rows changed between the caller's read and its
    /// save, so the set it meant to write is out of date. Nothing was
    /// written; reload the rows and apply the change again.
    #[error("the sharing rows changed under the save")]
    Stale,
    /// A save tried to bring back a token that was revoked; nothing was
    /// written.
    #[error("that token was revoked")]
    Revoked,
    #[error("{0}")]
    Quota(QuotaScope),
    /// A write gave up waiting for a row lock another transaction held
    /// (SQLSTATE `55P03`, `lock_not_available`). Nothing was written. This
    /// is a temporary condition, not a quota problem and not a fault: the
    /// same write is worth trying again shortly.
    #[error("storage is busy; try again shortly")]
    Busy,
    #[error("account upload rate exceeded")]
    RateLimited,
    #[error("{0}")]
    Duplicate(DuplicateOf),
    #[error("not found")]
    NotFound,
    #[error("{0}")]
    Ownership(String),
}

/// Which storage limit a write ran into.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QuotaScope {
    Owner,
    Deployment,
}

impl std::fmt::Display for QuotaScope {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::Owner => "account storage quota exceeded",
            Self::Deployment => "deployment storage threshold exceeded",
        })
    }
}

/// What a refused duplicate would have collided with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DuplicateOf {
    ProjectName,
    TagName,
}

impl std::fmt::Display for DuplicateOf {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::ProjectName => {
                "A project with this name already exists. Choose a different name."
            }
            Self::TagName => "A tag with that name already exists.",
        })
    }
}

pub type Result<T> = std::result::Result<T, Error>;

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use futures_util::future::BoxFuture;
    use serde_json::json;
    use time::{Duration, OffsetDateTime};

    use super::*;
    use crate::log::sequencer::LogCatalog;
    use crate::log::{
        Budget, Command, CommandError, Evidence, Head, PreparedSource, Sequencer, SubscriberClass,
    };
    use crate::storage::annotation::{CommentTarget, OriginalAnchor, PresentationContext};
    use crate::storage::blob::{BlobStore, FsStore};
    use crate::storage::collaboration::CollaborationStorage;
    use crate::storage::maintenance::Maintenance;
    use crate::storage::outgoing::Sender;
    use librepaper_base::role::Role;

    /// §8.4 step 5 end to end, for the catalogue tests that only care about
    /// where a base and its rows end up. Production splits these two -- the
    /// blob is written with nothing locked and the activation runs under
    /// the sequencer's compaction gate (`storage::worker::Worker::compact`)
    /// -- and no sequencer exists in these tests to gate anything against.
    async fn compact_base(
        storage: &CollaborationStorage,
        catalog: &PostgresCatalog,
        document_id: uuid::Uuid,
        through: i64,
        vector: &[u8],
        snapshot: &[u8],
    ) -> Option<document_log::LogBase> {
        let written = storage
            .write_base(
                document_id,
                snapshot,
                librepaper_base::config::Configuration::default().log_quota_bytes,
            )
            .await
            .unwrap();
        catalog
            .activate_log_base(
                document_id,
                through,
                vector,
                written,
                crate::storage::collaboration::superseded_base_deadline(),
                false,
            )
            .await
            .unwrap()
            .map(|activated| activated.base)
    }

    /// Every table the "server is a log" schema still has. Each test starts
    /// from one of two postures: this whole-catalogue reset, for a test that
    /// makes claims about the catalogue as a whole, or a unique tag folded
    /// into every id it creates, for a test that is scoped to its own rows
    /// and would rather not race a truncate against whatever else is running.
    async fn truncate(catalog: &PostgresCatalog) {
        crate::testing::reset(catalog).await;
    }

    async fn seed_account(catalog: &PostgresCatalog, tag: &str) -> AccountRecord {
        catalog
            .create_account(NewAccount {
                kind: "registered".into(),
                provider: Some("test".into()),
                provider_subject: Some(format!("subject-{tag}")),
                handle: format!("handle-{tag}"),
                display_name: "Test Owner".into(),
                email: None,
            })
            .await
            .unwrap()
    }

    async fn authorize_for_test(
        catalog: &PostgresCatalog,
        document_id: uuid::Uuid,
        actor: &Authority,
        require_editor: bool,
        annotation_path: bool,
    ) -> Result<()> {
        if annotation_path {
            let mut tx = catalog
                .begin_write(super::write_tx::Fence::Required, &[])
                .await?;
            PostgresCatalog::authorize_mutation(&mut tx, document_id, actor, require_editor)
                .await?;
            tx.rollback().await.map_err(Error::from)
        } else {
            let rung = if require_editor {
                crate::log::sequencer::Rung::Editor
            } else {
                crate::log::sequencer::Rung::Commenter
            };
            match catalog
                .begin_document_command(document_id, actor, rung)
                .await
            {
                Ok(tx) => tx.rollback().await.map_err(Error::from),
                Err(error) => Err(error),
            }
        }
    }

    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn mutation_authorization_uses_live_grants_sessions_ceilings_and_link_identity() {
        let url = std::env::var("LIBREPAPER_TEST_POSTGRES_URL")
            .expect("set LIBREPAPER_TEST_POSTGRES_URL to run the PostgreSQL contract");
        let catalog = PostgresCatalog::connect(PostgresOptions::new(url))
            .await
            .unwrap();
        catalog.migrate().await.unwrap();
        let _writer = catalog.claim_writer().await.unwrap();
        truncate(&catalog).await;

        let owner = seed_account(&catalog, "auth-owner").await;
        let named = seed_account(&catalog, "auth-named").await;
        let stranger = seed_account(&catalog, "auth-stranger").await;
        let document = seed_document(&catalog, owner.id, "auth-document").await;
        let make_actor = |account_id: Option<uuid::Uuid>,
                          generation,
                          link_hash,
                          policy_edit,
                          policy_comment,
                          automation| {
            Authority {
                agent_label: String::new(),
                principal_key: account_id
                    .map_or_else(|| "visitor:test".into(), |id| id.to_string()),
                account_id,
                session_generation: generation,
                link_hash,
                policy_edit,
                policy_suggest: policy_edit,
                policy_comment,
                automation,
            }
        };

        let unrelated = make_actor(
            Some(stranger.id),
            Some(stranger.session_generation),
            None,
            true,
            true,
            false,
        );
        assert!(
            authorize_for_test(&catalog, document.id, &unrelated, true, false)
                .await
                .is_err(),
            "a publisher ceiling cannot grant an unrelated account editor access"
        );

        let suggestion_actor = make_actor(
            Some(named.id),
            Some(named.session_generation),
            None,
            false,
            false,
            false,
        );
        let suggest = crate::log::sequencer::Rung::Suggester;
        catalog
            .set_grant(document.id, named.id, Role::Suggester)
            .await
            .unwrap();
        assert!(
            catalog
                .begin_document_command(document.id, &suggestion_actor, suggest)
                .await
                .is_err(),
            "a live suggester grant still needs the deployment policy"
        );
        let suggestion_actor = Authority {
            policy_suggest: true,
            ..suggestion_actor
        };
        let mut tx = catalog
            .begin_document_command(document.id, &suggestion_actor, suggest)
            .await
            .unwrap();
        catalog
            .check_document_command(&mut tx, document.id, &suggestion_actor, suggest)
            .await
            .unwrap();
        tx.rollback().await.unwrap();
        catalog
            .set_grant(document.id, named.id, Role::Commenter)
            .await
            .unwrap();
        assert!(
            catalog
                .begin_document_command(document.id, &suggestion_actor, suggest)
                .await
                .is_err(),
            "a downgrade to commenter revokes suggestion access"
        );

        // An account that already has a direct editor grant must keep it when
        // it also visits through a weaker link.
        let direct_link_hash = [0x31; 32];
        let direct_link = catalog
            .create_share_link(
                document.id,
                Role::Commenter,
                direct_link_hash,
                "reviewer".into(),
                None,
                None,
            )
            .await
            .unwrap();
        catalog
            .set_grant(document.id, named.id, Role::Editor)
            .await
            .unwrap();
        catalog
            .pin_link_guest(document.id, named.id, Role::Commenter, direct_link_hash)
            .await
            .unwrap();
        let direct = catalog
            .grants(document.id)
            .await
            .unwrap()
            .into_iter()
            .find(|grant| grant.account_id == named.id)
            .unwrap();
        assert_eq!(direct.role.as_deref(), Some("editor"));
        assert!(direct.source_link_hash.is_none());
        catalog
            .revoke_share_link(document.id, direct_link.id)
            .await
            .unwrap();
        assert_eq!(
            catalog
                .access_role(document.id, Some(named.id), None)
                .await
                .unwrap(),
            Some(Role::Editor),
            "revoking the weaker link does not remove or downgrade the direct grant"
        );

        // Once the direct grant is removed, the pinned grant carries no role
        // of its own. Its rights follow the exact source link as that link is
        // changed, and disappear when it expires or is revoked.
        catalog.remove_grant(document.id, named.id).await.unwrap();
        let link_hash = [0x32; 32];
        let source_link = catalog
            .create_share_link(
                document.id,
                Role::Commenter,
                link_hash,
                "reviewer".into(),
                None,
                None,
            )
            .await
            .unwrap();
        catalog
            .pin_link_guest(document.id, named.id, Role::Reader, link_hash)
            .await
            .unwrap();
        let sourced = catalog
            .grants(document.id)
            .await
            .unwrap()
            .into_iter()
            .find(|grant| grant.account_id == named.id)
            .unwrap();
        assert!(sourced.role.is_none());
        assert_eq!(
            sourced.source_link_hash.as_deref(),
            Some(link_hash.as_slice())
        );
        let named_actor = make_actor(
            Some(named.id),
            Some(named.session_generation),
            None,
            true,
            true,
            false,
        );
        assert!(
            authorize_for_test(&catalog, document.id, &named_actor, false, true)
                .await
                .is_ok()
        );
        assert!(
            authorize_for_test(&catalog, document.id, &named_actor, true, false)
                .await
                .is_err()
        );
        let now = OffsetDateTime::now_utc();
        catalog
            .replace_share_links(
                document.id,
                &[(
                    "reader".into(),
                    link_hash,
                    Vec::new(),
                    "reviewer".into(),
                    None,
                    None,
                    "link".into(),
                    String::new(),
                    false,
                )],
            )
            .await
            .unwrap();
        assert_eq!(
            catalog
                .access_role(document.id, Some(named.id), None)
                .await
                .unwrap(),
            Some(Role::Reader),
            "a pinned account tracks the current role of its source link"
        );
        catalog
            .revoke_share_link(document.id, source_link.id)
            .await
            .unwrap();
        assert!(
            authorize_for_test(&catalog, document.id, &named_actor, false, false)
                .await
                .is_err(),
            "revoking a source link also revokes its pinned grant"
        );

        let expiring_hash = [0x33; 32];
        let expiring_link = catalog
            .create_share_link(
                document.id,
                Role::Commenter,
                expiring_hash,
                "temporary reviewer".into(),
                None,
                None,
            )
            .await
            .unwrap();
        catalog
            .pin_link_guest(document.id, named.id, Role::Reader, expiring_hash)
            .await
            .unwrap();
        let expired_at = now - Duration::seconds(1);
        sqlx::query("UPDATE share_links SET created_at=$2 WHERE id=$1")
            .bind(expiring_link.id)
            .bind(now - Duration::seconds(60))
            .execute(catalog.pool())
            .await
            .unwrap();
        catalog
            .replace_share_links(
                document.id,
                &[(
                    "commenter".into(),
                    expiring_hash,
                    Vec::new(),
                    "reviewer".into(),
                    Some(expired_at),
                    None,
                    "link".into(),
                    String::new(),
                    false,
                )],
            )
            .await
            .unwrap();
        assert!(
            authorize_for_test(&catalog, document.id, &named_actor, false, false)
                .await
                .is_err(),
            "an expired source link cannot authorize its pinned grant"
        );

        // Direct grants and ownership remain subject to the same policy caps
        // as links. Edit permission implies comment permission, while a
        // comment-only ceiling lowers an editor grant to the commenter rung.
        catalog
            .set_grant(document.id, named.id, Role::Editor)
            .await
            .unwrap();
        let comment_only = make_actor(
            Some(named.id),
            Some(named.session_generation),
            None,
            false,
            true,
            false,
        );
        assert!(
            authorize_for_test(&catalog, document.id, &comment_only, false, false)
                .await
                .is_ok()
        );
        assert!(
            authorize_for_test(&catalog, document.id, &comment_only, true, false)
                .await
                .is_err()
        );
        let stale = make_actor(
            Some(named.id),
            Some(named.session_generation + 1),
            None,
            true,
            true,
            false,
        );
        assert!(
            authorize_for_test(&catalog, document.id, &stale, false, true)
                .await
                .is_err(),
            "annotation writes reject a stale account session"
        );
        assert!(
            authorize_for_test(&catalog, document.id, &stale, true, false)
                .await
                .is_err(),
            "semantic commands reject the same stale account session"
        );

        let owner_no_edit = make_actor(
            Some(owner.id),
            Some(owner.session_generation),
            None,
            false,
            true,
            false,
        );
        assert!(
            authorize_for_test(&catalog, document.id, &owner_no_edit, true, false)
                .await
                .is_err()
        );
        assert!(
            authorize_for_test(&catalog, document.id, &owner_no_edit, false, false)
                .await
                .is_err()
        );
        let owner_comment_hash = [0x44; 32];
        catalog
            .create_share_link(
                document.id,
                Role::Commenter,
                owner_comment_hash,
                "owner fallback".into(),
                None,
                None,
            )
            .await
            .unwrap();
        let owner_comment_link = make_actor(
            Some(owner.id),
            Some(owner.session_generation),
            Some(owner_comment_hash),
            false,
            true,
            false,
        );
        assert!(
            authorize_for_test(&catalog, document.id, &owner_comment_link, false, false)
                .await
                .is_ok()
        );
        let owner_no_comment = make_actor(
            Some(owner.id),
            Some(owner.session_generation),
            None,
            false,
            false,
            false,
        );
        assert!(
            authorize_for_test(&catalog, document.id, &owner_no_comment, false, true)
                .await
                .is_err()
        );

        // Cached owner identity is attribution only in automation mode. The
        // same account gets no authority until an editor link is supplied.
        catalog
            .set_grant(document.id, owner.id, Role::Editor)
            .await
            .unwrap();
        let automation = make_actor(
            Some(owner.id),
            Some(owner.session_generation),
            None,
            true,
            true,
            true,
        );
        assert!(
            authorize_for_test(&catalog, document.id, &automation, true, false)
                .await
                .is_err()
        );
        let editor_hash = [0x42; 32];
        catalog
            .create_share_link(
                document.id,
                Role::Editor,
                editor_hash,
                "agent".into(),
                None,
                None,
            )
            .await
            .unwrap();
        let editor_link_comment_only = make_actor(
            Some(stranger.id),
            Some(stranger.session_generation),
            Some(editor_hash),
            false,
            true,
            false,
        );
        assert!(authorize_for_test(
            &catalog,
            document.id,
            &editor_link_comment_only,
            true,
            false,
        )
        .await
        .is_err());
        assert!(authorize_for_test(
            &catalog,
            document.id,
            &editor_link_comment_only,
            false,
            false,
        )
        .await
        .is_ok());
        let automation_link = make_actor(
            Some(owner.id),
            Some(owner.session_generation),
            Some(editor_hash),
            true,
            true,
            true,
        );
        assert!(
            authorize_for_test(&catalog, document.id, &automation_link, true, false)
                .await
                .is_ok()
        );

        sqlx::query!(
            "UPDATE documents SET ownership_mode='open' WHERE id=$1",
            document.id
        )
        .execute(catalog.pool())
        .await
        .unwrap();
        let open_visitor = make_actor(None, None, None, true, true, false);
        assert!(
            authorize_for_test(&catalog, document.id, &open_visitor, false, false)
                .await
                .is_ok()
        );
        assert!(
            authorize_for_test(&catalog, document.id, &open_visitor, true, false)
                .await
                .is_err()
        );
        let open_no_comment = make_actor(None, None, None, true, false, false);
        assert!(
            authorize_for_test(&catalog, document.id, &open_no_comment, false, false)
                .await
                .is_err()
        );
        assert!(
            authorize_for_test(&catalog, document.id, &automation, false, false)
                .await
                .is_err(),
            "automation cannot use open-mode commenting without its link"
        );

        // Session revocation must wait until a command using that session has
        // committed, closing the check/use gap at the transaction boundary.
        let owner_actor = make_actor(
            Some(owner.id),
            Some(owner.session_generation),
            None,
            true,
            true,
            false,
        );
        let owner_authority = owner_actor.clone();
        let command_tx = catalog
            .begin_document_command(
                document.id,
                &owner_authority,
                crate::log::sequencer::Rung::Editor,
            )
            .await
            .unwrap();
        let mut revocation_tx = catalog.pool().begin().await.unwrap();
        sqlx::query("SET LOCAL lock_timeout = '25ms'")
            .execute(&mut *revocation_tx)
            .await
            .unwrap();
        assert!(sqlx::query(
            "UPDATE accounts SET session_generation=session_generation+1 WHERE id=$1",
        )
        .bind(owner.id)
        .execute(&mut *revocation_tx)
        .await
        .is_err());
        revocation_tx.rollback().await.unwrap();
        command_tx.commit().await.unwrap();
        let changed =
            sqlx::query("UPDATE accounts SET session_generation=session_generation+1 WHERE id=$1")
                .bind(owner.id)
                .execute(catalog.pool())
                .await
                .unwrap()
                .rows_affected();
        assert_eq!(changed, 1);
    }

    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn mutation_authorization_refuses_an_account_being_erased() {
        let url = std::env::var("LIBREPAPER_TEST_POSTGRES_URL")
            .expect("set LIBREPAPER_TEST_POSTGRES_URL to run the PostgreSQL contract");
        let catalog = PostgresCatalog::connect(PostgresOptions::new(url))
            .await
            .unwrap();
        catalog.migrate().await.unwrap();
        let _writer = catalog.claim_writer().await.unwrap();
        truncate(&catalog).await;

        let owner = seed_account(&catalog, "erase-owner").await;
        let grantee = seed_account(&catalog, "erase-grantee").await;
        let document = seed_document(&catalog, owner.id, "erase-document").await;
        catalog
            .set_grant(document.id, grantee.id, Role::Editor)
            .await
            .unwrap();
        let actor = |account: &AccountRecord| Authority {
            agent_label: String::new(),
            principal_key: account.id.to_string(),
            account_id: Some(account.id),
            session_generation: Some(account.session_generation),
            link_hash: None,
            policy_edit: true,
            policy_suggest: true,
            policy_comment: true,
            automation: false,
        };
        let granted = actor(&grantee);
        assert!(
            authorize_for_test(&catalog, document.id, &granted, true, true)
                .await
                .is_ok()
        );

        assert!(catalog
            .begin_account_erasure(grantee.id, time::Duration::ZERO)
            .await
            .unwrap());
        for annotation_path in [true, false] {
            assert!(
                authorize_for_test(&catalog, document.id, &granted, true, annotation_path)
                    .await
                    .is_err(),
                "an erased account keeps no grant on someone else's document"
            );
        }

        let owner_actor = actor(&owner);
        assert!(
            authorize_for_test(&catalog, document.id, &owner_actor, true, true)
                .await
                .is_ok()
        );
        assert!(catalog
            .begin_account_erasure(owner.id, time::Duration::ZERO)
            .await
            .unwrap());
        for annotation_path in [true, false] {
            assert!(
                authorize_for_test(&catalog, document.id, &owner_actor, true, annotation_path)
                    .await
                    .is_err(),
                "an erased account keeps no authority over a document it owned"
            );
        }
    }

    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn operation_outcomes_commit_atomically_and_remain_actor_scoped() {
        let catalog = crate::testing::catalog().await.expect("test database");
        // Storing a refusal is fenced like every other outcome write.
        let _writer = catalog.claim_writer().await.unwrap();
        let account = seed_account(&catalog, "outcome").await;
        let document = seed_document(&catalog, account.id, "outcome").await;
        let receipt = OperationReceipt {
            document_id: document.id,
            actor: "actor-one".into(),
            request_id: "request-one".into(),
            digest: "a".repeat(64),
            tool: "document_comment".into(),
            retain_secs: 3600,
        };
        let outcome = json!({"status":"committed","action":"delete","comment_id":"removed"});
        let mut tx = catalog.pool().begin().await.unwrap();
        PostgresCatalog::record_operation_outcome(&mut tx, &receipt, &outcome)
            .await
            .unwrap();
        tx.rollback().await.unwrap();
        assert!(catalog
            .operation_outcome(document.id, "actor-one", "request-one")
            .await
            .unwrap()
            .is_none());
        let mut tx = catalog.pool().begin().await.unwrap();
        PostgresCatalog::record_operation_outcome(&mut tx, &receipt, &outcome)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        let retained = catalog
            .operation_outcome(document.id, "actor-one", "request-one")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(retained.outcome, outcome);
        assert_eq!(retained.digest, receipt.digest);
        assert_eq!(retained.tool, receipt.tool);
        catalog
            .store_operation_refusal(
                &receipt,
                "permission_changed",
                "access revoked after commit",
            )
            .await
            .unwrap();
        assert_eq!(
            catalog
                .operation_outcome(document.id, "actor-one", "request-one")
                .await
                .unwrap()
                .unwrap()
                .outcome,
            outcome
        );
        assert!(catalog
            .operation_outcome(document.id, "actor-two", "request-one")
            .await
            .unwrap()
            .is_none());
        assert!(catalog
            .operation_outcome(uuid::Uuid::new_v4(), "actor-one", "request-one")
            .await
            .unwrap()
            .is_none());
        // A reused key cannot replace the original evidence.
        let mut tx = catalog.pool().begin().await.unwrap();
        assert!(PostgresCatalog::record_operation_outcome(
            &mut tx,
            &receipt,
            &json!({"status":"different"})
        )
        .await
        .is_err());
        tx.rollback().await.unwrap();
        assert_eq!(
            catalog
                .operation_outcome(document.id, "actor-one", "request-one")
                .await
                .unwrap()
                .unwrap()
                .outcome,
            outcome
        );
        // The stored expiry is the database clock plus the retention, so a
        // fresh outcome is unexpired by that same clock.
        let stored: i64 = sqlx::query_scalar(
            "SELECT expires_at - extract(epoch FROM now())::bigint FROM operation_outcomes WHERE document_id=$1",
        )
        .bind(document.id)
        .fetch_one(catalog.pool())
        .await
        .unwrap();
        assert!(
            (3590..=3600).contains(&stored),
            "expiry is the database now plus the retention, got {stored}"
        );
        // Zero is epoch 1970, always in the past under the database clock.
        sqlx::query("UPDATE operation_outcomes SET expires_at=0 WHERE document_id=$1")
            .bind(document.id)
            .execute(catalog.pool())
            .await
            .unwrap();
        assert!(catalog
            .operation_outcome(document.id, "actor-one", "request-one")
            .await
            .unwrap()
            .is_none());
    }

    async fn seed_document(
        catalog: &PostgresCatalog,
        owner_id: uuid::Uuid,
        tag: &str,
    ) -> DocumentRecord {
        catalog
            .create_document(NewDocument {
                slug: format!("slug-{tag}"),
                owner_id,
                owner_session_generation: None,
                ownership_mode: "owned".into(),
                title: "A Paper".into(),
                source_format: "markdown".into(),
            })
            .await
            .unwrap()
    }

    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn account_upload_and_storage_caps_cover_source_forks_and_multi_file_assets() {
        let url = std::env::var("LIBREPAPER_TEST_POSTGRES_URL")
            .expect("set LIBREPAPER_TEST_POSTGRES_URL to run the PostgreSQL contract");
        let mut options = PostgresOptions::new(url);
        options.policy.owner_bytes = 16;
        options.policy.deployment_bytes = 1024 * 1024;
        options.policy.asset_uploads_per_hour = 2;
        let catalog = PostgresCatalog::connect(options).await.unwrap();
        catalog.migrate().await.unwrap();
        let _writer = catalog.claim_writer().await.unwrap();
        truncate(&catalog).await;

        let owner = seed_account(&catalog, "upload-cap-owner").await;
        let first = seed_document(&catalog, owner.id, "upload-cap-first").await;
        assert_eq!(
            catalog
                .flush_log_row(
                    first.id,
                    FlushRow {
                        file_count: None,
                        expected_update_sequence: 0,
                        update_bytes: b"1234",
                        vector: b"v1",
                        source_format: None,
                    },
                )
                .await
                .unwrap(),
            1
        );

        // Forking copies source bytes into a second owned document, so those
        // bytes use the same owner budget as the original project's source.
        let fork = seed_document(&catalog, owner.id, "upload-cap-fork").await;
        assert_eq!(
            catalog
                .flush_log_row(
                    fork.id,
                    FlushRow {
                        file_count: None,
                        expected_update_sequence: 0,
                        update_bytes: b"5678",
                        vector: b"v1",
                        source_format: None,
                    },
                )
                .await
                .unwrap(),
            1
        );
        assert_eq!(catalog.usage_bytes(Some(owner.id)).await.unwrap(), 8);

        // Every member of a whole-directory upload is charged. The first
        // batch exceeds the remaining eight bytes and must write none of its
        // assets; the second fits exactly at the account limit.
        let asset = |index: u8, size: i64| NewAsset {
            document_id: first.id,
            storage_key: format!("documents/{}/assets/{index}", first.id),
            digest: [index; 32],
            byte_length: size,
            media_type: "application/octet-stream".into(),
            original_name: None,
        };
        assert!(matches!(
            catalog
                .complete_assets(vec![asset(1, 4), asset(2, 5)])
                .await,
            Err(Error::Quota(QuotaScope::Owner))
        ));
        let stored: i64 =
            sqlx::query_scalar("SELECT count(*) FROM document_assets WHERE document_id=$1")
                .bind(first.id)
                .fetch_one(catalog.pool())
                .await
                .unwrap();
        assert_eq!(stored, 0, "a refused multi-file batch is atomic");
        catalog
            .complete_assets(vec![asset(3, 4), asset(4, 4)])
            .await
            .unwrap();
        assert_eq!(catalog.usage_bytes(Some(owner.id)).await.unwrap(), 16);

        // The new source update is part of the projected owner usage, even
        // before its document_updates row is inserted in the same transaction.
        assert!(matches!(
            catalog
                .flush_log_row(
                    first.id,
                    FlushRow {
                        file_count: None,
                        expected_update_sequence: 1,
                        update_bytes: b"x",
                        vector: b"v2",
                        source_format: None,
                    },
                )
                .await,
            Err(Error::Quota(QuotaScope::Owner))
        ));
        assert_eq!(catalog.log_sequence(first.id).await.unwrap(), 1);
        assert_eq!(catalog.usage_bytes(Some(owner.id)).await.unwrap(), 16);

        // A first source over the remaining budget leaves a newly inserted
        // shell with no log row. The upload path discards that shell, and the
        // conditional delete cannot touch a document that has made progress.
        let refused_project = seed_document(&catalog, owner.id, "upload-cap-refused").await;
        assert!(matches!(
            catalog
                .flush_log_row(
                    refused_project.id,
                    FlushRow {
                        file_count: None,
                        expected_update_sequence: 0,
                        update_bytes: b"x",
                        vector: b"v1",
                        source_format: None,
                    },
                )
                .await,
            Err(Error::Quota(QuotaScope::Owner))
        ));
        assert!(catalog
            .discard_unwritten_document(refused_project.id, owner.id)
            .await
            .unwrap());
        assert!(catalog
            .document(refused_project.id)
            .await
            .unwrap()
            .is_none());

        drop(_writer);
        catalog.close().await;
    }

    fn document_anchor(source_sequence: i64, frontier: Vec<u8>) -> OriginalAnchor {
        OriginalAnchor {
            source_sequence,
            frontier,
            target: CommentTarget::Document,
        }
    }

    fn annotation_input(
        document_id: uuid::Uuid,
        author: uuid::Uuid,
        anchor: OriginalAnchor,
    ) -> NewAnnotation {
        NewAnnotation {
            document_id,
            kind: "comment".into(),
            body: "Review this".into(),
            author_account_id: Some(author),
            author_key: format!("account:{author}"),
            author_label: "Reviewer".into(),
            color: None,
            original_anchor: anchor,
            presentation: PresentationContext::default(),
            render_digest: None,
            attachment: None,
        }
    }

    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn postgres_v3_contract() {
        let url = std::env::var("LIBREPAPER_TEST_POSTGRES_URL")
            .expect("set LIBREPAPER_TEST_POSTGRES_URL to run the PostgreSQL contract");
        let catalog = PostgresCatalog::connect(PostgresOptions::new(url))
            .await
            .unwrap();
        catalog.migrate().await.unwrap();
        let _writer = catalog.claim_writer().await.unwrap();
        truncate(&catalog).await;

        let account = seed_account(&catalog, "v3-owner").await;
        let first = seed_document(&catalog, account.id, "v3-first").await;
        let second = catalog
            .create_document(NewDocument {
                slug: "v3-second".into(),
                owner_id: account.id,
                owner_session_generation: None,
                ownership_mode: "owned".into(),
                title: "Same title".into(),
                source_format: "quarto".into(),
            })
            .await
            .unwrap();

        let collaborator = seed_account(&catalog, "v3-collaborator").await;
        assert_eq!(
            catalog
                .set_grant(first.id, collaborator.id, Role::Editor)
                .await
                .unwrap()
                .role,
            Some("editor".to_owned())
        );
        assert_eq!(
            catalog
                .access_role(first.id, Some(collaborator.id), None)
                .await
                .unwrap(),
            Some(Role::Editor)
        );
        assert!(catalog
            .remove_grant(first.id, collaborator.id)
            .await
            .unwrap());
        assert_eq!(
            catalog
                .access_role(first.id, Some(collaborator.id), None)
                .await
                .unwrap(),
            None
        );
        let link_hash = [8; 32];
        let link = catalog
            .create_share_link(
                first.id,
                Role::Commenter,
                link_hash,
                "review".into(),
                None,
                Some(5),
            )
            .await
            .unwrap();
        assert_eq!(link.comment_budget, Some(5));
        assert_eq!(
            catalog
                .access_role(first.id, None, Some(link_hash))
                .await
                .unwrap(),
            Some(Role::Commenter)
        );
        catalog
            .pin_link_guest(first.id, collaborator.id, Role::Commenter, link_hash)
            .await
            .unwrap();
        assert_eq!(
            catalog
                .access_role(first.id, Some(collaborator.id), None)
                .await
                .unwrap(),
            Some(Role::Commenter)
        );

        // Reading a page of documents batches the three per-document lookups
        // that assembling a listing entry needs. Each batch must return
        // exactly what the per-document call returns, grouped to the right
        // document: getting that wrong would show one document's guests on
        // another.
        let pages = [first.id, second.id];
        let batched_grants = catalog.grants_for_documents(&pages).await.unwrap();
        let batched_links = catalog.share_links_for_documents(&pages).await.unwrap();
        for document_id in pages {
            let grants: Vec<_> = batched_grants
                .iter()
                .filter(|grant| grant.document_id == document_id)
                .map(|grant| {
                    (
                        grant.account_id,
                        grant.role.clone(),
                        grant.source_link_hash.clone(),
                    )
                })
                .collect();
            let expected: Vec<_> = catalog
                .grants(document_id)
                .await
                .unwrap()
                .into_iter()
                .map(|grant| (grant.account_id, grant.role, grant.source_link_hash))
                .collect();
            assert_eq!(grants, expected, "grants for {document_id}");
            let links: Vec<_> = batched_links
                .iter()
                .filter(|link| link.document_id == document_id)
                .map(|link| link.id)
                .collect();
            let expected: Vec<_> = catalog
                .share_links(document_id)
                .await
                .unwrap()
                .into_iter()
                .map(|link| link.id)
                .collect();
            assert_eq!(links, expected, "share links for {document_id}");
        }
        assert!(batched_grants.iter().any(|g| g.document_id == first.id));
        assert!(!batched_grants.iter().any(|g| g.document_id == second.id));

        let mut accounts: Vec<_> = catalog
            .accounts_by_ids(&[account.id, collaborator.id])
            .await
            .unwrap()
            .into_iter()
            .map(|found| found.id)
            .collect();
        accounts.sort();
        let mut expected = vec![account.id, collaborator.id];
        expected.sort();
        assert_eq!(accounts, expected);
        assert!(catalog
            .accounts_by_ids(&[uuid::Uuid::from_u128(0)])
            .await
            .unwrap()
            .is_empty());
        assert!(catalog.accounts_by_ids(&[]).await.unwrap().is_empty());
        assert!(catalog.grants_for_documents(&[]).await.unwrap().is_empty());
        assert!(catalog
            .share_links_for_documents(&[])
            .await
            .unwrap()
            .is_empty());

        let visible = catalog
            .visible_documents(Some(collaborator.id), None, 200, false)
            .await
            .unwrap();
        assert_eq!(
            visible.iter().map(|row| row.id).collect::<Vec<_>>(),
            vec![first.id]
        );
        assert!(catalog.revoke_share_link(first.id, link.id).await.unwrap());
        assert_eq!(
            catalog
                .access_role(first.id, None, Some(link_hash))
                .await
                .unwrap(),
            None
        );

        // The log: a flush writes a row, and the row identity moves onto the
        // document.
        let sequence = catalog
            .flush_log_row(
                first.id,
                FlushRow {
                    file_count: None,
                    expected_update_sequence: 0,
                    update_bytes: b"framed-batch-one",
                    vector: b"vector-one",
                    source_format: Some("quarto"),
                },
            )
            .await
            .unwrap();
        assert_eq!(sequence, 1);
        assert_eq!(catalog.log_sequence(first.id).await.unwrap(), 1);
        assert_eq!(
            catalog
                .document(first.id)
                .await
                .unwrap()
                .unwrap()
                .source_format,
            "quarto",
            "a flush that names an identity stamps it on the document row"
        );

        // Annotations and replies. Authorization is checked at the write, and
        // a retry with the same id returns the row a previous attempt wrote.
        let anchor = document_anchor(sequence, b"frontier-bytes".to_vec());
        let unauthorized = Authority {
            agent_label: String::new(),
            principal_key: collaborator.id.to_string(),
            account_id: Some(collaborator.id),
            session_generation: Some(collaborator.session_generation),
            link_hash: None,
            policy_edit: false,
            policy_suggest: false,
            policy_comment: true,
            automation: false,
        };
        {
            let mut tx = catalog.pool().begin().await.unwrap();
            assert!(catalog
                .put_annotation_authorized(
                    &mut tx,
                    new_id(),
                    annotation_input(first.id, collaborator.id, anchor.clone()),
                    &unauthorized,
                    false,
                )
                .await
                .is_err());
        }
        catalog
            .set_grant(first.id, collaborator.id, Role::Commenter)
            .await
            .unwrap();
        let annotation_id = new_id();
        let input = annotation_input(first.id, collaborator.id, anchor.clone());
        let first_write = {
            let mut tx = catalog.pool().begin().await.unwrap();
            let row = catalog
                .put_annotation_authorized(
                    &mut tx,
                    annotation_id,
                    input.clone(),
                    &unauthorized,
                    false,
                )
                .await
                .unwrap();
            tx.commit().await.unwrap();
            row
        };
        let retried = {
            let mut tx = catalog.pool().begin().await.unwrap();
            let row = catalog
                .put_annotation_authorized(&mut tx, annotation_id, input, &unauthorized, false)
                .await
                .unwrap();
            tx.commit().await.unwrap();
            row
        };
        assert_eq!(
            first_write.id, retried.id,
            "a retried create returns the row it already wrote"
        );
        // A reused identity is a replay only when every immutable field that
        // was first stored is the same, including page presentation evidence.
        let mut changed_color = annotation_input(first.id, collaborator.id, anchor.clone());
        changed_color.color = Some("amber".into());
        let mut changed_digest = annotation_input(first.id, collaborator.id, anchor.clone());
        changed_digest.render_digest = Some(vec![1; 32]);
        let mut changed_presentation = annotation_input(first.id, collaborator.id, anchor.clone());
        changed_presentation.presentation.rendered_exact = "different excerpt".into();
        let mut changed_prefix = annotation_input(first.id, collaborator.id, anchor.clone());
        changed_prefix.presentation.rendered_prefix = "different context".into();
        let mut changed_suffix = annotation_input(first.id, collaborator.id, anchor.clone());
        changed_suffix.presentation.rendered_suffix = "different ending".into();
        let mut changed_position = annotation_input(first.id, collaborator.id, anchor.clone());
        changed_position.presentation.rendered_position_utf16 = Some(9);
        for changed in [
            changed_color,
            changed_digest,
            changed_presentation,
            changed_prefix,
            changed_suffix,
            changed_position,
        ] {
            let mut tx = catalog.pool().begin().await.unwrap();
            assert!(catalog
                .put_annotation_authorized(&mut tx, annotation_id, changed, &unauthorized, false,)
                .await
                .is_err());
        }
        catalog
            .remove_grant(first.id, collaborator.id)
            .await
            .unwrap();

        let reply_id = new_id();
        let reply_input = NewReply {
            id: reply_id,
            annotation_id: first_write.id,
            author_account_id: Some(account.id),
            author_key: format!("account:{}", account.id),
            author_label: "Owner".into(),
            body: "Done".into(),
        };
        let owner_actor = Authority {
            agent_label: String::new(),
            principal_key: account.id.to_string(),
            account_id: Some(account.id),
            session_generation: Some(account.session_generation),
            link_hash: None,
            policy_edit: true,
            policy_suggest: true,
            policy_comment: true,
            automation: false,
        };
        let reply = {
            let mut tx = catalog.pool().begin().await.unwrap();
            let row = catalog
                .create_reply_authorized(&mut tx, first.id, reply_input.clone(), &owner_actor)
                .await
                .unwrap();
            tx.commit().await.unwrap();
            row
        };
        let reply_retried = {
            let mut tx = catalog.pool().begin().await.unwrap();
            let row = catalog
                .create_reply_authorized(&mut tx, first.id, reply_input, &owner_actor)
                .await
                .unwrap();
            tx.commit().await.unwrap();
            row
        };
        assert_eq!(reply.id, reply_retried.id);
        assert_eq!(
            catalog
                .annotations(first.id, None, 500)
                .await
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            catalog.replies(&[first_write.id], None, 100).await.unwrap()[0].id,
            reply.id
        );

        // Assets: content-addressed, and a duplicate upload is reclaimed
        // rather than stored twice.
        let asset = NewAsset {
            document_id: first.id,
            storage_key: format!("documents/{}/assets/one", first.id),
            digest: [3; 32],
            byte_length: 100,
            media_type: "image/png".into(),
            original_name: Some("plot.png".into()),
        };
        assert!(catalog.complete_asset(asset.clone()).await.unwrap().1);
        let mut duplicate = asset;
        duplicate.storage_key = format!("documents/{}/assets/orphan", first.id);
        assert!(!catalog.complete_asset(duplicate).await.unwrap().1);
        assert_eq!(catalog.retained_asset_bytes(first.id).await.unwrap(), 100);

        // Orphan sweep: an object under `documents/` that no row names is
        // reclaimed once it is old enough; a referenced one never is.
        let object_root = tempfile::tempdir().unwrap();
        let blobs: Arc<dyn BlobStore> = Arc::new(FsStore::new(object_root.path(), false));
        let referenced_key = format!("documents/{}/assets/one", first.id);
        blobs
            .put_new(
                &referenced_key,
                b"kept".to_vec(),
                "application/octet-stream",
            )
            .await
            .unwrap();
        let orphan_key = format!("documents/{}/assets/orphan-object", first.id);
        blobs
            .put_new(
                &orphan_key,
                b"unreferenced".to_vec(),
                "application/octet-stream",
            )
            .await
            .unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(8 * 24 * 60 * 60);
        std::fs::File::open(object_root.path().join(&orphan_key))
            .unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(old))
            .unwrap();
        let maintenance = Maintenance::new(Arc::new(catalog.clone()), blobs.clone());
        assert_eq!(
            maintenance
                .delete_orphans(500, Duration::days(7))
                .await
                .unwrap(),
            1
        );
        assert!(!blobs.exists(&orphan_key).await.unwrap());
        assert!(blobs.exists(&referenced_key).await.unwrap());

        // Trash and restore.
        assert!(catalog.mark_document_deleting(second.id).await.unwrap());
        assert!(catalog
            .trashed_documents(account.id, 50)
            .await
            .unwrap()
            .iter()
            .any(|row| row.id == second.id));
        assert!(catalog.deletion_due(second.id).await.unwrap().is_some());
        assert!(catalog.restore_document(second.id).await.unwrap());
        assert!(
            !catalog.restore_document(second.id).await.unwrap(),
            "already restored"
        );
        assert!(catalog.mark_document_deleting(second.id).await.unwrap());
        assert!(catalog.hasten_deletion(second.id).await.unwrap());
        assert!(!catalog.finish_document_deletion(second.id).await.unwrap());
        assert!(catalog.claim_document_purge(second.id).await.unwrap());
        assert!(catalog.finish_document_deletion(second.id).await.unwrap());
        assert!(catalog.document(second.id).await.unwrap().is_none());

        // Account erasure.
        let erased = seed_account(&catalog, "v3-erased").await;
        let erased_document = catalog
            .create_document(NewDocument {
                slug: "v3-erase-document".into(),
                owner_id: erased.id,
                owner_session_generation: None,
                ownership_mode: "owned".into(),
                title: "Erase document".into(),
                source_format: "markdown".into(),
            })
            .await
            .unwrap();
        assert!(catalog
            .begin_account_erasure(erased.id, Duration::ZERO)
            .await
            .unwrap());
        assert!(!catalog
            .begin_account_erasure(erased.id, Duration::ZERO)
            .await
            .unwrap());
        assert_eq!(
            catalog
                .document(erased_document.id)
                .await
                .unwrap()
                .unwrap()
                .status,
            "deleting"
        );
        assert!(catalog.finish_account_erasure(erased.id).await.is_err());
        assert!(catalog.hasten_deletion(erased_document.id).await.unwrap());
        assert!(catalog
            .claim_document_purge(erased_document.id)
            .await
            .unwrap());
        assert!(catalog
            .finish_document_deletion(erased_document.id)
            .await
            .unwrap());
        assert!(catalog.finish_account_erasure(erased.id).await.unwrap());
        assert!(catalog.account(erased.id).await.unwrap().is_none());

        drop(_writer);
        catalog.close().await;
    }

    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn leaving_removes_only_the_callers_own_grant_once() {
        let url = std::env::var("LIBREPAPER_TEST_POSTGRES_URL")
            .expect("set LIBREPAPER_TEST_POSTGRES_URL to run the PostgreSQL contract");
        let catalog = PostgresCatalog::connect(PostgresOptions::new(url))
            .await
            .unwrap();
        catalog.migrate().await.unwrap();
        let _writer = catalog.claim_writer().await.unwrap();
        truncate(&catalog).await;

        let owner = seed_account(&catalog, "leave-owner").await;
        let document = seed_document(&catalog, owner.id, "leave").await;
        let collaborator = seed_account(&catalog, "leave-collaborator").await;
        catalog
            .set_grant(document.id, collaborator.id, Role::Editor)
            .await
            .unwrap();

        assert!(catalog
            .leave_document(document.id, collaborator.id)
            .await
            .unwrap());
        assert!(!catalog
            .grants(document.id)
            .await
            .unwrap()
            .iter()
            .any(|grant| grant.account_id == collaborator.id));
        assert_eq!(
            catalog
                .access_role(document.id, Some(collaborator.id), None)
                .await
                .unwrap(),
            None
        );
        assert!(!catalog
            .leave_document(document.id, collaborator.id)
            .await
            .unwrap());

        drop(_writer);
        catalog.close().await;
    }

    /// A label names a state by its vector, its frontier and its projection
    /// digest (§8.2), and a retry with the same `request_id` returns the row
    /// a previous attempt already wrote rather than a second one (§7.2).
    ///
    /// `document_versions` is gone, and with it the claim the old test made
    /// about a version's tree digest and the paths it moved: nothing in the
    /// new schema records which paths a commit touched, because nothing
    /// computes a diff of trees any more (§8.2, §8.3). What is left to claim
    /// about a named moment is what the row actually holds.
    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn a_label_records_the_vector_frontier_and_digest_of_the_moment_it_names() {
        let url = std::env::var("LIBREPAPER_TEST_POSTGRES_URL")
            .expect("set LIBREPAPER_TEST_POSTGRES_URL to run the PostgreSQL contract");
        let catalog = PostgresCatalog::connect(PostgresOptions::new(url))
            .await
            .unwrap();
        catalog.migrate().await.unwrap();
        let _writer = catalog.claim_writer().await.unwrap();
        let tag = new_id().simple().to_string();
        let account = seed_account(&catalog, &format!("label-{tag}")).await;
        let document = seed_document(&catalog, account.id, &format!("label-{tag}")).await;

        let request_id = uuid::Uuid::new_v4();
        let first = NewLabel {
            id: new_id(),
            document_id: document.id,
            source_sequence: 1,
            vector: b"vector-a".to_vec(),
            frontier: b"frontier-a".to_vec(),
            tree_digest: Some([7; 32]),
            label: Some("v1".into()),
            reason: "restore".into(),
            request_id: Some(request_id),
            author_account_id: Some(account.id),
            author_label: "Owner".into(),
        };
        let written = {
            let mut tx = catalog.pool().begin().await.unwrap();
            let row = catalog.insert_label(&mut tx, &first).await.unwrap();
            tx.commit().await.unwrap();
            row
        };
        assert_eq!(written.sequence, 1);
        assert_eq!(written.vector, b"vector-a");
        assert_eq!(written.frontier, b"frontier-a");
        assert_eq!(written.tree_digest.as_deref(), Some(&[7u8; 32][..]));
        assert_eq!(written.label.as_deref(), Some("v1"));

        let read_back = catalog
            .label(document.id, written.id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(read_back.vector, written.vector);
        assert_eq!(read_back.frontier, written.frontier);

        // A second, unrelated label bumps the sequence.
        let second = NewLabel {
            id: new_id(),
            document_id: document.id,
            source_sequence: 2,
            vector: b"vector-b".to_vec(),
            frontier: b"frontier-b".to_vec(),
            tree_digest: None,
            label: None,
            reason: "restore".into(),
            request_id: None,
            author_account_id: Some(account.id),
            author_label: "Owner".into(),
        };
        let second_written = {
            let mut tx = catalog.pool().begin().await.unwrap();
            let row = catalog.insert_label(&mut tx, &second).await.unwrap();
            tx.commit().await.unwrap();
            row
        };
        assert_eq!(second_written.sequence, 2);
        let page = catalog.label_page(document.id, None, 10).await.unwrap();
        assert_eq!(
            page.iter().map(|row| row.sequence).collect::<Vec<_>>(),
            vec![2, 1],
            "the timeline is newest first"
        );

        assert!(catalog
            .rename_label(document.id, written.id, Some("renamed"))
            .await
            .unwrap());
        assert_eq!(
            catalog
                .label(document.id, written.id)
                .await
                .unwrap()
                .unwrap()
                .label
                .as_deref(),
            Some("renamed")
        );

        // A retry with the same request_id, even carrying different
        // evidence, returns the first row rather than writing (or
        // overwriting) anything: `insert_label` finds it by `request_id`
        // before it looks at anything else the caller sent.
        let retry = NewLabel {
            id: new_id(),
            document_id: document.id,
            source_sequence: 99,
            vector: b"vector-different".to_vec(),
            frontier: b"frontier-different".to_vec(),
            tree_digest: None,
            label: Some("should not stick".into()),
            reason: "restore".into(),
            request_id: Some(request_id),
            author_account_id: Some(account.id),
            author_label: "Owner".into(),
        };
        let retried = {
            let mut tx = catalog.pool().begin().await.unwrap();
            let row = catalog.insert_label(&mut tx, &retry).await.unwrap();
            tx.commit().await.unwrap();
            row
        };
        assert_eq!(
            retried.id, written.id,
            "a retry by request_id returns the original row"
        );
        assert_eq!(
            retried.vector, b"vector-a",
            "not the evidence the retry carried"
        );
        assert_eq!(
            catalog
                .label_page(document.id, None, 10)
                .await
                .unwrap()
                .len(),
            2,
            "a retry writes no row"
        );

        drop(_writer);
        catalog.close().await;
    }

    /// `named_label_page` returns only the labels that have a name, newest
    /// first, with the same paging as `label_page`. Renaming a label back to
    /// `None` takes it out of the named timeline again.
    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn named_label_page_returns_only_named_labels_newest_first() {
        let url = std::env::var("LIBREPAPER_TEST_POSTGRES_URL")
            .expect("set LIBREPAPER_TEST_POSTGRES_URL to run the PostgreSQL contract");
        let catalog = PostgresCatalog::connect(PostgresOptions::new(url))
            .await
            .unwrap();
        catalog.migrate().await.unwrap();
        let _writer = catalog.claim_writer().await.unwrap();
        let tag = new_id().simple().to_string();
        let account = seed_account(&catalog, &format!("named-{tag}")).await;
        let document = seed_document(&catalog, account.id, &format!("named-{tag}")).await;

        let label = |sequence: i64| NewLabel {
            id: new_id(),
            document_id: document.id,
            source_sequence: sequence,
            vector: format!("vector-{sequence}").into_bytes(),
            frontier: format!("frontier-{sequence}").into_bytes(),
            tree_digest: None,
            label: None,
            reason: "restore".into(),
            request_id: None,
            author_account_id: Some(account.id),
            author_label: "Owner".into(),
        };
        let (one, two, three, four) = {
            let mut tx = catalog.pool().begin().await.unwrap();
            let one = catalog.insert_label(&mut tx, &label(1)).await.unwrap();
            let two = catalog.insert_label(&mut tx, &label(2)).await.unwrap();
            let three = catalog.insert_label(&mut tx, &label(3)).await.unwrap();
            let four = catalog.insert_label(&mut tx, &label(4)).await.unwrap();
            tx.commit().await.unwrap();
            (one, two, three, four)
        };
        assert!(catalog
            .rename_label(document.id, one.id, Some("first"))
            .await
            .unwrap());
        assert!(catalog
            .rename_label(document.id, three.id, Some("third"))
            .await
            .unwrap());
        // Two unnamed labels exist alongside the named ones.
        assert_eq!(two.label, None);
        assert_eq!(four.label, None);

        let sequences =
            |rows: Vec<LabelRecord>| rows.iter().map(|row| row.sequence).collect::<Vec<_>>();
        let named = catalog
            .named_label_page(document.id, None, 10)
            .await
            .unwrap();
        assert_eq!(
            sequences(named),
            vec![3, 1],
            "only the two named labels, newest first"
        );
        assert_eq!(
            sequences(catalog.label_page(document.id, None, 10).await.unwrap()),
            vec![4, 3, 2, 1],
            "the unfiltered timeline still has every label"
        );
        assert_eq!(
            sequences(
                catalog
                    .named_label_page(document.id, Some(3), 10)
                    .await
                    .unwrap()
            ),
            vec![1],
            "after pages past the newer named label"
        );

        assert!(catalog
            .rename_label(document.id, three.id, None)
            .await
            .unwrap());
        assert_eq!(
            sequences(
                catalog
                    .named_label_page(document.id, None, 10)
                    .await
                    .unwrap()
            ),
            vec![1],
            "a label renamed back to None disappears from the named timeline"
        );

        drop(_writer);
        catalog.close().await;
    }

    /// Two labels naming one object are charged once. The object remains
    /// catalogued and charged after labels are removed, until document purge.
    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn two_labels_naming_the_same_archive_are_charged_once() {
        let url = std::env::var("LIBREPAPER_TEST_POSTGRES_URL")
            .expect("set LIBREPAPER_TEST_POSTGRES_URL to run the PostgreSQL contract");
        let mut catalog = PostgresCatalog::connect(PostgresOptions::new(url))
            .await
            .unwrap();
        catalog.migrate().await.unwrap();
        let writer = catalog.claim_writer().await.unwrap();
        let tag = new_id().simple().to_string();
        let account = seed_account(&catalog, &format!("archive-{tag}")).await;
        let document = seed_document(&catalog, account.id, &format!("archive-{tag}")).await;

        let label = |sequence: i64| NewLabel {
            id: new_id(),
            document_id: document.id,
            source_sequence: sequence,
            vector: format!("vector-{sequence}").into_bytes(),
            frontier: format!("frontier-{sequence}").into_bytes(),
            tree_digest: None,
            label: None,
            reason: "restore".into(),
            request_id: None,
            author_account_id: Some(account.id),
            author_label: "Owner".into(),
        };
        let (one, two, three) = {
            let mut tx = catalog.pool().begin().await.unwrap();
            let one = catalog.insert_label(&mut tx, &label(1)).await.unwrap();
            let two = catalog.insert_label(&mut tx, &label(2)).await.unwrap();
            let three = catalog.insert_label(&mut tx, &label(3)).await.unwrap();
            tx.commit().await.unwrap();
            (one, two, three)
        };

        let before = catalog.usage_bytes(Some(account.id)).await.unwrap();
        let key = format!("documents/{}/labels/shared.tar.zst", document.id);
        let object = ArchiveObject {
            document_id: document.id,
            storage_key: key.clone(),
            tree_digest: Some(vec![1; 32]),
            content_digest: Some(vec![2; 32]),
            byte_length: 500,
        };
        assert!(catalog
            .request_label_archive(document.id, one.id)
            .await
            .unwrap());
        assert_eq!(
            catalog.attach_label_archive(one.id, &object).await.unwrap(),
            ArchiveAttach::Attached
        );
        assert_eq!(
            catalog.usage_bytes(Some(account.id)).await.unwrap() - before,
            500,
            "the first label to name an object is charged for it"
        );
        // Fill both quotas with this retained object. The NULL digest on the
        // next label leaves its eventual key unknown during early admission,
        // so the worker must be allowed to reach the serialized delta check.
        catalog.policy.owner_bytes = catalog.usage_bytes(Some(account.id)).await.unwrap();
        catalog.policy.deployment_bytes = catalog.usage_bytes(None).await.unwrap();
        assert_eq!(
            catalog.usage_bytes(Some(account.id)).await.unwrap(),
            catalog.policy.owner_bytes
        );
        assert_eq!(
            catalog.usage_bytes(None).await.unwrap(),
            catalog.policy.deployment_bytes
        );
        assert!(catalog
            .request_label_archive(document.id, two.id)
            .await
            .unwrap());
        let pending = catalog.label(document.id, two.id).await.unwrap().unwrap();
        assert!(pending.tree_digest.is_none());
        assert!(pending.archive_requested_at.is_some());
        assert!(pending.archive_error.is_none());
        // Preserve coverage for reusing an object even after the owner cap
        // is lowered below the bytes already retained.
        catalog.policy.owner_bytes = before.saturating_add(100);
        assert!(catalog.usage_bytes(Some(account.id)).await.unwrap() > catalog.policy.owner_bytes);
        // A later encoder version may produce different bytes under the same
        // projection key. The first catalog row remains authoritative.
        let newer_encoding = ArchiveObject {
            content_digest: Some(vec![3; 32]),
            byte_length: 700,
            ..object.clone()
        };
        assert_eq!(
            catalog
                .attach_label_archive(two.id, &newer_encoding)
                .await
                .unwrap(),
            ArchiveAttach::Attached
        );
        assert_eq!(
            catalog.usage_bytes(Some(account.id)).await.unwrap() - before,
            500,
            "a second label naming the same key adds no bytes"
        );
        let stored = catalog
            .archive_object(document.id, &key)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(stored.byte_length, 500);
        assert_eq!(stored.content_digest.as_deref(), Some(&[2; 32][..]));

        catalog.policy.owner_bytes = catalog.usage_bytes(Some(account.id)).await.unwrap();
        // The same unknown-identity admission must still reach the final
        // quota gate for a genuinely new object; its positive delta is
        // refused and leaves a terminal error for an explicit retry.
        assert!(catalog
            .request_label_archive(document.id, three.id)
            .await
            .unwrap());
        let new_object = ArchiveObject {
            document_id: document.id,
            storage_key: format!("documents/{}/labels/new-object.tar.zst", document.id),
            tree_digest: Some(vec![4; 32]),
            content_digest: Some(vec![5; 32]),
            byte_length: 1,
        };
        assert_eq!(
            catalog
                .attach_label_archive(three.id, &new_object)
                .await
                .unwrap(),
            ArchiveAttach::RefusedQuota
        );
        let refused = catalog.label(document.id, three.id).await.unwrap().unwrap();
        assert!(refused.archive_requested_at.is_none());
        assert_eq!(
            refused.archive_error.as_deref(),
            Some("storage quota exceeded")
        );
        assert_eq!(
            catalog.usage_bytes(Some(account.id)).await.unwrap(),
            catalog.policy.owner_bytes
        );
        assert_eq!(
            catalog.usage_bytes(None).await.unwrap(),
            catalog.policy.deployment_bytes
        );
        assert_eq!(
            catalog
                .label_archive_keys(None, 100)
                .await
                .unwrap()
                .iter()
                .filter(|k| **k == key)
                .count(),
            1,
            "the archive key listing names a shared key once"
        );

        // The normalized object is retained even when labels no longer name it.
        sqlx::query!("DELETE FROM document_labels WHERE id=$1", one.id)
            .execute(catalog.pool())
            .await
            .unwrap();
        assert_eq!(
            catalog.usage_bytes(Some(account.id)).await.unwrap() - before,
            500
        );

        sqlx::query!("DELETE FROM document_labels WHERE id=$1", two.id)
            .execute(catalog.pool())
            .await
            .unwrap();
        assert_eq!(
            catalog.usage_bytes(Some(account.id)).await.unwrap() - before,
            500
        );
        sqlx::query!("DELETE FROM documents WHERE id=$1", document.id)
            .execute(catalog.pool())
            .await
            .unwrap();
        assert_eq!(catalog.usage_bytes(Some(account.id)).await.unwrap(), before);

        drop(writer);
        catalog.close().await;
    }

    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn concurrent_archive_quota_is_checked_at_attach_and_can_be_retried() {
        let url = std::env::var("LIBREPAPER_TEST_POSTGRES_URL")
            .expect("set LIBREPAPER_TEST_POSTGRES_URL to run the PostgreSQL contract");
        let mut options = PostgresOptions::new(url);
        options.policy.owner_bytes = 100;
        let catalog = PostgresCatalog::connect(options).await.unwrap();
        catalog.migrate().await.unwrap();
        let _writer = catalog.claim_writer().await.unwrap();
        let tag = new_id().simple().to_string();
        let account = seed_account(&catalog, &format!("archive-quota-{tag}")).await;
        let document = seed_document(&catalog, account.id, &format!("archive-quota-{tag}")).await;
        let make_label = |sequence: i64| NewLabel {
            id: new_id(),
            document_id: document.id,
            source_sequence: sequence,
            vector: format!("vector-{sequence}").into_bytes(),
            frontier: format!("frontier-{sequence}").into_bytes(),
            tree_digest: None,
            label: None,
            reason: "restore".into(),
            request_id: None,
            author_account_id: Some(account.id),
            author_label: "Owner".into(),
        };
        let (one, two) = {
            let mut tx = catalog.pool().begin().await.unwrap();
            let one = catalog.insert_label(&mut tx, &make_label(1)).await.unwrap();
            let two = catalog.insert_label(&mut tx, &make_label(2)).await.unwrap();
            tx.commit().await.unwrap();
            (one, two)
        };
        assert!(catalog
            .request_label_archive(document.id, one.id)
            .await
            .unwrap());
        assert!(catalog
            .request_label_archive(document.id, two.id)
            .await
            .unwrap());
        let object = |label: &LabelRecord| ArchiveObject {
            document_id: document.id,
            storage_key: format!("documents/{}/labels/{}.tar.zst", document.id, label.id),
            tree_digest: Some(vec![label.sequence as u8; 32]),
            content_digest: Some(vec![9; 32]),
            byte_length: 60,
        };
        let one_object = object(&one);
        let two_object = object(&two);
        let (one_result, two_result) = tokio::join!(
            catalog.attach_label_archive(one.id, &one_object),
            catalog.attach_label_archive(two.id, &two_object),
        );
        let one_result = one_result.unwrap();
        let two_result = two_result.unwrap();
        assert_ne!(
            one_result == ArchiveAttach::Attached,
            two_result == ArchiveAttach::Attached
        );
        assert_ne!(
            one_result == ArchiveAttach::RefusedQuota,
            two_result == ArchiveAttach::RefusedQuota
        );
        assert_eq!(catalog.usage_bytes(Some(account.id)).await.unwrap(), 60);

        let (refused, attached) = if one_result == ArchiveAttach::RefusedQuota {
            (&one, &two)
        } else {
            (&two, &one)
        };
        let refused_record = catalog
            .label(document.id, refused.id)
            .await
            .unwrap()
            .unwrap();
        assert!(refused_record.archive_requested_at.is_none());
        assert_eq!(
            refused_record.archive_error.as_deref(),
            Some("storage quota exceeded")
        );

        // Free the successful object's quota. The refused request is terminal
        // until the client explicitly retries; that retry clears the error.
        sqlx::query("DELETE FROM document_archives WHERE storage_key=$1")
            .bind(format!(
                "documents/{}/labels/{}.tar.zst",
                document.id, attached.id
            ))
            .execute(catalog.pool())
            .await
            .unwrap();
        assert!(catalog
            .request_label_archive(document.id, refused.id)
            .await
            .unwrap());
        let retried = catalog
            .label(document.id, refused.id)
            .await
            .unwrap()
            .unwrap();
        assert!(retried.archive_requested_at.is_some());
        assert!(retried.archive_error.is_none());
        assert_eq!(
            catalog
                .attach_label_archive(refused.id, &object(refused))
                .await
                .unwrap(),
            ArchiveAttach::Attached
        );
        assert_eq!(catalog.usage_bytes(Some(account.id)).await.unwrap(), 60);

        sqlx::query!("DELETE FROM documents WHERE id=$1", document.id)
            .execute(catalog.pool())
            .await
            .unwrap();
        drop(_writer);
        catalog.close().await;
    }

    /// Saving a document's links again must not collide with the rows it is
    /// replacing.
    ///
    /// `replace_share_links` revokes the live rows rather than deleting them
    /// -- a revoked link has to stay on record so a guest admitted through it
    /// can be recognised and pruned -- and then writes the wanted set. Every
    /// save therefore rewrites links that did not change, with the tokens
    /// they already have. Minting a second role's key is exactly that: the
    /// new role carries a fresh token and every other role carries the one
    /// it had. Unrelated to the "server is a log" cutover; kept working.
    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn a_link_kept_across_a_save_does_not_collide_with_its_own_revoked_row() {
        let url = std::env::var("LIBREPAPER_TEST_POSTGRES_URL")
            .expect("set LIBREPAPER_TEST_POSTGRES_URL to run the PostgreSQL contract");
        let catalog = PostgresCatalog::connect(PostgresOptions::new(url))
            .await
            .unwrap();
        catalog.migrate().await.unwrap();
        let _writer = catalog.claim_writer().await.unwrap();
        truncate(&catalog).await;
        let account = seed_account(&catalog, "link-owner").await;
        let document = seed_document(&catalog, account.id, "link-shared").await;

        let reader = [1u8; 32];
        let commenter = [2u8; 32];
        let link = |role: &str, hash: [u8; 32]| {
            (
                role.to_string(),
                hash,
                hash.to_vec(),
                String::new(),
                None,
                None,
                "link".into(),
                String::new(),
                false,
            )
        };

        catalog
            .replace_share_links(document.id, &[link("reader", reader)])
            .await
            .expect("the first save writes the reader's link");
        let original = catalog
            .share_links(document.id)
            .await
            .unwrap()
            .into_iter()
            .find(|row| row.token_hash == reader.to_vec())
            .expect("the first reader link");

        catalog
            .replace_share_links(
                document.id,
                &[link("reader", reader), link("commenter", commenter)],
            )
            .await
            .expect("keeping a link while minting another must not collide with itself");

        let live = catalog.share_links(document.id).await.unwrap();
        let mut roles: Vec<&str> = live.iter().map(|row| row.role.as_str()).collect();
        roles.sort_unstable();
        assert_eq!(roles, ["commenter", "reader"], "both links are live");
        assert!(
            live.iter()
                .any(|row| row.role == "reader" && row.token_hash == reader.to_vec()),
            "the kept link still answers to the token its holder has",
        );

        catalog
            .replace_share_links(
                document.id,
                &[link("reader", reader), link("commenter", commenter)],
            )
            .await
            .expect("saving an unchanged set of links must not collide either");
        let unchanged = catalog.share_links(document.id).await.unwrap();
        assert_eq!(unchanged.len(), 2);
        let kept = unchanged
            .iter()
            .find(|row| row.token_hash == reader.to_vec())
            .expect("the reader's link");
        assert_eq!(kept.id, original.id, "an untouched link keeps its row");
        assert_eq!(
            kept.created_at, original.created_at,
            "an untouched link keeps its age"
        );

        catalog
            .replace_share_links(document.id, &[link("commenter", commenter)])
            .await
            .unwrap();
        let after = catalog.share_links(document.id).await.unwrap();
        assert_eq!(
            after
                .iter()
                .map(|row| row.role.as_str())
                .collect::<Vec<_>>(),
            ["commenter"],
            "the role that was dropped is no longer live",
        );

        let rotated = [3u8; 32];
        catalog
            .replace_share_links(
                document.id,
                &[link("reader", rotated), link("commenter", commenter)],
            )
            .await
            .unwrap();
        let live = catalog.share_links(document.id).await.unwrap();
        assert!(
            live.iter().any(|row| row.token_hash == rotated.to_vec()),
            "the rotated link answers to its new token",
        );
        assert!(
            !live.iter().any(|row| row.token_hash == reader.to_vec()),
            "and no longer to the old one",
        );

        drop(_writer);
        catalog.close().await;
    }

    /// An agent row is stored beside the links and comes back with its kind
    /// and owner generation, and the access probe never reads it as a link.
    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn an_agent_row_keeps_its_kind_and_admits_no_browser() {
        let url = std::env::var("LIBREPAPER_TEST_POSTGRES_URL")
            .expect("set LIBREPAPER_TEST_POSTGRES_URL to run the PostgreSQL contract");
        let catalog = PostgresCatalog::connect(PostgresOptions::new(url))
            .await
            .unwrap();
        catalog.migrate().await.unwrap();
        let _writer = catalog.claim_writer().await.unwrap();
        truncate(&catalog).await;
        let account = seed_account(&catalog, "agent-owner").await;
        let document = seed_document(&catalog, account.id, "agent-shared").await;

        let token = [7u8; 32];
        catalog
            .replace_share_links(
                document.id,
                &[(
                    "commenter".into(),
                    token,
                    Vec::new(),
                    "assistant".into(),
                    None,
                    None,
                    "agent".into(),
                    "3".into(),
                    false,
                )],
            )
            .await
            .unwrap();
        let rows = catalog.share_links(document.id).await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].kind, "agent");
        assert_eq!(rows[0].owner_generation, "3");
        let role = catalog
            .access_role(document.id, None, Some(token))
            .await
            .unwrap();
        assert!(role.is_none(), "a token key is not a browser link");

        drop(_writer);
        catalog.close().await;
    }

    /// Marks are one person's, and the trash is a week long.
    ///
    /// The two are tested together because they meet: deleting a starred
    /// project and putting it back has to return it starred, which is the
    /// whole reason the mark survives the `deleting` status and dies only
    /// with the row. There is no queue row to cancel any more: the trash is
    /// derived from `documents.deleted_at` plus `storage::maintenance::
    /// DELETION_GRACE` (§8.6), so putting a project back is just clearing
    /// the status.
    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn marks_are_private_and_the_trash_is_recoverable() {
        let url = std::env::var("LIBREPAPER_TEST_POSTGRES_URL")
            .expect("set LIBREPAPER_TEST_POSTGRES_URL to run the PostgreSQL contract");
        let catalog = PostgresCatalog::connect(PostgresOptions::new(url))
            .await
            .unwrap();
        catalog.migrate().await.unwrap();
        let _writer = catalog.claim_writer().await.unwrap();
        truncate(&catalog).await;

        let owner = seed_account(&catalog, "marks-owner").await;
        let other = seed_account(&catalog, "marks-other").await;
        let paper = seed_document(&catalog, owner.id, "marks-paper").await;

        let favorites = catalog.ensure_favorites(owner.id).await.unwrap();
        catalog
            .set_document_tag(owner.id, paper.id, favorites, true)
            .await
            .unwrap();
        catalog
            .set_document_tag(owner.id, paper.id, favorites, true)
            .await
            .unwrap();
        let mine = catalog
            .tags_for_documents(owner.id, &[paper.id])
            .await
            .unwrap();
        assert_eq!(mine.len(), 1, "one link, however many times it was starred");
        assert_eq!(mine[0].tag_id, favorites);
        assert!(mine[0].builtin);
        assert!(
            catalog
                .marks_for_documents(owner.id, &[paper.id])
                .await
                .unwrap()
                .is_empty(),
            "starring is not opening: Recent must not fill up with things nobody read",
        );
        assert!(
            catalog
                .tags_for_documents(other.id, &[paper.id])
                .await
                .unwrap()
                .is_empty(),
            "one person's tags are invisible to everybody else",
        );

        catalog.mark_opened(owner.id, paper.id).await.unwrap();
        let both = catalog
            .marks_for_documents(owner.id, &[paper.id])
            .await
            .unwrap();
        assert_eq!(both.len(), 1);
        assert!(both[0].opened_at.is_some());
        assert_eq!(
            catalog
                .tags_for_documents(owner.id, &[paper.id])
                .await
                .unwrap()
                .len(),
            1
        );

        catalog
            .set_document_tag(owner.id, paper.id, favorites, false)
            .await
            .unwrap();
        assert!(catalog
            .tags_for_documents(owner.id, &[paper.id])
            .await
            .unwrap()
            .is_empty());
        let after = catalog
            .marks_for_documents(owner.id, &[paper.id])
            .await
            .unwrap();
        assert_eq!(after.len(), 1, "the visit outlives the star");
        assert!(after[0].opened_at.is_some());

        catalog
            .set_document_tag(owner.id, paper.id, favorites, true)
            .await
            .unwrap();

        let counts = catalog.listing_counts(&[paper.id]).await.unwrap();
        assert_eq!(counts.len(), 1, "a fresh document still has a row");
        assert_eq!(counts[0].comments, 0);
        assert_eq!(
            counts[0].file_count, None,
            "a project never opened does not claim to hold zero files",
        );
        catalog.stamp_file_count(paper.id, 3).await.unwrap();
        assert_eq!(
            catalog.listing_counts(&[paper.id]).await.unwrap()[0].file_count,
            Some(3),
            "the listing reads the count the sequencer stamped",
        );
        assert!(
            catalog.listing_counts(&[]).await.unwrap().is_empty(),
            "and an empty page asks the database nothing",
        );

        // Into the trash. The row is still here, and so is the mark.
        assert!(catalog.mark_document_deleting(paper.id).await.unwrap());
        let trash = catalog.trashed_documents(owner.id, 50).await.unwrap();
        assert_eq!(trash.len(), 1, "a deleted project is in its owner's trash");
        assert_eq!(trash[0].id, paper.id);
        assert!(
            catalog.deletion_due(paper.id).await.unwrap().is_some(),
            "and the listing can say when it goes",
        );
        assert!(
            catalog
                .trashed_documents(other.id, 50)
                .await
                .unwrap()
                .is_empty(),
            "and it is not in anybody else's",
        );

        // Back out again, still starred.
        assert!(catalog.restore_document(paper.id).await.unwrap());
        assert!(catalog
            .trashed_documents(owner.id, 50)
            .await
            .unwrap()
            .is_empty());
        let restored = catalog
            .marks_for_documents(owner.id, &[paper.id])
            .await
            .unwrap();
        let restored_tags = catalog
            .tags_for_documents(owner.id, &[paper.id])
            .await
            .unwrap();
        assert!(
            restored_tags.iter().any(|link| link.tag_id == favorites),
            "a project comes back from the trash exactly as it went in",
        );
        assert!(restored
            .first()
            .is_some_and(|mark| mark.opened_at.is_some()));

        assert!(
            !catalog.restore_document(paper.id).await.unwrap(),
            "there is nothing to restore once it is no longer in the trash",
        );

        drop(_writer);
        catalog.close().await;
    }

    /// §5.1: a flush writes exactly one row, and the ambiguous-outcome check
    /// it relies on -- re-reading `documents.update_sequence` and comparing
    /// it with the sequence the flush attempted -- refuses a second write of
    /// the same batch.
    ///
    /// This is the fence `Sequencer::resolve_ambiguous_flush` reads when the
    /// database's response to a flush is lost: if the sequence has already
    /// advanced past what this flush attempted, the flush committed and must
    /// not be retried against the same `expected_update_sequence`. What this
    /// test pins is that refusal, directly, at the row it guards.
    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn a_flush_writes_one_row_and_a_duplicate_attempt_writes_no_second_one() {
        let url = std::env::var("LIBREPAPER_TEST_POSTGRES_URL")
            .expect("set LIBREPAPER_TEST_POSTGRES_URL to run the PostgreSQL contract");
        let catalog = PostgresCatalog::connect(PostgresOptions::new(url))
            .await
            .unwrap();
        catalog.migrate().await.unwrap();
        let _writer = catalog.claim_writer().await.unwrap();
        let tag = new_id().simple().to_string();
        let account = seed_account(&catalog, &format!("flush-{tag}")).await;
        let document = seed_document(&catalog, account.id, &format!("flush-{tag}")).await;

        let sequence = catalog
            .flush_log_row(
                document.id,
                FlushRow {
                    file_count: None,
                    expected_update_sequence: 0,
                    update_bytes: b"batch-one",
                    vector: b"vector-one",
                    source_format: Some("markdown"),
                },
            )
            .await
            .unwrap();
        assert_eq!(sequence, 1);
        assert_eq!(
            catalog.log_sequence(document.id).await.unwrap(),
            1,
            "this is exactly what the ambiguous-outcome branch re-reads",
        );

        // A second attempt at the same flush -- the shape of a retry after a
        // lost response, before the sequencer has re-read the sequence -- is
        // refused rather than appended again.
        let duplicate = catalog
            .flush_log_row(
                document.id,
                FlushRow {
                    file_count: None,
                    expected_update_sequence: 0,
                    update_bytes: b"batch-one",
                    vector: b"vector-one",
                    source_format: None,
                },
            )
            .await;
        assert!(
            matches!(duplicate, Err(Error::Conflict(_))),
            "a flush against a sequence that has already advanced must be refused",
        );
        assert_eq!(
            catalog.log_coverage(document.id).await.unwrap().len(),
            1,
            "exactly one row was written"
        );

        // And a flush against the sequence the log is actually at proceeds,
        // appending a second, distinct row.
        let second = catalog
            .flush_log_row(
                document.id,
                FlushRow {
                    file_count: None,
                    expected_update_sequence: 1,
                    update_bytes: b"batch-two",
                    vector: b"vector-two",
                    source_format: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(second, 2);
        assert_eq!(catalog.log_coverage(document.id).await.unwrap().len(), 2);

        drop(_writer);
        catalog.close().await;
    }

    /// §8.4 steps 2 and 4: compaction only ever acts on a cache entry whose
    /// content actually equals the log vector it claims to cover, and when
    /// no such entry can be produced, not one row is touched.
    ///
    /// `worker.rs::tests::coverage_rejects_*` already pins the pure half of
    /// this -- a fabricated or truncated snapshot fails the header and
    /// scratch-import checks. What was missing is the storage-side half:
    /// that the production entry point for those checks,
    /// `Sequencer::snapshot_at_log_vector`, refuses to use an entry that
    /// does not match, and that refusal leaves the rows exactly where they
    /// were. A genuine mismatch cannot be produced through the ordinary
    /// ingest path -- gaps are refused at ingest, which is the whole point
    /// -- so this test constructs a sequencer directly with a log vector
    /// that does not match what the rows it was handed actually decode to,
    /// the same way `Sequencer::from_parts` lets the ingest and flush tests
    /// exercise the sequencer without a real admission.
    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn a_compaction_entry_that_does_not_cover_the_log_leaves_every_row_in_place() {
        let url = std::env::var("LIBREPAPER_TEST_POSTGRES_URL")
            .expect("set LIBREPAPER_TEST_POSTGRES_URL to run the PostgreSQL contract");
        let catalog = PostgresCatalog::connect(PostgresOptions::new(url))
            .await
            .unwrap();
        catalog.migrate().await.unwrap();
        let _writer = catalog.claim_writer().await.unwrap();
        let tag = new_id().simple().to_string();
        let account = seed_account(&catalog, &format!("coverage-{tag}")).await;
        let document = seed_document(&catalog, account.id, &format!("coverage-{tag}")).await;

        let doc = librepaper_document::document::session::new_doc();
        doc.set_peer_id(1).unwrap();
        doc.get_text("body").insert(0, "hello").unwrap();
        doc.commit();
        let real_vector = doc.oplog_vv().encode();
        let update = doc.export(loro::ExportMode::Snapshot).unwrap();
        let framed = crate::log::frame::encode(&[crate::log::Batch {
            peer_key: "test-peer".into(),
            client_seq: 1,
            bytes: update,
        }]);
        catalog
            .flush_log_row(
                document.id,
                FlushRow {
                    file_count: None,
                    expected_update_sequence: 0,
                    update_bytes: &framed,
                    vector: &real_vector,
                    source_format: Some("markdown"),
                },
            )
            .await
            .unwrap();

        let object_root = tempfile::tempdir().unwrap();
        let blobs: Arc<dyn BlobStore> = Arc::new(FsStore::new(object_root.path(), false));
        let config = Arc::new(librepaper_base::config::Configuration::default());
        let budget = Budget::new(config.memory_budget_bytes, config.cache_expansion);
        let pending =
            crate::log::PendingBudget::new(config.pending_bytes, config.pending_scratch_bytes);
        let catalog_arc: Arc<dyn LogCatalog> = Arc::new(catalog.clone());
        // A log vector that does not match the row the sequencer was just
        // handed: `admit` would never produce this, because it reads the
        // vector off the row itself, but a corrupted or mismatched entry is
        // exactly what step 2 has to refuse to use.
        let sequencer = Sequencer::from_parts(
            document.id,
            document.slug.clone(),
            catalog_arc,
            blobs,
            config,
            budget,
            pending,
            "deployment-test-peer".into(),
            2,
            loro::VersionVector::default(),
            0,
            0,
            0,
            loro::VersionVector::default(),
            false,
            Arc::new(std::sync::OnceLock::new()),
        );

        let outcome = sequencer
            .snapshot_at_log_vector(crate::log::sequencer::SnapshotMode::Full)
            .await
            .unwrap();
        assert!(
            outcome.is_none(),
            "an entry built from the rows does not match the fabricated log vector, so it is not used",
        );
        assert_eq!(
            catalog.log_rows(document.id, 0, None).await.unwrap().len(),
            1,
            "coverage could not be proved, so the row was never deleted",
        );
        assert!(
            catalog.log_base(document.id).await.unwrap().is_none(),
            "and no base was ever activated over it",
        );

        drop(_writer);
        catalog.close().await;
    }

    /// §8.4 step 5 keeps the base a compaction replaced for seven days, so
    /// a reader already downloading it is not cut off. Nothing looks at that
    /// row again afterwards: no route reads it, the backup enumerator only
    /// copies it, and the orphan sweeper treats it as referenced. So if the
    /// worker never comes back for it, a deployment leaks one stale snapshot
    /// per compaction and the object store grows without bound.
    ///
    /// Driven here the way production drives it (§8.6): the durable state is
    /// the row, the startup scan finds it, and the worker does the rest. A
    /// test that called the sweep directly would prove the sweep works and
    /// leave the missing caller -- which was the actual defect -- untested.
    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn a_superseded_compaction_base_is_deleted_once_its_grace_has_passed() {
        let url = std::env::var("LIBREPAPER_TEST_POSTGRES_URL")
            .expect("set LIBREPAPER_TEST_POSTGRES_URL to run the PostgreSQL contract");
        let catalog = PostgresCatalog::connect(PostgresOptions::new(url))
            .await
            .unwrap();
        catalog.migrate().await.unwrap();
        let _writer = catalog.claim_writer().await.unwrap();
        let tag = new_id().simple().to_string();
        let account = seed_account(&catalog, &format!("sweep-{tag}")).await;
        let document = seed_document(&catalog, account.id, &format!("sweep-{tag}")).await;

        let doc = librepaper_document::document::session::new_doc();
        doc.set_peer_id(1).unwrap();
        doc.get_text("body").insert(0, "alpha").unwrap();
        doc.commit();
        let v1 = doc.oplog_vv();
        let batch1 = doc.export(loro::ExportMode::Snapshot).unwrap();
        let snapshot_through_one = batch1.clone();

        doc.get_text("body").insert(5, " beta").unwrap();
        doc.commit();
        let v2 = doc.oplog_vv();
        let batch2 = doc
            .export(loro::ExportMode::Updates {
                from: std::borrow::Cow::Owned(v1.clone()),
            })
            .unwrap();
        let snapshot_through_two = doc.export(loro::ExportMode::Snapshot).unwrap();

        doc.get_text("body").insert(10, " gamma").unwrap();
        doc.commit();
        let v3 = doc.oplog_vv();
        let batch3 = doc
            .export(loro::ExportMode::Updates {
                from: std::borrow::Cow::Owned(v2.clone()),
            })
            .unwrap();
        let snapshot_through_three = doc.export(loro::ExportMode::Snapshot).unwrap();

        let frame_of = |batch: &[u8], seq: i64| {
            crate::log::frame::encode(&[crate::log::Batch {
                peer_key: "test-peer".into(),
                client_seq: seq,
                bytes: batch.to_vec(),
            }])
        };
        for (expected, bytes, vector) in [
            (0, frame_of(&batch1, 1), v1.encode()),
            (1, frame_of(&batch2, 2), v2.encode()),
            (2, frame_of(&batch3, 3), v3.encode()),
        ] {
            catalog
                .flush_log_row(
                    document.id,
                    FlushRow {
                        file_count: None,
                        expected_update_sequence: expected,
                        update_bytes: &bytes,
                        vector: &vector,
                        source_format: Some("markdown"),
                    },
                )
                .await
                .unwrap();
        }

        let object_root = tempfile::tempdir().unwrap();
        let blobs: Arc<dyn BlobStore> = Arc::new(FsStore::new(object_root.path(), false));
        let catalog = Arc::new(catalog);
        let storage = CollaborationStorage::new(catalog.clone(), blobs.clone());
        // THREE compactions inside one grace window, which is what an
        // actively edited document does in a day: every base but the last is
        // superseded, and each one has to be remembered. A single
        // predecessor column held only the newest of them and silently
        // forgot the rest, which is the leak this test exists to catch.
        compact_base(
            &storage,
            &catalog,
            document.id,
            1,
            &v1.encode(),
            &snapshot_through_one,
        )
        .await;
        let first_key = catalog
            .log_base(document.id)
            .await
            .unwrap()
            .expect("the first base")
            .snapshot_key;
        compact_base(
            &storage,
            &catalog,
            document.id,
            2,
            &v2.encode(),
            &snapshot_through_two,
        )
        .await;
        let second_key = catalog
            .log_base(document.id)
            .await
            .unwrap()
            .expect("the second base")
            .snapshot_key;
        compact_base(
            &storage,
            &catalog,
            document.id,
            3,
            &v3.encode(),
            &snapshot_through_three,
        )
        .await;
        let base = catalog
            .log_base(document.id)
            .await
            .unwrap()
            .expect("the third base");

        let mut scheduled = catalog
            .superseded_base_keys(document.id)
            .await
            .unwrap()
            .into_iter()
            .collect::<Vec<_>>();
        scheduled.sort();
        let mut expected = vec![first_key.clone(), second_key.clone()];
        expected.sort();
        assert_eq!(
            scheduled, expected,
            "both replaced bases are scheduled, not just the newest",
        );
        assert!(blobs.exists(&first_key).await.unwrap());
        assert!(blobs.exists(&second_key).await.unwrap());

        // The grace is seven days and a test is not going to wait for it.
        sqlx::query!(
            "UPDATE document_snapshots SET delete_after=now()-interval '1 hour'
             WHERE document_id=$1 AND delete_after IS NOT NULL",
            document.id,
        )
        .execute(catalog.pool())
        .await
        .unwrap();

        let config = Arc::new(librepaper_base::config::Configuration::default());
        let registry = crate::log::Registry::new(
            catalog.clone(),
            blobs.clone(),
            config.clone(),
            "sweep-test-peer".to_string(),
        );
        let (worker, _handle) = crate::storage::worker::Worker::new(
            catalog.clone(),
            blobs.clone(),
            registry,
            config.clone(),
        );
        let running = tokio::spawn(worker.run());

        // The worker deletes the bytes before the rows that name them, so wait
        // for both: aborting it between the two would leave the rows behind.
        let mut swept = false;
        for _ in 0..100 {
            if !blobs.exists(&first_key).await.unwrap()
                && !blobs.exists(&second_key).await.unwrap()
                && catalog
                    .superseded_base_keys(document.id)
                    .await
                    .unwrap()
                    .is_empty()
            {
                swept = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        running.abort();
        assert!(
            swept,
            "a superseded base is still in the object store: first={} second={}",
            blobs.exists(&first_key).await.unwrap(),
            blobs.exists(&second_key).await.unwrap(),
        );
        assert!(
            catalog
                .superseded_base_keys(document.id)
                .await
                .unwrap()
                .is_empty(),
            "no row still names bytes that are gone",
        );
        assert!(
            blobs.exists(&base.snapshot_key).await.unwrap(),
            "and the live base was not swept with it",
        );

        drop(_writer);
        catalog.close().await;
    }

    /// §6.2: a join from a vector the log has entirely outrun, from one that
    /// covers the compaction base and nothing after it, and from one that
    /// covers everything but the newest row, each receive what step 3
    /// through 5 says -- and none of the three builds a cache, because
    /// `Sequencer::join` never touches one.
    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn a_join_receives_what_its_vector_does_not_cover_and_builds_no_cache() {
        let url = std::env::var("LIBREPAPER_TEST_POSTGRES_URL")
            .expect("set LIBREPAPER_TEST_POSTGRES_URL to run the PostgreSQL contract");
        let catalog = PostgresCatalog::connect(PostgresOptions::new(url))
            .await
            .unwrap();
        catalog.migrate().await.unwrap();
        let _writer = catalog.claim_writer().await.unwrap();
        let tag = new_id().simple().to_string();
        let account = seed_account(&catalog, &format!("join-{tag}")).await;
        let document = seed_document(&catalog, account.id, &format!("join-{tag}")).await;

        let doc = librepaper_document::document::session::new_doc();
        doc.set_peer_id(1).unwrap();
        doc.get_text("body").insert(0, "alpha").unwrap();
        doc.commit();
        let v1 = doc.oplog_vv();
        let batch1 = doc.export(loro::ExportMode::Snapshot).unwrap();

        doc.get_text("body").insert(5, " beta").unwrap();
        doc.commit();
        let v2 = doc.oplog_vv();
        let batch2 = doc
            .export(loro::ExportMode::Updates {
                from: std::borrow::Cow::Owned(v1.clone()),
            })
            .unwrap();
        // Captured now, before the third edit: this is the full state
        // through row 2, which is what the compaction base below claims to
        // cover.
        let snapshot_through_two = doc.export(loro::ExportMode::Snapshot).unwrap();

        doc.get_text("body").insert(10, " gamma").unwrap();
        doc.commit();
        let v3 = doc.oplog_vv();
        let batch3 = doc
            .export(loro::ExportMode::Updates {
                from: std::borrow::Cow::Owned(v2.clone()),
            })
            .unwrap();

        let frame_of = |batch: &[u8], seq: i64| {
            crate::log::frame::encode(&[crate::log::Batch {
                peer_key: "test-peer".into(),
                client_seq: seq,
                bytes: batch.to_vec(),
            }])
        };
        let row1 = frame_of(&batch1, 1);
        let row2 = frame_of(&batch2, 2);
        let row3 = frame_of(&batch3, 3);
        catalog
            .flush_log_row(
                document.id,
                FlushRow {
                    file_count: None,
                    expected_update_sequence: 0,
                    update_bytes: &row1,
                    vector: &v1.encode(),
                    source_format: Some("markdown"),
                },
            )
            .await
            .unwrap();
        catalog
            .flush_log_row(
                document.id,
                FlushRow {
                    file_count: None,
                    expected_update_sequence: 1,
                    update_bytes: &row2,
                    vector: &v2.encode(),
                    source_format: None,
                },
            )
            .await
            .unwrap();
        catalog
            .flush_log_row(
                document.id,
                FlushRow {
                    file_count: None,
                    expected_update_sequence: 2,
                    update_bytes: &row3,
                    vector: &v3.encode(),
                    source_format: None,
                },
            )
            .await
            .unwrap();

        let object_root = tempfile::tempdir().unwrap();
        let blobs: Arc<dyn BlobStore> = Arc::new(FsStore::new(object_root.path(), false));
        compact_base(
            &CollaborationStorage::new(Arc::new(catalog.clone()), blobs.clone()),
            &catalog,
            document.id,
            2,
            &v2.encode(),
            &snapshot_through_two,
        )
        .await;
        // Only row 3 remains; rows 1 and 2 are folded into the base.
        assert_eq!(
            catalog.log_rows(document.id, 0, None).await.unwrap().len(),
            1
        );

        let config = Arc::new(librepaper_base::config::Configuration::default());
        let budget = Budget::new(config.memory_budget_bytes, config.cache_expansion);
        let pending =
            crate::log::PendingBudget::new(config.pending_bytes, config.pending_scratch_bytes);
        let sequencer = Sequencer::admit(
            document.id,
            document.slug.clone(),
            Arc::new(catalog.clone()),
            blobs,
            config,
            budget,
            pending,
            "deployment-test-peer".into(),
            Arc::new(std::sync::OnceLock::new()),
        )
        .await
        .unwrap();

        let (sender, _receiver) = Sender::channel(16, 1 << 20, None, None);

        // An empty vector: the client covers neither the base nor the row
        // after it, so the reply carries the base by reference and every row
        // behind it -- here, the single remaining row.
        let from_empty = sequencer
            .join(
                1,
                SubscriberClass::Editor,
                "peer-empty",
                sender.clone(),
                None,
            )
            .await
            .unwrap();
        assert_eq!(from_empty.vector, v3.encode());
        assert_eq!(
            from_empty.base.as_deref(),
            Some(snapshot_through_two.as_slice())
        );
        assert_eq!(from_empty.batches, vec![batch3.clone()]);

        // A vector covering exactly the base: the base is covered, so no
        // base is sent, and the reply is the row after it -- `doc-rows`.
        let base_vector = v2.encode();
        let from_base = sequencer
            .join(
                2,
                SubscriberClass::Editor,
                "peer-base",
                sender.clone(),
                Some(&base_vector),
            )
            .await
            .unwrap();
        assert!(from_base.base.is_none());
        assert_eq!(from_base.batches, vec![batch3.clone()]);
        assert!(
            from_base.from_rows,
            "some rows are uncovered while the base is: doc-rows"
        );

        // A vector covering everything: nothing is sent but the head vector,
        // and the reply carries neither a base nor rows.
        let head_vector = v3.encode();
        let from_head = sequencer
            .join(
                3,
                SubscriberClass::Editor,
                "peer-head",
                sender,
                Some(&head_vector),
            )
            .await
            .unwrap();
        assert!(from_head.base.is_none());
        assert!(from_head.batches.is_empty());
        assert!(!from_head.from_rows);

        // None of the three joins built a cache: `Sequencer::join` answers
        // entirely from `log_coverage` and `log_rows`, never from a decoded
        // document (§6.2's own text: "neither step needs a document").
        assert!(!sequencer.is_warm().await, "a join must not build a cache");

        drop(_writer);
        catalog.close().await;
    }

    /// A command that implements a "restore to this text" kind of source
    /// edit for the purpose of the test below: setting the document's body
    /// to a target string, idempotently. Reapplying it once the body already
    /// reads as `target` is a genuine no-op edit -- `Head::prepare` exports
    /// nothing from an unchanged fork -- which is what makes the retry in
    /// the test below a real retry rather than a second, different write.
    struct SetBodyLabel {
        document_id: uuid::Uuid,
        catalog: Arc<PostgresCatalog>,
        request_id: uuid::Uuid,
        target: String,
    }

    impl Command for SetBodyLabel {
        type Output = LabelRecord;

        fn name(&self) -> &'static str {
            "test-set-body-label"
        }

        fn replay(
            &mut self,
        ) -> BoxFuture<'_, std::result::Result<Option<Self::Output>, CommandError>> {
            Box::pin(async move {
                self.catalog
                    .label_by_request(self.document_id, self.request_id)
                    .await
                    .map_err(CommandError::from)
            })
        }

        fn evaluate(
            &mut self,
            head: &Head<'_>,
        ) -> std::result::Result<Option<PreparedSource>, CommandError> {
            let target = self.target.clone();
            head.prepare(1, move |doc| {
                let text = doc.get_text("body");
                if text.to_string() != target {
                    let existing_len = text.to_string().chars().count();
                    if existing_len > 0 {
                        text.delete(0, existing_len)
                            .map_err(|error| error.to_string())?;
                    }
                    text.insert(0, &target).map_err(|error| error.to_string())?;
                }
                Ok(())
            })
            .map_err(CommandError::Conflict)
        }

        fn transact<'a>(
            &'a mut self,
            tx: &'a mut sqlx::Transaction<'_, sqlx::Postgres>,
            evidence: &'a Evidence,
        ) -> BoxFuture<'a, std::result::Result<Self::Output, CommandError>> {
            Box::pin(async move {
                let frontier = evidence
                    .after_frontier
                    .clone()
                    .unwrap_or_else(|| evidence.before_frontier.clone());
                let new_label = NewLabel {
                    id: new_id(),
                    document_id: self.document_id,
                    source_sequence: evidence.source_sequence,
                    vector: evidence.vector.clone(),
                    frontier,
                    tree_digest: None,
                    label: None,
                    reason: "test-set-body-label".into(),
                    request_id: Some(self.request_id),
                    author_account_id: None,
                    author_label: "Test".into(),
                };
                self.catalog
                    .insert_label(tx, &new_label)
                    .await
                    .map_err(CommandError::from)
            })
        }
    }

    /// §7.2, §7.3: a source-producing command records before and after
    /// evidence that match the bytes of the row its flush wrote, and a retry
    /// carrying the same `request_id` returns the same label rather than
    /// writing a second row.
    ///
    /// This exercises the real path -- `Sequencer::command`, the same
    /// method a comment, a restore or an agent patch goes through -- rather
    /// than calling `insert_label` on its own, because the claim is about
    /// what the sequencer assembles around a command, not about the label
    /// table in isolation.
    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn a_source_producing_command_records_matching_evidence_and_a_retry_returns_the_same_label(
    ) {
        let url = std::env::var("LIBREPAPER_TEST_POSTGRES_URL")
            .expect("set LIBREPAPER_TEST_POSTGRES_URL to run the PostgreSQL contract");
        let catalog = PostgresCatalog::connect(PostgresOptions::new(url))
            .await
            .unwrap();
        catalog.migrate().await.unwrap();
        let _writer = catalog.claim_writer().await.unwrap();
        let tag = new_id().simple().to_string();
        let account = seed_account(&catalog, &format!("command-{tag}")).await;
        let document = seed_document(&catalog, account.id, &format!("command-{tag}")).await;

        let object_root = tempfile::tempdir().unwrap();
        let blobs: Arc<dyn BlobStore> = Arc::new(FsStore::new(object_root.path(), false));
        let config = Arc::new(librepaper_base::config::Configuration::default());
        let budget = Budget::new(config.memory_budget_bytes, config.cache_expansion);
        let pending =
            crate::log::PendingBudget::new(config.pending_bytes, config.pending_scratch_bytes);
        let sequencer = Sequencer::admit(
            document.id,
            document.slug.clone(),
            Arc::new(catalog.clone()),
            blobs,
            config,
            budget,
            pending,
            "deployment-test-peer".into(),
            Arc::new(std::sync::OnceLock::new()),
        )
        .await
        .unwrap();

        let authority = Authority {
            agent_label: String::new(),
            principal_key: account.id.to_string(),
            account_id: Some(account.id),
            link_hash: None,
            session_generation: Some(account.session_generation),
            policy_edit: true,
            policy_suggest: true,
            policy_comment: true,
            automation: false,
        };
        let request_id = uuid::Uuid::new_v4();
        let mut command = SetBodyLabel {
            document_id: document.id,
            catalog: Arc::new(catalog.clone()),
            request_id,
            target: "hello world".into(),
        };

        let first = sequencer.command(&authority, &mut command).await.unwrap();
        assert_eq!(first.request_id, Some(request_id));
        assert_eq!(first.reason, "test-set-body-label");

        let rows = catalog.log_coverage(document.id).await.unwrap();
        assert_eq!(rows.len(), 1, "the command's edit flushed exactly one row");
        assert_eq!(
            rows[0].vector, first.vector,
            "the label's evidence names the same state the row it was written beside covers",
        );
        let written = catalog.log_rows(document.id, 0, None).await.unwrap();
        assert_eq!(written.len(), 1);
        let check = loro::LoroDoc::new();
        for batch in crate::log::frame::decode(&written[0].update_bytes).unwrap() {
            check.import(&batch.bytes).unwrap();
        }
        assert_eq!(
            check.get_text("body").to_string(),
            "hello world",
            "the row's bytes hold exactly the edit the command made",
        );

        // A retry with the same request_id and the same target text is a
        // genuine no-op against the now-current head: the edit produces no
        // delta, so no second row is written, and the label lookup by
        // request_id returns the first answer.
        let second = sequencer.command(&authority, &mut command).await.unwrap();
        assert_eq!(
            second.id, first.id,
            "a retry by request_id returns the same label"
        );
        assert_eq!(second.sequence, first.sequence);
        assert_eq!(
            catalog.log_coverage(document.id).await.unwrap().len(),
            1,
            "an idempotent retry writes no second row",
        );

        drop(_writer);
        catalog.close().await;
    }
}

pub use annotations::{
    original_anchor_from_record, presentation_from_record, AnnotationRecord, AnnotationState,
    NewAnnotation, NewReply, ReplyRecord, SizedReply,
};
