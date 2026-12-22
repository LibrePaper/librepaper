//! Connections: a web project joined to a Git repository. A connection is
//! either remote or local.
//!
//! A remote connection has no folder the person chose. The desktop app clones
//! the repository into the state home, under `connections/<key>/repo`, and
//! keeps the link and the hashes of what was last pulled or pushed in the
//! clone's own refs. The person never sees the clone. Pull and push move the
//! project's named versions and the repository's commits through it, with the
//! person's own Git credentials, and a merge that stops with conflicts is
//! resolved here one file at a time.
//!
//! A local connection works directly in a repository the person chose with the
//! native folder dialog. There is no clone and no remote step: pull and push
//! only move the project's versions into and out of the checked-out branch, and
//! a merge that stops is resolved in the panel or with the person's own tools.
//! The connection's folder holds only its record. It never deletes or changes
//! anything in the repository beyond the sync state in its refs.
//!
//! Only one git operation runs per connection at a time. The work is the
//! sync crate's and the Git runner's, called through `git.rs` and `sync.rs`.

use super::*;

use super::connection_plan::{require_review, Review, ReviewRequirement};
use super::git::{
    conflicted_paths, declined, merge_in_progress, refuse_because, remote_failure, run, run_pull,
    SYNC_MESSAGE,
};
use super::steps;
use super::sync::{
    answer, begin_login, client_for, failed, finish_login, parse_link, pending_failure,
    project_url, refuse, require_pending_id, same_site, token_refused, Failure,
};

use crate::local::credentials;
use crate::local::git::{remote, validate, Limit, Output};
use crate::local::remote_grants::RemoteGrants;

use librepaper_base::digest::Digest;
use librepaper_base::http::Credentials;
use librepaper_sync::{
    commit_summary, current_branch, pull, push, retry_pending, store_for, web_changed, Client,
    Error, Link, MergeOutcome, PullOptions, PullOutcome, PushOptions, PushOutcome, State,
};

/// The folder of every connection, under the state home.
const CONNECTIONS: &str = "connections";
/// The clone, inside a connection's folder.
const REPOSITORY: &str = "repo";
/// The clone while it is being made. It is renamed to `REPOSITORY` on success.
const PARTIAL: &str = "repo.partial";
/// What the connection is for and where it clones from.
const RECORD: &str = "connection.json";
/// The scratch folder `merge_hunks` makes inside a connection's folder.
const MERGE_SCRATCH: &str = "merge-tmp";
/// The identity merges are committed with, when the clone has none.
const MERGE_NAME: &str = "LibrePaper";
const MERGE_EMAIL: &str = "noreply@librepaper.org";

/// The connections with a git operation running. One operation at a time per
/// connection: a second one is refused with `busy` until the first finishes.
#[derive(Default)]
pub(super) struct Busy {
    keys: std::sync::Mutex<HashSet<String>>,
}

impl Busy {
    fn keys(&self) -> std::sync::MutexGuard<'_, HashSet<String>> {
        self.keys
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Claims `key` for one operation until the returned guard is dropped.
    pub(super) fn claim(&self, key: &str) -> Result<Hold<'_>, Failure> {
        self.claim_with(key, "another git operation is running for this project")
    }

    pub(super) fn claim_with(&self, key: &str, message: &str) -> Result<Hold<'_>, Failure> {
        if self.keys().insert(key.to_owned()) {
            Ok(Hold {
                busy: self,
                key: key.to_owned(),
            })
        } else {
            Err(refuse_because(409, "busy", message))
        }
    }
}

/// A claimed connection, released when dropped.
pub(super) struct Hold<'a> {
    busy: &'a Busy,
    key: String,
}

impl Drop for Hold<'_> {
    fn drop(&mut self) {
        self.busy.keys().remove(&self.key);
    }
}

/// Holds the in-process project claim and, for a repository, the shared sync
/// lock used by CLI commands and other desktop processes.
pub(super) struct ConnectionHold<'a> {
    _busy: Hold<'a>,
    _sync: Option<librepaper_sync::SyncLock>,
}

pub(super) fn claim_connection<'a>(
    inner: &'a Inner,
    connection: &Connection,
) -> Result<ConnectionHold<'a>, Failure> {
    let busy = inner.connections.claim(&connection.key)?;
    let sync =
        librepaper_sync::lock_repository(&connection.repo()).map_err(|error| match error {
            Error::SyncBusy => refuse_because(409, "busy", &error.to_string()),
            _ => failed(&error),
        })?;
    Ok(ConnectionHold {
        _busy: busy,
        _sync: sync,
    })
}

/// The connection to one project: its key, its link and its folder. The folder
/// is the app's own, under the state home. A local connection's repository is
/// elsewhere, named only by the record.
pub(super) struct Connection {
    pub(super) key: String,
    pub(super) link: Link,
    pub(super) dir: PathBuf,
}

impl Connection {
    pub(super) fn open(inner: &Inner, link: Link) -> Connection {
        let key = connection_key(&link);
        let dir = inner.state_home.join(CONNECTIONS).join(&key);
        Connection { key, link, dir }
    }

    /// The repository a local connection works in, from the record. A remote
    /// connection, or none, has no such root.
    pub(super) fn local_root(&self) -> Option<PathBuf> {
        read_record(&self.dir).ok()?.root
    }

    /// The repository the connection works in: the person's own for a local
    /// connection, the app's clone for a remote one.
    pub(super) fn repo(&self) -> PathBuf {
        self.local_root()
            .unwrap_or_else(|| self.dir.join(REPOSITORY))
    }

    pub(super) fn connected(&self) -> bool {
        self.local_root().is_some() || self.dir.join(REPOSITORY).exists()
    }

    /// Removes what the connection itself owns under the state home. A local
    /// connection owns only its record, its activity log and the merge scratch
    /// folder, so the repository and its refs are never reached from here, nor
    /// anything else outside `dir`.
    pub(super) fn forget(&self) -> std::io::Result<()> {
        let ignore_missing = |result: std::io::Result<()>| match result {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            other => other,
        };
        if self.local_root().is_some() {
            ignore_missing(std::fs::remove_file(self.dir.join(RECORD)))?;
            ignore_missing(std::fs::remove_file(self.dir.join(activity::FILE)))?;
            ignore_missing(std::fs::remove_dir_all(self.dir.join(MERGE_SCRATCH)))?;
            return ignore_missing(std::fs::remove_dir(&self.dir));
        }
        ignore_missing(std::fs::remove_dir_all(&self.dir))
    }

    /// The owner a sign-in for this connection is recorded under.
    pub(super) fn owner(&self) -> String {
        format!("connection:{}", self.key)
    }
}

/// The first 32 hex characters of the SHA-256 of the project's address.
fn connection_key(link: &Link) -> String {
    librepaper_base::digest::Digest::of(project_url(link).as_bytes()).prefix(32)
}

/// What `connection.json` holds: the project's address, and either the
/// remote's or, for a local connection, the root of the chosen repository.
#[derive(serde::Serialize, serde::Deserialize)]
struct Record {
    project: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    root: Option<PathBuf>,
}

fn read_record(dir: &Path) -> Result<Record, Failure> {
    let unreadable = |error: &dyn std::fmt::Display| {
        refuse(500, &format!("could not read the connection: {error}"))
    };
    let bytes = std::fs::read(dir.join(RECORD)).map_err(|error| unreadable(&error))?;
    serde_json::from_slice(&bytes).map_err(|error| unreadable(&error))
}

/// The connection of `project`, which must be a project on the page's site.
pub(super) fn open_connection(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
) -> Result<Connection, Failure> {
    Ok(Connection::open(inner, parse_link(project, origin)?))
}

/// The repository of a connected project, or the refusal that it is not
/// connected. A local connection whose folder is gone is refused as `missing`,
/// and a repository that has since been linked to another project as `linked`.
pub(super) async fn require_connected(
    inner: &Inner,
    connection: &Connection,
) -> Result<PathBuf, Failure> {
    if !connection.connected() {
        return Err(refuse_because(
            409,
            "not-connected",
            "this project is not connected to a repository",
        ));
    }
    let repo = connection.repo();
    if connection.local_root().is_some() && !is_repository_top(&repo).await? {
        return Err(refuse_because(
            409,
            "missing",
            "The repository folder is gone. Disconnect, then connect again.",
        ));
    }
    // A folder relinked to another project still has this connection's record.
    if let Some(other) = linked_elsewhere(inner, connection, &repo)? {
        return Err(linked_refusal(&other));
    }
    Ok(repo)
}

/// The project `repo` is linked to when that is not this connection's project.
fn linked_elsewhere(
    inner: &Inner,
    connection: &Connection,
    repo: &Path,
) -> Result<Option<Link>, Failure> {
    let state = store_for(repo, &inner.state_home)
        .load()
        .map_err(|error| failed(&error))?;
    Ok(state.map(|state| state.link).filter(|link| {
        !(same_site(&link.site, &connection.link.site) && link.slug == connection.link.slug)
    }))
}

/// Whether `root` is the top folder of a Git working tree. A bare repository,
/// a subfolder of a working tree and a folder that is gone are not.
async fn is_repository_top(root: &Path) -> Result<bool, Failure> {
    if !root.is_dir() {
        return Ok(false);
    }
    let top = run(root, Limit::Local, &["rev-parse", "--show-toplevel"]).await?;
    if !top.success() {
        return Ok(false);
    }
    let (root, top) = (root.canonicalize(), Path::new(&top.text()).canonicalize());
    Ok(matches!((root, top), (Ok(root), Ok(top)) if root == top))
}

/// Whether a merge in the repository still needs the person. A merge with
/// every file settled is still open until it is committed: the person commits
/// it, from the page or from their own tools.
pub(super) async fn open_merge(_connection: &Connection, repo: &Path) -> Result<bool, Failure> {
    merge_in_progress(repo).await
}

/// Runs Git in `root`, and answers Git's refusal as one.
pub(super) async fn must(root: &Path, limit: Limit, args: &[&str]) -> Result<Output, Failure> {
    let output = run(root, limit, args).await?;
    if output.success() {
        Ok(output)
    } else {
        Err(declined(&output))
    }
}

/// Which side the merge in progress brought in: `project` when MERGE_HEAD is
/// the web project's version on `refs/librepaper/main`, else `repository`.
async fn merge_side(repo: &Path) -> Result<&'static str, Failure> {
    let incoming = run(
        repo,
        Limit::Local,
        &["rev-parse", "-q", "--verify", "MERGE_HEAD"],
    )
    .await?
    .text();
    let project = run(
        repo,
        Limit::Local,
        &["rev-parse", "-q", "--verify", "refs/librepaper/main"],
    )
    .await?
    .text();
    Ok(if !project.is_empty() && incoming == project {
        "project"
    } else {
        "repository"
    })
}

/// Whether the token this computer holds for the project's site still works.
/// A connected project asks the site, so a revoked or expired token reads as
/// signed out. Any other failure to reach the site leaves the answer to the
/// pull or push that meets it.
async fn token_works(inner: &Inner, connection: &Connection, token: &str) -> bool {
    if token.is_empty() {
        return false;
    }
    if !connection.connected() {
        return true;
    }
    let store = store_for(&connection.repo(), &inner.state_home);
    let Ok(Some(state)) = store.load() else {
        return true;
    };
    let client = Client::new(connection.link.site.clone(), Credentials::token(token));
    !matches!(web_changed(&client, store.as_ref(), &state).await, Err(error) if token_refused(&error))
}

/// The status object every route answers with.
pub(super) async fn status_of(inner: &Inner, connection: &Connection) -> Result<Value, Failure> {
    let token = credentials::stored_token_at(&inner.state_home, connection.link.site.as_str());
    let signed_in = token_works(inner, connection, &token).await;
    if !connection.connected() {
        return Ok(json!({"connected": false, "signed_in": signed_in}));
    }
    let repo = connection.repo();
    let record = read_record(&connection.dir)?;
    if let Some(root) = &record.root {
        let path = display_path(root);
        if !is_repository_top(root).await? {
            return Ok(json!({
                "connected": true,
                "local": true,
                "path": path,
                "signed_in": signed_in,
                "missing": true,
                "features": FEATURES,
            }));
        }
        let (branch, merging) = branch_and_merge(&repo).await?;
        let merge_review_token = merge_review_token(&repo).await?;
        let mut body = json!({
            "connected": true,
            "local": true,
            "path": path,
            "signed_in": signed_in,
            "branch": branch,
            "merging": merging,
            "merge_review_token": merge_review_token,
        });
        add_facts(&mut body, inner, connection, None).await?;
        return Ok(body);
    }
    let (branch, merging) = branch_and_merge(&repo).await?;
    let merge_review_token = merge_review_token(&repo).await?;
    let mut body = json!({
        "connected": true,
        "signed_in": signed_in,
        "url": validate::display_url(record.url.as_deref().unwrap_or_default()),
        "branch": branch,
        "merging": merging,
        "merge_review_token": merge_review_token,
    });
    add_facts(
        &mut body,
        inner,
        connection,
        Some(record.url.as_deref().unwrap_or_default()),
    )
    .await?;
    Ok(body)
}

/// The version of the Git panel status contract. Feature 3 adds a
/// review-bound merge action token alongside the merge summary.
const FEATURES: u32 = 3;

/// Adds what the Git panel reads to the status of a connected project. `url`
/// is the remote of a URL connection, and `None` for a local one.
async fn add_facts(
    body: &mut Value,
    inner: &Inner,
    connection: &Connection,
    url: Option<&str>,
) -> Result<(), Failure> {
    let repo = connection.repo();
    let state = store_for(&repo, &inner.state_home)
        .load()
        .map_err(|error| failed(&error))?;
    if let Some(pending) = state
        .as_ref()
        .filter(|state| state.link == connection.link)
        .and_then(|state| state.pending.as_ref())
    {
        body["pending_id"] = json!(pending.request_key);
    }
    let (first_sync, head) = match state {
        Some(state) => (state.head.is_none(), state.head.clone()),
        None => (true, None),
    };
    let synced = match head {
        Some(head) => commit_json(&repo, &head).await?.map(|commit| {
            json!({
                "commit": commit["commit"],
                "short": commit["short"],
                "subject": commit["subject"],
                "when": commit["when"],
            })
        }),
        None => None,
    };
    let local_changes = uncommitted_paths(&repo, url.is_some()).await?;
    body["features"] = json!(FEATURES);
    body["first_sync"] = json!(first_sync);
    body["synced"] = json!(synced);
    body["local_changes"] = json!(local_changes);
    body["remote_web"] = json!(url.and_then(remote_web));
    body["review_branch"] = json!(url.map(|_| review_branch(&connection.link)));
    body["clone_path"] = json!(url.map(|_| display_path(&repo)));
    Ok(())
}

/// The branch a review push goes to on the remote.
fn review_branch(link: &Link) -> String {
    format!("librepaper/{}", link.slug)
}

/// Whether the repository has never pulled nor pushed, so the first sync is
/// still to do.
pub(super) fn first_sync_pending(inner: &Inner, connection: &Connection) -> Result<bool, Failure> {
    let state = store_for(&connection.repo(), &inner.state_home)
        .load()
        .map_err(|error| failed(&error))?;
    Ok(match state {
        Some(state) => state.head.is_none(),
        None => true,
    })
}

/// The refusal of a one-way transfer while the first sync is not done.
pub(super) fn refuse_first_sync(inner: &Inner, connection: &Connection) -> Result<(), Failure> {
    if first_sync_pending(inner, connection)? {
        return Err(refuse_because(
            409,
            "first-sync",
            "Do the first sync before moving changes one way.",
        ));
    }
    Ok(())
}

/// A commit as the page reads it: `commit`, `short`, `subject`, `author` and
/// `when`. `None` when `rev` names nothing.
pub(super) async fn commit_json(repo: &Path, rev: &str) -> Result<Option<Value>, Failure> {
    let output = run(
        repo,
        Limit::Local,
        &[
            "log",
            "-1",
            "--format=%H%x1f%h%x1f%s%x1f%an%x1f%aI",
            rev,
            "--",
        ],
    )
    .await?;
    if !output.success() {
        return Ok(None);
    }
    let text = output.text();
    let mut parts = text.split('\u{1f}');
    let (Some(commit), Some(short), Some(subject), Some(author), Some(when)) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) else {
        return Ok(None);
    };
    Ok(Some(json!({
        "commit": commit,
        "short": short,
        "subject": subject,
        "author": author,
        "when": when,
    })))
}

/// The page of a repository on its host, from the remote's address. `None`
/// when the address names no host, such as a path on this computer.
///
/// `git@github.com:o/r.git`, `ssh://git@host:22/o/r.git` and
/// `https://user@host/o/r.git` all give an `https://` address. An `https://`
/// remote keeps its port.
pub(super) fn remote_web(url: &str) -> Option<String> {
    let url = url.trim();
    let (host, path) = if url.contains("://") {
        let parsed = url::Url::parse(url).ok()?;
        let host = match parsed.scheme() {
            "https" | "http" => match parsed.port() {
                Some(port) => format!("{}:{port}", parsed.host_str()?),
                None => parsed.host_str()?.to_owned(),
            },
            "ssh" | "git" => parsed.host_str()?.to_owned(),
            _ => return None,
        };
        (host, parsed.path().to_owned())
    } else {
        // The form scp uses: `[user@]host:path`.
        let (head, path) = url.split_once(':')?;
        let host = head.rsplit_once('@').map_or(head, |(_, host)| host);
        if host.is_empty() || !host.contains('.') || host.contains('/') {
            return None;
        }
        (host.to_owned(), path.to_owned())
    };
    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path).trim_matches('/');
    if host.is_empty() || path.is_empty() {
        return None;
    }
    Some(format!("https://{host}/{path}"))
}

/// Percent-encodes a branch name for a web address, leaving `/` as it is.
fn encode_branch(branch: &str) -> String {
    let mut encoded = String::with_capacity(branch.len());
    for byte in branch.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~' | b'/') {
            encoded.push(char::from(byte));
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

/// The address on the host that opens a new pull request from `head` into
/// `base`. `None` when the repository has no web page.
pub(super) fn compare_url(remote_web: Option<&str>, base: &str, head: &str) -> Option<String> {
    let web = remote_web?.trim_end_matches('/');
    let host = web
        .strip_prefix("https://")
        .unwrap_or(web)
        .split('/')
        .next()
        .unwrap_or_default()
        .to_lowercase();
    let (base, head) = (encode_branch(base), encode_branch(head));
    Some(if host.contains("github") {
        format!("{web}/compare/{base}...{head}?expand=1")
    } else if host.contains("gitlab") {
        format!(
            "{web}/-/merge_requests/new?merge_request[source_branch]={head}&merge_request[target_branch]={base}"
        )
    } else if host.contains("bitbucket") {
        format!("{web}/pull-requests/new?source={head}&dest={base}")
    } else {
        format!("{web}/compare/{base}...{head}")
    })
}

/// A folder as the page shows it.
pub(super) fn display_path(path: &Path) -> String {
    plain_path(path).display().to_string()
}

/// `path` without the extended-length prefix Windows puts on a canonical path,
/// `\\?\C:\...` or `\\?\UNC\server\...`. Git and the sync crate are handed
/// the plain form, which they read as a repository.
fn plain_path(path: &Path) -> PathBuf {
    let text = path.display().to_string();
    if let Some(share) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{share}"))
    } else if let Some(plain) = text.strip_prefix(r"\\?\") {
        PathBuf::from(plain)
    } else {
        path.to_path_buf()
    }
}

/// Whether `path` is a file the app may read or write in the worktree of
/// `repo`: a relative path with no `..`, whose folders and file are not
/// symlinks. A file that does not exist yet passes, as a side that deleted it.
fn plain_worktree_file(repo: &Path, path: &str) -> bool {
    let parts: Vec<_> = Path::new(path).components().collect();
    if parts.is_empty()
        || !parts
            .iter()
            .all(|part| matches!(part, std::path::Component::Normal(_)))
    {
        return false;
    }
    let mut at = repo.to_path_buf();
    for (index, part) in parts.iter().enumerate() {
        at.push(part);
        match std::fs::symlink_metadata(&at) {
            Ok(found) if index + 1 == parts.len() => return found.file_type().is_file(),
            Ok(found) if found.file_type().is_dir() => {}
            Ok(_) => return false,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return true,
            Err(_) => return false,
        }
    }
    true
}

enum ConflictLeaf {
    File(PathBuf),
    Symlink(PathBuf),
    Missing,
}

/// A conflicted leaf may itself be a symlink, but an ancestor may never be
/// one: every read and later git mutation must remain inside the worktree.
fn conflict_leaf(repo: &Path, path: &str) -> Result<ConflictLeaf, Failure> {
    let parts: Vec<_> = Path::new(path).components().collect();
    if parts.is_empty()
        || !parts
            .iter()
            .all(|part| matches!(part, std::path::Component::Normal(_)))
    {
        return Err(not_text());
    }
    let mut at = repo.to_path_buf();
    for (index, part) in parts.iter().enumerate() {
        at.push(part);
        let metadata = match std::fs::symlink_metadata(&at) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(ConflictLeaf::Missing);
            }
            Err(error) => return Err(refuse(500, &format!("could not inspect the file: {error}"))),
        };
        if index + 1 == parts.len() {
            if metadata.file_type().is_symlink() {
                return Ok(ConflictLeaf::Symlink(at));
            }
            if metadata.file_type().is_file() {
                return Ok(ConflictLeaf::File(at));
            }
            return Err(not_text());
        }
        if metadata.file_type().is_symlink() || !metadata.file_type().is_dir() {
            return Err(not_text());
        }
    }
    Ok(ConflictLeaf::Missing)
}

/// The refusal for a conflicted file the page cannot edit as text, such as a
/// symlink.
fn not_text() -> Failure {
    refuse_because(
        409,
        "not-text",
        "This file cannot be edited here. Keep one side for the whole file.",
    )
}

/// A path as git reads it with no wildcards or magic: `:(literal)` makes a
/// pathspec match that name only.
fn literal(path: &str) -> String {
    format!(":(literal){path}")
}

/// The conflict blocks of a working file: the lines that start with
/// `<<<<<<<`. A file that is binary or cannot be read has none.
fn conflict_blocks(file: &Path) -> usize {
    let Ok(bytes) = std::fs::read(file) else {
        return 0;
    };
    let Ok(text) = String::from_utf8(bytes) else {
        return 0;
    };
    text.lines()
        .filter(|line| line.starts_with("<<<<<<<"))
        .count()
}

/// The checked-out branch, or null when detached, and the merge in progress.
async fn branch_and_merge(repo: &Path) -> Result<(Value, Value), Failure> {
    let branch = run(
        repo,
        Limit::Local,
        &["symbolic-ref", "--short", "-q", "HEAD"],
    )
    .await?;
    let branch = if branch.success() {
        json!(branch.text())
    } else {
        Value::Null
    };
    let merging = if merge_in_progress(repo).await? {
        let conflicts = conflicted_paths(repo).await?;
        let hunks: serde_json::Map<String, Value> = conflicts
            .iter()
            .map(|path| {
                let blocks = if plain_worktree_file(repo, path) {
                    conflict_blocks(&repo.join(path))
                } else {
                    0
                };
                (path.clone(), json!(blocks))
            })
            .collect();
        json!({
            "side": merge_side(repo).await?,
            "ready": conflicts.is_empty(),
            "conflicts": conflicts,
            "hunks": hunks,
        })
    } else {
        Value::Null
    };
    Ok((branch, merging))
}

/// Binds merge actions to the exact parents and resolved index the status
/// displayed. Any staged resolution or branch change produces a new token.
async fn merge_review_token(repo: &Path) -> Result<Value, Failure> {
    if !merge_in_progress(repo).await? {
        return Ok(Value::Null);
    }
    let head = run(repo, Limit::Local, &["rev-parse", "--verify", "HEAD"]).await?;
    let merge_head = run(repo, Limit::Local, &["rev-parse", "--verify", "MERGE_HEAD"]).await?;
    let index = run(repo, Limit::Local, &["ls-files", "-s", "-z"]).await?;
    if !head.success() || !merge_head.success() || !index.success() {
        return Err(refuse(409, "could not read merge state"));
    }
    let mut reviewed =
        Vec::with_capacity(head.stdout.len() + merge_head.stdout.len() + index.stdout.len() + 2);
    reviewed.extend_from_slice(&head.stdout);
    reviewed.push(0);
    reviewed.extend_from_slice(&merge_head.stdout);
    reviewed.push(0);
    reviewed.extend_from_slice(&index.stdout);
    Ok(json!(Digest::of(&reviewed).to_hex()))
}

/// The answer when a merge stops with conflicts for the page to resolve.
pub(super) async fn stopped(inner: &Inner, connection: &Connection) -> Result<Value, Failure> {
    Ok(json!({"stopped": "conflicts", "status": status_of(inner, connection).await?}))
}

/// The refusal while a merge is open in the clone, with the status.
pub(super) async fn merging(inner: &Inner, connection: &Connection) -> Failure {
    match status_of(inner, connection).await {
        Ok(status) => ConflictReply::MergingWithStatus { status }.reply(),
        Err(failure) => failure,
    }
}

/// Gives the clone an identity for the merges it commits, when it has none.
async fn ensure_identity(repo: &Path) -> Result<(), Failure> {
    let email = run(repo, Limit::Local, &["config", "--get", "user.email"])
        .await?
        .text();
    if email.is_empty() {
        must(repo, Limit::Local, &["config", "user.name", MERGE_NAME]).await?;
        must(repo, Limit::Local, &["config", "user.email", MERGE_EMAIL]).await?;
    }
    Ok(())
}

/* ------------------------------------------------------------ status */

/// The status of the connection of the `project` named in the query.
pub(super) async fn handle_status(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    let Some(project) = query_value(request.uri(), "project") else {
        return write_json(400, &json!({"error": "a connection needs a project"}));
    };
    let status = async {
        let connection = open_connection(inner, origin, &project)?;
        status_of(inner, &connection).await
    };
    answer(status.await)
}

/* ----------------------------------------------------------- connect */

#[derive(serde::Deserialize)]
struct ConnectBody {
    project: String,
    url: String,
    #[serde(default)]
    unlink: bool,
}

pub(super) async fn handle_connect(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    // Read before the body is consumed. Only the exact values count.
    let header = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
    let shell = ShellAsk {
        can_ask: header("x-librepaper-shell-ask") == Some("1"),
        answer: header("x-librepaper-shell-answer")
            .filter(|id| {
                id.len() == 32
                    && id
                        .bytes()
                        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            })
            .map(str::to_owned),
    };
    let body = match read_json_body::<ConnectBody>(request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let url = match validate::validate_url(&body.url) {
        Ok(url) => url,
        Err(why) => return write_json(400, &json!({"error": why})),
    };
    let connection = match open_connection(inner, origin, &body.project) {
        Ok(connection) => connection,
        Err((status, failure)) => return write_json(status, &failure),
    };
    answer(
        activity::recorded(
            inner,
            origin,
            &body.project,
            "connect",
            run_connect_asking(inner, &connection, &url, body.unlink, &shell),
        )
        .await,
    )
}

/// What the shell said about a request. It sends `X-LibrePaper-Shell-Ask: 1`
/// when it can show an Allow and Cancel dialog, and
/// `X-LibrePaper-Shell-Answer: <id>` when the person allowed an earlier ask.
#[derive(Default)]
pub(super) struct ShellAsk {
    can_ask: bool,
    answer: Option<String>,
}

/// How long an ask the shell has been shown stays answerable.
const ASK_TTL: Duration = Duration::from_secs(5 * 60);

/// The most asks kept at once. The oldest is dropped past this.
const MAX_ASKS: usize = 32;

/// Clones `url` into the connection and keeps the project's state in the
/// clone, then answers the status. A connection that fails leaves no folder.
/// Tests use this form; `handle_connect` passes what the shell said.
#[cfg(test)]
pub(super) async fn run_connect(
    inner: &Inner,
    connection: &Connection,
    url: &str,
    unlink: bool,
) -> Result<Value, Failure> {
    run_connect_asking(inner, connection, url, unlink, &ShellAsk::default()).await
}

/// `run_connect` for a request that came with the shell's headers.
pub(super) async fn run_connect_asking(
    inner: &Inner,
    connection: &Connection,
    url: &str,
    unlink: bool,
    shell: &ShellAsk,
) -> Result<Value, Failure> {
    let _hold = inner.connections.claim(&connection.key)?;
    if connection.connected() {
        return Err(refuse_because(
            409,
            "connected",
            "this project is already connected to a repository",
        ));
    }
    std::fs::create_dir_all(&inner.state_home)
        .map_err(|error| refuse(500, &format!("could not prepare the connection: {error}")))?;
    let authorized_url = super::git::effective_url(&inner.state_home, url).await?;
    allow_remote(inner, connection, &authorized_url, shell).await?;
    let made = clone_for(inner, connection, &authorized_url, unlink).await;
    if made.is_err() {
        let _ = std::fs::remove_dir_all(&connection.dir);
    }
    made?;
    status_of(inner, connection).await
}

/// The refusal for a repository linked to another project, naming it.
fn linked_refusal(other: &Link) -> Failure {
    (
        409,
        json!({
            "reason": "linked",
            "error": "this repository is linked to another LibrePaper project",
            "linked_to": project_url(other),
        }),
    )
}

/// Deletes every ref under `refs/librepaper/` in `repo`: the link to a
/// project and what was last synced with it.
async fn unlink_refs(repo: &Path) -> Result<(), Failure> {
    let listed = must(
        repo,
        Limit::Local,
        &["for-each-ref", "--format=%(refname)", "refs/librepaper/"],
    )
    .await?;
    for name in listed
        .text()
        .lines()
        .map(str::trim)
        .filter(|name| !name.is_empty())
    {
        must(repo, Limit::Local, &["update-ref", "-d", name]).await?;
    }
    Ok(())
}

/// Appended to the remote question only where the dialog is the folder
/// chooser, where choosing a folder means allow. Windows shows Allow and Cancel
/// buttons instead.
#[cfg(not(windows))]
const CHOOSE_FOLDER_SUFFIX: &str = " Choose any folder to allow, or cancel to refuse.";
#[cfg(windows)]
const CHOOSE_FOLDER_SUFFIX: &str = "";

/// The refusal for a remote the person has not allowed.
fn remote_refused(error: &str) -> Failure {
    refuse_because(403, "remote-not-allowed", error)
}

/// Asks the person to allow `connection`'s project to use the remote `url`,
/// naming both, and keeps the answer. Nothing runs against the remote before
/// this returns, and a refusal stores nothing. A remote the project already
/// holds a grant for is not asked about again.
///
/// A shell that can ask gets a 403 "ask" instead of the approver: it shows the
/// dialog and retries with the id. The page cannot answer for the person,
/// because only the shell can add the answer header.
async fn allow_remote(
    inner: &Inner,
    connection: &Connection,
    url: &str,
    shell: &ShellAsk,
) -> Result<(), Failure> {
    let project = project_url(&connection.link);
    let grants = RemoteGrants::new(&inner.state_home);
    if grants.allows(&project, url) {
        return Ok(());
    }
    let question = format!(
        "Allow {project} to fetch from and push to the Git remote {} with your own credentials?",
        validate::display_url(url)
    );
    // Expired asks are dropped whenever the map is touched.
    let answered = {
        let mut asks = inner.asks.lock().unwrap();
        asks.retain(|_, ask| ask.expires > Instant::now());
        match shell.answer.as_deref() {
            Some(id)
                if asks
                    .get(id)
                    .is_some_and(|ask| ask.project == project && ask.url == url) =>
            {
                asks.remove(id);
                true
            }
            _ => false,
        }
    };
    if answered {
        return grants
            .allow(&project, url)
            .map_err(|error| refuse(500, &format!("could not keep the permission: {error}")));
    }
    if shell.can_ask {
        let id = hex::encode(rand::random::<[u8; 16]>());
        {
            let mut asks = inner.asks.lock().unwrap();
            if asks.len() >= MAX_ASKS {
                let oldest = asks
                    .iter()
                    .min_by_key(|(_, ask)| ask.expires)
                    .map(|(id, _)| id.clone());
                if let Some(oldest) = oldest {
                    asks.remove(&oldest);
                }
            }
            asks.insert(
                id.clone(),
                PendingAsk {
                    project: project.clone(),
                    url: url.to_owned(),
                    expires: Instant::now() + ASK_TTL,
                },
            );
        }
        return Err((
            403,
            json!({
                "reason": "ask",
                "ask": id,
                "question": question,
                "error": "The Git remote needs your permission.",
            }),
        ));
    }
    let allowed = {
        let Ok(_dialog) = inner.folder_dialog.try_lock() else {
            return Err((
                409,
                json!({"error": "A dialog is already open on this computer."}),
            ));
        };
        inner
            .approver
            .approve(&format!("{question}{CHOOSE_FOLDER_SUFFIX}"))
            .await
            .map_err(|why| refuse(400, &why))?
    };
    if !allowed {
        return Err(remote_refused(
            "The Git remote was not allowed on this computer.",
        ));
    }
    grants
        .allow(&project, url)
        .map_err(|error| refuse(500, &format!("could not keep the permission: {error}")))
}

/// Refuses a network operation on the clone's remote unless the person
/// allowed it when connecting. It never asks.
pub(super) async fn require_remote_allowed(
    inner: &Inner,
    connection: &Connection,
) -> Result<String, Failure> {
    let recorded = read_record(&connection.dir)?.url;
    let grants = RemoteGrants::new(&inner.state_home);
    let project = project_url(&connection.link);
    let repo = connection.repo();
    let Some(recorded) = recorded.as_deref() else {
        return Err(remote_refused(
            "This Git remote was not allowed on this computer. Disconnect, then connect again.",
        ));
    };
    if !grants.allows(&project, recorded) {
        return Err(remote_refused(
            "This Git remote was not allowed on this computer. Disconnect, then connect again.",
        ));
    }
    // Managed transfers always use origin. A recorded URL alone is not proof
    // that Git's effective fetch and push destinations still point there.
    for push in [false, true] {
        let urls = super::git::origin_urls(&repo, push).await?;
        for url in urls {
            if url != recorded || !grants.allows(&project, &url) {
                return Err(remote_refused(
                    "This Git remote was not allowed on this computer. Disconnect, then connect again.",
                ));
            }
        }
    }
    Ok(recorded.to_owned())
}

/// The clone behind `run_connect`. The clone is made under `PARTIAL` and
/// renamed last, once the state and the record are in place.
async fn clone_for(
    inner: &Inner,
    connection: &Connection,
    authorized_url: &str,
    unlink: bool,
) -> Result<(), Failure> {
    let unwritable =
        |error: std::io::Error| refuse(500, &format!("could not make the connection: {error}"));
    std::fs::create_dir_all(&connection.dir).map_err(unwritable)?;
    let partial = connection.dir.join(PARTIAL);
    let _ = std::fs::remove_dir_all(&partial);
    let cloned = super::git::run_pinned(
        &connection.dir,
        Limit::Transport,
        authorized_url,
        &["clone", "--", "@APPROVED_ORIGIN@", PARTIAL],
        &["clone", "origin", PARTIAL],
    )
    .await?;
    if !cloned.success() {
        return Err(remote_failure(&cloned));
    }
    must(
        &partial,
        Limit::Local,
        &["remote", "set-url", "origin", authorized_url],
    )
    .await?;
    for push in [false, true] {
        let urls = super::git::origin_urls(&partial, push).await?;
        if urls.iter().any(|found| found != authorized_url) {
            return Err(remote_refused(
                "Git resolved the repository to a different remote than the one allowed.",
            ));
        }
    }
    // The state is there only when the repository was kept with LibrePaper
    // before. A fetch that matches nothing succeeds, so a failure here is the
    // network or the credential, and the state it would have read could link
    // the repository to another project.
    let fetched = super::git::run_pinned(
        &partial,
        Limit::Transport,
        authorized_url,
        &[
            "fetch",
            "--",
            "@APPROVED_ORIGIN@",
            "+refs/librepaper/*:refs/librepaper/*",
        ],
        &["fetch", "origin", "+refs/librepaper/*:refs/librepaper/*"],
    )
    .await?;
    if !fetched.success() {
        return Err(remote_failure(&fetched));
    }

    let store = store_for(&partial, &inner.state_home);
    match store.load().map_err(|error| failed(&error))? {
        Some(state)
            if !(same_site(&state.link.site, &connection.link.site)
                && state.link.slug == connection.link.slug) =>
        {
            if !unlink {
                return Err(linked_refusal(&state.link));
            }
            unlink_refs(&partial).await?;
            store
                .save(&State::new(connection.link.clone()))
                .map_err(|error| failed(&error))?;
        }
        Some(_) => {}
        None => store
            .save(&State::new(connection.link.clone()))
            .map_err(|error| failed(&error))?,
    }
    ensure_identity(&partial).await?;

    let record = Record {
        project: project_url(&connection.link),
        url: Some(authorized_url.to_owned()),
        root: None,
    };
    let bytes =
        serde_json::to_vec_pretty(&record).map_err(|error| refuse(500, &error.to_string()))?;
    std::fs::write(connection.dir.join(RECORD), bytes).map_err(unwritable)?;
    std::fs::rename(&partial, connection.repo()).map_err(unwritable)?;
    Ok(())
}

/// What the folder chooser says on a local connection.
const LOCAL_TITLE: &str = "Choose the git repository for this project";

/// The title of the chooser that confirms a typed path. It opens at that path,
/// so the person sees the folder they typed and confirms it or picks another.
const CONFIRM_TITLE: &str = "Confirm the git repository for this project";

/// Asks for a repository on this computer, then connects the project to it. A
/// typed `path` is connected at once when the person chose that folder through
/// Browse, and otherwise confirmed in the chooser, opened at it. A cancelled
/// chooser changes nothing and answers the status.
pub(super) async fn handle_connect_local(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    let body = match read_json_body::<LocalBody>(request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    answer(
        activity::recorded(
            inner,
            origin,
            &body.project,
            "connect",
            choose_and_connect(
                inner,
                origin,
                &body.project,
                body.path.as_deref(),
                body.unlink,
            ),
        )
        .await,
    )
}

/// The body of a local connection: the project, and optionally the path of
/// its repository as the person typed it.
#[derive(serde::Deserialize)]
struct LocalBody {
    project: String,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    unlink: bool,
}

async fn choose_and_connect(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
    typed: Option<&str>,
    unlink: bool,
) -> Result<Value, Failure> {
    let connection = open_connection(inner, origin, project)?;
    match typed.map(str::trim).filter(|path| !path.is_empty()) {
        Some(typed) => connect_typed(inner, &connection, typed, unlink).await,
        None => {
            // Refused before the chooser opens, and again once the folder is chosen.
            refuse_if_connected(&connection)?;
            let Some(chosen) = pick_folder(inner, LOCAL_TITLE, None).await? else {
                return status_of(inner, &connection).await;
            };
            connect_local(inner, &connection, &chosen, unlink).await
        }
    }
}

/// Connects the project to the repository at a path the person typed. The
/// path must name an existing absolute folder. A folder the person picked
/// through Browse for this project is connected without a second dialog;
/// any other is confirmed in the chooser, which opens at it.
async fn connect_typed(
    inner: &Inner,
    connection: &Connection,
    typed: &str,
    unlink: bool,
) -> Result<Value, Failure> {
    let typed = expand_home(typed);
    if !typed.is_absolute() {
        return Err(refuse_because(
            400,
            "not-absolute",
            "Enter the full path to the folder.",
        ));
    }
    let missing = || {
        refuse_because(
            400,
            "missing",
            "That folder does not exist on this computer.",
        )
    };
    if !typed.is_dir() {
        return Err(missing());
    }
    let canonical = plain_path(&typed.canonicalize().map_err(|_| missing())?);
    refuse_if_connected(connection)?;

    let browsed = {
        let mut picked = inner.picked.lock().await;
        if picked.get(&connection.key) == Some(&canonical) {
            picked.remove(&connection.key);
            true
        } else {
            false
        }
    };
    if browsed {
        return connect_local(inner, connection, &canonical, unlink).await;
    }
    let Some(chosen) = pick_folder(inner, CONFIRM_TITLE, Some(canonical.as_path())).await? else {
        return status_of(inner, connection).await;
    };
    connect_local(inner, connection, &chosen, unlink).await
}

/// Asks for a repository on this computer without connecting to it, and
/// answers the folder chosen. The folder is kept for the project, so a typed
/// path to it connects without a second dialog. A cancelled chooser answers
/// `cancelled`.
pub(super) async fn handle_choose_local(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    let body = match read_json_body::<ProjectOnly>(request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    answer(browse_local(inner, origin, &body.project).await)
}

async fn browse_local(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
) -> Result<Value, Failure> {
    let connection = open_connection(inner, origin, project)?;
    refuse_if_connected(&connection)?;
    let Some(chosen) = pick_folder(inner, LOCAL_TITLE, None).await? else {
        return Ok(json!({"cancelled": true}));
    };
    let canonical = plain_path(
        &chosen
            .canonicalize()
            .map_err(|_| refuse(400, "Select an existing project folder."))?,
    );
    inner
        .picked
        .lock()
        .await
        .insert(connection.key.clone(), canonical.clone());
    Ok(json!({"path": canonical.to_string_lossy().into_owned()}))
}

/// Opens the native folder chooser with `title`, at `start` when given, and
/// answers the folder chosen, or None when the person cancels. Only one chooser
/// is open at a time.
pub(super) async fn pick_folder(
    inner: &Inner,
    title: &str,
    start: Option<&Path>,
) -> Result<Option<PathBuf>, Failure> {
    let Ok(_dialog) = inner.folder_dialog.try_lock() else {
        return Err((
            409,
            json!({"error": "A folder chooser is already open on this computer."}),
        ));
    };
    match crate::local::folder::choose_directory_at(title, start).await {
        Ok(chosen) => Ok(Some(chosen)),
        Err(why) if why == crate::local::folder::CANCELLED => Ok(None),
        Err(why) => Err(refuse(400, &why)),
    }
}

/// `path` with a leading `~` replaced by the home folder. Only a `~` on its own
/// or followed by a separator is replaced.
fn expand_home(path: &str) -> PathBuf {
    let separators: &[char] = if cfg!(windows) { &['/', '\\'] } else { &['/'] };
    let Some(rest) = path.strip_prefix('~') else {
        return PathBuf::from(path);
    };
    if !(rest.is_empty() || rest.starts_with(separators)) {
        return PathBuf::from(path);
    }
    let home = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    match std::env::var_os(home) {
        Some(home) => PathBuf::from(home).join(rest.trim_start_matches(separators)),
        None => PathBuf::from(path),
    }
}

fn refuse_if_connected(connection: &Connection) -> Result<(), Failure> {
    if connection.connected() {
        return Err(refuse_because(
            409,
            "connected",
            "this project is already connected to a repository",
        ));
    }
    Ok(())
}

/// Connects the project to the repository at `chosen`, which must be the top
/// folder of a working tree on a branch. The repository keeps the state it has
/// when it is linked to this project, and gets a new one otherwise. Nothing
/// else in it is touched, and no identity is configured.
pub(super) async fn connect_local(
    inner: &Inner,
    connection: &Connection,
    chosen: &Path,
    unlink: bool,
) -> Result<Value, Failure> {
    let _hold = inner.connections.claim(&connection.key)?;
    refuse_if_connected(connection)?;
    let not_repository = || {
        refuse_because(
            400,
            "not-repository",
            "Choose the top folder of a git repository.",
        )
    };
    let root = plain_path(&chosen.canonicalize().map_err(|_| not_repository())?);
    if !is_repository_top(&root).await? {
        return Err(not_repository());
    }
    let _sync_lock = librepaper_sync::lock_repository(&root).map_err(|error| failed(&error))?;
    let branch = run(
        &root,
        Limit::Local,
        &["symbolic-ref", "--short", "-q", "HEAD"],
    )
    .await?;
    if !branch.success() {
        return Err(refuse_because(
            409,
            "detached",
            "Check out a branch in this repository first.",
        ));
    }
    let branch = branch.text();

    let store = store_for(&root, &inner.state_home);
    // The sync crate must see the repository too, or the transfers would sync
    // a plain folder, with no git merge and no branch.
    if store.repository().is_none() {
        return Err(not_repository());
    }
    let state = match store.load().map_err(|error| failed(&error))? {
        Some(state)
            if !(same_site(&state.link.site, &connection.link.site)
                && state.link.slug == connection.link.slug) =>
        {
            if !unlink {
                return Err(linked_refusal(&state.link));
            }
            refuse_pending_disconnect(&root, &inner.state_home).await?;
            unlink_refs(&root).await?;
            let mut state = State::new(connection.link.clone());
            state.branch = Some(branch);
            Some(state)
        }
        // A state that binds a branch is kept, even if it is not the checked
        // out one: the transfers refuse until the person checks it out.
        Some(state) if state.branch.is_some() => None,
        Some(mut state) => {
            state.branch = Some(branch);
            Some(state)
        }
        None => {
            let mut state = State::new(connection.link.clone());
            state.branch = Some(branch);
            Some(state)
        }
    };
    if let Some(state) = state {
        store.save(&state).map_err(|error| failed(&error))?;
    }

    let record = Record {
        project: project_url(&connection.link),
        url: None,
        root: Some(root),
    };
    let bytes =
        serde_json::to_vec_pretty(&record).map_err(|error| refuse(500, &error.to_string()))?;
    let written = std::fs::create_dir_all(&connection.dir)
        .and_then(|()| std::fs::write(connection.dir.join(RECORD), bytes));
    if let Err(error) = written {
        let _ = std::fs::remove_dir_all(&connection.dir);
        return Err(refuse(
            500,
            &format!("could not make the connection: {error}"),
        ));
    }
    status_of(inner, connection).await
}

/* ----------------------------------------------------- pull and push */

/// The remote's commits taken into the clone's branch, as `git pull` takes
/// them. A remote that does not have the branch yet, such as a new empty
/// repository, has nothing to give, so the first push can make the branch.
/// The fetch runs first so that a remote out of reach still says so.
pub(super) async fn pull_remote_on_branch(
    inner: &Inner,
    connection: &Connection,
    expected_branch: &str,
) -> Result<Value, Failure> {
    let repo = connection.repo();
    super::git::require_same_branch(&repo, expected_branch).await?;
    let url = require_remote_allowed(inner, connection).await?;
    let upstream = super::git::require_origin_upstream(&repo).await?;
    let fetched = super::git::fetch_origin_pinned(&repo, &url).await?;
    if !fetched.success() {
        return Err(remote_failure(&fetched));
    }
    super::git::require_same_branch(&repo, expected_branch).await?;
    // An unborn first push has no configured destination. A configured origin
    // branch that vanished is refused by the fresh exact-ref fetch below.
    let Some(upstream) = upstream else {
        return Ok(json!({"status": protocol::PullOutcome::UpToDate, "conflicts": []}));
    };
    let url = require_remote_allowed(inner, connection).await?;
    if super::git::initial_origin_creation_is_valid(&repo, &url, &upstream).await? {
        return Ok(json!({"status": protocol::PullOutcome::UpToDate, "conflicts": []}));
    }
    let oid = super::git::fetch_branch_head(&repo, &url, &upstream).await?;
    run_pull(&repo, expected_branch, &oid).await
}

/// The branch to hand the sync crate. The app's own clone syncs whatever it
/// has checked out. A repository of the person's own syncs the branch bound to
/// it, so `None` makes the crate refuse a different checkout.
pub(super) fn sync_branch(root: &Path, local: bool) -> Result<Option<String>, Error> {
    if local {
        Ok(None)
    } else {
        current_branch(root).map(Some)
    }
}

/// The project's named versions taken into the clone, merged into its branch.
pub(super) async fn web_pull(
    inner: &Inner,
    connection: &Connection,
) -> Result<PullOutcome, Failure> {
    let client = Arc::new(client_for(inner, &connection.link.site)?);
    let (root, state_home) = (connection.repo(), inner.state_home.clone());
    let handle = tokio::runtime::Handle::current();
    // The app's own clone syncs the branch it has. A repository of the
    // person's own syncs the branch bound to it, and refuses another.
    let local = connection.local_root().is_some();
    let outcome = tokio::task::spawn_blocking(move || {
        let store = store_for(&root, &state_home);
        let options = PullOptions {
            merge: true,
            mine: Vec::new(),
            theirs: Vec::new(),
            exclude: Vec::new(),
            branch: sync_branch(&root, local)?,
        };
        handle.block_on(pull(&client, &root, store.as_ref(), &options))
    })
    .await
    .map_err(|_| refuse(500, "the pull stopped"))?;
    note_web_pull(&outcome);
    outcome.map_err(|error| {
        let store = store_for(&connection.repo(), &inner.state_home);
        pending_failure(store.as_ref(), &error)
    })
}

/// Merges only the project commit whose effects were compared.
pub(super) async fn web_merge_reviewed(
    inner: &Inner,
    connection: &Connection,
    project_tip: Option<&str>,
) -> Result<PullOutcome, Failure> {
    let (root, state_home) = (connection.repo(), inner.state_home.clone());
    let project_tip = project_tip.map(str::to_owned);
    let outcome = tokio::task::spawn_blocking(move || {
        let store = store_for(&root, &state_home);
        librepaper_sync::merge_reviewed(store.as_ref(), project_tip.as_deref())
    })
    .await
    .map_err(|_| refuse(500, "the pull stopped"))?;
    note_web_pull(&outcome);
    outcome.map_err(|error| {
        let store = store_for(&connection.repo(), &inner.state_home);
        pending_failure(store.as_ref(), &error)
    })
}

async fn web_pull_compared(
    inner: &Inner,
    connection: &Connection,
    review: Option<&Review>,
) -> Result<PullOutcome, Failure> {
    if let Some(review) = review {
        web_merge_reviewed(inner, connection, review.project_ref.as_deref()).await
    } else {
        web_pull(inner, connection).await
    }
}

async fn merge_compared_origin(
    inner: &Inner,
    connection: &Connection,
    branch: &str,
    review: Option<&Review>,
) -> Result<Value, Failure> {
    if let Some(review) = review {
        if let Some(tip) = review
            .origin
            .as_ref()
            .and_then(|origin| origin.tip.as_deref())
        {
            return run_pull(&connection.repo(), branch, tip).await;
        }
        Ok(json!({"status": protocol::PullOutcome::UpToDate, "conflicts": []}))
    } else {
        pull_remote_on_branch(inner, connection, branch).await
    }
}

async fn push_compared_origin(
    inner: &Inner,
    connection: &Connection,
    branch: &str,
    review: Option<&Review>,
) -> Result<Value, Failure> {
    let url = require_remote_allowed(inner, connection).await?;
    let root = connection.repo();
    let source = super::git::head_id(&root).await?;
    require_compared_deletions(&root, review, source.as_deref()).await?;
    super::git::run_push_reviewed(
        &root,
        branch,
        &url,
        review.and_then(|review| review.origin.as_ref()),
        source.as_deref(),
    )
    .await
}

async fn require_compared_deletions(
    repo: &Path,
    review: Option<&Review>,
    source: Option<&str>,
) -> Result<(), Failure> {
    let (Some(review), Some(source)) = (review, source) else {
        return Ok(());
    };
    let (Some(deletions), Some(tip)) = (
        review.deletions.as_ref(),
        review
            .origin
            .as_ref()
            .and_then(|origin| origin.tip.as_deref()),
    ) else {
        return Ok(());
    };
    let removed = must(
        repo,
        Limit::Local,
        &[
            "diff",
            "--name-only",
            "--diff-filter=D",
            "--find-renames",
            "-z",
            tip,
            source,
        ],
    )
    .await?;
    let removed = String::from_utf8_lossy(&removed.stdout);
    let unexpected: Vec<String> = removed
        .split('\0')
        .filter(|path| !path.is_empty() && !deletions.iter().any(|expected| expected == path))
        .map(str::to_owned)
        .collect();
    if unexpected.is_empty() {
        Ok(())
    } else {
        Err(failed(&Error::UnreviewedDeletions(unexpected)))
    }
}

/// Adds what a web pull did to the steps log, as pseudo commands: the sync
/// crate runs its own Git out of reach of `run`.
fn note_web_pull(outcome: &Result<PullOutcome, Error>) {
    const FETCH: &str = "librepaper fetch project versions into refs/librepaper/main";
    match outcome {
        Err(error) => steps::note(FETCH, false, Some(error.to_string())),
        Ok(PullOutcome::UpToDate) => steps::note(FETCH, true, Some("up to date".to_owned())),
        Ok(PullOutcome::Repository { merge, .. }) => {
            steps::note(FETCH, true, None);
            match merge {
                MergeOutcome::FastForward => {
                    steps::note(
                        "librepaper merge refs/librepaper/main (fast-forward)",
                        true,
                        None,
                    );
                }
                MergeOutcome::Merged => {
                    steps::note("librepaper merge refs/librepaper/main", true, None);
                }
                MergeOutcome::Conflicts(paths) => steps::note(
                    "librepaper merge refs/librepaper/main",
                    false,
                    Some(format!("conflicts in {} files", paths.len())),
                ),
                MergeOutcome::DirtyTree(paths) => steps::note(
                    "librepaper merge refs/librepaper/main",
                    false,
                    Some(format!("{} files have uncommitted changes", paths.len())),
                ),
                MergeOutcome::Skipped | MergeOutcome::AlreadyMerged => {}
            }
        }
        Ok(PullOutcome::Folder { .. }) => steps::note(FETCH, true, None),
    }
}

/// Refuses a connection whose tracked files hold uncommitted changes.
/// The web pull answers up to date before it looks at the tree, and the push
/// sends only what is committed, so an edit would be skipped without a word.
/// The person is told to commit it instead. A URL connection's clone is held
/// to the same rule: the person can reveal and edit it, and a push scans its
/// working tree.
pub(super) async fn refuse_uncommitted(
    connection: &Connection,
    repo: &Path,
) -> Result<(), Failure> {
    let paths = uncommitted_paths(repo, connection.local_root().is_none()).await?;
    if paths.is_empty() {
        Ok(())
    } else {
        Err(ConflictReply::Dirty { paths }.reply())
    }
}

/// The tracked files of `repo` with uncommitted changes. With `untracked`,
/// files Git does not track and does not ignore count too: a URL connection's
/// clone belongs to the app, and a push scans all of its working tree.
async fn uncommitted_paths(repo: &Path, untracked: bool) -> Result<Vec<String>, Failure> {
    let files = if untracked {
        "--untracked-files=normal"
    } else {
        "--untracked-files=no"
    };
    let output = must(
        repo,
        Limit::Local,
        &["status", "--porcelain=v1", "-z", files],
    )
    .await?;
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    let mut paths = Vec::new();
    let mut entries = text.split('\0');
    while let Some(entry) = entries.next() {
        if entry.len() < 4 {
            continue;
        }
        paths.push(entry[3..].to_owned());
        // A rename or copy carries its source as a second entry.
        if matches!(entry.as_bytes()[0], b'R' | b'C') {
            entries.next();
        }
    }
    Ok(paths)
}

/// Whether a web pull left a merge to resolve. A clone holding changes the
/// merge cannot be made over is refused.
pub(super) fn merge_stopped(outcome: &PullOutcome) -> Result<bool, Failure> {
    match outcome {
        PullOutcome::Repository {
            merge: MergeOutcome::Conflicts(_),
            ..
        } => Ok(true),
        PullOutcome::Repository {
            merge: MergeOutcome::DirtyTree(paths),
            ..
        } => Err(ConflictReply::Dirty {
            paths: paths.clone(),
        }
        .reply()),
        _ => Ok(false),
    }
}

#[cfg(test)]
pub(super) async fn web_push(
    inner: &Inner,
    connection: &Connection,
) -> Result<PushOutcome, Failure> {
    web_push_reviewed(inner, connection, None, None).await
}

pub(super) async fn web_push_reviewed(
    inner: &Inner,
    connection: &Connection,
    message: Option<&str>,
    review: Option<&Review>,
) -> Result<PushOutcome, Failure> {
    let named = message
        .map(str::trim)
        .filter(|message| !message.is_empty())
        .map(str::to_owned);
    let client = Arc::new(client_for(inner, &connection.link.site)?);
    let (root, state_home) = (connection.repo(), inner.state_home.clone());
    let handle = tokio::runtime::Handle::current();
    let local = connection.local_root().is_some();
    // A person's own repository sends the files of its HEAD commit, so a file
    // git does not track, or an edit saved since the commit, is never read.
    let from_commit = if review.is_some() {
        super::git::head_id(&root).await?
    } else {
        local.then(|| "HEAD".to_owned())
    };
    let revision = review.map(|review| review.project_revision.clone());
    let deletions = review.and_then(|review| review.deletions.clone());
    let sent = tokio::task::spawn_blocking(move || -> Result<(PushOutcome, String), Error> {
        let store = store_for(&root, &state_home);
        let state = store.load()?.ok_or(Error::NotLinked)?;
        let (message, author) = match commit_summary(&root, &state) {
            Some(summary) => (named.unwrap_or(summary.message), Some(summary.author)),
            None => (named.unwrap_or_else(|| SYNC_MESSAGE.to_owned()), None),
        };
        let label = message.clone();
        let options = PushOptions {
            message,
            author,
            exclude: Vec::new(),
            branch: sync_branch(&root, local)?,
            from_commit,
        };
        let outcome = match revision {
            Some(revision) => handle.block_on(librepaper_sync::push_reviewed(
                &client,
                &root,
                store.as_ref(),
                &options,
                &revision,
                deletions.as_deref(),
            )),
            None => handle.block_on(push(&client, &root, store.as_ref(), &options)),
        }?;
        Ok((outcome, label))
    })
    .await
    .map_err(|_| refuse(500, "the push stopped"))?;
    note_web_push(&sent);
    let (outcome, _) = sent.map_err(|error| {
        let store = store_for(&connection.repo(), &inner.state_home);
        pending_failure(store.as_ref(), &error)
    })?;
    Ok(outcome)
}

/// Settles only the send already recorded in state. Recovery from the desktop
/// panel must not turn into a fresh push of newer local changes.
async fn web_retry_pending(
    inner: &Inner,
    connection: &Connection,
) -> Result<Option<PushOutcome>, Failure> {
    let client = Arc::new(client_for(inner, &connection.link.site)?);
    let (root, state_home) = (connection.repo(), inner.state_home.clone());
    let handle = tokio::runtime::Handle::current();
    tokio::task::spawn_blocking(move || {
        let store = store_for(&root, &state_home);
        handle.block_on(retry_pending(&client, store.as_ref()))
    })
    .await
    .map_err(|_| refuse(500, "the retry stopped"))?
    .map_err(|error| {
        let store = store_for(&connection.repo(), &inner.state_home);
        pending_failure(store.as_ref(), &error)
    })
}

/// Adds what a web push did to the steps log, as a pseudo command.
fn note_web_push(sent: &Result<(PushOutcome, String), Error>) {
    match sent {
        Err(error) => steps::note(
            "librepaper send changes to the project",
            false,
            Some(error.to_string()),
        ),
        Ok((PushOutcome::Pushed { files, .. }, label)) => steps::note(
            format!("librepaper send {files} files to the project as \"{label}\""),
            true,
            None,
        ),
        Ok((PushOutcome::Nothing, _)) => steps::note(
            "librepaper send changes to the project",
            true,
            Some("nothing to send".to_owned()),
        ),
        Ok((PushOutcome::Refused { paths }, _)) => steps::note(
            "librepaper send changes to the project",
            false,
            Some(format!("{} files changed in the project", paths.len())),
        ),
        Ok((PushOutcome::Suggestion { .. }, _)) => steps::note(
            "librepaper send changes to the project",
            false,
            Some("a suggestion is pending".to_owned()),
        ),
    }
}

/// The answer for a web push that did not send a version.
pub(super) fn pushed_refusal(outcome: &PushOutcome) -> Option<Failure> {
    match outcome {
        PushOutcome::Refused { paths } => Some(
            ConflictReply::Changed {
                paths: paths.clone(),
            }
            .reply(),
        ),
        PushOutcome::Suggestion { path } => {
            Some(ConflictReply::Suggestion { path: path.clone() }.reply())
        }
        PushOutcome::Nothing | PushOutcome::Pushed { .. } => None,
    }
}

#[derive(serde::Deserialize)]
struct ProjectOnly {
    project: String,
    #[serde(default)]
    review_token: Option<String>,
}

#[derive(serde::Deserialize)]
struct MergeActionBody {
    project: String,
    review_token: String,
}

/// Brings the repository's commits in, then the project's versions into the
/// branch, then sends the branch's changes as one version. Stops at the first
/// conflict.
pub(super) async fn handle_pull(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    let body = match read_json_body::<ProjectOnly>(request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let approval = ReviewRequirement::Required(body.review_token.as_deref());
    answer(pull_from_repository_reviewed(inner, origin, &body.project, approval).await)
}

#[cfg(test)]
async fn pull_from_repository(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
) -> Result<Value, Failure> {
    pull_from_repository_reviewed(inner, origin, project, ReviewRequirement::Fixture).await
}

async fn pull_from_repository_reviewed(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
    approval: ReviewRequirement<'_>,
) -> Result<Value, Failure> {
    let connection = open_connection(inner, origin, project)?;
    let _hold = claim_connection(inner, &connection)?;
    let repo = require_connected(inner, &connection).await?;
    if open_merge(&connection, &repo).await? {
        return Err(merging(inner, &connection).await);
    }
    if matches!(approval, ReviewRequirement::Required(_)) {
        refuse_pending_disconnect(&repo, &inner.state_home).await?;
        refuse_first_sync(inner, &connection)?;
    }
    refuse_uncommitted(&connection, &repo).await?;
    let compared = require_review(
        inner,
        &connection,
        approval,
        connection.local_root().is_none(),
    )
    .await?;
    let mut transfer_branch = None;
    if connection.local_root().is_none() {
        require_remote_allowed(inner, &connection).await?;
        let branch = super::git::branch_name(&repo).await?;
        let fetched = merge_compared_origin(inner, &connection, &branch, compared.as_ref()).await?;
        if fetched["status"] == "conflicts" {
            return stopped(inner, &connection).await;
        }
        transfer_branch = Some(branch);
    }
    if let Some(branch) = &transfer_branch {
        super::git::require_same_branch(&repo, branch).await?;
    }
    if merge_stopped(&web_pull_compared(inner, &connection, compared.as_ref()).await?)? {
        return stopped(inner, &connection).await;
    }
    if let Some(branch) = &transfer_branch {
        super::git::require_same_branch(&repo, branch).await?;
    }
    let outcome = web_push_reviewed(inner, &connection, None, compared.as_ref()).await?;
    if let Some(refusal) = pushed_refusal(&outcome) {
        return Err(refusal);
    }
    let pushed = match outcome {
        PushOutcome::Pushed { files, .. } => json!({"files": files}),
        _ => json!({"nothing": true}),
    };
    Ok(json!({"status": status_of(inner, &connection).await?, "pushed": pushed}))
}

/// Brings the project's versions into the repository: the web versions are
/// merged into the branch, the repository's commits are fetched and merged, and
/// the branch is pushed. Stops at the first conflict.
pub(super) async fn handle_push(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    let body = match read_json_body::<ProjectOnly>(request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let approval = ReviewRequirement::Required(body.review_token.as_deref());
    answer(push_to_repository_reviewed(inner, origin, &body.project, approval).await)
}

#[cfg(test)]
async fn push_to_repository(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
) -> Result<Value, Failure> {
    push_to_repository_reviewed(inner, origin, project, ReviewRequirement::Fixture).await
}

async fn push_to_repository_reviewed(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
    approval: ReviewRequirement<'_>,
) -> Result<Value, Failure> {
    let connection = open_connection(inner, origin, project)?;
    let _hold = claim_connection(inner, &connection)?;
    let repo = require_connected(inner, &connection).await?;
    if open_merge(&connection, &repo).await? {
        return Err(merging(inner, &connection).await);
    }
    if matches!(approval, ReviewRequirement::Required(_)) {
        refuse_pending_disconnect(&repo, &inner.state_home).await?;
        refuse_first_sync(inner, &connection)?;
    }
    refuse_uncommitted(&connection, &repo).await?;
    let compared = require_review(
        inner,
        &connection,
        approval,
        connection.local_root().is_none(),
    )
    .await?;
    let branch = if connection.local_root().is_none() {
        let branch = super::git::branch_name(&repo).await?;
        require_remote_allowed(inner, &connection).await?;
        Some(branch)
    } else {
        None
    };
    let pulled = web_pull_compared(inner, &connection, compared.as_ref()).await?;
    if merge_stopped(&pulled)? {
        return stopped(inner, &connection).await;
    }
    let Some(branch) = branch else {
        return Ok(json!({
            "status": status_of(inner, &connection).await?,
            "pulled": !matches!(pulled, PullOutcome::UpToDate),
        }));
    };
    let fetched = merge_compared_origin(inner, &connection, &branch, compared.as_ref()).await?;
    if fetched["status"] == "conflicts" {
        return stopped(inner, &connection).await;
    }
    super::git::require_same_branch(&repo, &branch).await?;
    let pushed = push_compared_origin(inner, &connection, &branch, compared.as_ref()).await?;
    Ok(json!({
        "status": status_of(inner, &connection).await?,
        "pushed": pushed["status"].clone(),
    }))
}

#[derive(serde::Deserialize)]
struct RetryBody {
    project: String,
    pending_id: Option<String>,
}

/// Settles only the saved web push. Any work that appeared since the
/// interrupted send waits for a new transfer.
pub(super) async fn handle_retry(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    let body = match read_json_body::<RetryBody>(request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    answer(retry_interrupted(inner, origin, &body.project, body.pending_id.as_deref()).await)
}

async fn retry_interrupted(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
    pending_id: Option<&str>,
) -> Result<Value, Failure> {
    let connection = open_connection(inner, origin, project)?;
    let _hold = claim_connection(inner, &connection)?;
    let repo = require_connected(inner, &connection).await?;
    if let Some(pending_id) = pending_id {
        let store = store_for(&repo, &inner.state_home);
        let state = store.load().map_err(|error| failed(&error))?;
        let state = state.as_ref().filter(|state| state.link == connection.link);
        require_pending_id(state, pending_id)?;
    }
    if open_merge(&connection, &repo).await? {
        return Err(merging(inner, &connection).await);
    }
    let outcome = web_retry_pending(inner, &connection).await?;
    if let Some(refusal) = outcome.as_ref().and_then(pushed_refusal) {
        return Err(refusal);
    }
    let pushed = match outcome {
        Some(PushOutcome::Pushed { files, .. }) => json!({"files": files}),
        Some(_) | None => json!({"nothing": true}),
    };
    Ok(json!({"status": status_of(inner, &connection).await?, "pushed": pushed}))
}

/* --------------------------------------------- one-way transfers */

/// Authenticates the request and reads its body.
#[allow(clippy::result_large_err)] // as `read_json_body`: the error is a response
async fn read_route<T: for<'de> serde::Deserialize<'de>>(
    inner: &Inner,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Result<T, Reply> {
    authenticate(inner, headers, origin)?;
    read_json_body::<T>(request).await
}

/// As `read_route`, with a body of at most `limit` bytes instead of the
/// generic JSON limit.
#[allow(clippy::result_large_err)] // as `read_json_body`: the error is a response
async fn read_route_limited<T: for<'de> serde::Deserialize<'de>>(
    inner: &Inner,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
    limit: usize,
) -> Result<T, Reply> {
    authenticate(inner, headers, origin)?;
    let bytes = read_json_bytes(request, limit).await?;
    serde_json::from_slice(&bytes)
        .map_err(|error| write_json(400, &json!({"error": format!("bad JSON body: {error}")})))
}

/// Runs `work` and adds the commands it ran to the answer as `steps`, and to
/// a failure's body when any ran.
pub(super) async fn with_steps(
    work: impl std::future::Future<Output = Result<Value, Failure>>,
) -> Result<Value, Failure> {
    let (result, ran) = steps::scope(work).await;
    match result {
        Ok(mut body) => {
            body["steps"] = json!(ran);
            Ok(body)
        }
        Err((status, mut body)) => {
            if !ran.is_empty() {
                body["steps"] = json!(ran);
            }
            Err((status, body))
        }
    }
}

/// The refusal of a route meant only for a repository the app cloned.
fn local_refusal(error: &str) -> Failure {
    refuse_because(409, "local", error)
}

/// The repository of a connection about to move changes one way: connected,
/// with no merge open and the first sync done.
async fn ready_for_transfer(inner: &Inner, connection: &Connection) -> Result<PathBuf, Failure> {
    let repo = require_connected(inner, connection).await?;
    if open_merge(connection, &repo).await? {
        return Err(merging(inner, connection).await);
    }
    refuse_first_sync(inner, connection)?;
    Ok(repo)
}

/// The branch checked out in `repo`.
async fn checked_out(repo: &Path) -> Result<String, Failure> {
    let branch = run(
        repo,
        Limit::Local,
        &["symbolic-ref", "--short", "-q", "HEAD"],
    )
    .await?;
    if branch.success() {
        Ok(branch.text())
    } else {
        Err(refuse_because(
            409,
            "detached",
            "The repository is not on a branch. Switch to a branch first.",
        ))
    }
}

/// Takes the project's versions into the branch and nothing else.
pub(super) async fn handle_project_pull(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    let body = match read_route::<ProjectOnly>(inner, headers, origin, request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let approval = ReviewRequirement::Required(body.review_token.as_deref());
    answer(
        activity::recorded(
            inner,
            origin,
            &body.project,
            "pull-project",
            pull_from_project_reviewed(inner, origin, &body.project, approval),
        )
        .await,
    )
}

#[cfg(test)]
async fn pull_from_project(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
) -> Result<Value, Failure> {
    pull_from_project_reviewed(inner, origin, project, ReviewRequirement::Fixture).await
}

async fn pull_from_project_reviewed(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
    approval: ReviewRequirement<'_>,
) -> Result<Value, Failure> {
    let connection = open_connection(inner, origin, project)?;
    let _hold = claim_connection(inner, &connection)?;
    let repo = ready_for_transfer(inner, &connection).await?;
    refuse_uncommitted(&connection, &repo).await?;
    let compared = require_review(inner, &connection, approval, false).await?;
    let outcome = web_pull_compared(inner, &connection, compared.as_ref()).await?;
    if merge_stopped(&outcome)? {
        return stopped(inner, &connection).await;
    }
    let merged = merged_kind(&outcome);
    Ok(json!({"status": status_of(inner, &connection).await?, "merged": merged}))
}

#[derive(serde::Deserialize)]
struct PushBody {
    project: String,
    #[serde(default)]
    review_token: Option<String>,
    #[serde(default)]
    message: Option<String>,
    #[serde(default)]
    reviewed_deletions: Vec<String>,
}

/// Sends the branch to the project as one version and nothing else.
pub(super) async fn handle_project_push(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    let body = match read_route::<PushBody>(inner, headers, origin, request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let approval = ReviewRequirement::Required(body.review_token.as_deref());
    answer(
        activity::recorded(
            inner,
            origin,
            &body.project,
            "push-project",
            push_to_project_reviewed(
                inner,
                origin,
                &body.project,
                body.message.as_deref(),
                approval,
            ),
        )
        .await,
    )
}

#[cfg(test)]
async fn push_to_project(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
    message: Option<&str>,
) -> Result<Value, Failure> {
    push_to_project_reviewed(inner, origin, project, message, ReviewRequirement::Fixture).await
}

async fn push_to_project_reviewed(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
    message: Option<&str>,
    approval: ReviewRequirement<'_>,
) -> Result<Value, Failure> {
    let connection = open_connection(inner, origin, project)?;
    let _hold = claim_connection(inner, &connection)?;
    let repo = ready_for_transfer(inner, &connection).await?;
    refuse_uncommitted(&connection, &repo).await?;
    let compared = require_review(inner, &connection, approval, false).await?;
    let outcome = web_push_reviewed(inner, &connection, message, compared.as_ref()).await?;
    if let Some(refusal) = pushed_refusal(&outcome) {
        return Err(refusal);
    }
    let pushed = match outcome {
        PushOutcome::Pushed { files, .. } => json!({"files": files}),
        _ => json!({"nothing": true}),
    };
    Ok(json!({"status": status_of(inner, &connection).await?, "pushed": pushed}))
}

#[derive(serde::Deserialize)]
struct SyncBody {
    project: String,
    #[serde(default)]
    review_token: Option<String>,
    #[serde(default)]
    target: Option<String>,
    #[serde(default)]
    reviewed_deletions: Vec<String>,
}

/// Takes the origin's commits into the branch, then sends the branch to the
/// origin, or to a review branch on it.
pub(super) async fn handle_origin_sync(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    let body = match read_route::<SyncBody>(inner, headers, origin, request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let approval = ReviewRequirement::Required(body.review_token.as_deref());
    answer(
        activity::recorded(
            inner,
            origin,
            &body.project,
            "sync-origin",
            sync_with_origin_reviewed(
                inner,
                origin,
                &body.project,
                body.target.as_deref(),
                approval,
            ),
        )
        .await,
    )
}

async fn sync_with_origin_reviewed(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
    target: Option<&str>,
    approval: ReviewRequirement<'_>,
) -> Result<Value, Failure> {
    let review = parse_target(target)?;
    let connection = open_connection(inner, origin, project)?;
    let _hold = claim_connection(inner, &connection)?;
    let repo = require_connected(inner, &connection).await?;
    if connection.local_root().is_some() {
        return Err(local_refusal(
            "A repository of your own has no origin to sync with here. Use git.",
        ));
    }
    if open_merge(&connection, &repo).await? {
        return Err(merging(inner, &connection).await);
    }
    refuse_first_sync(inner, &connection)?;
    refuse_uncommitted(&connection, &repo).await?;
    let compared = require_review(inner, &connection, approval, true).await?;
    require_remote_allowed(inner, &connection).await?;
    let branch = super::git::branch_name(&repo).await?;
    let fetched = merge_compared_origin(inner, &connection, &branch, compared.as_ref()).await?;
    if fetched["status"] == "conflicts" {
        return stopped(inner, &connection).await;
    }
    if !review {
        let pushed = push_compared_origin(inner, &connection, &branch, compared.as_ref()).await?;
        return Ok(json!({
            "status": status_of(inner, &connection).await?,
            "pushed": pushed["status"].clone(),
            "compare_url": Value::Null,
            "target": "branch",
        }));
    }
    let (pushed, compare) =
        push_review(inner, &connection, &repo, &branch, compared.as_ref()).await?;
    Ok(json!({
        "status": status_of(inner, &connection).await?,
        "pushed": pushed,
        "compare_url": compare,
        "target": "review",
    }))
}

/// The target of a transfer to the origin: `false` for the branch, `true` for
/// a review branch.
fn parse_target(target: Option<&str>) -> Result<bool, Failure> {
    match target {
        None | Some("branch") => Ok(false),
        Some("review") => Ok(true),
        Some(_) => Err(refuse(400, "target names where to push: branch or review")),
    }
}

/// Sends the checked-out branch of `repo` to the review branch of the link on
/// the origin. Answers "pushed" or "up-to-date", and the compare link when the
/// origin's web address is known.
async fn push_review(
    inner: &Inner,
    connection: &Connection,
    repo: &Path,
    expected_branch: &str,
    review: Option<&Review>,
) -> Result<(&'static str, Option<String>), Failure> {
    let base = checked_out(repo).await?;
    let head = review_branch(&connection.link);
    let source = must(repo, Limit::Local, &["rev-parse", "--verify", "HEAD"])
        .await?
        .text();
    require_compared_deletions(repo, review, Some(&source)).await?;
    let refspec = format!("{source}:refs/heads/{head}");
    let url = require_remote_allowed(inner, connection).await?;
    super::git::require_same_branch(repo, expected_branch).await?;
    if super::git::head_id(repo).await?.as_deref() != Some(source.as_str()) {
        return Err(refuse_because(
            409,
            "branch-changed",
            "The branch tip changed during the transfer. Check the repository state, then retry.",
        ));
    }
    let output = super::git::push_pinned(repo, &url, &refspec, None).await?;
    if !output.success() {
        if remote::behind(&output.said()) {
            return Err(refuse_because(
                409,
                "review-moved",
                "The review branch on the origin has commits this copy does not have.",
            ));
        }
        return Err(remote_failure(&output));
    }
    let pushed = if output
        .said()
        .to_lowercase()
        .contains("everything up-to-date")
    {
        "up-to-date"
    } else {
        "pushed"
    };
    let web = read_record(&connection.dir)?
        .url
        .as_deref()
        .and_then(remote_web);
    Ok((pushed, compare_url(web.as_deref(), &base, &head)))
}

/// What a web pull's merge did to the branch, as the answers name it.
fn merged_kind(outcome: &PullOutcome) -> &'static str {
    match outcome {
        PullOutcome::Repository {
            merge: MergeOutcome::FastForward,
            ..
        } => "fast-forward",
        PullOutcome::Repository {
            merge: MergeOutcome::Merged,
            ..
        } => "merged",
        _ => "up-to-date",
    }
}

/// Takes the project's versions into the branch, then sends the branch to the
/// origin, or to a review branch on it, in one step. A repository of the
/// person's own stops at the merge: it has no origin to send to.
pub(super) async fn handle_to_repository(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    let body = match read_route::<SyncBody>(inner, headers, origin, request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let approval = ReviewRequirement::Required(body.review_token.as_deref());
    answer(
        activity::recorded(
            inner,
            origin,
            &body.project,
            "to-repository",
            to_repository_reviewed(
                inner,
                origin,
                &body.project,
                body.target.as_deref(),
                approval,
                &body.reviewed_deletions,
            ),
        )
        .await,
    )
}

#[cfg(test)]
async fn to_repository(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
    target: Option<&str>,
) -> Result<Value, Failure> {
    to_repository_reviewed(
        inner,
        origin,
        project,
        target,
        ReviewRequirement::Fixture,
        &[],
    )
    .await
}

async fn to_repository_reviewed(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
    target: Option<&str>,
    approval: ReviewRequirement<'_>,
    reviewed_deletions: &[String],
) -> Result<Value, Failure> {
    let review = parse_target(target)?;
    let connection = open_connection(inner, origin, project)?;
    if review && connection.local_root().is_some() {
        return Err(local_refusal(
            "A repository of your own has no origin to send a review branch to. Use git.",
        ));
    }
    let _hold = claim_connection(inner, &connection)?;
    let repo = ready_for_transfer(inner, &connection).await?;
    refuse_uncommitted(&connection, &repo).await?;
    let mut compared = require_review(
        inner,
        &connection,
        approval,
        connection.local_root().is_none(),
    )
    .await?;
    if let Some(review) = &mut compared {
        review.deletions = Some(reviewed_deletions.to_vec());
        super::connection_plan::require_project_deletions(&repo, review).await?;
    }
    let branch = if connection.local_root().is_none() {
        let branch = super::git::branch_name(&repo).await?;
        require_remote_allowed(inner, &connection).await?;
        Some(branch)
    } else {
        None
    };
    let pulled = web_pull_compared(inner, &connection, compared.as_ref()).await?;
    if merge_stopped(&pulled)? {
        return stopped(inner, &connection).await;
    }
    let merged = merged_kind(&pulled);
    let Some(branch) = branch else {
        return Ok(json!({
            "status": status_of(inner, &connection).await?,
            "merged": merged,
            "pushed": Value::Null,
            "target": "branch",
            "compare_url": Value::Null,
        }));
    };
    let fetched = merge_compared_origin(inner, &connection, &branch, compared.as_ref()).await?;
    if fetched["status"] == "conflicts" {
        return stopped(inner, &connection).await;
    }
    super::git::require_same_branch(&repo, &branch).await?;
    let (pushed, compare_url) = if review {
        let (pushed, compare) =
            push_review(inner, &connection, &repo, &branch, compared.as_ref()).await?;
        (json!(pushed), json!(compare))
    } else {
        let pushed = push_compared_origin(inner, &connection, &branch, compared.as_ref()).await?;
        (pushed["status"].clone(), Value::Null)
    };
    Ok(json!({
        "status": status_of(inner, &connection).await?,
        "merged": merged,
        "pushed": pushed,
        "target": if review { "review" } else { "branch" },
        "compare_url": compare_url,
    }))
}

/// Sends the branch to the project as one version, named `message` when given.
/// When the project changed a file this push touches, a remote connection
/// merges the project's versions and sends again. A repository of the person's
/// own keeps the refusal: its folder is never changed by this route.
pub(super) async fn handle_to_project(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    let body = match read_route::<PushBody>(inner, headers, origin, request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let approval = ReviewRequirement::Required(body.review_token.as_deref());
    answer(
        activity::recorded(
            inner,
            origin,
            &body.project,
            "to-project",
            to_project_reviewed(
                inner,
                origin,
                &body.project,
                body.message.as_deref(),
                approval,
                &body.reviewed_deletions,
            ),
        )
        .await,
    )
}

#[cfg(test)]
async fn to_project(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
    message: Option<&str>,
) -> Result<Value, Failure> {
    to_project_reviewed(
        inner,
        origin,
        project,
        message,
        ReviewRequirement::Fixture,
        &[],
    )
    .await
}

async fn to_project_reviewed(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
    message: Option<&str>,
    approval: ReviewRequirement<'_>,
    reviewed_deletions: &[String],
) -> Result<Value, Failure> {
    let connection = open_connection(inner, origin, project)?;
    let _hold = claim_connection(inner, &connection)?;
    let repo = ready_for_transfer(inner, &connection).await?;
    refuse_uncommitted(&connection, &repo).await?;
    let mut compared = require_review(
        inner,
        &connection,
        approval,
        connection.local_root().is_none(),
    )
    .await?;
    if let Some(review) = &mut compared {
        review.deletions = Some(reviewed_deletions.to_vec());
    }
    let is_remote = connection.local_root().is_none();
    let transfer_branch = super::git::branch_name(&repo).await?;
    if is_remote {
        require_remote_allowed(inner, &connection).await?;
        let fetched =
            merge_compared_origin(inner, &connection, &transfer_branch, compared.as_ref()).await?;
        if fetched["status"] == "conflicts" {
            return stopped(inner, &connection).await;
        }
    }
    super::git::require_same_branch(&repo, &transfer_branch).await?;
    let mut outcome = web_push_reviewed(inner, &connection, message, compared.as_ref()).await?;
    let mut merged_project = false;
    if is_remote && matches!(outcome, PushOutcome::Refused { .. }) {
        if let Some(review) = &compared {
            if super::connection_plan::web_revision(inner, &connection).await?
                != review.project_revision
            {
                return Err(super::connection_plan::stale_review());
            }
        }
        super::git::require_same_branch(&repo, &transfer_branch).await?;
        let pulled = web_pull_compared(inner, &connection, compared.as_ref()).await?;
        if merge_stopped(&pulled)? {
            return stopped(inner, &connection).await;
        }
        merged_project = matches!(
            pulled,
            PullOutcome::Repository {
                merge: MergeOutcome::FastForward | MergeOutcome::Merged,
                ..
            }
        );
        super::git::require_same_branch(&repo, &transfer_branch).await?;
        outcome = web_push_reviewed(inner, &connection, message, compared.as_ref()).await?;
    }
    if let Some(refusal) = pushed_refusal(&outcome) {
        return Err(refusal);
    }
    let pushed = match outcome {
        PushOutcome::Pushed { files, .. } => json!({"files": files}),
        _ => json!({"nothing": true}),
    };
    Ok(json!({
        "status": status_of(inner, &connection).await?,
        "pushed": pushed,
        "merged_project": merged_project,
    }))
}

/* ------------------------------------------------------- merge routes */

/// Gives up the merge in progress in the clone.
pub(super) async fn handle_abort(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    let body = match read_route::<MergeActionBody>(inner, headers, origin, request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    answer(
        activity::recorded(
            inner,
            origin,
            &body.project,
            "abort",
            abort_merge_review(inner, origin, &body.project, &body.review_token),
        )
        .await,
    )
}

#[cfg(test)]
async fn abort_merge(inner: &Inner, origin: Option<&str>, project: &str) -> Result<Value, Failure> {
    let connection = open_connection(inner, origin, project)?;
    let repo = require_connected(inner, &connection).await?;
    require_open_merge(&repo).await?;
    let token = merge_review_token(&repo).await?;
    let Some(token) = token.as_str() else {
        return Err(refuse_because(
            409,
            "not-merging",
            "no merge is in progress",
        ));
    };
    abort_merge_review(inner, origin, project, token).await
}

async fn abort_merge_review(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
    reviewed: &str,
) -> Result<Value, Failure> {
    let connection = open_connection(inner, origin, project)?;
    let _hold = claim_connection(inner, &connection)?;
    let repo = require_connected(inner, &connection).await?;
    require_open_merge(&repo).await?;
    require_merge_review(&repo, reviewed).await?;
    must(&repo, Limit::Local, &["merge", "--abort"]).await?;
    status_of(inner, &connection).await
}

/// Commits the merge in progress once every file is settled.
pub(super) async fn handle_commit(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    let body = match read_route::<MergeActionBody>(inner, headers, origin, request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    answer(
        activity::recorded(
            inner,
            origin,
            &body.project,
            "commit",
            commit_merge_review(inner, origin, &body.project, &body.review_token),
        )
        .await,
    )
}

#[cfg(test)]
async fn commit_merge(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
) -> Result<Value, Failure> {
    let connection = open_connection(inner, origin, project)?;
    let repo = require_connected(inner, &connection).await?;
    require_open_merge(&repo).await?;
    let token = merge_review_token(&repo).await?;
    let Some(token) = token.as_str() else {
        return Err(refuse_because(
            409,
            "not-merging",
            "no merge is in progress",
        ));
    };
    commit_merge_review(inner, origin, project, token).await
}

async fn commit_merge_review(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
    reviewed: &str,
) -> Result<Value, Failure> {
    let connection = open_connection(inner, origin, project)?;
    let _hold = claim_connection(inner, &connection)?;
    let repo = require_connected(inner, &connection).await?;
    require_open_merge(&repo).await?;
    require_merge_review(&repo, reviewed).await?;
    commit_settled(&repo).await?;
    status_of(inner, &connection).await
}

/// Commits the merge in `repo` once every file is settled.
async fn commit_settled(repo: &Path) -> Result<(), Failure> {
    let paths = conflicted_paths(repo).await?;
    if !paths.is_empty() {
        return Err((
            409,
            json!({
                "reason": "conflicts",
                "error": "Some files still have conflicts. Resolve them first.",
                "paths": paths,
            }),
        ));
    }
    // A hook or a signing failure answers git's error and leaves the merge as
    // it is, so the person can press Commit again.
    must(repo, Limit::Local, &["commit", "--no-edit"]).await?;
    Ok(())
}

/// The refusal of a merge route when no merge is open.
async fn require_open_merge(repo: &Path) -> Result<(), Failure> {
    if !merge_in_progress(repo).await? {
        return Err(refuse_because(
            409,
            "not-merging",
            "no merge is in progress",
        ));
    }
    Ok(())
}

async fn require_merge_review(repo: &Path, reviewed: &str) -> Result<(), Failure> {
    let current = merge_review_token(repo).await?;
    if current.as_str() == Some(reviewed) {
        Ok(())
    } else {
        Err(refuse_because(
            409,
            "stale-merge",
            "the merge changed since it was reviewed; refresh before continuing",
        ))
    }
}

/// The refusal for a file that is not among the merge's conflicts.
async fn require_conflict(repo: &Path, path: &str) -> Result<(), Failure> {
    if conflicted_paths(repo)
        .await?
        .iter()
        .any(|known| known == path)
    {
        Ok(())
    } else {
        Err(refuse(400, "that file is not in conflict"))
    }
}

/// A file's content at one stage of the merge: 1 the common base, 2 the
/// branch, 3 the side merged in. `None` when that stage has no such file.
async fn stage_bytes(repo: &Path, stage: u8, path: &str) -> Result<Option<Vec<u8>>, Failure> {
    if !stage_exists(repo, stage, path).await? {
        return Ok(None);
    }
    let output = run(
        repo,
        Limit::Local,
        &["cat-file", "blob", &format!(":{stage}:{path}")],
    )
    .await?;
    if output.success() {
        return Ok(Some(output.stdout));
    }
    Err(declined(&output))
}

/// Checks a conflict stage from the index metadata without loading its blob.
async fn stage_exists(repo: &Path, stage: u8, path: &str) -> Result<bool, Failure> {
    let pathspec = literal(path);
    let unmerged = run(
        repo,
        Limit::Local,
        &["ls-files", "-u", "-z", "--", pathspec.as_str()],
    )
    .await?;
    if !unmerged.success() {
        return Err(declined(&unmerged));
    }
    Ok(String::from_utf8_lossy(&unmerged.stdout)
        .split('\0')
        .filter_map(|entry| entry.split_once('\t'))
        .any(|(metadata, found_path)| {
            found_path == path
                && metadata
                    .split_whitespace()
                    .nth(2)
                    .and_then(|value| value.parse::<u8>().ok())
                    == Some(stage)
        }))
}

async fn stage_size(repo: &Path, stage: u8, path: &str) -> Result<Option<u64>, Failure> {
    if !stage_exists(repo, stage, path).await? {
        return Ok(None);
    }
    let spec = format!(":{stage}:{path}");
    let output = run(repo, Limit::Local, &["cat-file", "-s", &spec]).await?;
    if !output.success() {
        return Err(declined(&output));
    }
    output
        .text()
        .parse::<u64>()
        .map(Some)
        .map_err(|_| refuse(500, "Git returned an invalid conflict stage size"))
}

async fn conflict_needs_whole_file(
    repo: &Path,
    path: &str,
    leaf: &ConflictLeaf,
) -> Result<bool, Failure> {
    match leaf {
        ConflictLeaf::Symlink(_) => return Ok(true),
        ConflictLeaf::File(file) => {
            let metadata = std::fs::symlink_metadata(file)
                .map_err(|error| refuse(500, &format!("could not inspect the file: {error}")))?;
            if metadata.len() > MAX_CONFLICT_BYTES {
                return Ok(true);
            }
            let bytes = std::fs::read(file)
                .map_err(|error| refuse(500, &format!("could not read the file: {error}")))?;
            if bytes.contains(&0) || std::str::from_utf8(&bytes).is_err() {
                return Ok(true);
            }
        }
        ConflictLeaf::Missing => {}
    }
    for stage in 1..=3 {
        if stage_size(repo, stage, path)
            .await?
            .is_some_and(|size| size > MAX_CONFLICT_BYTES)
        {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The largest conflicted file the page edits as text. The save route takes a
/// body of twice this, and the read refuses a file over it.
const MAX_CONFLICT_BYTES: u64 = 4 * 1024 * 1024;

#[derive(serde::Deserialize)]
struct ConflictReadBody {
    project: String,
    path: String,
}

/// Answers the versions of a conflicted file, for the page's editor.
pub(super) async fn handle_conflict_read(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    let body = match read_route::<ConflictReadBody>(inner, headers, origin, request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    answer(read_conflict(inner, origin, &body).await)
}

async fn read_conflict(
    inner: &Inner,
    origin: Option<&str>,
    body: &ConflictReadBody,
) -> Result<Value, Failure> {
    let connection = open_connection(inner, origin, &body.project)?;
    let _hold = claim_connection(inner, &connection)?;
    let repo = require_connected(inner, &connection).await?;
    require_open_merge(&repo).await?;
    require_conflict(&repo, &body.path).await?;
    let leaf = conflict_leaf(&repo, &body.path)?;
    let (merged_bytes, revision) = conflict_revision(&repo, &body.path).await?;
    if matches!(&leaf, ConflictLeaf::Symlink(_)) {
        return Err(whole_file_only(
            409,
            "not-text",
            "This file is a symbolic link. Keep one side of it.",
            &revision,
        ));
    }
    let too_large = match &leaf {
        ConflictLeaf::File(path) => std::fs::symlink_metadata(path)
            .is_ok_and(|metadata| metadata.len() > MAX_CONFLICT_BYTES),
        _ => false,
    };
    if too_large {
        return Err(whole_file_only(
            413,
            "too-large",
            "This file is too large to edit here. Keep one side for the whole file.",
            &revision,
        ));
    }
    for stage in 1..=3 {
        if stage_size(&repo, stage, &body.path)
            .await?
            .is_some_and(|size| size > MAX_CONFLICT_BYTES)
        {
            return Err(whole_file_only(
                413,
                "too-large",
                "A version of this file is too large to edit here. Keep one side for the whole file.",
                &revision,
            ));
        }
    }
    let binary = || {
        whole_file_only(
            400,
            "binary",
            "This file is not text. Keep one side of it.",
            &revision,
        )
    };
    let text = |bytes: Option<Vec<u8>>| -> Result<Option<String>, Failure> {
        bytes
            .map(|bytes| {
                if bytes.contains(&0) {
                    return Err(binary());
                }
                String::from_utf8(bytes).map_err(|_| binary())
            })
            .transpose()
    };
    let base = text(stage_bytes(&repo, 1, &body.path).await?)?;
    let current = text(stage_bytes(&repo, 2, &body.path).await?)?;
    let incoming = text(stage_bytes(&repo, 3, &body.path).await?)?;
    let merged = text(merged_bytes)?.unwrap_or_default();
    Ok(json!({
        "path": body.path,
        "side": merge_side(&repo).await?,
        "base": base,
        "current": current,
        "incoming": incoming,
        "merged": merged,
        "revision": revision,
    }))
}

fn whole_file_only(status: u16, reason: &str, message: &str, revision: &str) -> Failure {
    (
        status,
        json!({
            "reason": reason,
            "error": message,
            "whole_file_only": true,
            "revision": revision,
        }),
    )
}

/// Binds a conflict edit to both its exact worktree bytes and merge commits.
async fn conflict_revision(repo: &Path, path: &str) -> Result<(Option<Vec<u8>>, String), Failure> {
    let merge = must(repo, Limit::Local, &["rev-parse", "HEAD", "MERGE_HEAD"]).await?;
    let pathspec = literal(path);
    let stages = run(
        repo,
        Limit::Local,
        &["ls-files", "-u", "-z", "--", pathspec.as_str()],
    )
    .await?;
    if !stages.success() {
        return Err(declined(&stages));
    }
    let leaf = conflict_leaf(repo, path)?;
    let (bytes, kind, content_digest) = match leaf {
        ConflictLeaf::File(file) => {
            let metadata = std::fs::symlink_metadata(&file)
                .map_err(|error| refuse(500, &format!("could not inspect the file: {error}")))?;
            if metadata.len() > MAX_CONFLICT_BYTES {
                let handle = std::fs::File::open(&file)
                    .map_err(|error| refuse(500, &format!("could not read the file: {error}")))?;
                let digest = Digest::of_reader(handle)
                    .map_err(|error| refuse(500, &format!("could not read the file: {error}")))?;
                (None, 1, digest.to_hex())
            } else {
                let bytes = std::fs::read(&file)
                    .map_err(|error| refuse(500, &format!("could not read the file: {error}")))?;
                let digest = Digest::of(&bytes).to_hex();
                (Some(bytes), 1, digest)
            }
        }
        ConflictLeaf::Symlink(link) => {
            let target = std::fs::read_link(link).map_err(|error| {
                refuse(500, &format!("could not read the symbolic link: {error}"))
            })?;
            (
                None,
                2,
                Digest::of(target.as_os_str().as_encoded_bytes()).to_hex(),
            )
        }
        ConflictLeaf::Missing => (None, 0, String::new()),
    };
    let mut identity = merge.text().into_bytes();
    identity.push(0);
    identity.extend_from_slice(&stages.stdout);
    identity.push(0);
    identity.extend_from_slice(path.as_bytes());
    identity.push(0);
    identity.push(kind);
    identity.extend_from_slice(content_digest.as_bytes());
    Ok((bytes, Digest::of(&identity).to_hex()))
}

async fn check_conflict_revision(
    repo: &Path,
    path: &str,
    expected: Option<&str>,
) -> Result<(), Failure> {
    let Some(expected) = expected else {
        return Ok(());
    };
    let (_, actual) = conflict_revision(repo, path).await?;
    if actual == expected {
        Ok(())
    } else {
        Err(refuse_because(
            409,
            "stale-conflict",
            "This file or merge changed after it was opened. Reopen the conflict and apply your choice again.",
        ))
    }
}

#[derive(serde::Deserialize)]
struct ConflictSaveBody {
    project: String,
    path: String,
    text: String,
    revision: String,
}

/// Whether a line of `text` looks like a conflict boundary.
fn has_markers(text: &str) -> bool {
    // A separator by itself can be a Markdown heading underline.
    text.lines()
        .any(|line| line.starts_with("<<<<<<<") || line.starts_with(">>>>>>>"))
}

/// Settles a conflicted file with the text the person wrote.
pub(super) async fn handle_conflict_save(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    let limit = 2 * MAX_CONFLICT_BYTES as usize + 4096;
    let body = match read_route_limited::<ConflictSaveBody>(inner, headers, origin, request, limit)
        .await
    {
        Ok(body) => body,
        Err(response) => return response,
    };
    answer(save_conflict(inner, origin, &body).await)
}

async fn save_conflict(
    inner: &Inner,
    origin: Option<&str>,
    body: &ConflictSaveBody,
) -> Result<Value, Failure> {
    let connection = open_connection(inner, origin, &body.project)?;
    let _hold = claim_connection(inner, &connection)?;
    let repo = require_connected(inner, &connection).await?;
    require_open_merge(&repo).await?;
    require_conflict(&repo, &body.path).await?;
    if !plain_worktree_file(&repo, &body.path) {
        return Err(not_text());
    }
    if has_markers(&body.text) {
        return Err(refuse_because(
            400,
            "markers",
            "The text still has conflict markers. Remove them first.",
        ));
    }
    let (_, revision) = conflict_revision(&repo, &body.path).await?;
    if revision != body.revision {
        return Err(refuse_because(
            409,
            "stale-conflict",
            "This file or merge changed after it was opened. Reopen the conflict and apply your edits again.",
        ));
    }
    replace_worktree_file(&repo, &body.path, body.text.as_bytes())?;
    must(&repo, Limit::Local, &["add", "--", &literal(&body.path)]).await?;
    status_of(inner, &connection).await
}

/// Replaces a worktree file atomically and preserves its mode when present.
pub(super) fn replace_worktree_file(
    repo: &Path,
    relative: &str,
    bytes: &[u8],
) -> Result<(), Failure> {
    let path = repo.join(relative);
    let permissions = match std::fs::metadata(&path) {
        Ok(metadata) => Some(metadata.permissions()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(refuse(500, &format!("could not inspect the file: {error}"))),
    };
    let mut replacement = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(repo))
        .map_err(|error| refuse(500, &format!("could not prepare the file: {error}")))?;
    if let Some(permissions) = permissions {
        replacement
            .as_file()
            .set_permissions(permissions)
            .map_err(|error| {
                refuse(
                    500,
                    &format!("could not preserve file permissions: {error}"),
                )
            })?;
    }
    std::io::Write::write_all(replacement.as_file_mut(), bytes)
        .map_err(|error| refuse(500, &format!("could not write the file: {error}")))?;
    replacement
        .persist(&path)
        .map_err(|error| refuse(500, &format!("could not replace the file: {error}")))?;
    Ok(())
}

pub(super) const IGNORE_FILE: &str = ".librepaperignore";
pub(super) const MAX_IGNORE_BYTES: usize = 4 * 1024 * 1024;

fn oversized_ignore() -> Failure {
    refuse(413, "The ignore file is too large.")
}

pub(super) fn validate_ignore_text(text: &str) -> Result<(), Failure> {
    if text.len() > MAX_IGNORE_BYTES {
        return Err(oversized_ignore());
    }
    if text.contains('\0') {
        return Err(not_text());
    }
    Ok(())
}

#[derive(serde::Deserialize)]
struct IgnoreSaveBody {
    project: String,
    text: String,
    revision: String,
}

pub(super) async fn handle_ignore_read(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    let body = match read_route::<ProjectOnly>(inner, headers, origin, request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    answer(connection_ignore(inner, origin, &body.project, None).await)
}

pub(super) async fn handle_ignore_save(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    let limit = 2 * MAX_IGNORE_BYTES + 4096;
    let body =
        match read_route_limited::<IgnoreSaveBody>(inner, headers, origin, request, limit).await {
            Ok(body) => body,
            Err(response) => return response,
        };
    let edit = Some((body.text.as_str(), body.revision.as_str()));
    answer(connection_ignore(inner, origin, &body.project, edit).await)
}

async fn ignore_revision(repo: &Path) -> Result<(String, String), Failure> {
    let branch = must(repo, Limit::Local, &["symbolic-ref", "--short", "HEAD"])
        .await?
        .text();
    let (present, text) = read_ignore_file(repo)?;
    let identity = format!("{}\0{branch}\0{present}\0{text}", repo.display());
    Ok((text, Digest::of(identity.as_bytes()).to_hex()))
}

pub(super) fn read_ignore_file(root: &Path) -> Result<(bool, String), Failure> {
    match conflict_leaf(root, IGNORE_FILE)? {
        ConflictLeaf::Missing => Ok((false, String::new())),
        ConflictLeaf::Symlink(_) => Err(not_text()),
        ConflictLeaf::File(file) => {
            let metadata = std::fs::metadata(&file)
                .map_err(|error| refuse(500, &format!("could not inspect the file: {error}")))?;
            if metadata.len() > MAX_IGNORE_BYTES as u64 {
                return Err(oversized_ignore());
            }
            let mut bytes = Vec::new();
            std::fs::File::open(file)
                .and_then(|file| {
                    file.take(MAX_IGNORE_BYTES as u64 + 1)
                        .read_to_end(&mut bytes)
                })
                .map_err(|error| refuse(500, &format!("could not read the file: {error}")))?;
            if bytes.len() > MAX_IGNORE_BYTES {
                return Err(oversized_ignore());
            }
            let text = String::from_utf8(bytes).map_err(|_| not_text())?;
            validate_ignore_text(&text)?;
            Ok((true, text))
        }
    }
}

async fn connection_ignore(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
    edit: Option<(&str, &str)>,
) -> Result<Value, Failure> {
    let connection = open_connection(inner, origin, project)?;
    let _hold = claim_connection(inner, &connection)?;
    let repo = require_connected(inner, &connection).await?;
    if edit.is_some() && open_merge(&connection, &repo).await? {
        return Err(merging(inner, &connection).await);
    }
    let (mut text, mut revision) = ignore_revision(&repo).await?;
    if let Some((new_text, expected)) = edit {
        if expected != revision {
            return Err(refuse_because(
                409,
                "stale-ignore",
                "The file or branch changed. Reopen the ignore file and apply your edits again.",
            ));
        }
        validate_ignore_text(new_text)?;
        if new_text != text {
            replace_worktree_file(&repo, IGNORE_FILE, new_text.as_bytes())?;
        }
        // A managed clone must be clean for the next transfer. Leave a person's
        // own index alone, and never push from the editor.
        if connection.local_root().is_none() && repo.join(IGNORE_FILE).exists() {
            must(&repo, Limit::Local, &["add", "-f", "--", IGNORE_FILE]).await?;
            let diff = ["diff", "--cached", "--name-only", "--", IGNORE_FILE];
            if !must(&repo, Limit::Local, &diff).await?.stdout.is_empty() {
                let commit = [
                    "commit",
                    "--only",
                    "-m",
                    "Update .librepaperignore",
                    "--",
                    IGNORE_FILE,
                ];
                must(&repo, Limit::Local, &commit).await?;
            }
        }
        (text, revision) = ignore_revision(&repo).await?;
    }
    Ok(json!({ "text": text, "revision": revision }))
}

/// Opens the repository's folder in the system file manager.
pub(super) async fn handle_reveal(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    let body = match read_route::<ProjectOnly>(inner, headers, origin, request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let opened = async {
        let connection = open_connection(inner, origin, &body.project)?;
        let repo = require_connected(inner, &connection).await?;
        super::run_dir::show_in_file_manager(&repo)
            .await
            .map_err(|error| refuse(500, &format!("could not open the folder: {error}")))?;
        Ok(json!({"ok": true}))
    };
    answer(opened.await)
}

/* ----------------------------------------------------- resolve a merge */

#[derive(serde::Deserialize)]
struct ResolveBody {
    project: String,
    path: String,
    keep: String,
    #[serde(default)]
    revision: Option<String>,
}

/// Keeps one side of the conflicting hunks of a file, `keep` naming `project`
/// or `repository` (by what the merge brought in) or `incoming` or `current`
/// (by git's names). The merge is committed by `connections/commit`. The
/// hunks that did not conflict keep both sides' changes. Older pages send
/// `project` or `repository` and expect the last resolution to commit the
/// merge, so those two commit it once no file is left in conflict.
pub(super) async fn handle_resolve(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    let body = match read_json_body::<ResolveBody>(request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    answer(resolve(inner, origin, &body).await)
}

async fn resolve(
    inner: &Inner,
    origin: Option<&str>,
    body: &ResolveBody,
) -> Result<Value, Failure> {
    let connection = open_connection(inner, origin, &body.project)?;
    let _hold = claim_connection(inner, &connection)?;
    let repo = require_connected(inner, &connection).await?;
    require_open_merge(&repo).await?;
    let keep = body.keep.as_str();
    if !matches!(keep, "project" | "repository" | "incoming" | "current") {
        return Err(refuse(
            400,
            "keep names the side to keep: incoming, current, project or repository",
        ));
    }
    require_conflict(&repo, &body.path).await?;
    let local = connection.local_root().is_some();
    let leaf = conflict_leaf(&repo, &body.path)?;
    if local && body.revision.is_none() {
        return Err(refuse_because(
            409,
            "conflict-revision-required",
            "Reopen the conflict before choosing a side so local edits are preserved.",
        ));
    }
    let expected = body.revision.as_deref();
    check_conflict_revision(&repo, &body.path, expected).await?;
    let whole_file_only = conflict_needs_whole_file(&repo, &body.path, &leaf).await?;
    let incoming = match keep {
        "incoming" => true,
        "current" => false,
        _ => keep == merge_side(&repo).await?,
    };
    let (flag, stage) = if incoming {
        ("--theirs", 3)
    } else {
        ("--ours", 2)
    };
    // The side that deleted the file has no entry at its stage.
    let present = stage_exists(&repo, stage, &body.path).await?;
    if !present {
        check_conflict_revision(&repo, &body.path, expected).await?;
        must(
            &repo,
            Limit::Local,
            &["rm", "-q", "--", &literal(&body.path)],
        )
        .await?;
    } else if whole_file_only
        || !merge_hunks(&connection, &repo, &body.path, incoming, expected).await?
    {
        // One side deleted the file, or it is not text: the whole file goes.
        check_conflict_revision(&repo, &body.path, expected).await?;
        let path = literal(&body.path);
        must(&repo, Limit::Local, &["checkout", flag, "--", &path]).await?;
        must(&repo, Limit::Local, &["add", "--", &path]).await?;
    }
    if matches!(keep, "project" | "repository") && conflicted_paths(&repo).await?.is_empty() {
        commit_settled(&repo).await?;
    }
    status_of(inner, &connection).await
}

/// Settles the conflicting hunks of `path` for one side and keeps every clean
/// hunk of both, as `git merge-file --ours` or `--theirs` does. Answers false
/// when the file cannot be merged that way: a side deleted it, or it is not
/// text, or its path is a symlink or leaves the worktree.
async fn merge_hunks(
    connection: &Connection,
    repo: &Path,
    path: &str,
    incoming: bool,
    expected_revision: Option<&str>,
) -> Result<bool, Failure> {
    if !plain_worktree_file(repo, path) {
        return Ok(false);
    }
    let (Some(current), Some(other)) = (
        stage_bytes(repo, 2, path).await?,
        stage_bytes(repo, 3, path).await?,
    ) else {
        return Ok(false);
    };
    let base = stage_bytes(repo, 1, path).await?.unwrap_or_default();
    if [current.as_slice(), other.as_slice(), base.as_slice()]
        .iter()
        .any(|bytes| bytes.contains(&0) || std::str::from_utf8(bytes).is_err())
    {
        return Ok(false);
    }
    let unwritable =
        |error: std::io::Error| refuse(500, &format!("could not prepare the merge: {error}"));
    let scratch = connection.dir.join(MERGE_SCRATCH);
    let _ = std::fs::remove_dir_all(&scratch);
    std::fs::create_dir_all(&scratch).map_err(unwritable)?;
    let files = [
        (scratch.join("current"), current),
        (scratch.join("base"), base),
        (scratch.join("other"), other),
    ];
    for (file, bytes) in &files {
        if let Err(error) = std::fs::write(file, bytes) {
            let _ = std::fs::remove_dir_all(&scratch);
            return Err(unwritable(error));
        }
    }
    let names: Vec<String> = files
        .iter()
        .map(|(file, _)| file.to_string_lossy().into_owned())
        .collect();
    let flag = if incoming { "--theirs" } else { "--ours" };
    let merged = run(
        repo,
        Limit::Local,
        &["merge-file", "-p", flag, &names[0], &names[1], &names[2]],
    )
    .await;
    let _ = std::fs::remove_dir_all(&scratch);
    let merged = merged?;
    if !merged.success() {
        return Err(declined(&merged));
    }
    check_conflict_revision(repo, path, expected_revision).await?;
    replace_worktree_file(repo, path, &merged.stdout)?;
    must(repo, Limit::Local, &["add", "--", &literal(path)]).await?;
    Ok(true)
}

/* ------------------------------------------------------------ disconnect */

/// Removes the connection's folder, and with it the clone and its state. A
/// local connection's repository is not in that folder and is left as it is.
pub(super) async fn handle_disconnect(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    let body = match read_json_body::<DisconnectBody>(request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    answer(disconnect(inner, origin, &body.project, body.unlink).await)
}

#[derive(serde::Deserialize)]
struct DisconnectBody {
    project: String,
    #[serde(default)]
    unlink: bool,
}

/// Removes the connection. With `unlink`, a local connection also deletes the
/// project's refs from the person's repository. A URL connection's clone is
/// deleted either way.
async fn disconnect(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
    unlink: bool,
) -> Result<Value, Failure> {
    let connection = open_connection(inner, origin, project)?;
    let _hold = claim_connection(inner, &connection)?;
    if let Some(root) = connection.local_root() {
        // The refs of a repository that was relinked to another project are
        // that project's, so they stay. The record is forgotten either way.
        if unlink
            && is_repository_top(&root).await?
            && matches!(linked_elsewhere(inner, &connection, &root), Ok(None))
        {
            refuse_pending_disconnect(&root, &inner.state_home).await?;
            unlink_refs(&root).await?;
        }
    } else if connection.dir.join(REPOSITORY).exists() {
        refuse_managed_clone_disconnect(inner, &connection).await?;
    }
    if let Err(error) = connection.forget() {
        return Err(refuse(
            500,
            &format!("could not remove the connection: {error}"),
        ));
    }
    status_of(inner, &connection).await
}

/// Refuses to discard a managed clone while it contains work that exists only
/// on this computer, including ignored files and commits on any local branch.
async fn refuse_managed_clone_disconnect(
    inner: &Inner,
    connection: &Connection,
) -> Result<(), Failure> {
    let repo = connection.repo();
    refuse_pending_disconnect(&repo, &inner.state_home).await?;
    // Preserve the established refusal order for work already present, and
    // repeat this check after the live query to catch edits made while it ran.
    refuse_managed_clone_worktree(&repo).await?;
    let url = require_remote_allowed(inner, connection).await?;
    let advertised = super::git::run_pinned(
        &repo,
        Limit::Transport,
        &url,
        &["ls-remote", "--heads", "--tags", "--", "@APPROVED_ORIGIN@"],
        &["ls-remote", "origin"],
    )
    .await?;
    if !advertised.success() {
        return Err(remote_failure(&advertised));
    }

    // Fetch the advertised object IDs directly, without writing FETCH_HEAD or
    // refs. A later query below means a moved or newly advertised tip that
    // was not fetched cannot be mistaken for a locally verified commit.
    let mut advertised_refs = std::collections::BTreeMap::<Vec<u8>, Vec<u8>>::new();
    for line in advertised.stdout.split(|byte| *byte == b'\n') {
        let Some(tab) = line.iter().position(|byte| *byte == b'\t') else {
            continue;
        };
        if tab == 0 || tab + 1 == line.len() {
            continue;
        }
        advertised_refs.insert(line[tab + 1..].to_vec(), line[..tab].to_vec());
    }
    let mut fetch_oids = std::collections::BTreeSet::<String>::new();
    for (name, oid) in &advertised_refs {
        if !(name.starts_with(b"refs/heads/") || name.starts_with(b"refs/tags/"))
            || name.ends_with(b"^{}")
        {
            continue;
        }
        if !matches!(oid.len(), 40 | 64) || !oid.iter().all(u8::is_ascii_hexdigit) {
            return Err(refuse(502, "The remote returned invalid ref data."));
        }
        fetch_oids.insert(String::from_utf8_lossy(oid).into_owned());
    }
    if !fetch_oids.is_empty() {
        let mut fetch_args = vec![
            "fetch",
            "--no-write-fetch-head",
            "--no-tags",
            "--",
            "@APPROVED_ORIGIN@",
        ];
        fetch_args.extend(fetch_oids.iter().map(String::as_str));
        let fetched = super::git::run_pinned(
            &repo,
            Limit::Transport,
            &url,
            &fetch_args,
            &["fetch", "origin"],
        )
        .await?;
        if !fetched.success() {
            return Err(remote_failure(&fetched));
        }
    }

    // Only use the validated tips if the remote still advertises them.
    let current = super::git::run_pinned(
        &repo,
        Limit::Transport,
        &url,
        &["ls-remote", "--heads", "--tags", "--", "@APPROVED_ORIGIN@"],
        &["ls-remote", "origin"],
    )
    .await?;
    if !current.success() {
        return Err(remote_failure(&current));
    }
    if current.stdout != advertised.stdout {
        return Err(refuse_because(
            409,
            "origin-changed",
            "The remote changed during the check. Try disconnecting again.",
        ));
    }
    let live = advertised_refs;

    let local_tags = must(
        &repo,
        Limit::Local,
        &[
            "for-each-ref",
            "--format=%(refname)%09%(objectname)",
            "refs/tags",
        ],
    )
    .await?;
    for line in local_tags.stdout.split(|byte| *byte == b'\n') {
        let Some(tab) = line.iter().position(|byte| *byte == b'\t') else {
            continue;
        };
        if tab == 0 || tab + 1 == line.len() {
            continue;
        }
        let name = &line[..tab];
        if live
            .get(name)
            .is_none_or(|oid| oid.as_slice() != &line[tab + 1..])
        {
            return Err(refuse_because(
                409,
                "unpublished-tags",
                "This repository has tags that are not published by the approved remote. Push or save them elsewhere before disconnecting.",
            ));
        }
    }

    let local_branches = must(
        &repo,
        Limit::Local,
        &["for-each-ref", "--format=%(objectname)", "refs/heads"],
    )
    .await?;
    let mut local_tips: Vec<String> = local_branches
        .stdout
        .split(|byte| *byte == b'\n')
        .filter(|oid| !oid.is_empty())
        .map(|oid| String::from_utf8_lossy(oid).into_owned())
        .collect();
    if !run(&repo, Limit::Local, &["symbolic-ref", "-q", "HEAD"])
        .await?
        .success()
    {
        let head = run(
            &repo,
            Limit::Local,
            &["rev-parse", "--verify", "--quiet", "HEAD"],
        )
        .await?;
        if head.success() && !head.stdout.is_empty() {
            local_tips.push(head.text());
        }
    }

    // These are the current advertised tips fetched above, not stale local
    // tracking refs. An unavailable tip makes rev-list fail closed below.
    let mut remote_tips = std::collections::BTreeSet::new();
    for (name, oid) in &live {
        if !(name.starts_with(b"refs/heads/") || name.starts_with(b"refs/tags/")) {
            continue;
        }
        remote_tips.insert(String::from_utf8_lossy(oid).into_owned());
    }

    if !local_tips.is_empty() {
        let mut revisions = vec!["rev-list", "--max-count=1"];
        revisions.extend(local_tips.iter().map(String::as_str));
        if !remote_tips.is_empty() {
            revisions.push("--not");
            revisions.extend(remote_tips.iter().map(String::as_str));
        }
        if !must(&repo, Limit::Local, &revisions)
            .await?
            .stdout
            .is_empty()
        {
            return Err(refuse_because(
                409,
                "unpublished-commits",
                "This repository has commits outside the refs published by the approved remote. Push them or save them elsewhere before disconnecting.",
            ));
        }
    }
    if !must(
        &repo,
        Limit::Local,
        &["for-each-ref", "--count=1", "refs/stash"],
    )
    .await?
    .stdout
    .is_empty()
    {
        return Err(refuse_because(
            409,
            "local-changes",
            "This repository has stashed changes. Save them elsewhere before disconnecting.",
        ));
    }

    refuse_managed_clone_worktree(&repo).await
}

/// Checks merge and worktree state, including ignored files.
async fn refuse_managed_clone_worktree(repo: &Path) -> Result<(), Failure> {
    if merge_in_progress(repo).await? {
        return Err(refuse_because(
            409,
            "open-merge",
            "This repository has an unfinished merge. Finish or abort it, then disconnect again.",
        ));
    }
    let changes = must(
        repo,
        Limit::Local,
        &[
            "status",
            "--porcelain",
            "--untracked-files=all",
            "--ignored=matching",
        ],
    )
    .await?;
    if !changes.stdout.is_empty() {
        return Err(refuse_because(
            409,
            "local-changes",
            "This repository has local or ignored files. Copy or commit anything you need, then disconnect again.",
        ));
    }
    let index = must(repo, Limit::Local, &["ls-files", "-v", "-z"]).await?;
    for entry in index.stdout.split(|byte| *byte == 0) {
        if entry.len() < 3 || entry[1] != b' ' {
            continue;
        }
        if entry[0] == b'h'
            || (matches!(entry[0], b's' | b'S') && tracked_worktree_path_exists(repo, &entry[2..]))
        {
            return Err(refuse_because(
                409,
                "local-changes",
                "This repository has local or ignored files. Copy or commit anything you need, then disconnect again.",
            ));
        }
    }
    Ok(())
}

/// Tests a Git path without following symlinks; unrepresentable or
/// inaccessible paths are treated as present so disconnect fails closed.
fn tracked_worktree_path_exists(repo: &Path, path: &[u8]) -> bool {
    let mut current = repo.to_path_buf();
    for part in path.split(|byte| *byte == b'/') {
        if part.is_empty() || part == b"." || part == b".." {
            return true;
        }
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStrExt;
            current.push(std::ffi::OsStr::from_bytes(part));
        }
        #[cfg(not(unix))]
        {
            let Ok(name) = std::str::from_utf8(part) else {
                return true;
            };
            if name.contains(['\\', ':']) {
                return true;
            }
            current.push(name);
        }
        match std::fs::symlink_metadata(&current) {
            Ok(metadata) if metadata.file_type().is_symlink() => return true,
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return false,
            Err(_) => return true,
        }
    }
    true
}

/// A local unlink drops the refs needed to resume an interrupted send.
pub(super) async fn refuse_pending_disconnect(
    repo: &Path,
    state_home: &Path,
) -> Result<(), Failure> {
    let state = store_for(repo, state_home)
        .load()
        .map_err(|error| failed(&error))?;
    if let Some(pending) = state.and_then(|state| state.pending) {
        let (status, mut body) = refuse_because(
            409,
            "pending",
            "A send to the project is still pending. Retry it before changing the connection.",
        );
        body["pending_id"] = json!(pending.request_key);
        return Err((status, body));
    }
    Ok(())
}

/* ----------------------------------------------------------- sign in */

/// Asks the project's site for a code, for the connection's own sign-in.
pub(super) async fn handle_login(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    let body = match read_json_body::<ProjectOnly>(request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let begun = async {
        let connection = open_connection(inner, origin, &body.project)?;
        begin_login(
            inner,
            origin,
            connection.link.site.clone(),
            &connection.owner(),
        )
        .await
    };
    answer(begun.await)
}

#[derive(serde::Deserialize)]
struct LoginCompleteBody {
    project: String,
    authorization_id: String,
}

/// Claims the token once the code is approved, and answers the status.
pub(super) async fn handle_login_complete(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    let body = match read_json_body::<LoginCompleteBody>(request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let finished = async {
        let connection = open_connection(inner, origin, &body.project)?;
        finish_login(inner, origin, &connection.owner(), &body.authorization_id).await?;
        status_of(inner, &connection).await
    };
    answer(finished.await)
}

#[cfg(test)]
pub(in crate::local::service) mod tests {
    use super::*;
    use crate::local::git;

    const PAGE: &str = "https://paper.example";
    const PROJECT: &str = "https://paper.example/docs/abc123";

    /// Whether this machine has a Git the routes accept. The tests that run
    /// Git return at once without one.
    pub(in crate::local::service) async fn git_ready() -> bool {
        matches!(git::locate().await, git::Found::Ready { .. })
    }

    /// Plain Git for test setup, away from the configuration of whoever runs
    /// the tests, with an identity that is not the project's. Answers the
    /// whole output, whatever the exit status.
    fn plain_git_output(dir: &Path, args: &[&str]) -> std::process::Output {
        let mut command = std::process::Command::new(git::find().expect("git"));
        command
            .arg("-C")
            .arg(dir)
            .args([
                "-c",
                "user.name=Other",
                "-c",
                "user.email=other@example.org",
            ])
            .args(args);
        for name in librepaper_base::git_env::ambient(false) {
            command.env_remove(name);
        }
        command
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env(
                "GIT_CONFIG_GLOBAL",
                if cfg!(windows) { "NUL" } else { "/dev/null" },
            )
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("LC_ALL", "C");
        command.output().expect("git runs")
    }

    /// Plain Git for test setup, which must succeed. Answers stdout.
    pub(in crate::local::service) fn plain_git(dir: &Path, args: &[&str]) -> String {
        let output = plain_git_output(dir, args);
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    }

    pub(in crate::local::service) fn text(path: &Path) -> &str {
        path.to_str().expect("a path that is text")
    }

    /// A bare repository whose `main` holds `main.tex`: the remote a
    /// connection clones.
    pub(in crate::local::service) fn bare_remote(scratch: &Path) -> PathBuf {
        let bare = scratch.join("paper.git");
        plain_git(scratch, &["init", "--bare", "-b", "main", "paper.git"]);
        let seed = scratch.join("seed");
        plain_git(scratch, &["clone", text(&bare), "seed"]);
        std::fs::write(seed.join("main.tex"), "hello\n").unwrap();
        plain_git(&seed, &["add", "-A"]);
        plain_git(&seed, &["commit", "-m", "First"]);
        plain_git(&seed, &["push", "origin", "main"]);
        bare
    }

    pub(in crate::local::service) struct Fixture {
        pub(in crate::local::service) inner: Arc<Inner>,
        pub(in crate::local::service) scratch: tempfile::TempDir,
        _state: tempfile::TempDir,
    }

    impl Fixture {
        pub(in crate::local::service) async fn new() -> Fixture {
            let state = tempfile::tempdir().unwrap();
            let inner = test_support::inner(state.path(), state.path()).await;
            Fixture {
                inner,
                scratch: tempfile::tempdir().unwrap(),
                _state: state,
            }
        }

        /// The connection of `PROJECT` on the page `PAGE`.
        pub(in crate::local::service) fn connection(&self, project: &str) -> Connection {
            let link = parse_link(project, Some(PAGE)).unwrap();
            Connection::open(&self.inner, link)
        }

        /// One request through the router, as the desktop shell sends it.
        async fn send(&self, method: Method, tail: &str, body: Option<Value>) -> (u16, Value) {
            self.send_from(PAGE, method, tail, body).await
        }

        async fn send_from(
            &self,
            origin: &str,
            method: Method,
            tail: &str,
            body: Option<Value>,
        ) -> (u16, Value) {
            let builder = Request::builder()
                .method(method)
                .uri(format!("{BASE_PATH}/{tail}"))
                .header("host", format!("127.0.0.1:{}", test_support::PORT))
                .header("x-librepaper-origin", origin)
                .header(
                    "authorization",
                    format!("Bearer {}", test_support::credential(&self.inner)),
                );
            let request = match body {
                Some(body) => builder
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string())),
                None => builder.body(Body::empty()),
            }
            .unwrap();
            let peer: SocketAddr = "127.0.0.1:12345".parse().unwrap();
            let reply = handle(
                axum::extract::State(self.inner.clone()),
                ConnectInfo(peer),
                request,
            )
            .await;
            read(reply).await
        }
    }

    async fn read(reply: Reply) -> (u16, Value) {
        let status = reply.status().as_u16();
        let bytes = axum::body::to_bytes(reply.into_body(), 1 << 20)
            .await
            .unwrap();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    #[tokio::test]
    async fn a_connection_lives_in_a_folder_named_by_its_project_address() {
        let fixture = Fixture::new().await;
        let connection = fixture.connection(PROJECT);
        let key =
            librepaper_base::digest::Digest::of(b"https://paper.example/docs/abc123").prefix(32);
        assert_eq!(connection.key, key);
        assert_eq!(connection.key.len(), 32);
        let folder = fixture.inner.state_home.join("connections").join(&key);
        assert_eq!(connection.dir, folder);
        assert_eq!(connection.repo(), folder.join("repo"));
        assert_ne!(
            fixture.connection("https://paper.example/docs/other").key,
            key
        );
        assert!(!connection.connected());
    }

    /// Answers every question the same way and keeps what it was asked.
    struct Answer {
        allow: bool,
        asked: std::sync::Mutex<Vec<String>>,
    }

    #[async_trait::async_trait]
    impl Approver for Answer {
        async fn approve(&self, question: &str) -> Result<bool, String> {
            self.asked.lock().unwrap().push(question.to_owned());
            Ok(self.allow)
        }
    }

    async fn asking(allow: bool) -> (Fixture, Arc<Answer>) {
        let approver = Arc::new(Answer {
            allow,
            asked: std::sync::Mutex::new(Vec::new()),
        });
        let state = tempfile::tempdir().unwrap();
        let inner = test_support::inner_asking(state.path(), state.path(), approver.clone()).await;
        let fixture = Fixture {
            inner,
            scratch: tempfile::tempdir().unwrap(),
            _state: state,
        };
        (fixture, approver)
    }

    #[tokio::test]
    async fn connecting_asks_about_the_remote_and_keeps_the_answer() {
        if !git_ready().await {
            return;
        }
        let (fixture, approver) = asking(true).await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let asked = approver.asked.lock().unwrap().clone();
        assert_eq!(asked.len(), 1, "{asked:?}");
        assert!(
            asked[0].contains(PROJECT) && asked[0].contains(text(&bare)),
            "{asked:?}"
        );
        let grants = RemoteGrants::new(&fixture.inner.state_home);
        assert!(grants.allows(PROJECT, text(&bare)));
        // Allowed remotes are not asked about on a later pull or push.
        assert!(require_remote_allowed(&fixture.inner, &connection)
            .await
            .is_ok());
    }

    #[tokio::test]
    async fn an_unapproved_effective_push_url_is_refused() {
        if !git_ready().await {
            return;
        }
        let (fixture, _) = asking(true).await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        plain_git(
            &connection.repo(),
            &[
                "config",
                "--add",
                "remote.origin.pushurl",
                "file:///tmp/unapproved-librepaper.git",
            ],
        );
        let (status, body) = require_remote_allowed(&fixture.inner, &connection)
            .await
            .unwrap_err();
        assert_eq!(
            (status, &body["reason"]),
            (403, &json!("remote-not-allowed"))
        );
    }

    #[tokio::test]
    async fn a_declined_remote_stores_nothing_and_runs_no_git() {
        let (fixture, approver) = asking(false).await;
        let connection = fixture.connection(PROJECT);
        // Nothing exists at this address, so any attempt to reach it would
        // fail as a network error and not as a refusal.
        let url = "https://127.0.0.1:1/never.git";
        let (status, body) = run_connect(&fixture.inner, &connection, url, false)
            .await
            .unwrap_err();
        assert_eq!(
            (status, &body["reason"]),
            (403, &json!("remote-not-allowed")),
            "{body}"
        );
        assert_eq!(approver.asked.lock().unwrap().len(), 1);
        assert!(!RemoteGrants::new(&fixture.inner.state_home).allows(PROJECT, url));
        assert!(!connection.dir.exists());
    }

    fn shell_asking(answer: Option<&str>) -> ShellAsk {
        ShellAsk {
            can_ask: true,
            answer: answer.map(str::to_owned),
        }
    }

    /// The id of the ask a refused shell request was given.
    fn ask_id(body: &Value) -> String {
        assert_eq!(body["reason"], json!("ask"), "{body}");
        body["ask"].as_str().unwrap().to_owned()
    }

    #[tokio::test]
    async fn a_shell_that_can_ask_is_asked_before_the_approver() {
        let (fixture, approver) = asking(true).await;
        let connection = fixture.connection(PROJECT);
        let url = "https://127.0.0.1:1/never.git";
        let (status, body) =
            run_connect_asking(&fixture.inner, &connection, url, false, &shell_asking(None))
                .await
                .unwrap_err();
        assert_eq!(status, 403, "{body}");
        let id = ask_id(&body);
        assert_eq!(id.len(), 32, "{id}");
        let question = body["question"].as_str().unwrap();
        assert!(question.contains(PROJECT), "{question}");
        assert!(!question.contains("Choose any folder"), "{question}");
        assert!(approver.asked.lock().unwrap().is_empty());
        assert!(!RemoteGrants::new(&fixture.inner.state_home).allows(PROJECT, url));
        assert!(!connection.dir.exists());
    }

    #[tokio::test]
    async fn an_answered_ask_connects_and_keeps_the_grant() {
        if !git_ready().await {
            return;
        }
        // The approver refuses, so only the answer can let this connect.
        let (fixture, approver) = asking(false).await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        let (_, body) = run_connect_asking(
            &fixture.inner,
            &connection,
            text(&bare),
            false,
            &shell_asking(None),
        )
        .await
        .unwrap_err();
        let id = ask_id(&body);
        let status = run_connect_asking(
            &fixture.inner,
            &connection,
            text(&bare),
            false,
            &shell_asking(Some(&id)),
        )
        .await
        .unwrap();
        assert_eq!(status["connected"], json!(true), "{status}");
        assert!(approver.asked.lock().unwrap().is_empty());
        assert!(RemoteGrants::new(&fixture.inner.state_home).allows(PROJECT, text(&bare)));
    }

    #[tokio::test]
    async fn an_ask_answers_only_its_own_remote() {
        let (fixture, _approver) = asking(true).await;
        let connection = fixture.connection(PROJECT);
        let first = "https://127.0.0.1:1/one.git";
        let other = "https://127.0.0.1:1/two.git";
        let (_, body) = run_connect_asking(
            &fixture.inner,
            &connection,
            first,
            false,
            &shell_asking(None),
        )
        .await
        .unwrap_err();
        let id = ask_id(&body);
        let (status, body) = run_connect_asking(
            &fixture.inner,
            &connection,
            other,
            false,
            &shell_asking(Some(&id)),
        )
        .await
        .unwrap_err();
        assert_eq!(status, 403, "{body}");
        ask_id(&body);
        assert!(!RemoteGrants::new(&fixture.inner.state_home).allows(PROJECT, other));
    }

    #[tokio::test]
    async fn an_expired_ask_is_refused_again() {
        let (fixture, _approver) = asking(true).await;
        let connection = fixture.connection(PROJECT);
        let url = "https://127.0.0.1:1/never.git";
        let (_, body) =
            run_connect_asking(&fixture.inner, &connection, url, false, &shell_asking(None))
                .await
                .unwrap_err();
        let id = ask_id(&body);
        fixture.inner.asks.lock().unwrap().insert(
            id.clone(),
            PendingAsk {
                project: PROJECT.to_owned(),
                url: url.to_owned(),
                expires: Instant::now() - Duration::from_secs(1),
            },
        );
        let (status, body) = run_connect_asking(
            &fixture.inner,
            &connection,
            url,
            false,
            &shell_asking(Some(&id)),
        )
        .await
        .unwrap_err();
        assert_eq!(status, 403, "{body}");
        ask_id(&body);
        assert!(!RemoteGrants::new(&fixture.inner.state_home).allows(PROJECT, url));
    }

    #[tokio::test]
    async fn without_a_shell_that_can_ask_the_approver_is_asked() {
        let (fixture, approver) = asking(false).await;
        let connection = fixture.connection(PROJECT);
        let url = "https://127.0.0.1:1/never.git";
        let (status, body) = run_connect_asking(
            &fixture.inner,
            &connection,
            url,
            false,
            &ShellAsk::default(),
        )
        .await
        .unwrap_err();
        assert_eq!(
            (status, &body["reason"]),
            (403, &json!("remote-not-allowed")),
            "{body}"
        );
        let asked = approver.asked.lock().unwrap().clone();
        assert_eq!(asked.len(), 1, "{asked:?}");
        assert!(asked[0].ends_with(CHOOSE_FOLDER_SUFFIX), "{asked:?}");
    }

    #[tokio::test]
    async fn fetch_and_push_on_an_ungranted_remote_are_refused() {
        if !git_ready().await {
            return;
        }
        let (fixture, approver) = asking(true).await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        std::fs::remove_dir_all(fixture.inner.state_home.join("remote-grants")).unwrap();
        for failure in [
            pull_from_repository(&fixture.inner, Some(PAGE), PROJECT)
                .await
                .unwrap_err(),
            push_to_repository(&fixture.inner, Some(PAGE), PROJECT)
                .await
                .unwrap_err(),
        ] {
            assert_eq!(
                (failure.0, &failure.1["reason"]),
                (403, &json!("remote-not-allowed")),
                "{}",
                failure.1
            );
        }
        // Later operations never ask.
        assert_eq!(approver.asked.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_grant_covers_one_site_one_project_and_one_remote() {
        let (fixture, _approver) = asking(true).await;
        let grants = RemoteGrants::new(&fixture.inner.state_home);
        let url = "https://github.com/o/r.git";
        grants.allow(PROJECT, url).unwrap();
        assert!(grants.allows(PROJECT, url));
        assert!(!grants.allows("https://other.example/docs/abc123", url));
        assert!(!grants.allows("https://paper.example/docs/other", url));
        assert!(!grants.allows(PROJECT, "https://github.com/o/other.git"));
    }

    #[tokio::test]
    async fn connecting_clones_the_repository_and_records_the_project() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);

        let status = run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        assert_eq!(status["connected"], json!(true), "{status}");
        assert_eq!(status["branch"], json!("main"), "{status}");
        assert_eq!(status["merging"], Value::Null);
        assert_eq!(status["url"], json!(text(&bare)));
        assert!(connection.repo().join("main.tex").exists());
        assert!(!connection.dir.join(PARTIAL).exists());

        let record: Record =
            serde_json::from_slice(&std::fs::read(connection.dir.join(RECORD)).unwrap()).unwrap();
        assert_eq!(record.project, PROJECT);
        assert_eq!(record.url.as_deref(), Some(text(&bare)));

        let store = store_for(&connection.repo(), &fixture.inner.state_home);
        assert_eq!(store.load().unwrap().unwrap().link.slug, "abc123");
        assert_eq!(
            plain_git(
                &connection.repo(),
                &["config", "--file", ".git/config", "user.email"]
            ),
            MERGE_EMAIL
        );

        let (status, body) = run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap_err();
        assert_eq!(
            (status, &body["reason"]),
            (409, &json!("connected")),
            "{body}"
        );

        // A token in an address is never shown back to the page.
        let record = Record {
            project: PROJECT.to_owned(),
            url: Some("https://ghp_secret@github.com/o/r.git".to_owned()),
            root: None,
        };
        std::fs::write(
            connection.dir.join(RECORD),
            serde_json::to_vec(&record).unwrap(),
        )
        .unwrap();
        let status = status_of(&fixture.inner, &connection).await.unwrap();
        assert_eq!(status["url"], json!("https://github.com/o/r.git"));
    }

    #[tokio::test]
    async fn an_empty_remote_has_nothing_to_pull_and_one_out_of_reach_says_so() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let scratch = fixture.scratch.path();
        plain_git(scratch, &["init", "--bare", "-b", "main", "empty.git"]);
        let empty = scratch.join("empty.git");
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&empty), false)
            .await
            .unwrap();

        let branch = super::super::git::branch_name(&connection.repo())
            .await
            .unwrap();
        let pulled = pull_remote_on_branch(&fixture.inner, &connection, &branch)
            .await
            .unwrap();
        assert_eq!(pulled["status"], json!("up-to-date"), "{pulled}");

        std::fs::remove_dir_all(&empty).unwrap();
        assert!(pull_remote_on_branch(&fixture.inner, &connection, &branch)
            .await
            .is_err());
    }

    #[tokio::test]
    async fn a_deleted_origin_branch_is_not_merged_from_tracking_or_recreated() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();

        plain_git(&bare, &["update-ref", "-d", "refs/heads/main"]);
        let branch = super::super::git::branch_name(&connection.repo())
            .await
            .unwrap();
        assert!(pull_remote_on_branch(&fixture.inner, &connection, &branch)
            .await
            .is_err());
        let url = require_remote_allowed(&fixture.inner, &connection)
            .await
            .unwrap();
        assert!(
            super::super::git::run_push_for_branch(&connection.repo(), &branch, &url)
                .await
                .is_err()
        );
        assert!(std::process::Command::new("git")
            .arg("--git-dir")
            .arg(&bare)
            .args(["show-ref", "--verify", "--quiet", "refs/heads/main"])
            .status()
            .unwrap()
            .code()
            .is_some_and(|code| code != 0));
    }

    #[tokio::test]
    async fn a_repository_linked_to_another_project_is_refused_and_leaves_no_folder() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        // A clone that keeps the state of another project, pushed as
        // LibrePaper pushes it.
        let seed = fixture.scratch.path().join("seed");
        let other = Link::parse("https://paper.example/docs/other").unwrap();
        store_for(&seed, &fixture.inner.state_home)
            .save(&State::new(other))
            .unwrap();
        plain_git(
            &seed,
            &["push", "origin", "refs/librepaper/*:refs/librepaper/*"],
        );

        let connection = fixture.connection(PROJECT);
        let (status, body) = run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap_err();
        assert_eq!((status, &body["reason"]), (409, &json!("linked")), "{body}");
        assert!(!connection.dir.exists());
    }

    #[tokio::test]
    async fn resolving_a_merge_keeps_the_chosen_side_and_the_commit_is_pressed_apart() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let repo = connection.repo();

        let body = ResolveBody {
            project: PROJECT.to_string(),
            path: "main.tex".to_string(),
            keep: "incoming".to_string(),
            revision: None,
        };
        let (status, failure) = resolve(&fixture.inner, Some(PAGE), &body)
            .await
            .unwrap_err();
        assert_eq!((status, &failure["reason"]), (409, &json!("not-merging")));

        // Two branches edit the same line, and the merge is left in conflict.
        std::fs::write(repo.join("main.tex"), "ours\n").unwrap();
        plain_git(&repo, &["commit", "-am", "Ours"]);
        plain_git(&repo, &["checkout", "-b", "side", "HEAD~1"]);
        std::fs::write(repo.join("main.tex"), "theirs\n").unwrap();
        plain_git(&repo, &["commit", "-am", "Theirs"]);
        plain_git(&repo, &["checkout", "main"]);
        assert!(!plain_git_output(&repo, &["merge", "side"]).status.success());

        let status = status_of(&fixture.inner, &connection).await.unwrap();
        assert_eq!(status["merging"]["side"], json!("repository"), "{status}");
        assert_eq!(
            status["merging"]["conflicts"],
            json!(["main.tex"]),
            "{status}"
        );
        assert_eq!(status["merging"]["ready"], json!(false), "{status}");
        assert_eq!(
            status["merging"]["hunks"],
            json!({"main.tex": 1}),
            "{status}"
        );

        // The commit is refused while a conflict is left.
        let (code, failure) = commit_merge(&fixture.inner, Some(PAGE), PROJECT)
            .await
            .unwrap_err();
        assert_eq!((code, &failure["reason"]), (409, &json!("conflicts")));
        assert_eq!(failure["paths"], json!(["main.tex"]));

        // Settling the last file leaves the merge open and ready.
        let status = resolve(&fixture.inner, Some(PAGE), &body).await.unwrap();
        assert_eq!(status["merging"]["ready"], json!(true), "{status}");
        assert_eq!(status["merging"]["conflicts"], json!([]), "{status}");
        assert!(repo.join(".git/MERGE_HEAD").exists());
        assert_eq!(
            std::fs::read_to_string(repo.join("main.tex")).unwrap(),
            "theirs\n"
        );

        let committed = activity::recorded(
            &fixture.inner,
            Some(PAGE),
            PROJECT,
            "commit",
            commit_merge(&fixture.inner, Some(PAGE), PROJECT),
        )
        .await
        .unwrap();
        assert_eq!(committed["merging"], Value::Null, "{committed}");
        assert!(!repo.join(".git/MERGE_HEAD").exists());
        let (code, failure) = commit_merge(&fixture.inner, Some(PAGE), PROJECT)
            .await
            .unwrap_err();
        assert_eq!((code, &failure["reason"]), (409, &json!("not-merging")));
        let logged = activity::entries(&connection.dir);
        assert_eq!(logged[0]["action"], json!("commit"));
        assert_eq!(logged[0]["ok"], json!(true));
        assert_eq!(
            plain_git(&repo, &["log", "-1", "--format=%s"]),
            "Merge branch 'side'"
        );
    }

    #[tokio::test]
    async fn a_merge_whose_commit_failed_stays_open_until_commit_succeeds() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let repo = connection.repo();
        std::fs::write(repo.join("main.tex"), "ours\n").unwrap();
        plain_git(&repo, &["commit", "-am", "Ours"]);
        plain_git(&repo, &["checkout", "-b", "side", "HEAD~1"]);
        std::fs::write(repo.join("main.tex"), "theirs\n").unwrap();
        plain_git(&repo, &["commit", "-am", "Theirs"]);
        plain_git(&repo, &["checkout", "main"]);
        assert!(!plain_git_output(&repo, &["merge", "side"]).status.success());

        // A hook refuses the commit that settles the last file.
        let hook = repo.join(".git/hooks/commit-msg");
        std::fs::write(&hook, "#!/bin/sh\necho refused >&2\nexit 1\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let body = ResolveBody {
            project: PROJECT.to_string(),
            path: "main.tex".to_string(),
            keep: "incoming".to_string(),
            revision: None,
        };
        resolve(&fixture.inner, Some(PAGE), &body).await.unwrap();
        assert!(commit_merge(&fixture.inner, Some(PAGE), PROJECT)
            .await
            .is_err());
        assert!(repo.join(".git/MERGE_HEAD").exists());

        // A settled merge that is not committed refuses the transfers.
        let (code, failure) = pull_from_project(&fixture.inner, Some(PAGE), PROJECT)
            .await
            .unwrap_err();
        assert_eq!((code, &failure["reason"]), (409, &json!("merging")));

        std::fs::remove_file(&hook).unwrap();
        commit_merge(&fixture.inner, Some(PAGE), PROJECT)
            .await
            .unwrap();
        assert!(!repo.join(".git/MERGE_HEAD").exists());
        let status = status_of(&fixture.inner, &connection).await.unwrap();
        assert_eq!(status["merging"], Value::Null, "{status}");
    }

    #[tokio::test]
    async fn disconnecting_removes_the_connection_folder() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        assert!(connection.connected());

        let status = disconnect(&fixture.inner, Some(PAGE), PROJECT, false)
            .await
            .unwrap();
        assert_eq!(status["connected"], json!(false), "{status}");
        assert!(!connection.dir.exists());
        let status = disconnect(&fixture.inner, Some(PAGE), PROJECT, false)
            .await
            .unwrap();
        assert_eq!(status["connected"], json!(false), "{status}");
    }

    #[tokio::test]
    async fn disconnect_keeps_a_managed_clone_with_uncommitted_work() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let repo = connection.repo();
        std::fs::write(repo.join("main.tex"), "local changes\n").unwrap();

        let (status, failure) = disconnect(&fixture.inner, Some(PAGE), PROJECT, false)
            .await
            .unwrap_err();
        assert_eq!(
            (status, &failure["reason"]),
            (409, &json!("local-changes")),
            "{failure}"
        );
        assert!(connection.connected());
        assert_eq!(
            std::fs::read_to_string(repo.join("main.tex")).unwrap(),
            "local changes\n"
        );

        plain_git(&repo, &["checkout", "--", "main.tex"]);
        std::fs::write(repo.join(".git/info/exclude"), "local-only.tex\n").unwrap();
        std::fs::write(repo.join("local-only.tex"), "ignored local copy\n").unwrap();
        let (status, failure) = disconnect(&fixture.inner, Some(PAGE), PROJECT, false)
            .await
            .unwrap_err();
        assert_eq!(
            (status, &failure["reason"]),
            (409, &json!("local-changes")),
            "{failure}"
        );
        assert!(repo.join("local-only.tex").exists());
        std::fs::remove_file(repo.join("local-only.tex")).unwrap();
        std::fs::remove_file(repo.join(".git/info/exclude")).unwrap();
        std::fs::write(repo.join("local-only.tex"), "unpublished commit\n").unwrap();
        plain_git(&repo, &["add", "local-only.tex"]);
        plain_git(&repo, &["commit", "-m", "Keep this local commit"]);
        let (status, failure) = disconnect(&fixture.inner, Some(PAGE), PROJECT, false)
            .await
            .unwrap_err();
        assert_eq!(
            (status, &failure["reason"]),
            (409, &json!("unpublished-commits")),
            "{failure}"
        );
        assert!(connection.connected());
        assert_eq!(
            plain_git(&repo, &["log", "-1", "--format=%s"]),
            "Keep this local commit"
        );
    }

    #[tokio::test]
    async fn disconnect_keeps_a_managed_clone_with_assume_unchanged_edits() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let repo = connection.repo();
        plain_git(&repo, &["update-index", "--assume-unchanged", "main.tex"]);
        std::fs::write(repo.join("main.tex"), "hidden local edit\n").unwrap();

        let (status, failure) = disconnect(&fixture.inner, Some(PAGE), PROJECT, false)
            .await
            .unwrap_err();
        assert_eq!(
            (status, &failure["reason"]),
            (409, &json!("local-changes")),
            "{failure}"
        );
        assert!(connection.connected());
        assert_eq!(
            std::fs::read_to_string(repo.join("main.tex")).unwrap(),
            "hidden local edit\n"
        );
    }

    #[tokio::test]
    async fn disconnect_keeps_commits_from_a_branch_deleted_on_the_approved_remote() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let repo = connection.repo();
        plain_git(&repo, &["checkout", "-b", "topic"]);
        std::fs::write(repo.join("topic.tex"), "local topic\n").unwrap();
        plain_git(&repo, &["add", "topic.tex"]);
        plain_git(&repo, &["commit", "-m", "Topic work"]);
        plain_git(&repo, &["push", "-u", "origin", "topic"]);
        plain_git(&repo, &["fetch", "origin"]);
        plain_git(&bare, &["update-ref", "-d", "refs/heads/topic"]);

        let (status, failure) = disconnect(&fixture.inner, Some(PAGE), PROJECT, false)
            .await
            .unwrap_err();
        assert_eq!(
            (status, &failure["reason"]),
            (409, &json!("unpublished-commits")),
            "{failure}"
        );
        assert!(connection.connected());
        assert!(repo.join("topic.tex").exists());
    }

    #[tokio::test]
    async fn disconnect_keeps_unpublished_tags() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let repo = connection.repo();
        plain_git(&repo, &["tag", "local-release"]);

        let (status, failure) = disconnect(&fixture.inner, Some(PAGE), PROJECT, false)
            .await
            .unwrap_err();
        assert_eq!(
            (status, &failure["reason"]),
            (409, &json!("unpublished-tags")),
            "{failure}"
        );
        assert!(connection.connected());
        assert_eq!(
            plain_git(&repo, &["tag", "--list", "local-release"]),
            "local-release"
        );
    }

    #[tokio::test]
    async fn disconnect_accepts_a_commit_published_only_by_a_peeled_remote_tag() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let repo = connection.repo();
        plain_git(&repo, &["tag", "-a", "release", "-m", "Release"]);
        plain_git(&repo, &["push", "origin", "refs/tags/release"]);
        plain_git(&bare, &["update-ref", "-d", "refs/heads/main"]);

        let status = disconnect(&fixture.inner, Some(PAGE), PROJECT, false)
            .await
            .unwrap();
        assert_eq!(status["connected"], json!(false), "{status}");
        assert!(!connection.dir.exists());
    }

    #[tokio::test]
    async fn disconnect_accepts_a_collaborator_advance_without_moving_tracking_refs() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let repo = connection.repo();
        let old_tracking = plain_git(&repo, &["rev-parse", "refs/remotes/origin/main"]);
        let collaborator = fixture.scratch.path().join("collaborator");
        plain_git(
            fixture.scratch.path(),
            &["clone", text(&bare), "collaborator"],
        );
        std::fs::write(collaborator.join("main.tex"), "collaborator advance\n").unwrap();
        plain_git(&collaborator, &["commit", "-am", "Collaborator advance"]);
        plain_git(&collaborator, &["push", "origin", "main"]);

        refuse_managed_clone_disconnect(&fixture.inner, &connection)
            .await
            .unwrap();
        assert_eq!(
            plain_git(&repo, &["rev-parse", "refs/remotes/origin/main"]),
            old_tracking,
            "the guard fetches objects without moving tracking refs"
        );
        let status = disconnect(&fixture.inner, Some(PAGE), PROJECT, false)
            .await
            .unwrap();
        assert_eq!(status["connected"], json!(false), "{status}");
    }

    #[tokio::test]
    async fn disconnect_keeps_commits_on_a_detached_head() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let repo = connection.repo();
        plain_git(&repo, &["checkout", "--detach"]);
        std::fs::write(repo.join("main.tex"), "detached work\n").unwrap();
        plain_git(&repo, &["commit", "-am", "Detached work"]);

        let (status, failure) = disconnect(&fixture.inner, Some(PAGE), PROJECT, false)
            .await
            .unwrap_err();
        assert_eq!(
            (status, &failure["reason"]),
            (409, &json!("unpublished-commits")),
            "{failure}"
        );
        assert!(connection.connected());
        assert_eq!(
            plain_git(&repo, &["log", "-1", "--format=%s"]),
            "Detached work"
        );
    }

    #[tokio::test]
    async fn disconnect_keeps_a_managed_clone_with_an_open_merge() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let repo = connection.repo();
        std::fs::write(repo.join("main.tex"), "ours\n").unwrap();
        plain_git(&repo, &["commit", "-am", "Ours"]);
        plain_git(&repo, &["checkout", "-b", "side", "HEAD~1"]);
        std::fs::write(repo.join("main.tex"), "theirs\n").unwrap();
        plain_git(&repo, &["commit", "-am", "Theirs"]);
        plain_git(&repo, &["checkout", "main"]);
        assert!(!plain_git_output(&repo, &["merge", "side"]).status.success());

        let (status, failure) = disconnect(&fixture.inner, Some(PAGE), PROJECT, false)
            .await
            .unwrap_err();
        assert_eq!(
            (status, &failure["reason"]),
            (409, &json!("open-merge")),
            "{failure}"
        );
        assert!(connection.connected());
        assert!(repo.join(".git/MERGE_HEAD").exists());
    }

    #[tokio::test]
    async fn a_second_operation_on_a_connection_waits_for_the_first() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let running = fixture.inner.connections.claim(&connection.key).unwrap();

        let (status, body) = disconnect(&fixture.inner, Some(PAGE), PROJECT, false)
            .await
            .unwrap_err();
        assert_eq!((status, &body["reason"]), (409, &json!("busy")), "{body}");
        assert!(connection.connected());

        drop(running);
        disconnect(&fixture.inner, Some(PAGE), PROJECT, false)
            .await
            .unwrap();
        assert!(!connection.connected());
    }

    #[tokio::test]
    async fn the_router_dispatches_the_connection_routes() {
        let fixture = Fixture::new().await;
        let (status, body) = fixture
            .send(Method::GET, &format!("connections?project={PROJECT}"), None)
            .await;
        assert_eq!((status, &body["connected"]), (200, &json!(false)), "{body}");

        let (status, body) = fixture
            .send(
                Method::POST,
                "connections/disconnect",
                Some(json!({"project": PROJECT})),
            )
            .await;
        assert_eq!((status, &body["connected"]), (200, &json!(false)), "{body}");

        let project = json!({"project": PROJECT});
        for (path, body) in [
            ("connections/pull", project.clone()),
            ("connections/push", project.clone()),
            (
                "connections/resolve",
                json!({"project": PROJECT, "path": "a.txt", "keep": "project"}),
            ),
        ] {
            let (status, reply) = fixture.send(Method::POST, path, Some(body)).await;
            assert_eq!(
                (status, &reply["reason"]),
                (409, &json!("not-connected")),
                "{path}: {reply}"
            );
        }

        for path in [
            "connections",
            "connections/local",
            "connections/local/choose",
            "connections/login",
            "connections/login/complete",
        ] {
            let (status, _) = fixture.send(Method::POST, path, Some(json!({}))).await;
            assert_ne!(status, 404, "{path}");
        }
        let (status, _) = fixture.send(Method::POST, "connections/other", None).await;
        assert_eq!(status, 404);
    }

    #[tokio::test]
    async fn a_pending_push_stops_both_transfers_with_the_reason_pending() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        credentials::store_token_at(&fixture.inner.state_home, PAGE, "lp_token").unwrap();
        let store = store_for(&connection.repo(), &fixture.inner.state_home);
        let mut state = store.load().unwrap().unwrap();
        state.pending = Some(librepaper_sync::PendingPush {
            request_key: "key".into(),
            actor: "actor".into(),
            request: json!({}),
            upsert_files: Default::default(),
            deleted_paths: Vec::new(),
            commit: None,
        });
        store.save(&state).unwrap();

        let project = json!({"project": PROJECT});
        for path in ["connections/pull", "connections/push"] {
            let (status, body) = fixture
                .send(Method::POST, path, Some(project.clone()))
                .await;
            assert_eq!(
                (status, &body["reason"]),
                (409, &json!("pending")),
                "{path}: {body}"
            );
        }
    }

    #[tokio::test]
    async fn retrying_needs_a_connection() {
        let fixture = Fixture::new().await;
        let (status, body) = fixture
            .send(
                Method::POST,
                "connections/retry",
                Some(json!({"project": PROJECT})),
            )
            .await;
        assert_eq!(
            (status, &body["reason"]),
            (409, &json!("not-connected")),
            "{body}"
        );
    }

    /* ------------------------------------------------- local connections */

    /// A repository of the person's own on `main`, with one commit and an
    /// identity, as a merge made in it needs.
    pub(in crate::local::service) fn local_repository(scratch: &Path) -> PathBuf {
        let repo = scratch.join("mine");
        plain_git(scratch, &["init", "-b", "main", "mine"]);
        plain_git(&repo, &["config", "user.name", "Me"]);
        plain_git(&repo, &["config", "user.email", "me@example.org"]);
        std::fs::write(repo.join("main.tex"), "hello\n").unwrap();
        plain_git(&repo, &["add", "-A"]);
        plain_git(&repo, &["commit", "-m", "First"]);
        repo.canonicalize().unwrap()
    }

    /// Everything in a repository a connection must leave alone: its files,
    /// HEAD, config and refs. The refs under `refs/librepaper/` are left out
    /// unless `with_state` is true.
    fn snapshot(repo: &Path, with_state: bool) -> String {
        let mut names: Vec<String> = std::fs::read_dir(repo)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name != ".git")
            .collect();
        names.sort();
        let mut out = String::new();
        for name in names {
            let bytes = std::fs::read(repo.join(&name)).unwrap();
            out.push_str(&format!("{name}={bytes:?}\n"));
        }
        out.push_str(&std::fs::read_to_string(repo.join(".git/HEAD")).unwrap());
        out.push_str(&std::fs::read_to_string(repo.join(".git/config")).unwrap());
        for line in plain_git(repo, &["for-each-ref"]).lines() {
            if with_state || !line.contains("refs/librepaper/") {
                out.push_str(line);
                out.push('\n');
            }
        }
        out
    }

    use librepaper_base::digest::Digest;
    use librepaper_document::document::projection::{
        Entry, HeadSnapshot, Projection, VersionSnapshot,
    };

    type Tree = std::collections::BTreeMap<String, String>;

    #[derive(Default)]
    struct SiteData {
        versions: Vec<(i64, Tree)>,
        current: Tree,
        posted: usize,
        last_post: String,
    }

    /// A project server that holds one named version and answers the reads
    /// and the source change that pull and push make.
    pub(in crate::local::service) struct Site {
        pub(in crate::local::service) url: String,
        data: Arc<std::sync::Mutex<SiteData>>,
        task: tokio::task::JoinHandle<()>,
    }

    impl Site {
        pub(in crate::local::service) async fn start(files: &[(&str, &str)]) -> Site {
            let tree: Tree = files
                .iter()
                .map(|(path, text)| (path.to_string(), text.to_string()))
                .collect();
            let data = Arc::new(std::sync::Mutex::new(SiteData {
                versions: vec![(1, tree.clone())],
                current: tree,
                posted: 0,
                last_post: String::new(),
            }));
            let app = axum::Router::new()
                .fallback(site_reply)
                .with_state(data.clone());
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            let task = tokio::spawn(async move {
                axum::serve(listener, app).await.unwrap();
            });
            Site { url, data, task }
        }

        pub(in crate::local::service) fn project(&self) -> String {
            format!("{}/docs/paper", self.url)
        }

        pub(in crate::local::service) fn posted(&self) -> usize {
            self.data.lock().unwrap().posted
        }

        /// The body of the last version the project received.
        pub(in crate::local::service) fn last_post(&self) -> String {
            self.data.lock().unwrap().last_post.clone()
        }

        /// Makes `files` the project's newest named version, as an edit made in
        /// the project would.
        pub(in crate::local::service) fn publish(&self, files: &[(&str, &str)]) {
            let tree: Tree = files
                .iter()
                .map(|(path, text)| (path.to_string(), text.to_string()))
                .collect();
            let mut data = self.data.lock().unwrap();
            let sequence = data.versions.len() as i64 + 1;
            data.versions.push((sequence, tree.clone()));
            data.current = tree;
        }
    }

    impl Drop for Site {
        fn drop(&mut self) {
            self.task.abort();
        }
    }

    async fn site_reply(
        axum::extract::State(data): axum::extract::State<Arc<std::sync::Mutex<SiteData>>>,
        method: Method,
        uri: axum::http::Uri,
        body: axum::body::Bytes,
    ) -> (StatusCode, axum::Json<Value>) {
        let mut data = data.lock().unwrap();
        let path = uri.path().to_owned();
        if method == Method::POST && path.ends_with("/source-change") {
            data.last_post = String::from_utf8_lossy(&body).into_owned();
        }
        let projection = |tree: &Tree| Projection {
            files: tree
                .iter()
                .map(|(path, text)| {
                    let entry = Entry {
                        kind: "text".into(),
                        id: String::new(),
                        digest: Digest::of(text.as_bytes()).to_hex(),
                        bytes: text.len() as u64,
                    };
                    (path.clone(), entry)
                })
                .collect(),
            diagnostics: Vec::new(),
        };
        let found = |body: Value| (StatusCode::OK, axum::Json(body));
        if method == Method::POST && path.ends_with("/source-change") {
            data.posted += 1;
            return found(json!({"label": {"sha": "sha-2", "sequence": 2}}));
        }
        if path == "/api/config" {
            return found(json!({}));
        }
        if path.ends_with("/history") {
            let after = uri
                .query()
                .unwrap_or("")
                .split('&')
                .find_map(|pair| pair.strip_prefix("after=")?.parse::<i64>().ok());
            let labels: Vec<Value> = data
                .versions
                .iter()
                .rev()
                .filter(|(sequence, _)| after.is_none_or(|after| *sequence < after))
                .map(|(sequence, _)| {
                    json!({
                        "sha": format!("sha-{sequence}"),
                        "sequence": sequence,
                        "by": "Bob",
                        "label": format!("Version {sequence}"),
                    })
                })
                .collect();
            return found(json!({"labels": labels, "next_cursor": null, "head": "h1"}));
        }
        if let Some((_, sha)) = path.split_once("/history/") {
            let version = data
                .versions
                .iter()
                .find(|(sequence, _)| format!("sha-{sequence}") == sha);
            return match version {
                Some((_, files)) => {
                    let tree = projection(files);
                    let version = VersionSnapshot {
                        sha: sha.to_string(),
                        tree_sha: tree.digest().to_hex(),
                        storage_id: String::new(),
                        at: String::new(),
                        by: String::new(),
                        label: None,
                        reason: String::new(),
                        source_format: String::new(),
                        files: tree.files,
                        texts: files.clone(),
                        retained: Default::default(),
                    };
                    found(serde_json::to_value(version).unwrap())
                }
                None => (
                    StatusCode::NOT_FOUND,
                    axum::Json(json!({"error": "no such version"})),
                ),
            };
        }
        if path.ends_with("/project") {
            let tree = projection(&data.current);
            let head = HeadSnapshot {
                project_digest: tree.digest().to_hex(),
                tree,
                texts: data.current.clone(),
                retained: Default::default(),
            };
            return found(serde_json::to_value(head).unwrap());
        }
        (
            StatusCode::NOT_FOUND,
            axum::Json(json!({"error": "no such route"})),
        )
    }

    impl Fixture {
        /// The connection to the project on `site`, signed in to it.
        pub(in crate::local::service) fn connection_on(&self, site: &Site) -> Connection {
            let link = parse_link(&site.project(), Some(&site.url)).unwrap();
            credentials::store_token_at(&self.inner.state_home, &site.url, "lp_token").unwrap();
            Connection::open(&self.inner, link)
        }
    }

    #[tokio::test]
    async fn connecting_a_local_repository_records_it_and_changes_nothing_else() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        let before = snapshot(&repo, false);

        let status = connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();
        assert_eq!(status["connected"], json!(true), "{status}");
        assert_eq!(status["local"], json!(true), "{status}");
        assert_eq!(status["path"], json!(display_path(&repo)), "{status}");
        assert_eq!(status["branch"], json!("main"), "{status}");
        assert_eq!(status["merging"], Value::Null, "{status}");
        assert!(status.get("url").is_none(), "{status}");
        assert_eq!(connection.repo(), repo);
        assert!(connection.connected());
        assert!(!connection.dir.join(REPOSITORY).exists());

        let record: Record =
            serde_json::from_slice(&std::fs::read(connection.dir.join(RECORD)).unwrap()).unwrap();
        assert_eq!(record.project, PROJECT);
        assert_eq!(record.url, None);
        assert_eq!(record.root.as_deref(), Some(repo.as_path()));

        let state = store_for(&repo, &fixture.inner.state_home)
            .load()
            .unwrap()
            .unwrap();
        assert_eq!(state.link.slug, "abc123");
        assert_eq!(state.branch.as_deref(), Some("main"));
        assert_eq!(snapshot(&repo, false), before);

        let (status, body) = connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap_err();
        assert_eq!(
            (status, &body["reason"]),
            (409, &json!("connected")),
            "{body}"
        );
    }

    #[tokio::test]
    async fn a_local_repository_that_cannot_be_used_is_refused() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let scratch = fixture.scratch.path();
        let repo = local_repository(scratch);
        let connection = fixture.connection(PROJECT);
        let refused = |why: &'static str, status: u16| {
            move |(code, body): Failure| {
                assert_eq!((code, &body["reason"]), (status, &json!(why)), "{body}");
            }
        };

        let plain = scratch.join("plain");
        std::fs::create_dir(&plain).unwrap();
        let failure = connect_local(&fixture.inner, &connection, &plain, false)
            .await
            .unwrap_err();
        refused("not-repository", 400)(failure);

        let sub = repo.join("figures");
        std::fs::create_dir(&sub).unwrap();
        let failure = connect_local(&fixture.inner, &connection, &sub, false)
            .await
            .unwrap_err();
        refused("not-repository", 400)(failure);

        plain_git(scratch, &["init", "--bare", "-b", "main", "bare.git"]);
        let failure = connect_local(
            &fixture.inner,
            &connection,
            &scratch.join("bare.git"),
            false,
        )
        .await
        .unwrap_err();
        refused("not-repository", 400)(failure);

        let failure = connect_local(&fixture.inner, &connection, &scratch.join("nowhere"), false)
            .await
            .unwrap_err();
        refused("not-repository", 400)(failure);

        let other = Link::parse("https://paper.example/docs/other").unwrap();
        store_for(&repo, &fixture.inner.state_home)
            .save(&State::new(other))
            .unwrap();
        let failure = connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap_err();
        refused("linked", 409)(failure);
        assert!(!connection.connected());
        assert!(!connection.dir.exists());

        std::fs::create_dir(scratch.join("second")).unwrap();
        let detached = local_repository(&scratch.join("second"));
        plain_git(&detached, &["checkout", "--detach"]);
        let failure = connect_local(&fixture.inner, &connection, &detached, false)
            .await
            .unwrap_err();
        refused("detached", 409)(failure);
        assert!(!connection.connected());
    }

    #[tokio::test]
    async fn a_typed_path_must_be_absolute_and_an_existing_folder() {
        let fixture = Fixture::new().await;
        let scratch = fixture.scratch.path();
        let connection = fixture.connection(PROJECT);

        let (status, body) = fixture
            .send(
                Method::POST,
                "connections/local",
                Some(json!({"project": PROJECT, "path": "relative/folder"})),
            )
            .await;
        assert_eq!(
            (status, &body["reason"]),
            (400, &json!("not-absolute")),
            "{body}"
        );

        let (status, body) = fixture
            .send(
                Method::POST,
                "connections/local",
                Some(json!({"project": PROJECT, "path": text(&scratch.join("nowhere"))})),
            )
            .await;
        assert_eq!(
            (status, &body["reason"]),
            (400, &json!("missing")),
            "{body}"
        );
        assert!(!connection.connected());
    }

    #[tokio::test]
    async fn a_picked_folder_that_is_not_a_repository_is_refused_without_a_dialog() {
        let fixture = Fixture::new().await;
        let plain = fixture.scratch.path().join("plain");
        std::fs::create_dir(&plain).unwrap();
        let plain = plain.canonicalize().unwrap();
        let connection = fixture.connection(PROJECT);
        fixture
            .inner
            .picked
            .lock()
            .await
            .insert(connection.key.clone(), plain.clone());

        let (status, body) = fixture
            .send(
                Method::POST,
                "connections/local",
                Some(json!({"project": PROJECT, "path": text(&plain)})),
            )
            .await;
        assert_eq!(
            (status, &body["reason"]),
            (400, &json!("not-repository")),
            "{body}"
        );
        assert!(!connection.connected());
        assert!(!fixture
            .inner
            .picked
            .lock()
            .await
            .contains_key(&connection.key));
    }

    #[tokio::test]
    async fn a_picked_repository_connects_by_its_typed_path() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        fixture
            .inner
            .picked
            .lock()
            .await
            .insert(connection.key.clone(), repo.clone());

        let (status, body) = fixture
            .send(
                Method::POST,
                "connections/local",
                Some(json!({"project": PROJECT, "path": text(&repo)})),
            )
            .await;
        assert_eq!((status, &body["connected"]), (200, &json!(true)), "{body}");
        assert_eq!(connection.repo(), repo);
        assert!(!fixture
            .inner
            .picked
            .lock()
            .await
            .contains_key(&connection.key));
    }

    #[tokio::test]
    async fn getting_changes_into_a_local_repository_merges_the_project_without_a_remote() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n"), ("extra.tex", "more\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();

        let body = pull_from_repository(&fixture.inner, Some(&site.url), &site.project())
            .await
            .unwrap();
        assert_eq!(body["status"]["merging"], Value::Null, "{body}");
        assert_eq!(body["status"]["local"], json!(true), "{body}");
        assert_eq!(
            std::fs::read_to_string(repo.join("extra.tex")).unwrap(),
            "more\n"
        );
        assert!(plain_git(&repo, &["remote"]).is_empty());
    }

    #[tokio::test]
    async fn sending_from_a_local_repository_only_takes_the_project_in() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n"), ("extra.tex", "more\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();

        let body = push_to_repository(&fixture.inner, Some(&site.url), &site.project())
            .await
            .unwrap();
        assert_eq!(body["pulled"], json!(true), "{body}");
        assert_eq!(body["status"]["merging"], Value::Null, "{body}");
        assert!(repo.join("extra.tex").exists());
        assert_eq!(site.posted(), 0);
    }

    #[tokio::test]
    async fn uncommitted_edits_in_a_local_repository_are_never_sent() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();
        let origin = Some(site.url.as_str());
        let project = site.project();
        pull_from_repository(&fixture.inner, origin, &project)
            .await
            .unwrap();
        let posted = site.posted();

        std::fs::write(repo.join("main.tex"), "edited\n").unwrap();
        for failure in [
            pull_from_repository(&fixture.inner, origin, &project)
                .await
                .unwrap_err(),
            push_to_repository(&fixture.inner, origin, &project)
                .await
                .unwrap_err(),
        ] {
            assert_eq!(
                (failure.0, &failure.1["reason"], &failure.1["paths"]),
                (409, &json!("dirty"), &json!(["main.tex"])),
                "{}",
                failure.1
            );
        }
        assert_eq!(site.posted(), posted);
    }

    #[tokio::test]
    async fn retrying_a_pending_push_preserves_newer_uncommitted_edits() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();
        pull_from_repository(&fixture.inner, Some(&site.url), &site.project())
            .await
            .unwrap();

        let store = store_for(&repo, &fixture.inner.state_home);
        let mut state = store.load().unwrap().unwrap();
        state.pending = Some(librepaper_sync::PendingPush {
            request_key: "interrupted-key".into(),
            actor: format!("sha256:{}", Digest::of(b"lp_token\n").to_hex()),
            request: json!({
                "operation": "interrupted-key",
                "change": {"dependencies": [], "patches": [], "create": [], "delete": [], "put_binary": []},
                "sync": {"provider": "cli", "message": "saved push"}
            }),
            upsert_files: [(
                "main.tex".to_owned(),
                librepaper_sync::FileRecord {
                    kind: librepaper_sync::Kind::Text,
                    sha: Digest::of(b"hello\n").to_hex(),
                },
            )]
            .into_iter()
            .collect(),
            deleted_paths: Vec::new(),
            commit: None,
        });
        store.save(&state).unwrap();
        std::fs::write(repo.join("main.tex"), "newer local edit\n").unwrap();

        let project = site.project();
        let status = status_of(&fixture.inner, &connection).await.unwrap();
        assert_eq!(status["pending_id"], "interrupted-key");

        let stale = retry_interrupted(&fixture.inner, Some(&site.url), &project, Some("old-key"))
            .await
            .unwrap_err();
        assert_eq!(
            (stale.0, &stale.1["reason"]),
            (409, &json!("pending-stale"))
        );
        assert_eq!(
            store.load().unwrap().unwrap().pending.unwrap().request_key,
            "interrupted-key"
        );

        let result = retry_interrupted(
            &fixture.inner,
            Some(&site.url),
            &project,
            Some("interrupted-key"),
        )
        .await
        .unwrap();
        assert_eq!(result["pushed"]["files"], json!(1), "{result}");
        assert_eq!(site.posted(), 1);
        assert_eq!(
            std::fs::read_to_string(repo.join("main.tex")).unwrap(),
            "newer local edit\n"
        );
        assert!(store.load().unwrap().unwrap().pending.is_none());
        let settled = retry_interrupted(
            &fixture.inner,
            Some(&site.url),
            &project,
            Some("interrupted-key"),
        )
        .await
        .unwrap_err();
        assert_eq!(
            (settled.0, &settled.1["reason"]),
            (409, &json!("pending-stale"))
        );
    }

    #[tokio::test]
    async fn an_untracked_file_in_a_local_repository_is_never_sent() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();
        let origin = Some(site.url.as_str());
        let project = site.project();
        pull_from_repository(&fixture.inner, origin, &project)
            .await
            .unwrap();
        let posted = site.posted();

        std::fs::write(repo.join("notes.tex"), "not committed\n").unwrap();
        let body = pull_from_repository(&fixture.inner, origin, &project)
            .await
            .unwrap();
        assert_eq!(body["pushed"], json!({"nothing": true}), "{body}");
        assert_eq!(site.posted(), posted);
        assert!(repo.join("notes.tex").exists());
    }

    #[tokio::test]
    async fn an_untracked_repository_inside_a_local_repository_is_never_sent() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();
        let origin = Some(site.url.as_str());
        let project = site.project();
        pull_from_repository(&fixture.inner, origin, &project)
            .await
            .unwrap();
        let posted = site.posted();

        let nested = repo.join("nested");
        std::fs::create_dir(&nested).unwrap();
        plain_git(&nested, &["init", "-q"]);
        std::fs::write(nested.join("inner.tex"), "not in the commits\n").unwrap();
        let body = pull_from_repository(&fixture.inner, origin, &project)
            .await
            .unwrap();
        assert_eq!(body["pushed"], json!({"nothing": true}), "{body}");
        assert_eq!(site.posted(), posted);
    }

    #[test]
    fn a_windows_canonical_path_loses_its_prefix() {
        assert_eq!(
            plain_path(Path::new(r"\\?\C:\Users\me\paper")),
            PathBuf::from(r"C:\Users\me\paper")
        );
        assert_eq!(
            plain_path(Path::new(r"\\?\UNC\server\share\paper")),
            PathBuf::from(r"\\server\share\paper")
        );
        assert_eq!(
            plain_path(Path::new("/home/me/paper")),
            PathBuf::from("/home/me/paper")
        );
    }

    #[tokio::test]
    async fn a_conflict_stays_in_the_local_repository_and_is_never_committed_for_the_person() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        std::fs::write(repo.join("main.tex"), "mine\n").unwrap();
        plain_git(&repo, &["commit", "-am", "Mine"]);
        let site = Site::start(&[("main.tex", "theirs\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();

        let body = pull_from_repository(&fixture.inner, Some(&site.url), &site.project())
            .await
            .unwrap();
        assert_eq!(body["stopped"], json!("conflicts"), "{body}");
        assert_eq!(
            body["status"]["merging"]["conflicts"],
            json!(["main.tex"]),
            "{body}"
        );
        assert!(repo.join(".git/MERGE_HEAD").exists());

        // Even with every file settled, nothing commits the merge until the
        // person asks for it.
        plain_git(&repo, &["checkout", "--theirs", "--", "main.tex"]);
        plain_git(&repo, &["add", "main.tex"]);
        let project = site.project();
        let origin = Some(site.url.as_str());
        for failure in [
            pull_from_repository(&fixture.inner, origin, &project)
                .await
                .unwrap_err(),
            push_to_repository(&fixture.inner, origin, &project)
                .await
                .unwrap_err(),
            retry_interrupted(&fixture.inner, origin, &project, None)
                .await
                .unwrap_err(),
        ] {
            assert_eq!(
                (failure.0, &failure.1["reason"]),
                (409, &json!("merging")),
                "{}",
                failure.1
            );
        }
        assert!(repo.join(".git/MERGE_HEAD").exists());
    }

    #[tokio::test]
    async fn a_dirty_local_repository_is_refused_before_the_merge() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n"), ("extra.tex", "more\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();
        std::fs::write(repo.join("main.tex"), "edited\n").unwrap();

        let origin = Some(site.url.as_str());
        let project = site.project();
        for failure in [
            pull_from_repository(&fixture.inner, origin, &project)
                .await
                .unwrap_err(),
            push_to_repository(&fixture.inner, origin, &project)
                .await
                .unwrap_err(),
        ] {
            assert_eq!(
                (failure.0, &failure.1["reason"]),
                (409, &json!("dirty")),
                "{}",
                failure.1
            );
        }
        assert!(!repo.join("extra.tex").exists());
    }

    #[tokio::test]
    async fn a_local_repository_on_another_branch_is_refused() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n"), ("extra.tex", "more\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();
        plain_git(&repo, &["checkout", "-b", "other"]);

        let origin = Some(site.url.as_str());
        let project = site.project();
        for failure in [
            pull_from_repository(&fixture.inner, origin, &project)
                .await
                .unwrap_err(),
            push_to_repository(&fixture.inner, origin, &project)
                .await
                .unwrap_err(),
            retry_interrupted(&fixture.inner, origin, &project, None)
                .await
                .unwrap_err(),
        ] {
            assert_eq!(
                (failure.0, &failure.1["reason"]),
                (409, &json!("branch")),
                "{}",
                failure.1
            );
        }
        assert!(!repo.join("extra.tex").exists());
    }

    /// A conflicting pull into a repository of the person's own, left in
    /// conflict on `main.tex` with the person's `mine` against `theirs`.
    async fn local_merge_stopped(fixture: &Fixture) -> (PathBuf, Site) {
        let repo = local_repository(fixture.scratch.path());
        std::fs::write(repo.join("main.tex"), "mine\n").unwrap();
        plain_git(&repo, &["commit", "-am", "Mine"]);
        let site = Site::start(&[("main.tex", "theirs\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();
        let body = pull_from_repository(&fixture.inner, Some(&site.url), &site.project())
            .await
            .unwrap();
        assert_eq!(body["stopped"], json!("conflicts"), "{body}");
        (repo, site)
    }

    #[tokio::test]
    async fn ignore_edits_in_local_repositories_are_unstaged_and_reject_stale_saves() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let inner = &fixture.inner;
        let repo = local_repository(fixture.scratch.path());
        connect_local(inner, &fixture.connection(PROJECT), &repo, false)
            .await
            .unwrap();
        let opened = connection_ignore(inner, Some(PAGE), PROJECT, None)
            .await
            .unwrap();
        assert_eq!(opened["text"], "");
        let edit = Some(("build/\n", opened["revision"].as_str().unwrap()));
        let saved = connection_ignore(inner, Some(PAGE), PROJECT, edit)
            .await
            .unwrap();
        assert_eq!(saved["text"], "build/\n");
        assert_ne!(opened["revision"], saved["revision"]);
        assert_eq!(
            plain_git(&repo, &["status", "--short"]),
            "?? .librepaperignore"
        );
        std::fs::write(repo.join(IGNORE_FILE), "other").unwrap();
        let edit = Some(("again", saved["revision"].as_str().unwrap()));
        let failure = connection_ignore(inner, Some(PAGE), PROJECT, edit)
            .await
            .unwrap_err();
        assert_eq!(failure.1["reason"], "stale-ignore");
        assert_eq!(
            std::fs::read_to_string(repo.join(IGNORE_FILE)).unwrap(),
            "other"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn ignore_file_cannot_be_a_symlink() {
        if !git_ready().await {
            return;
        }
        let scratch = tempfile::tempdir().unwrap();
        let repo = local_repository(scratch.path());
        std::os::unix::fs::symlink("main.tex", repo.join(IGNORE_FILE)).unwrap();
        let failure = ignore_revision(&repo).await.unwrap_err();
        assert_eq!(failure.1["reason"], "not-text");
    }

    #[tokio::test]
    async fn managed_ignore_save_commits_only_the_rules_and_does_not_push() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let inner = &fixture.inner;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let repo = connection.repo();
        let before = plain_git(&bare, &["rev-parse", "HEAD"]);
        std::fs::write(repo.join("unrelated"), "pending").unwrap();
        plain_git(&repo, &["add", "unrelated"]);
        let opened = connection_ignore(inner, Some(PAGE), PROJECT, None)
            .await
            .unwrap();
        let edit = Some(("*.aux\n", opened["revision"].as_str().unwrap()));
        connection_ignore(inner, Some(PAGE), PROJECT, edit)
            .await
            .unwrap();
        assert_eq!(
            plain_git(&repo, &["show", "HEAD:.librepaperignore"]),
            "*.aux"
        );
        assert_eq!(
            plain_git(&repo, &["diff", "--cached", "--name-only"]),
            "unrelated"
        );
        assert_eq!(plain_git(&bare, &["rev-parse", "HEAD"]), before);
    }

    #[tokio::test]
    async fn a_merge_stopped_in_a_local_repository_is_resolved_and_committed_in_the_app() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let (repo, site) = local_merge_stopped(&fixture).await;
        let read = ConflictReadBody {
            project: site.project(),
            path: "main.tex".to_string(),
        };
        let opened = read_conflict(&fixture.inner, Some(&site.url), &read)
            .await
            .unwrap();

        let body = ResolveBody {
            project: site.project(),
            path: "main.tex".to_string(),
            keep: "current".to_string(),
            revision: Some(opened["revision"].as_str().unwrap().to_owned()),
        };
        let status = resolve(&fixture.inner, Some(&site.url), &body)
            .await
            .unwrap();
        assert_eq!(status["merging"]["ready"], json!(true), "{status}");
        assert_eq!(status["merging"]["conflicts"], json!([]), "{status}");
        assert_eq!(
            std::fs::read_to_string(repo.join("main.tex")).unwrap(),
            "mine\n"
        );

        let status = commit_merge(&fixture.inner, Some(&site.url), &site.project())
            .await
            .unwrap();
        assert_eq!(status["merging"], Value::Null, "{status}");
        assert!(!repo.join(".git/MERGE_HEAD").exists());
        assert_eq!(
            std::fs::read_to_string(repo.join("main.tex")).unwrap(),
            "mine\n"
        );
    }

    #[tokio::test]
    async fn local_side_choice_requires_a_current_conflict_revision() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let (repo, site) = local_merge_stopped(&fixture).await;
        let opened = read_conflict(
            &fixture.inner,
            Some(&site.url),
            &ConflictReadBody {
                project: site.project(),
                path: "main.tex".to_string(),
            },
        )
        .await
        .unwrap();
        let missing_revision = resolve(
            &fixture.inner,
            Some(&site.url),
            &ResolveBody {
                project: site.project(),
                path: "main.tex".to_string(),
                keep: "current".to_string(),
                revision: None,
            },
        )
        .await
        .unwrap_err();
        assert_eq!(
            (missing_revision.0, &missing_revision.1["reason"]),
            (409, &json!("conflict-revision-required")),
            "{}",
            missing_revision.1
        );
        let manual = "manual edit from the repository\n";
        std::fs::write(repo.join("main.tex"), manual).unwrap();
        let failure = resolve(
            &fixture.inner,
            Some(&site.url),
            &ResolveBody {
                project: site.project(),
                path: "main.tex".to_string(),
                keep: "current".to_string(),
                revision: Some(opened["revision"].as_str().unwrap().to_owned()),
            },
        )
        .await
        .unwrap_err();
        assert_eq!(
            (failure.0, &failure.1["reason"]),
            (409, &json!("stale-conflict")),
            "{}",
            failure.1
        );
        assert_eq!(
            std::fs::read_to_string(repo.join("main.tex")).unwrap(),
            manual
        );
    }

    #[tokio::test]
    async fn saving_a_conflict_refuses_when_the_worktree_changed_after_read() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let (repo, site) = local_merge_stopped(&fixture).await;
        let read = ConflictReadBody {
            project: site.project(),
            path: "main.tex".to_string(),
        };
        let answer = read_conflict(&fixture.inner, Some(&site.url), &read)
            .await
            .unwrap();
        let revision = answer["revision"].as_str().unwrap().to_owned();
        let manual = "manual edit from the repository\n";
        std::fs::write(repo.join("main.tex"), manual).unwrap();
        let save = ConflictSaveBody {
            project: site.project(),
            path: "main.tex".to_string(),
            text: "stale edit from the page\n".to_string(),
            revision,
        };
        let (status, failure) = save_conflict(&fixture.inner, Some(&site.url), &save)
            .await
            .unwrap_err();
        assert_eq!(
            (status, &failure["reason"]),
            (409, &json!("stale-conflict")),
            "{failure}"
        );
        assert_eq!(
            std::fs::read_to_string(repo.join("main.tex")).unwrap(),
            manual
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn saving_a_conflict_replaces_the_file_and_preserves_its_mode() {
        if !git_ready().await {
            return;
        }
        use std::os::unix::fs::PermissionsExt;
        let fixture = Fixture::new().await;
        let (repo, site) = local_merge_stopped(&fixture).await;
        let path = repo.join("main.tex");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o640)).unwrap();
        let read = ConflictReadBody {
            project: site.project(),
            path: "main.tex".to_string(),
        };
        let answer = read_conflict(&fixture.inner, Some(&site.url), &read)
            .await
            .unwrap();
        let save = ConflictSaveBody {
            project: site.project(),
            path: "main.tex".to_string(),
            text: "resolved manually\n".to_string(),
            revision: answer["revision"].as_str().unwrap().to_owned(),
        };
        save_conflict(&fixture.inner, Some(&site.url), &save)
            .await
            .unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), save.text);
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o640
        );
    }

    #[tokio::test]
    async fn aborting_a_merge_stopped_in_a_local_repository_restores_the_branch() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let (repo, site) = local_merge_stopped(&fixture).await;

        let status = abort_merge(&fixture.inner, Some(&site.url), &site.project())
            .await
            .unwrap();
        assert_eq!(status["merging"], Value::Null, "{status}");
        assert!(!repo.join(".git/MERGE_HEAD").exists());
        assert_eq!(
            std::fs::read_to_string(repo.join("main.tex")).unwrap(),
            "mine\n"
        );
        assert_eq!(
            plain_git(&repo, &["branch", "--show-current"]).trim(),
            "main"
        );

        let (status, failure) = abort_merge(&fixture.inner, Some(&site.url), &site.project())
            .await
            .unwrap_err();
        assert_eq!((status, &failure["reason"]), (409, &json!("not-merging")));
    }

    #[tokio::test]
    async fn a_conflicting_project_pull_into_a_local_repository_is_reported_as_the_project() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let (_repo, site) = local_merge_stopped(&fixture).await;
        let connection = fixture.connection_on(&site);

        let status = status_of(&fixture.inner, &connection).await.unwrap();
        assert_eq!(status["merging"]["side"], json!("project"), "{status}");
    }

    #[tokio::test]
    async fn disconnecting_a_local_connection_leaves_the_repository_as_it_was() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();
        let before = snapshot(&repo, true);
        assert!(before.contains("refs/librepaper/"), "{before}");

        let status = disconnect(&fixture.inner, Some(PAGE), PROJECT, false)
            .await
            .unwrap();
        assert_eq!(status["connected"], json!(false), "{status}");
        assert!(!connection.connected());
        assert!(!connection.dir.exists());
        assert_eq!(snapshot(&repo, true), before);
        assert!(repo.join("main.tex").exists());
    }

    #[tokio::test]
    async fn a_local_transfer_waits_for_the_shared_cli_sync_lock() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();
        let _lock = librepaper_sync::lock_repository(&repo).unwrap().unwrap();

        let failure = pull_from_repository(&fixture.inner, Some(&site.url), &site.project())
            .await
            .unwrap_err();
        assert_eq!(
            (failure.0, &failure.1["reason"]),
            (409, &json!("busy")),
            "{}",
            failure.1
        );
    }

    #[tokio::test]
    async fn unlink_refuses_to_drop_refs_while_a_push_is_pending() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();
        let store = store_for(&repo, &fixture.inner.state_home);
        let mut state = store.load().unwrap().unwrap();
        state.pending = Some(librepaper_sync::PendingPush {
            request_key: "key".into(),
            actor: "actor".into(),
            request: json!({}),
            upsert_files: Default::default(),
            deleted_paths: Vec::new(),
            commit: None,
        });
        store.save(&state).unwrap();

        let (status, failure) = disconnect(&fixture.inner, Some(PAGE), PROJECT, true)
            .await
            .unwrap_err();
        assert_eq!(
            (status, &failure["reason"]),
            (409, &json!("pending")),
            "{failure}"
        );
        assert!(connection.connected());
        assert!(!plain_git(&repo, &["for-each-ref", "refs/librepaper/"]).is_empty());
    }

    #[tokio::test]
    async fn a_local_repository_that_is_gone_reads_missing() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();
        std::fs::remove_dir_all(&repo).unwrap();

        let status = status_of(&fixture.inner, &connection).await.unwrap();
        assert_eq!(status["connected"], json!(true), "{status}");
        assert_eq!(status["local"], json!(true), "{status}");
        assert_eq!(status["missing"], json!(true), "{status}");
        assert_eq!(status["path"], json!(display_path(&repo)), "{status}");

        let origin = Some(site.url.as_str());
        let project = site.project();
        for failure in [
            pull_from_repository(&fixture.inner, origin, &project)
                .await
                .unwrap_err(),
            push_to_repository(&fixture.inner, origin, &project)
                .await
                .unwrap_err(),
            retry_interrupted(&fixture.inner, origin, &project, None)
                .await
                .unwrap_err(),
        ] {
            assert_eq!(
                (failure.0, &failure.1["reason"]),
                (409, &json!("missing")),
                "{}",
                failure.1
            );
        }

        let status = disconnect(&fixture.inner, origin, &project, false)
            .await
            .unwrap();
        assert_eq!(status["connected"], json!(false), "{status}");
    }

    #[test]
    fn the_web_page_of_a_remote_is_derived_from_its_address() {
        for (url, page) in [
            ("git@github.com:o/r.git", Some("https://github.com/o/r")),
            (
                "ssh://git@host.example:22/o/r.git",
                Some("https://host.example/o/r"),
            ),
            (
                "https://user@host.example/o/r.git",
                Some("https://host.example/o/r"),
            ),
            (
                "https://host.example:8443/o/r/",
                Some("https://host.example:8443/o/r"),
            ),
            (
                "https://gitlab.com/group/sub/r",
                Some("https://gitlab.com/group/sub/r"),
            ),
            ("/home/me/repo", None),
            ("C:\\Users\\me\\repo", None),
            ("file:///srv/repo.git", None),
            ("https://host.example/", None),
        ] {
            assert_eq!(remote_web(url).as_deref(), page, "{url}");
        }
    }

    #[test]
    fn the_new_pull_request_page_depends_on_the_host() {
        let compare = |web: &str| compare_url(Some(web), "main", "librepaper/abc123");
        assert_eq!(
            compare("https://github.com/o/r").as_deref(),
            Some("https://github.com/o/r/compare/main...librepaper/abc123?expand=1")
        );
        assert_eq!(
            compare("https://gitlab.example/o/r").as_deref(),
            Some(
                "https://gitlab.example/o/r/-/merge_requests/new?merge_request[source_branch]=librepaper/abc123&merge_request[target_branch]=main"
            )
        );
        assert_eq!(
            compare("https://bitbucket.org/o/r").as_deref(),
            Some("https://bitbucket.org/o/r/pull-requests/new?source=librepaper/abc123&dest=main")
        );
        assert_eq!(
            compare("https://codeberg.org/o/r").as_deref(),
            Some("https://codeberg.org/o/r/compare/main...librepaper/abc123")
        );
        assert_eq!(compare_url(None, "main", "x"), None);
        assert_eq!(
            compare_url(Some("https://codeberg.org/o/r"), "feat one", "librepaper/x").as_deref(),
            Some("https://codeberg.org/o/r/compare/feat%20one...librepaper/x")
        );
    }

    /// A clone in the middle of a merge: `main.tex` has a clean change on
    /// each side and one line both sides changed.
    async fn clone_in_hunk_conflict(fixture: &Fixture) -> Connection {
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let repo = connection.repo();
        std::fs::write(
            repo.join("main.tex"),
            "one\ntwo\nthree\nfour\nfive\nsix\nseven\n",
        )
        .unwrap();
        plain_git(&repo, &["commit", "-am", "Base"]);
        plain_git(&repo, &["checkout", "-b", "side"]);
        std::fs::write(
            repo.join("main.tex"),
            "one\ntwo\nthree\ntheirs\nfive\nsix\nSEVEN\n",
        )
        .unwrap();
        plain_git(&repo, &["commit", "-am", "Theirs"]);
        plain_git(&repo, &["checkout", "main"]);
        std::fs::write(
            repo.join("main.tex"),
            "ONE\ntwo\nthree\nours\nfive\nsix\nseven\n",
        )
        .unwrap();
        plain_git(&repo, &["commit", "-am", "Ours"]);
        assert!(!plain_git_output(&repo, &["merge", "side"]).status.success());
        connection
    }

    #[tokio::test]
    async fn commit_requires_the_current_reviewed_merge_index() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let connection = clone_in_hunk_conflict(&fixture).await;
        let repo = connection.repo();
        let resolved = resolve(
            &fixture.inner,
            Some(PAGE),
            &ResolveBody {
                project: PROJECT.to_string(),
                path: "main.tex".to_string(),
                keep: "incoming".to_string(),
                revision: None,
            },
        )
        .await
        .unwrap();
        let reviewed = resolved["merge_review_token"].as_str().unwrap().to_owned();
        std::fs::write(repo.join("main.tex"), "edited after review\n").unwrap();
        plain_git(&repo, &["add", "main.tex"]);
        let (code, failure) = commit_merge_review(&fixture.inner, Some(PAGE), PROJECT, &reviewed)
            .await
            .unwrap_err();
        assert_eq!((code, &failure["reason"]), (409, &json!("stale-merge")));

        let refreshed = status_of(&fixture.inner, &connection).await.unwrap();
        let current = refreshed["merge_review_token"].as_str().unwrap();
        let committed = commit_merge_review(&fixture.inner, Some(PAGE), PROJECT, current)
            .await
            .unwrap();
        assert_eq!(committed["merging"], Value::Null);
    }

    #[tokio::test]
    async fn abort_requires_the_current_reviewed_merge_index() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let connection = clone_in_hunk_conflict(&fixture).await;
        let repo = connection.repo();
        let status = status_of(&fixture.inner, &connection).await.unwrap();
        let reviewed = status["merge_review_token"].as_str().unwrap().to_owned();
        std::fs::write(repo.join("main.tex"), "resolved after review\n").unwrap();
        plain_git(&repo, &["add", "main.tex"]);
        let (code, failure) = abort_merge_review(&fixture.inner, Some(PAGE), PROJECT, &reviewed)
            .await
            .unwrap_err();
        assert_eq!((code, &failure["reason"]), (409, &json!("stale-merge")));

        let refreshed = status_of(&fixture.inner, &connection).await.unwrap();
        let current = refreshed["merge_review_token"].as_str().unwrap();
        let aborted = abort_merge_review(&fixture.inner, Some(PAGE), PROJECT, current)
            .await
            .unwrap();
        assert_eq!(aborted["merging"], Value::Null);
    }

    #[tokio::test]
    async fn resolving_keeps_the_clean_hunks_of_both_sides() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let connection = clone_in_hunk_conflict(&fixture).await;
        let repo = connection.repo();
        let body = ResolveBody {
            project: PROJECT.to_string(),
            path: "main.tex".to_string(),
            keep: "incoming".to_string(),
            revision: None,
        };
        let status = resolve(&fixture.inner, Some(PAGE), &body).await.unwrap();
        assert_eq!(status["merging"]["ready"], json!(true), "{status}");
        assert_eq!(
            std::fs::read_to_string(repo.join("main.tex")).unwrap(),
            "ONE\ntwo\nthree\ntheirs\nfive\nsix\nSEVEN\n"
        );

        // The same merge, keeping the branch's side of the conflict.
        let other = Fixture::new().await;
        let connection = clone_in_hunk_conflict(&other).await;
        let body = ResolveBody {
            keep: "current".to_string(),
            ..body
        };
        resolve(&other.inner, Some(PAGE), &body).await.unwrap();
        assert_eq!(
            std::fs::read_to_string(connection.repo().join("main.tex")).unwrap(),
            "ONE\ntwo\nthree\nours\nfive\nsix\nSEVEN\n"
        );
    }

    #[test]
    fn conflict_save_allows_heading_underlines_and_rejects_conflict_boundaries() {
        assert!(!has_markers("Heading\n=======\n"));
        assert!(has_markers("<<<<<<< HEAD\n"));
        assert!(has_markers(">>>>>>> incoming\n"));
    }

    #[test]
    fn conflict_blocks_count_the_opening_markers_and_skip_binary_files() {
        let dir = tempfile::tempdir().unwrap();
        let text = dir.path().join("a.tex");
        std::fs::write(
            &text,
            "<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> side\nmid\n<<<<<<< HEAD\nz\n=======\nw\n>>>>>>> side\n",
        )
        .unwrap();
        assert_eq!(conflict_blocks(&text), 2);
        let binary = dir.path().join("b.bin");
        std::fs::write(&binary, [0xff, 0xfe, b'<', b'<']).unwrap();
        assert_eq!(conflict_blocks(&binary), 0);
        assert_eq!(conflict_blocks(&dir.path().join("gone")), 0);
    }

    #[tokio::test]
    async fn aborting_clears_the_merge_and_needs_one() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let connection = clone_in_hunk_conflict(&fixture).await;
        let repo = connection.repo();
        assert!(repo.join(".git/MERGE_HEAD").exists());

        let status = abort_merge(&fixture.inner, Some(PAGE), PROJECT)
            .await
            .unwrap();
        assert_eq!(status["merging"], Value::Null, "{status}");
        assert!(!repo.join(".git/MERGE_HEAD").exists());

        let (status, failure) = abort_merge(&fixture.inner, Some(PAGE), PROJECT)
            .await
            .unwrap_err();
        assert_eq!((status, &failure["reason"]), (409, &json!("not-merging")));
    }

    #[tokio::test]
    async fn the_one_way_transfers_wait_for_the_first_sync() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        let status = run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        assert_eq!(status["features"], json!(3), "{status}");
        assert_eq!(status["first_sync"], json!(true), "{status}");
        assert_eq!(
            status["review_branch"],
            json!("librepaper/abc123"),
            "{status}"
        );
        assert_eq!(status["synced"], Value::Null, "{status}");

        for path in [
            "connections/project/push",
            "connections/project/pull",
            "connections/origin/sync",
        ] {
            let (status, reply) = fixture
                .send(Method::POST, path, Some(json!({"project": PROJECT})))
                .await;
            assert_eq!(
                (status, &reply["reason"]),
                (409, &json!("first-sync")),
                "{path}: {reply}"
            );
        }
    }

    #[tokio::test]
    async fn unlinking_lets_a_repository_of_another_project_connect() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let other = Link::parse("https://paper.example/docs/other").unwrap();
        store_for(&repo, &fixture.inner.state_home)
            .save(&State::new(other))
            .unwrap();
        let connection = fixture.connection(PROJECT);

        let (status, body) = connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap_err();
        assert_eq!((status, &body["reason"]), (409, &json!("linked")), "{body}");
        assert!(
            body["linked_to"].as_str().unwrap().ends_with("/docs/other"),
            "{body}"
        );
        assert!(!connection.connected());

        let status = connect_local(&fixture.inner, &connection, &repo, true)
            .await
            .unwrap();
        assert_eq!(status["connected"], json!(true), "{status}");
        let state = store_for(&repo, &fixture.inner.state_home)
            .load()
            .unwrap()
            .unwrap();
        assert_eq!(state.link.slug, "abc123");

        // Disconnecting with unlink takes the project's refs out of the repository.
        disconnect(&fixture.inner, Some(PAGE), PROJECT, true)
            .await
            .unwrap();
        assert_eq!(plain_git(&repo, &["for-each-ref", "refs/librepaper/"]), "");
        assert!(!connection.connected());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_conflicted_symlink_is_never_read_or_written_through() {
        if !git_ready().await {
            return;
        }
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let repo = connection.repo();
        let outside = fixture.scratch.path().join("outside.txt");
        std::fs::write(&outside, "outside\n").unwrap();
        let relink = |target: &str| {
            let _ = std::fs::remove_file(repo.join("link.tex"));
            symlink(target, repo.join("link.tex")).unwrap();
        };
        relink("base");
        plain_git(&repo, &["add", "-A"]);
        plain_git(&repo, &["commit", "-m", "Base"]);
        plain_git(&repo, &["checkout", "-b", "side"]);
        relink("theirs");
        plain_git(&repo, &["commit", "-am", "Theirs"]);
        plain_git(&repo, &["checkout", "main"]);
        relink(text(&outside));
        plain_git(&repo, &["commit", "-am", "Ours"]);
        assert!(!plain_git_output(&repo, &["merge", "side"]).status.success());

        let read = ConflictReadBody {
            project: PROJECT.to_string(),
            path: "link.tex".to_string(),
        };
        let (status, failure) = read_conflict(&fixture.inner, Some(PAGE), &read)
            .await
            .unwrap_err();
        assert_eq!((status, &failure["reason"]), (409, &json!("not-text")));
        assert_eq!(failure["whole_file_only"], json!(true));
        let revision = failure["revision"].as_str().unwrap().to_owned();

        let save = ConflictSaveBody {
            project: PROJECT.to_string(),
            path: "link.tex".to_string(),
            text: "overwritten\n".to_string(),
            revision: String::new(),
        };
        let (status, failure) = save_conflict(&fixture.inner, Some(PAGE), &save)
            .await
            .unwrap_err();
        assert_eq!((status, &failure["reason"]), (409, &json!("not-text")));
        assert_eq!(std::fs::read_to_string(&outside).unwrap(), "outside\n");

        let status = status_of(&fixture.inner, &connection).await.unwrap();
        assert_eq!(status["merging"]["hunks"]["link.tex"], json!(0), "{status}");

        // Keeping a side takes the whole entry, as git does.
        let body = ResolveBody {
            project: PROJECT.to_string(),
            path: "link.tex".to_string(),
            keep: "incoming".to_string(),
            revision: Some(revision),
        };
        let status = resolve(&fixture.inner, Some(PAGE), &body).await.unwrap();
        assert_eq!(status["merging"]["ready"], json!(true), "{status}");
        assert_eq!(
            std::fs::read_link(repo.join("link.tex")).unwrap(),
            Path::new("theirs")
        );
        assert_eq!(std::fs::read_to_string(&outside).unwrap(), "outside\n");
    }

    #[tokio::test]
    async fn a_binary_conflict_returns_a_revision_for_a_whole_file_choice() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        plain_git(&repo, &["switch", "-c", "side"]);
        std::fs::write(repo.join("main.tex"), b"theirs\0\n").unwrap();
        plain_git(&repo, &["commit", "-am", "Theirs"]);
        plain_git(&repo, &["switch", "main"]);
        std::fs::write(repo.join("main.tex"), b"ours\0\n").unwrap();
        plain_git(&repo, &["commit", "-am", "Ours"]);
        assert!(!plain_git_output(&repo, &["merge", "side"]).status.success());

        let connection = fixture.connection(PROJECT);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();
        let opened = read_conflict(
            &fixture.inner,
            Some(PAGE),
            &ConflictReadBody {
                project: PROJECT.to_string(),
                path: "main.tex".to_string(),
            },
        )
        .await
        .unwrap_err();
        assert_eq!(opened.1["reason"], json!("binary"));
        assert_eq!(opened.1["whole_file_only"], json!(true));
        let revision = opened.1["revision"].as_str().unwrap().to_owned();

        resolve(
            &fixture.inner,
            Some(PAGE),
            &ResolveBody {
                project: PROJECT.to_string(),
                path: "main.tex".to_string(),
                keep: "incoming".to_string(),
                revision: Some(revision),
            },
        )
        .await
        .unwrap();
        assert_eq!(std::fs::read(repo.join("main.tex")).unwrap(), b"theirs\0\n");
    }

    #[test]
    fn only_a_plain_relative_file_is_read_or_written_in_the_worktree() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        std::fs::write(dir.path().join("sub/a.tex"), "a").unwrap();
        assert!(plain_worktree_file(dir.path(), "sub/a.tex"));
        // A side that deleted the file leaves nothing, which is fine.
        assert!(plain_worktree_file(dir.path(), "sub/gone.tex"));
        assert!(!plain_worktree_file(dir.path(), "../a.tex"));
        assert!(!plain_worktree_file(dir.path(), "sub/../a.tex"));
        assert!(!plain_worktree_file(dir.path(), "/etc/passwd"));
        assert!(!plain_worktree_file(dir.path(), ""));
        assert!(!plain_worktree_file(dir.path(), "sub"));
    }

    #[tokio::test]
    async fn a_repository_relinked_to_another_project_is_refused_and_keeps_its_refs() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let first = fixture.connection(PROJECT);
        let second = fixture.connection("https://paper.example/docs/other");
        connect_local(&fixture.inner, &first, &repo, false)
            .await
            .unwrap();
        connect_local(&fixture.inner, &second, &repo, true)
            .await
            .unwrap();

        for failure in [
            push_to_project(&fixture.inner, Some(PAGE), PROJECT, None)
                .await
                .unwrap_err(),
            pull_from_project(&fixture.inner, Some(PAGE), PROJECT)
                .await
                .unwrap_err(),
            abort_merge(&fixture.inner, Some(PAGE), PROJECT)
                .await
                .unwrap_err(),
        ] {
            assert_eq!(
                (failure.0, &failure.1["reason"]),
                (409, &json!("linked")),
                "{}",
                failure.1
            );
            assert!(
                failure.1["linked_to"]
                    .as_str()
                    .unwrap()
                    .ends_with("/docs/other"),
                "{}",
                failure.1
            );
        }

        let refs = plain_git(&repo, &["for-each-ref", "refs/librepaper/"]);
        assert!(!refs.is_empty());
        let status = disconnect(&fixture.inner, Some(PAGE), PROJECT, true)
            .await
            .unwrap();
        assert_eq!(status["connected"], json!(false), "{status}");
        assert!(!first.connected());
        assert!(second.connected());
        assert_eq!(
            plain_git(&repo, &["for-each-ref", "refs/librepaper/"]),
            refs
        );
    }

    #[tokio::test]
    async fn the_last_resolution_of_an_older_page_commits_the_merge() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let connection = clone_in_hunk_conflict(&fixture).await;
        let repo = connection.repo();
        let body = ResolveBody {
            project: PROJECT.to_string(),
            path: "main.tex".to_string(),
            keep: "project".to_string(),
            revision: None,
        };
        let status = resolve(&fixture.inner, Some(PAGE), &body).await.unwrap();
        assert_eq!(status["merging"], Value::Null, "{status}");
        assert!(!repo.join(".git/MERGE_HEAD").exists());

        // A newer page's keep leaves the commit to `connections/commit`.
        let other = Fixture::new().await;
        let connection = clone_in_hunk_conflict(&other).await;
        let body = ResolveBody {
            keep: "incoming".to_string(),
            ..body
        };
        resolve(&other.inner, Some(PAGE), &body).await.unwrap();
        assert!(connection.repo().join(".git/MERGE_HEAD").exists());
    }

    #[tokio::test]
    async fn disconnecting_a_local_connection_removes_its_activity_and_scratch() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let connection = fixture.connection(PROJECT);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();
        activity::record(
            &connection,
            "pull-project",
            &Ok(json!({"merged": "merged"})),
        );
        assert!(connection.dir.join(activity::FILE).exists());
        std::fs::create_dir_all(connection.dir.join(MERGE_SCRATCH)).unwrap();
        std::fs::write(connection.dir.join(MERGE_SCRATCH).join("base"), "x").unwrap();

        let status = disconnect(&fixture.inner, Some(PAGE), PROJECT, false)
            .await
            .unwrap();
        assert_eq!(status["connected"], json!(false), "{status}");
        assert!(!connection.dir.exists());
        assert!(repo.join("main.tex").exists());
    }

    /// Sets `main.tex` of the bare remote to `body`, as a commit on its `main`.
    fn seed_main(scratch: &Path, bare: &Path, body: &str) {
        plain_git(scratch, &["clone", text(bare), "reseed"]);
        let clone = scratch.join("reseed");
        std::fs::write(clone.join("main.tex"), body).unwrap();
        plain_git(&clone, &["commit", "-am", "Lines"]);
        plain_git(&clone, &["push", "origin", "main"]);
    }

    /// A commit of someone else that adds `extra.tex`, pushed to the bare
    /// remote's `main`.
    fn push_elsewhere(scratch: &Path, bare: &Path) {
        plain_git(scratch, &["clone", text(bare), "elsewhere"]);
        let clone = scratch.join("elsewhere");
        std::fs::write(clone.join("extra.tex"), "more\n").unwrap();
        plain_git(&clone, &["add", "-A"]);
        plain_git(&clone, &["commit", "-m", "Elsewhere"]);
        plain_git(&clone, &["push", "origin", "main"]);
    }

    /// A remote connection on `site` to `bare`, connected and through its
    /// first sync, so the project and the repository hold the same files.
    async fn synced_remote(fixture: &Fixture, site: &Site, bare: &Path) -> Connection {
        let connection = fixture.connection_on(site);
        run_connect(&fixture.inner, &connection, text(bare), false)
            .await
            .unwrap();
        pull_from_repository(&fixture.inner, Some(&site.url), &site.project())
            .await
            .unwrap();
        connection
    }

    async fn reviewed_call(
        fixture: &Fixture,
        site: &Site,
        route: &str,
        mut body: Value,
    ) -> (u16, Value) {
        body["project"] = json!(site.project());
        fixture
            .send_from(&site.url, Method::POST, route, Some(body))
            .await
    }

    async fn review_connection(fixture: &Fixture, site: &Site) -> String {
        let (status, comparison) =
            reviewed_call(fixture, site, "connections/check", json!({})).await;
        assert_eq!(status, 200, "{comparison}");
        comparison["review_token"].as_str().unwrap().to_owned()
    }

    #[tokio::test]
    async fn first_sync_refuses_a_project_edit_after_review_and_accepts_a_fresh_review() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();

        let (status, refusal) = reviewed_call(
            &fixture,
            &site,
            "connections/first-sync",
            json!({"keep": "repository"}),
        )
        .await;
        assert_eq!(
            (status, &refusal["reason"]),
            (409, &json!("review-required")),
            "{refusal}"
        );
        let head = plain_git(&repo, &["rev-parse", "HEAD"]);
        std::fs::write(repo.join("untracked.tex"), "local only\n").unwrap();
        let (status, compared) =
            reviewed_call(&fixture, &site, "connections/check", json!({})).await;
        assert_eq!(status, 200, "{compared}");
        assert_eq!(compared["first_sync"]["preview"]["local_only"], json!([]));
        let review = compared["review_token"].as_str().unwrap();
        site.publish(&[("main.tex", "edited\n")]);
        let (status, refusal) = reviewed_call(
            &fixture,
            &site,
            "connections/first-sync",
            json!({"keep": "repository", "review_token": review}),
        )
        .await;
        assert_eq!(
            (status, &refusal["reason"]),
            (409, &json!("review-stale")),
            "{refusal}"
        );
        assert_eq!(plain_git(&repo, &["rev-parse", "HEAD"]), head);
        assert_eq!(site.posted(), 0);

        let review = review_connection(&fixture, &site).await;
        let (status, synced) = reviewed_call(
            &fixture,
            &site,
            "connections/first-sync",
            json!({"keep": "project", "review_token": review}),
        )
        .await;
        assert_eq!(status, 200, "{synced}");
        assert_eq!(
            std::fs::read_to_string(repo.join("main.tex")).unwrap(),
            "edited\n"
        );
        assert_eq!(site.posted(), 0);
        assert_eq!(
            std::fs::read_to_string(repo.join("untracked.tex")).unwrap(),
            "local only\n"
        );
    }

    #[tokio::test]
    async fn first_sync_requires_a_separate_review_for_a_conflict_resolved_by_deletion() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "project version\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();

        let review = review_connection(&fixture, &site).await;
        let (status, stopped) = reviewed_call(
            &fixture,
            &site,
            "connections/first-sync",
            json!({"keep": "merge", "review_token": review}),
        )
        .await;
        assert_eq!(status, 200, "{stopped}");
        assert_eq!(stopped["stopped"], json!("conflicts"), "{stopped}");

        plain_git(&repo, &["rm", "main.tex"]);
        plain_git(&repo, &["commit", "--no-edit"]);

        let review = review_connection(&fixture, &site).await;
        let (status, refusal) = reviewed_call(
            &fixture,
            &site,
            "connections/first-sync",
            json!({"keep": "merge", "review_token": review}),
        )
        .await;
        assert_eq!(status, 409, "{refusal}");
        assert_eq!(refusal["reason"], json!("review-stale"), "{refusal}");
        assert_eq!(refusal["paths"], json!(["main.tex"]), "{refusal}");
        assert_eq!(site.posted(), 0);

        let (status, compared) =
            reviewed_call(&fixture, &site, "connections/check", json!({})).await;
        assert_eq!(status, 200, "{compared}");
        assert!(compared["first_sync"].is_null(), "{compared}");
        assert_eq!(
            compared["branch"]["files"],
            json!([{"path": "main.tex", "change": "deleted"}]),
            "{compared}"
        );
    }

    #[tokio::test]
    async fn a_reviewed_project_transfer_never_includes_a_later_project_deletion() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n")]).await;
        let connection = synced_remote(&fixture, &site, &bare).await;

        site.publish(&[("main.tex", "hello\n"), ("extra.tex", "more\n")]);
        let review = review_connection(&fixture, &site).await;
        let head = plain_git(&connection.repo(), &["rev-parse", "HEAD"]);
        let origin = plain_git(&bare, &["rev-parse", "main"]);
        site.publish(&[("extra.tex", "more\n")]);
        let (status, refusal) = reviewed_call(
            &fixture,
            &site,
            "connections/to-repository",
            json!({"review_token": review, "reviewed_deletions": []}),
        )
        .await;
        assert_eq!(
            (status, &refusal["reason"]),
            (409, &json!("review-stale")),
            "{refusal}"
        );
        assert_eq!(plain_git(&connection.repo(), &["rev-parse", "HEAD"]), head);
        assert_eq!(plain_git(&bare, &["rev-parse", "main"]), origin);
        assert!(connection.repo().join("main.tex").exists());
    }

    #[tokio::test]
    async fn a_local_project_deletion_requires_confirmation_before_merging() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n"), ("extra.tex", "existing\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();
        pull_from_repository(&fixture.inner, Some(&site.url), &site.project())
            .await
            .unwrap();

        site.publish(&[("main.tex", "hello\n")]);
        let review = review_connection(&fixture, &site).await;
        let head = plain_git(&repo, &["rev-parse", "HEAD"]);
        let (status, refusal) = reviewed_call(
            &fixture,
            &site,
            "connections/to-repository",
            json!({"review_token": review, "reviewed_deletions": []}),
        )
        .await;
        assert_eq!(
            (status, &refusal["reason"]),
            (409, &json!("review-stale")),
            "{refusal}"
        );
        assert_eq!(refusal["paths"], json!(["extra.tex"]));
        assert_eq!(plain_git(&repo, &["rev-parse", "HEAD"]), head);
        assert!(repo.join("extra.tex").exists());

        let (status, sent) = reviewed_call(
            &fixture,
            &site,
            "connections/to-repository",
            json!({"review_token": review, "reviewed_deletions": ["extra.tex"]}),
        )
        .await;
        assert_eq!(status, 200, "{sent}");
        assert!(!repo.join("extra.tex").exists());
    }

    #[tokio::test]
    async fn a_reviewed_origin_transfer_refuses_a_new_tip_and_accepts_the_compared_tip() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n")]).await;
        let connection = synced_remote(&fixture, &site, &bare).await;

        let review = review_connection(&fixture, &site).await;
        let head = plain_git(&connection.repo(), &["rev-parse", "HEAD"]);
        push_elsewhere(fixture.scratch.path(), &bare);
        let (status, refusal) = reviewed_call(
            &fixture,
            &site,
            "connections/to-project",
            json!({"review_token": review, "reviewed_deletions": []}),
        )
        .await;
        assert_eq!(
            (status, &refusal["reason"]),
            (409, &json!("review-stale")),
            "{refusal}"
        );
        assert_eq!(plain_git(&connection.repo(), &["rev-parse", "HEAD"]), head);
        assert_eq!(site.posted(), 0);

        let review = review_connection(&fixture, &site).await;
        let (status, sent) = reviewed_call(
            &fixture,
            &site,
            "connections/to-project",
            json!({"review_token": review, "reviewed_deletions": []}),
        )
        .await;
        assert_eq!(status, 200, "{sent}");
        assert_eq!(sent["pushed"]["files"], json!(1), "{sent}");
        assert_eq!(site.posted(), 1);
        assert!(connection.repo().join("extra.tex").exists());
    }

    #[tokio::test]
    async fn an_incoming_origin_rename_exposes_its_source_for_deletion_review() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let original = "First unchanged line\nSecond unchanged line\nThird unchanged line\nOld\n";
        seed_main(fixture.scratch.path(), &bare, original);
        let site = Site::start(&[("main.tex", original)]).await;
        let connection = synced_remote(&fixture, &site, &bare).await;

        let elsewhere = fixture.scratch.path().join("reseed");
        plain_git(&elsewhere, &["mv", "main.tex", "renamed.tex"]);
        std::fs::write(
            elsewhere.join("renamed.tex"),
            original.replace("Old", "New"),
        )
        .unwrap();
        plain_git(&elsewhere, &["add", "renamed.tex"]);
        plain_git(&elsewhere, &["commit", "-m", "Rename and edit"]);
        plain_git(&elsewhere, &["push", "origin", "main"]);

        let (status, compared) =
            reviewed_call(&fixture, &site, "connections/check", json!({})).await;
        assert_eq!(status, 200, "{compared}");
        assert_eq!(
            compared["origin"]["incoming_files"],
            json!([
                {"path": "main.tex", "change": "deleted"},
                {"path": "renamed.tex", "change": "added"},
            ]),
            "{compared}"
        );

        let review = compared["review_token"].as_str().unwrap();
        let (status, sent) = reviewed_call(
            &fixture,
            &site,
            "connections/to-project",
            json!({"review_token": review, "reviewed_deletions": ["main.tex"]}),
        )
        .await;
        assert_eq!(status, 200, "{sent}");
        assert_eq!(site.posted(), 1);
        assert!(connection.repo().join("renamed.tex").exists());
        assert!(!connection.repo().join("main.tex").exists());
    }

    #[tokio::test]
    async fn to_repository_sends_a_new_project_version_to_the_remote_branch() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n")]).await;
        let connection = synced_remote(&fixture, &site, &bare).await;
        site.publish(&[("main.tex", "hello\n"), ("extra.tex", "more\n")]);

        let review = review_connection(&fixture, &site).await;
        let (status, body) = reviewed_call(
            &fixture,
            &site,
            "connections/to-repository",
            json!({"review_token": review, "reviewed_deletions": []}),
        )
        .await;
        assert_eq!(status, 200, "{body}");
        assert_eq!(body["target"], json!("branch"), "{body}");
        assert_eq!(body["pushed"], json!("pushed"), "{body}");
        assert_eq!(body["compare_url"], Value::Null, "{body}");
        assert_eq!(plain_git(&bare, &["show", "main:extra.tex"]), "more");
        assert!(connection.repo().join("extra.tex").exists());
    }

    #[tokio::test]
    async fn to_repository_to_review_sends_the_branch_to_the_review_branch() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n")]).await;
        let connection = synced_remote(&fixture, &site, &bare).await;
        site.publish(&[("main.tex", "hello\n"), ("extra.tex", "more\n")]);

        let body = to_repository(
            &fixture.inner,
            Some(&site.url),
            &site.project(),
            Some("review"),
        )
        .await
        .unwrap();
        assert_eq!(body["target"], json!("review"), "{body}");
        assert_eq!(body["pushed"], json!("pushed"), "{body}");
        let review = format!("refs/heads/librepaper/{}", connection.link.slug);
        plain_git(&bare, &["rev-parse", "--verify", review.as_str()]);
    }

    #[tokio::test]
    async fn to_repository_stops_at_the_merge_when_both_sides_changed_one_line() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n")]).await;
        let connection = synced_remote(&fixture, &site, &bare).await;
        site.publish(&[("main.tex", "theirs\n")]);
        std::fs::write(connection.repo().join("main.tex"), "mine\n").unwrap();
        plain_git(&connection.repo(), &["commit", "-am", "Mine"]);

        let body = to_repository(&fixture.inner, Some(&site.url), &site.project(), None)
            .await
            .unwrap();
        assert_eq!(body["stopped"], json!("conflicts"), "{body}");
        assert_eq!(site.posted(), 0);
    }

    #[tokio::test]
    async fn to_repository_on_a_local_repository_merges_and_answers_pushed_null() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();
        pull_from_repository(&fixture.inner, Some(&site.url), &site.project())
            .await
            .unwrap();

        let (status, body) = to_repository(
            &fixture.inner,
            Some(&site.url),
            &site.project(),
            Some("review"),
        )
        .await
        .unwrap_err();
        assert_eq!((status, &body["reason"]), (409, &json!("local")), "{body}");
        let (status, _) = to_repository(
            &fixture.inner,
            Some(&site.url),
            &site.project(),
            Some("elsewhere"),
        )
        .await
        .unwrap_err();
        assert_eq!(status, 400);

        site.publish(&[("main.tex", "hello\n"), ("extra.tex", "more\n")]);
        let body = activity::recorded(
            &fixture.inner,
            Some(&site.url),
            &site.project(),
            "to-repository",
            to_repository(&fixture.inner, Some(&site.url), &site.project(), None),
        )
        .await
        .unwrap();
        assert_ne!(body["merged"], json!("up-to-date"), "{body}");
        assert_eq!(body["pushed"], Value::Null, "{body}");
        assert_eq!(body["target"], json!("branch"), "{body}");
        assert_eq!(
            std::fs::read_to_string(repo.join("extra.tex")).unwrap(),
            "more\n"
        );
        assert_eq!(site.posted(), 0);

        let log = activity::entries(&connection.dir);
        assert_eq!(log[0]["action"], json!("to-repository"), "{log:?}");
        assert_eq!(log[0]["ok"], json!(true), "{log:?}");
        assert_eq!(log[0]["summary"]["target"], json!("branch"), "{log:?}");
    }

    #[tokio::test]
    async fn to_project_sends_a_commit_from_the_remote_with_the_given_message() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n")]).await;
        let connection = synced_remote(&fixture, &site, &bare).await;
        push_elsewhere(fixture.scratch.path(), &bare);

        let body = to_project(
            &fixture.inner,
            Some(&site.url),
            &site.project(),
            Some("Sent from the remote"),
        )
        .await
        .unwrap();
        assert_eq!(body["merged_project"], json!(false), "{body}");
        assert!(body["pushed"]["files"].is_number(), "{body}");
        assert_eq!(site.posted(), 1);
        assert!(site.last_post().contains("Sent from the remote"));
        assert!(connection.repo().join("extra.tex").exists());
    }

    #[tokio::test]
    async fn to_project_merges_a_file_the_project_also_changed_on_other_lines() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let lines = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n";
        seed_main(fixture.scratch.path(), &bare, lines);
        let site = Site::start(&[("main.tex", lines)]).await;
        let connection = synced_remote(&fixture, &site, &bare).await;
        let first_line = lines.replace("one\n", "ONE\n");
        site.publish(&[("main.tex", first_line.as_str())]);
        std::fs::write(
            connection.repo().join("main.tex"),
            lines.replace("ten\n", "TEN\n"),
        )
        .unwrap();
        plain_git(&connection.repo(), &["commit", "-am", "Ten"]);

        let body = to_project(
            &fixture.inner,
            Some(&site.url),
            &site.project(),
            Some("Both lines"),
        )
        .await
        .unwrap();
        assert_eq!(body["merged_project"], json!(true), "{body}");
        assert!(body["pushed"]["files"].is_number(), "{body}");
        assert_eq!(site.posted(), 1);
        let merged = std::fs::read_to_string(connection.repo().join("main.tex")).unwrap();
        assert!(
            merged.starts_with("ONE\n") && merged.ends_with("TEN\n"),
            "{merged}"
        );
    }

    #[tokio::test]
    async fn to_project_on_a_local_repository_keeps_the_refusal_for_a_changed_file() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();
        pull_from_repository(&fixture.inner, Some(&site.url), &site.project())
            .await
            .unwrap();
        std::fs::write(repo.join("main.tex"), "mine\n").unwrap();
        plain_git(&repo, &["commit", "-am", "Mine"]);
        site.publish(&[("main.tex", "theirs\n")]);

        let (status, body) = activity::recorded(
            &fixture.inner,
            Some(&site.url),
            &site.project(),
            "to-project",
            to_project(&fixture.inner, Some(&site.url), &site.project(), None),
        )
        .await
        .unwrap_err();
        assert_eq!(
            (status, &body["reason"]),
            (409, &json!("changed")),
            "{body}"
        );
        assert_eq!(
            std::fs::read_to_string(repo.join("main.tex")).unwrap(),
            "mine\n"
        );
        assert_eq!(site.posted(), 0);

        let log = activity::entries(&connection.dir);
        assert_eq!(log[0]["action"], json!("to-project"), "{log:?}");
        assert_eq!(log[0]["ok"], json!(false), "{log:?}");
    }
}
