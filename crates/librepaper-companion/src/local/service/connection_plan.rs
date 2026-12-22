//! What a transfer would do, and the first sync of a connection.
//!
//! `connections/check` reads: it fetches origin and the project's versions
//! without merging anything into the branch, and answers what each transfer
//! would bring. `connections/first-sync` joins a repository and a project that
//! have never met, in one of three ways, and sends the result to both.

use super::*;

use std::path::Component;

use super::connection::{
    claim_connection, merge_stopped, merging, must, open_connection, open_merge, pushed_refusal,
    refuse_uncommitted, require_connected, require_remote_allowed, status_of, stopped, sync_branch,
    web_pull, Connection,
};
use super::git::{refuse_because, run, SYNC_MESSAGE};
use super::steps;
use super::sync::{answer, client_for, failed, refuse, Failure};

use crate::local::git::Limit;

use librepaper_sync::{
    commit_summary, plan, pull, store_for, Error, PlannedChange, PullOptions, PullOutcome,
    PushOptions, PushOutcome, State,
};

/// The most commits a list carries. The page shows the rest as a count.
const MAX_COMMITS: usize = 50;
/// The empty tree: what a branch that has never been pushed is compared with.
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

#[derive(serde::Deserialize)]
struct CheckBody {
    project: String,
    /// The branch a first sync of a URL connection would use. The clone is
    /// switched to it before the comparison is made.
    #[serde(default)]
    branch: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum Keep {
    Repository,
    Project,
    Merge,
}

#[derive(serde::Deserialize)]
struct FirstSyncBody {
    project: String,
    keep: Keep,
    /// Freshness proof returned by the immediately preceding comparison.
    #[serde(default)]
    review_token: Option<String>,
    #[serde(default)]
    branch: Option<String>,
}

/* ------------------------------------------------------------- helpers */

/// The last line of what a failure said, at most 300 characters.
fn detail_of(failure: &Failure) -> Option<String> {
    let text = failure.1["error"].as_str()?;
    let line = text.lines().rev().find(|line| !line.trim().is_empty())?;
    Some(line.chars().take(300).collect())
}

/// Records a step of the sync crate, which runs its own git out of sight of
/// the git runner.
fn note_result<T>(command: impl Into<String>, result: &Result<T, Failure>) {
    match result {
        Ok(_) => steps::note(command, true, None),
        Err(failure) => steps::note(command, false, detail_of(failure)),
    }
}

/// Runs `work` collecting the steps it ran, and adds them to the answer. A
/// refusal carries them too, when any ran.
async fn with_steps(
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

/// Whether the repository has no synced commit yet. A fetch alone records the
/// versions it took in but not a commit, so a first sync stopped at a conflict
/// is still a first sync.
fn is_first_sync(state: &State) -> bool {
    state.head.is_none()
}

fn load_state(inner: &Inner, repo: &Path) -> Result<State, Failure> {
    store_for(repo, &inner.state_home)
        .load()
        .map_err(|error| failed(&error))?
        .ok_or_else(|| failed(&Error::NotLinked))
}

pub(super) struct Review {
    pub branch: String,
    pub head: Option<String>,
    pub project_ref: Option<String>,
    pub project_revision: String,
    pub origin: Option<super::git::ReviewedOrigin>,
    pub deletions: Option<Vec<String>>,
}

pub(super) fn stale_review() -> Failure {
    failed(&Error::ReviewStale)
}

fn require_wire_review(token: Option<&str>) -> Result<&str, Failure> {
    token.ok_or_else(|| {
        refuse_because(
            409,
            "review-required",
            "Compare this connection again before syncing.",
        )
    })
}

async fn reviewed_inputs(
    inner: &Inner,
    connection: &Connection,
    project_revision: String,
) -> Result<(Review, String), Failure> {
    let repo = connection.repo();
    let branch = super::git::branch_name(&repo).await?;
    let head = super::git::head_id(&repo).await?;
    let project_ref = super::git::commit_id(&repo, PROJECT_REF).await?;
    let state = load_state(inner, &repo)?;
    let state = state.to_json().map_err(|error| failed(&error))?;
    let state = librepaper_base::digest::Digest::of(&state).to_hex();
    let origin = if connection.local_root().is_none() {
        Some(super::git::reviewed_origin(&repo, &branch).await?)
    } else {
        None
    };
    let mut rules = Vec::new();
    for name in [".librepaperignore", ".gitignore", ".gitattributes"] {
        rules.push(match std::fs::read(repo.join(name)) {
            Ok(bytes) => Some(librepaper_base::digest::Digest::of(&bytes).to_hex()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(refuse(500, &format!("could not read {name}: {error}"))),
        });
    }
    // Include the connection identity and sync baseline as well as the Git
    // inputs. An approval is only reusable while its inputs still agree.
    let input = json!([
        connection.link.origin(),
        connection.link.slug,
        repo,
        branch,
        head,
        project_ref,
        project_revision,
        state,
        origin,
        rules,
    ]);
    let token = librepaper_base::digest::Digest::of(input.to_string().as_bytes()).to_hex();
    Ok((
        Review {
            branch,
            head,
            project_ref,
            project_revision,
            origin,
            deletions: None,
        },
        token,
    ))
}

pub(super) enum ReviewRequirement<'a> {
    Required(Option<&'a str>),
    #[cfg(test)]
    Fixture,
}

pub(super) async fn require_review(
    inner: &Inner,
    connection: &Connection,
    approval: ReviewRequirement<'_>,
    uses_origin: bool,
) -> Result<Option<Review>, Failure> {
    let supplied = match approval {
        ReviewRequirement::Required(token) => {
            let state = load_state(inner, &connection.repo())?;
            state.refuse_while_pending().map_err(|error| {
                let (status, mut body) = failed(&error);
                if let Some(pending) = state.pending.filter(|_| state.link == connection.link) {
                    body["pending_id"] = json!(pending.request_key);
                }
                (status, body)
            })?;
            require_wire_review(token)?
        }
        #[cfg(test)]
        ReviewRequirement::Fixture => return Ok(None),
    };
    let revision = web_revision(inner, connection).await?;
    let (review, resolved) = reviewed_inputs(inner, connection, revision).await?;
    if supplied != resolved {
        return Err(stale_review());
    }
    if let Some(origin) = review.origin.as_ref().filter(|_| uses_origin) {
        let url = require_remote_allowed(inner, connection).await?;
        origin.require_live(&connection.repo(), &url).await?;
    }
    review.require_head(&connection.repo()).await?;
    Ok(Some(review))
}

impl Review {
    pub(super) async fn require_head(&self, repo: &Path) -> Result<(), Failure> {
        super::git::require_same_branch(repo, &self.branch).await?;
        if super::git::head_id(repo).await? != self.head {
            return Err(stale_review());
        }
        Ok(())
    }
}

pub(super) async fn web_revision(
    inner: &Inner,
    connection: &Connection,
) -> Result<String, Failure> {
    let client = client_for(inner, &connection.link.site)?;
    librepaper_sync::project_revision(&client, &connection.link)
        .await
        .map_err(|error| failed(&error))
}

/// The project's named versions fetched into `refs/librepaper/main`, and not
/// merged into the branch.
async fn web_fetch(
    inner: &Inner,
    connection: &Connection,
    revision: Option<&str>,
) -> Result<PullOutcome, Failure> {
    let client = Arc::new(client_for(inner, &connection.link.site)?);
    let (root, state_home) = (connection.repo(), inner.state_home.clone());
    let handle = tokio::runtime::Handle::current();
    let local = connection.local_root().is_some();
    let revision = revision.map(str::to_owned);
    let outcome = tokio::task::spawn_blocking(move || {
        let store = store_for(&root, &state_home);
        let options = PullOptions {
            merge: false,
            mine: Vec::new(),
            theirs: Vec::new(),
            exclude: Vec::new(),
            branch: sync_branch(&root, local)?,
        };
        match revision {
            Some(revision) => handle.block_on(librepaper_sync::pull_reviewed(
                &client,
                store.as_ref(),
                &options,
                &revision,
            )),
            None => handle.block_on(pull(&client, &root, store.as_ref(), &options)),
        }
    })
    .await
    .map_err(|_| refuse(500, "the fetch stopped"))?
    .map_err(|error| failed(&error))?;
    Ok(outcome)
}

/// The files a push from the branch would send now, with the version name and
/// author it would use.
async fn web_plan(
    inner: &Inner,
    connection: &Connection,
) -> Result<(Vec<PlannedChange>, String, Option<String>), Failure> {
    let client = Arc::new(client_for(inner, &connection.link.site)?);
    let (root, state_home) = (connection.repo(), inner.state_home.clone());
    let handle = tokio::runtime::Handle::current();
    let local = connection.local_root().is_some();
    let from_commit = Some("HEAD".to_owned());
    tokio::task::spawn_blocking(move || -> Result<_, Error> {
        let store = store_for(&root, &state_home);
        let state = store.load()?.ok_or(Error::NotLinked)?;
        let (message, author) = match commit_summary(&root, &state) {
            Some(summary) => (summary.message, Some(summary.author)),
            None => (SYNC_MESSAGE.to_owned(), None),
        };
        let options = PushOptions {
            message: message.clone(),
            author: author.clone(),
            exclude: Vec::new(),
            branch: sync_branch(&root, local)?,
            from_commit,
        };
        let planned = handle.block_on(plan(&client, &root, store.as_ref(), &options))?;
        Ok((planned, message, author))
    })
    .await
    .map_err(|_| refuse(500, "the check stopped"))?
    .map_err(|error| failed(&error))
}

/// What a first sync would meet: the repository's files against the project's.
async fn web_preview(
    inner: &Inner,
    connection: &Connection,
    state: &State,
) -> Result<(Value, String), Failure> {
    let client = Arc::new(client_for(inner, &connection.link.site)?);
    let (root, link) = (connection.repo(), state.link.clone());
    let handle = tokio::runtime::Handle::current();
    let (found, revision) = tokio::task::spawn_blocking(move || {
        handle.block_on(librepaper_sync::preview_with_revision(
            &client,
            &root,
            &link,
            &[],
        ))
    })
    .await
    .map_err(|_| refuse(500, "the check stopped"))?
    .map_err(|error| failed(&error))?;
    let blocked: Vec<Value> = found
        .blocked
        .iter()
        .map(|(path, reason)| json!({"path": path, "reason": reason}))
        .collect();
    Ok((
        json!({
            "project_only": found.project_only,
            "local_only": found.local_only,
            "different": found.different,
            "equal": found.equal,
            "blocked": blocked,
            "excluded": found.excluded,
        }),
        revision,
    ))
}

/// Origin's branches, without `HEAD`.
async fn origin_branches(repo: &Path) -> Result<Vec<String>, Failure> {
    let listed = must(
        repo,
        Limit::Local,
        &[
            "for-each-ref",
            "--format=%(refname:short)",
            "refs/remotes/origin",
        ],
    )
    .await?;
    Ok(listed
        .text()
        .lines()
        .filter(|name| *name != "origin" && *name != "origin/HEAD")
        .map(|name| name.strip_prefix("origin/").unwrap_or(name).to_owned())
        .collect())
}

/// The commits in `range`, newest first, capped, with the full count.
async fn commits(repo: &Path, range: &str) -> Result<(Vec<Value>, usize), Failure> {
    let counted = must(repo, Limit::Local, &["rev-list", "--count", range]).await?;
    let total = counted.text().parse::<usize>().unwrap_or(0);
    let cap = MAX_COMMITS.to_string();
    let listed = must(
        repo,
        Limit::Local,
        &[
            "log",
            "-z",
            "-n",
            cap.as_str(),
            "--format=%H%x00%h%x00%s%x00%an%x00%aI",
            range,
        ],
    )
    .await?;
    let text = String::from_utf8_lossy(&listed.stdout).into_owned();
    let fields: Vec<&str> = text.split('\0').collect();
    let list = fields
        .chunks(5)
        .filter(|chunk| chunk.len() == 5)
        .map(|chunk| {
            json!({
                "commit": chunk[0],
                "short": chunk[1],
                "subject": chunk[2],
                "author": chunk[3],
                "when": chunk[4],
            })
        })
        .collect();
    Ok((list, total))
}

/// The files `git diff --name-status` lists, as the page's changes.
fn name_status(stdout: &[u8]) -> Vec<Value> {
    let text = String::from_utf8_lossy(stdout).into_owned();
    let mut parts = text.split('\0').filter(|part| !part.is_empty());
    let mut changes = Vec::new();
    while let Some(code) = parts.next() {
        let (path, change) = match code.chars().next() {
            Some('R') => {
                parts.next();
                (parts.next(), "renamed")
            }
            Some('C') => {
                parts.next();
                (parts.next(), "added")
            }
            Some('A') => (parts.next(), "added"),
            Some('D') => (parts.next(), "deleted"),
            _ => (parts.next(), "modified"),
        };
        if let Some(path) = path {
            changes.push(json!({"path": path, "change": change}));
        }
    }
    changes
}

/// The checked-out branch, or an empty name when HEAD is detached.
async fn current_branch_of(repo: &Path) -> Result<String, Failure> {
    let named = run(
        repo,
        Limit::Local,
        &["symbolic-ref", "--short", "-q", "HEAD"],
    )
    .await?;
    match named.code {
        0 => Ok(named.text()),
        1 => Ok(String::new()),
        _ => Err(super::git::declined(&named)),
    }
}

/// Whether `reference` names an object in the repository.
pub(super) async fn has_ref(repo: &Path, reference: &str) -> Result<bool, Failure> {
    let output = run(
        repo,
        Limit::Local,
        &["rev-parse", "-q", "--verify", reference],
    )
    .await?;
    match output.code {
        0 => Ok(true),
        1 => Ok(false),
        _ => Err(super::git::declined(&output)),
    }
}

/// The checked-out branch's existing upstream ref, if it resolves to an object.
async fn upstream_ref(repo: &Path) -> Result<Option<String>, Failure> {
    let branch = current_branch_of(repo).await?;
    if branch.is_empty() {
        return Ok(None);
    }
    let reference = format!("refs/heads/{branch}");
    let listed = run(
        repo,
        Limit::Local,
        &["for-each-ref", "--format=%(upstream)", reference.as_str()],
    )
    .await?;
    if !listed.success() {
        return Err(super::git::declined(&listed));
    }
    let upstream = listed.text();
    if upstream.is_empty() || !has_ref(repo, &upstream).await? {
        Ok(None)
    } else {
        Ok(Some(upstream))
    }
}

/* --------------------------------------------------------------- check */

/// Looks at everything a transfer would move, and changes nothing in the
/// branch. It fetches origin and the project's versions to know.
///
/// Before the first sync an origin that cannot be fetched fails the whole
/// check, since the branch list needs it. After the first sync the check still
/// answers `status`, `project` and `branch`, and `origin` is
/// `{"error": <the failure's JSON body>}` (its `reason` and `message` intact,
/// as a sign-in reason would be) in place of the incoming and outgoing commits.
pub(super) async fn handle_check(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    let body = match read_json_body::<CheckBody>(request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    answer(check(inner, origin, &body.project, body.branch.as_deref()).await)
}

async fn check(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
    branch: Option<&str>,
) -> Result<Value, Failure> {
    with_steps(async {
        let connection = open_connection(inner, origin, project)?;
        let _hold = claim_connection(inner, &connection)?;
        let repo = require_connected(inner, &connection).await?;
        let local = connection.local_root().is_some();
        if open_merge(&connection, &repo).await? {
            return Ok(json!({
                "status": status_of(inner, &connection).await?,
                "first_sync": null,
                "project": null,
                "branch": null,
                "origin": null,
                "branches": [],
            }));
        }
        let mut state = load_state(inner, &repo)?;
        let first = is_first_sync(&state);
        // After the first sync an unreachable origin costs the answer its
        // origin side only; the project's side does not need it.
        let mut origin_error: Option<Value> = None;
        if !local {
            let url = require_remote_allowed(inner, &connection).await?;
            let fetched = super::git::fetch_origin_pinned(&repo, &url).await?;
            if !fetched.success() {
                let failure = super::git::remote_failure(&fetched);
                if first {
                    return Err(failure);
                }
                origin_error = Some(failure.1);
            }
            // Before the first sync the person may pick the branch to join, and
            // the comparison must describe that one.
            let chosen = branch
                .map(str::trim)
                .filter(|branch| first && !branch.is_empty());
            if let Some(branch) = chosen {
                switch_branch(inner, &repo, &mut state, branch).await?;
            }
            if first {
                let target = super::git::branch_name(&repo).await?;
                super::git::adopt_live_unborn_origin(&repo, &url, &target).await?;
            }
        }
        // A first sync reads the project directly. Fetching its versions
        // would bind the branch that is checked out now, before the person
        // has chosen one.
        let checked_branch = super::git::branch_name(&repo).await?;
        let checked_head = super::git::head_id(&repo).await?;
        let mut project_revision = if first {
            String::new()
        } else {
            web_revision(inner, &connection).await?
        };
        if !first {
            let fetched = web_fetch(inner, &connection, Some(&project_revision)).await;
            note_result(
                "librepaper fetch project versions into refs/librepaper/main",
                &fetched,
            );
            fetched?;
        }
        let mut first_sync = Value::Null;
        let mut project_side = Value::Null;
        let mut branch_side = Value::Null;
        if first {
            let found = web_preview(inner, &connection, &state).await;
            note_result("librepaper compare the repository with the project", &found);
            let branches = if local {
                Vec::new()
            } else {
                origin_branches(&repo).await?
            };
            let branch = current_branch_of(&repo).await?;
            let (preview, revision) = found?;
            project_revision = revision;
            first_sync = json!({"preview": preview, "branches": branches, "branch": branch});
        } else {
            project_side = project_changes(&repo).await?;
            let planned = web_plan(inner, &connection).await;
            note_result("librepaper list the files a push would send", &planned);
            let (files, message, author) = planned?;
            let files: Vec<Value> = files
                .iter()
                .map(|file| json!({"path": file.path, "change": file.change}))
                .collect();
            branch_side = json!({"files": files, "message": message, "author": author});
        }
        let origin_side = if let Some(error) = origin_error {
            json!({"error": error})
        } else if !local {
            let url = require_remote_allowed(inner, &connection).await?;
            match origin_changes(&repo, &url).await {
                Ok(changes) => changes,
                Err(failure) if first => return Err(failure),
                Err((_, error)) => json!({"error": error}),
            }
        } else {
            Value::Null
        };
        let branches = if local {
            Vec::new()
        } else {
            origin_branches(&repo).await?
        };
        let status = status_of(inner, &connection).await?;
        let (review, token) = reviewed_inputs(inner, &connection, project_revision).await?;
        if review.branch != checked_branch || review.head != checked_head {
            return Err(stale_review());
        }
        Ok(json!({
            "status": status,
            "first_sync": first_sync,
            "project": project_side,
            "branch": branch_side,
            "origin": origin_side,
            "branches": branches,
            "review_token": token,
        }))
    })
    .await
}

/// The project's versions the branch does not have, and the files they change.
async fn project_changes(repo: &Path) -> Result<Value, Failure> {
    let reference = "refs/librepaper/main";
    if !has_ref(repo, reference).await? {
        return Ok(json!({"versions": [], "versions_total": 0, "files": []}));
    }
    let range = format!("HEAD..{reference}");
    let (versions, total) = commits(repo, &range).await?;
    let files = project_files(repo, "HEAD", reference).await?;
    Ok(json!({"versions": versions, "versions_total": total, "files": files}))
}

async fn project_files(repo: &Path, head: &str, project: &str) -> Result<Vec<Value>, Failure> {
    let range = format!("{head}...{project}");
    name_status_of(repo, &["diff", "--name-status", "-z", &range]).await
}

pub(super) async fn require_project_deletions(repo: &Path, review: &Review) -> Result<(), Failure> {
    let (Some(head), Some(project), Some(deletions)) = (
        review.head.as_deref(),
        review.project_ref.as_deref(),
        review.deletions.as_ref(),
    ) else {
        return Ok(());
    };
    let files = project_files(repo, head, project).await?;
    let unexpected: Vec<String> = files
        .iter()
        .filter(|file| file["change"] == "deleted")
        .filter_map(|file| file["path"].as_str())
        .filter(|path| !deletions.iter().any(|approved| approved == path))
        .map(str::to_owned)
        .collect();
    if unexpected.is_empty() {
        Ok(())
    } else {
        Err(failed(&Error::UnreviewedDeletions(unexpected)))
    }
}

/// The files a `git diff --name-status -z` answers, or none when it fails.
async fn name_status_of(repo: &Path, args: &[&str]) -> Result<Vec<Value>, Failure> {
    let diff = run(repo, Limit::Local, args).await?;
    if !diff.success() {
        return Err(super::git::declined(&diff));
    }
    Ok(name_status(&diff.stdout))
}

/// What origin has that the branch lacks, and the other way round. Without an
/// upstream nothing comes in, and every file of the branch goes out: the first
/// push creates the branch.
async fn origin_changes(repo: &Path, url: &str) -> Result<Value, Failure> {
    if super::git::head_id(repo).await?.is_none() {
        let Some(upstream) = super::git::require_origin_upstream(repo).await? else {
            return Ok(empty_origin_comparison(false));
        };
        if super::git::initial_origin_creation_is_valid(repo, url, &upstream).await? {
            return Ok(empty_origin_comparison(true));
        }
        return Err(refuse_because(
            409,
            "upstream-deleted",
            "The origin branch this repository follows was deleted. Choose a new upstream before comparing.",
        ));
    }
    let Some(upstream) = super::git::require_origin_upstream(repo).await? else {
        return untracked_origin_comparison(repo).await;
    };
    let Some(live_oid) = super::git::live_branch_tip(repo, url, &upstream).await? else {
        if super::git::initial_origin_creation_allowed(repo, &upstream).await? {
            return untracked_origin_comparison(repo).await;
        }
        return Err(refuse_because(
            409,
            "upstream-deleted",
            "The origin branch this repository follows was deleted. Choose a new upstream before comparing.",
        ));
    };
    let tracking = format!(
        "refs/remotes/origin/{}",
        upstream.trim_start_matches("refs/heads/")
    );
    if super::git::commit_id(repo, &tracking).await?.as_deref() != Some(live_oid.as_str()) {
        return Err(refuse_because(
            409,
            "origin-changed",
            "The origin branch changed while it was being compared. Refresh and try again.",
        ));
    }
    let incoming_range = format!("HEAD..{live_oid}");
    let outgoing_range = format!("{live_oid}..HEAD");
    let compare_range = format!("HEAD...{live_oid}");
    let reverse_compare_range = format!("{live_oid}...HEAD");
    let (incoming, incoming_total) = commits(repo, &incoming_range).await?;
    let (outgoing, outgoing_total) = commits(repo, &outgoing_range).await?;
    // The project may send a Git rename as a delete and a create. Expose
    // the source path so the deletion can be reviewed before the transfer.
    let incoming_files = name_status_of(
        repo,
        &[
            "diff",
            "--name-status",
            "--no-renames",
            "-z",
            compare_range.as_str(),
        ],
    )
    .await?;
    let outgoing_files = name_status_of(
        repo,
        &[
            "diff",
            "--name-status",
            "-z",
            reverse_compare_range.as_str(),
        ],
    )
    .await?;
    Ok(json!({
        "upstream": true,
        "incoming": incoming,
        "incoming_total": incoming_total,
        "outgoing": outgoing,
        "outgoing_total": outgoing_total,
        "incoming_files": incoming_files,
        "outgoing_files": outgoing_files,
    }))
}

async fn untracked_origin_comparison(repo: &Path) -> Result<Value, Failure> {
    let outgoing_files =
        name_status_of(repo, &["diff", "--name-status", "-z", EMPTY_TREE, "HEAD"]).await?;
    Ok(json!({
        "upstream": false,
        "incoming": [], "incoming_total": 0,
        "outgoing": [], "outgoing_total": 0,
        "incoming_files": [], "outgoing_files": outgoing_files,
    }))
}

fn empty_origin_comparison(upstream: bool) -> Value {
    json!({
        "upstream": upstream,
        "incoming": [], "incoming_total": 0,
        "outgoing": [], "outgoing_total": 0,
        "incoming_files": [], "outgoing_files": [],
    })
}

/* ---------------------------------------------------------------- file */

/// The project's versions of the files, fetched by a check.
const PROJECT_REF: &str = "refs/librepaper/main";
/// A file over this size is not read for a diff.
const MAX_FILE_BYTES: usize = 1024 * 1024;
/// The leading bytes searched for a NUL, which marks a file as binary.
const BINARY_PROBE_BYTES: usize = 8000;

#[derive(serde::Deserialize)]
struct FileBody {
    project: String,
    path: String,
    /// "incoming": what the project would receive. "outgoing": what the
    /// repository would receive.
    side: String,
    #[serde(default)]
    review_token: Option<String>,
}

/// Both sides of one file, for a diff. Changes nothing.
pub(super) async fn handle_file(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    let body = match read_json_body::<FileBody>(request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    answer(file(inner, origin, &body).await)
}

async fn file(inner: &Inner, origin: Option<&str>, body: &FileBody) -> Result<Value, Failure> {
    // Reading objects is safe beside another git operation, so no claim is taken.
    let connection = open_connection(inner, origin, &body.project)?;
    let repo = require_connected(inner, &connection).await?;
    let incoming = match body.side.as_str() {
        "incoming" => true,
        "outgoing" => false,
        _ => {
            return Err(refuse_because(
                400,
                "side",
                "The side is incoming or outgoing.",
            ))
        }
    };
    if unsafe_path(&body.path) {
        return Err(refuse_because(
            400,
            "path",
            "The path is a file inside the folder of the project.",
        ));
    }
    let local = connection.local_root().is_some();
    let path = body.path.as_str();
    let review = match body.review_token.as_deref() {
        Some(token) => {
            require_review(
                inner,
                &connection,
                ReviewRequirement::Required(Some(token)),
                !local,
            )
            .await?
        }
        None => None,
    };
    let head = review
        .as_ref()
        .map_or(Some("HEAD"), |review| review.head.as_deref());
    let project = if let Some(review) = &review {
        review.project_ref.as_deref()
    } else {
        has_ref(&repo, PROJECT_REF).await?.then_some(PROJECT_REF)
    };
    let upstream = if local {
        None
    } else if let Some(review) = &review {
        review.origin.as_ref().and_then(|origin| origin.tip.clone())
    } else {
        upstream_ref(&repo).await?
    };
    let upstream = upstream.as_deref();
    let (old_rev, new_rev) = if incoming {
        let new_rev = match (head, upstream) {
            (Some(head), Some(upstream))
                if differs(&repo, &format!("{head}...{upstream}"), path).await? =>
            {
                Some(upstream)
            }
            _ => head,
        };
        (project, new_rev)
    } else {
        let new_rev = match (head, project) {
            (Some(head), Some(project))
                if differs(&repo, &format!("{head}...{project}"), path).await? =>
            {
                Some(project)
            }
            _ => head,
        };
        (if local { head } else { upstream }, new_rev)
    };
    // Sizes first, so a huge file is never read into memory.
    let old_entry = tree_blob(&repo, old_rev, path).await?;
    let new_entry = tree_blob(&repo, new_rev, path).await?;
    let old_size = old_entry.as_ref().map(|(_, size)| *size);
    let new_size = new_entry.as_ref().map(|(_, size)| *size);
    let too_large = [old_size, new_size]
        .into_iter()
        .flatten()
        .any(|size| size > MAX_FILE_BYTES);
    if too_large {
        return Ok(json!({
            "path": body.path,
            "side": body.side,
            "old": null,
            "new": null,
            "binary": false,
            "too_large": true,
        }));
    }
    let old = blob_at(&repo, old_entry.as_ref().map(|(object, _)| object.as_str())).await?;
    let new = blob_at(&repo, new_entry.as_ref().map(|(object, _)| object.as_str())).await?;
    let binary = [old.as_ref(), new.as_ref()]
        .into_iter()
        .flatten()
        .any(|bytes| is_binary(bytes));
    let shown = |bytes: &Option<Vec<u8>>| {
        if binary {
            None
        } else {
            bytes
                .as_ref()
                .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
        }
    };
    Ok(json!({
        "path": body.path,
        "side": body.side,
        "old": shown(&old),
        "new": shown(&new),
        "binary": binary,
        "too_large": false,
    }))
}

/// A path that is not a file inside the project's folder: an empty one, an
/// absolute one, one with a `..` part, or one with a NUL.
fn unsafe_path(path: &str) -> bool {
    let parts = Path::new(path);
    path.is_empty()
        || path.contains('\0')
        || parts.is_absolute()
        || parts.components().any(|part| part == Component::ParentDir)
}

/// The blob object and its byte size, or none when the tree has no such file.
async fn tree_blob(
    repo: &Path,
    rev: Option<&str>,
    path: &str,
) -> Result<Option<(String, usize)>, Failure> {
    let Some(rev) = rev else {
        return Ok(None);
    };
    let pathspec = format!(":(literal){path}");
    let listed = run(
        repo,
        Limit::Local,
        &["ls-tree", "-z", "--full-tree", rev, "--", pathspec.as_str()],
    )
    .await?;
    if !listed.success() {
        return Err(super::git::declined(&listed));
    }
    for entry in String::from_utf8_lossy(&listed.stdout).split('\0') {
        let Some((metadata, found_path)) = entry.split_once('\t') else {
            continue;
        };
        if found_path != path {
            continue;
        }
        let mut fields = metadata.split_whitespace();
        let _mode = fields.next();
        let kind = fields.next();
        let object = fields.next();
        if kind == Some("blob") {
            let Some(object) = object.map(str::to_owned) else {
                return Err(refuse(500, "Git returned an incomplete tree entry."));
            };
            let size = run(repo, Limit::Local, &["cat-file", "-s", object.as_str()]).await?;
            if !size.success() {
                return Err(super::git::declined(&size));
            }
            let size = size.text().parse::<usize>().map_err(|error| {
                refuse(500, &format!("Git returned an invalid file size: {error}"))
            })?;
            return Ok(Some((object, size)));
        }
    }
    Ok(None)
}

/// Read the blob that passed the size check, if present.
async fn blob_at(repo: &Path, object: Option<&str>) -> Result<Option<Vec<u8>>, Failure> {
    let Some(object) = object else {
        return Ok(None);
    };
    let blob = run(repo, Limit::Local, &["cat-file", "blob", object]).await?;
    if !blob.success() {
        return Err(super::git::declined(&blob));
    }
    Ok(Some(blob.stdout))
}

/// Whether `path` differs between the two sides of `range`, as
/// `git diff --quiet` says (exit 1). Invalid comparisons are refusals.
async fn differs(repo: &Path, range: &str, path: &str) -> Result<bool, Failure> {
    let pathspec = format!(":(literal){path}");
    let diff = run(
        repo,
        Limit::Local,
        &["diff", "--quiet", range, "--", pathspec.as_str()],
    )
    .await?;
    match diff.code {
        0 => Ok(false),
        1 => Ok(true),
        _ => Err(super::git::declined(&diff)),
    }
}

/// Whether a NUL sits in the first bytes, or the file is not UTF-8.
fn is_binary(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(BINARY_PROBE_BYTES)];
    head.contains(&0) || std::str::from_utf8(bytes).is_err()
}

/* -------------------------------------------------------------- branch */

#[derive(serde::Deserialize)]
struct BranchBody {
    project: String,
    branch: String,
}

/// Switches a remote connection to another branch of origin, so the next check
/// compares that one.
pub(super) async fn handle_branch(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    let body = match read_json_body::<BranchBody>(request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    answer(change_branch(inner, origin, &body).await)
}

async fn change_branch(
    inner: &Inner,
    origin: Option<&str>,
    body: &BranchBody,
) -> Result<Value, Failure> {
    with_steps(async {
        let connection = open_connection(inner, origin, &body.project)?;
        let _hold = claim_connection(inner, &connection)?;
        let repo = require_connected(inner, &connection).await?;
        if connection.local_root().is_some() {
            return Err(refuse_because(
                409,
                "local",
                "A folder syncs the branch checked out in it. Switch it with git.",
            ));
        }
        if open_merge(&connection, &repo).await? {
            return Err(merging(inner, &connection).await);
        }
        super::connection::refuse_pending_disconnect(&repo, &inner.state_home).await?;
        refuse_uncommitted(&connection, &repo).await?;
        let url = require_remote_allowed(inner, &connection).await?;
        // A branch pushed since the last fetch is not known until origin is
        // fetched again.
        let fetched = super::git::fetch_origin_pinned(&repo, &url).await?;
        if !fetched.success() {
            return Err(super::git::remote_failure(&fetched));
        }
        let mut state = load_state(inner, &repo)?;
        switch_branch(inner, &repo, &mut state, body.branch.trim()).await?;
        Ok(json!({"status": status_of(inner, &connection).await?}))
    })
    .await
}

/* ---------------------------------------------------------- first sync */

/// Joins a repository and a project that have never met: the project's files
/// are merged into the branch, then the result goes to the project and, for a
/// repository with an origin, to origin.
pub(super) async fn handle_first_sync(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    let body = match read_json_body::<FirstSyncBody>(request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let result = Box::pin(first_sync_reviewed(
        inner,
        origin,
        &body,
        ReviewRequirement::Required(body.review_token.as_deref()),
    ))
    .await;
    if let Ok(connection) = open_connection(inner, origin, &body.project) {
        super::activity::record(&connection, "first-sync", &result);
    }
    answer(result)
}

#[cfg(test)]
async fn first_sync(
    inner: &Inner,
    origin: Option<&str>,
    body: &FirstSyncBody,
) -> Result<Value, Failure> {
    first_sync_reviewed(inner, origin, body, ReviewRequirement::Fixture).await
}

async fn first_sync_reviewed(
    inner: &Inner,
    origin: Option<&str>,
    body: &FirstSyncBody,
    approval: ReviewRequirement<'_>,
) -> Result<Value, Failure> {
    with_steps(async {
        let connection = open_connection(inner, origin, &body.project)?;
        let _hold = claim_connection(inner, &connection)?;
        let repo = require_connected(inner, &connection).await?;
        let local = connection.local_root().is_some();
        let mut state = load_state(inner, &repo)?;
        if !is_first_sync(&state) {
            return Err(refuse_because(
                409,
                "synced",
                "The first sync is already done.",
            ));
        }
        if open_merge(&connection, &repo).await? {
            return Err(merging(inner, &connection).await);
        }
        refuse_uncommitted(&connection, &repo).await?;
        let mut review = require_review(inner, &connection, approval, !local).await?;
        if let Some(review) = &mut review {
            // First sync never approves project deletions. A resolved merge
            // can remove files that were present in the first comparison.
            review.deletions = Some(Vec::new());
            if body
                .branch
                .as_deref()
                .is_some_and(|branch| branch != review.branch)
            {
                return Err(stale_review());
            }
        } else if !local {
            let url = require_remote_allowed(inner, &connection).await?;
            if let Some(branch) = &body.branch {
                switch_branch(inner, &repo, &mut state, branch).await?;
            }
            let branch = super::git::branch_name(&repo).await?;
            super::git::adopt_live_unborn_origin(&repo, &url, &branch).await?;
        }
        let transfer_branch = super::git::branch_name(&repo).await?;
        if !local {
            let url = require_remote_allowed(inner, &connection).await?;
            if let Some(upstream) = super::git::require_origin_upstream(&repo).await? {
                if super::git::initial_origin_creation_is_valid(&repo, &url, &upstream).await? {
                    super::git::require_same_branch(&repo, &transfer_branch).await?;
                    super::git::remember_initial_origin_creation(&repo, &upstream).await?;
                }
            }
        }

        // The project's commit is merged into the branch, unless it already
        // is: a merge the person resolved is finished by this same call.
        if !fetched_is_merged(&repo, &state).await? {
            let revision = review
                .as_ref()
                .map(|review| review.project_revision.as_str());
            let fetched = web_fetch(inner, &connection, revision).await;
            note_result(
                "librepaper fetch project versions into refs/librepaper/main",
                &fetched,
            );
            fetched?;
            super::git::require_same_branch(&repo, &transfer_branch).await?;
            if let Some(review) = &review {
                review.require_head(&repo).await?;
            }
            if let Some(project_tip) = super::git::commit_id(&repo, PROJECT_REF).await? {
                let mut args = vec![
                    "merge",
                    "--no-edit",
                    "--allow-unrelated-histories",
                    "--no-overwrite-ignore",
                ];
                match body.keep {
                    Keep::Repository => args.extend(["-X", "ours"]),
                    Keep::Project => args.extend(["-X", "theirs"]),
                    Keep::Merge => {}
                }
                args.push(&project_tip);
                super::git::check_merge_ignored(&repo, &project_tip).await?;
                super::git::require_same_branch(&repo, &transfer_branch).await?;
                let merged = run(&repo, Limit::Local, &args).await?;
                if !merged.success() {
                    if !super::git::conflicted_paths(&repo).await?.is_empty() {
                        return stopped(inner, &connection).await;
                    }
                    return Err(super::git::declined(&merged));
                }
            }
        }

        // The web pull finds the fetch merged and records it as the baseline.
        super::git::require_same_branch(&repo, &transfer_branch).await?;
        let promoted = if review.is_some() {
            let project_tip = super::git::commit_id(&repo, PROJECT_REF).await?;
            super::connection::web_merge_reviewed(inner, &connection, project_tip.as_deref()).await
        } else {
            web_pull(inner, &connection).await
        };
        note_result(
            "librepaper record the project's versions as merged",
            &promoted,
        );
        if merge_stopped(&promoted?)? {
            return stopped(inner, &connection).await;
        }

        super::git::require_same_branch(&repo, &transfer_branch).await?;
        let sent =
            super::connection::web_push_reviewed(inner, &connection, None, review.as_ref()).await;
        let command = match &sent {
            Ok(PushOutcome::Pushed { files, .. }) => {
                format!("librepaper send {files} files to the project")
            }
            _ => "librepaper send the branch's changes to the project".to_owned(),
        };
        note_result(command, &sent);
        let sent = sent?;
        if let Some(refusal) = pushed_refusal(&sent) {
            return Err(refusal);
        }
        let pushed = match sent {
            PushOutcome::Pushed { files, .. } => json!({"files": files}),
            _ => json!({"nothing": true}),
        };

        let origin_result = if local {
            Value::Null
        } else {
            super::git::require_same_branch(&repo, &transfer_branch).await?;
            let url = require_remote_allowed(inner, &connection).await?;
            super::git::run_push_reviewed(
                &repo,
                &transfer_branch,
                &url,
                review.as_ref().and_then(|review| review.origin.as_ref()),
                None,
            )
            .await?["status"]
                .clone()
        };
        Ok(json!({
            "status": status_of(inner, &connection).await?,
            "pushed": pushed,
            "origin": origin_result,
        }))
    })
    .await
}

/// Whether the project's fetched commit is already part of the branch.
async fn fetched_is_merged(repo: &Path, state: &State) -> Result<bool, Failure> {
    let Some(fetched) = &state.fetched else {
        return Ok(false);
    };
    let result = run(
        repo,
        Limit::Local,
        &[
            "merge-base",
            "--is-ancestor",
            fetched.commit.as_str(),
            "HEAD",
        ],
    )
    .await?;
    match result.code {
        0 => Ok(true),
        1 => Ok(false),
        _ => Err(super::git::declined(&result)),
    }
}

/// Checks out `branch` of origin when it is not the checked-out one. A state
/// already bound to the old branch is bound to the new one. Before the first
/// sync, a fetch of the project's versions made on the old branch is dropped
/// (`state.fetched` and `refs/librepaper/main`), since the first sync on the
/// new branch must fetch again with that branch's rules.
async fn switch_branch(
    inner: &Inner,
    repo: &Path,
    state: &mut State,
    branch: &str,
) -> Result<(), Failure> {
    if state.pending.is_some() {
        return Err(refuse_because(
            409,
            "pending",
            "A send to the project is still pending. Retry it before changing the connection.",
        ));
    }
    let current = current_branch_of(repo).await?;
    if current == branch && state.branch.as_deref().is_none_or(|bound| bound == branch) {
        return Ok(());
    }
    let was_synced = !is_first_sync(state);
    if !origin_branches(repo)
        .await?
        .iter()
        .any(|name| name == branch)
    {
        return Err(refuse_because(
            400,
            "branch",
            &format!("{branch} is not a branch of the origin."),
        ));
    }
    if current != branch {
        let local = format!("refs/heads/{branch}");
        if has_ref(repo, &local).await? {
            must(
                repo,
                Limit::Local,
                &["switch", "--no-overwrite-ignore", branch],
            )
            .await?;
        } else {
            let remote = format!("origin/{branch}");
            must(
                repo,
                Limit::Local,
                &[
                    "switch",
                    "--no-overwrite-ignore",
                    "-c",
                    branch,
                    "--track",
                    remote.as_str(),
                ],
            )
            .await?;
        }
    }
    let mut changed = false;
    if state.branch.is_some() {
        state.branch = Some(branch.to_owned());
        changed = true;
    }
    // Agreement belongs to one branch. Carrying it to another branch can
    // turn files that never existed there into deletion candidates.
    if was_synced {
        let binding = state.branch.clone();
        *state = State::new(state.link.clone());
        state.branch = binding;
        changed = true;
    }
    if is_first_sync(state) {
        if state.fetched.take().is_some() {
            changed = true;
        }
        must(repo, Limit::Local, &["update-ref", "-d", PROJECT_REF]).await?;
    }
    if changed {
        store_for(repo, &inner.state_home)
            .save(state)
            .map_err(|error| failed(&error))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::connection::tests::{
        bare_remote, git_ready, local_repository, plain_git, text, Fixture, Site,
    };
    use super::super::connection::{connect_local, run_connect};
    use super::*;

    /// A local repository holding `main.tex` as "hello", linked to a project
    /// that holds `main.tex` as "project" and an `extra.tex` the repository
    /// lacks.
    async fn unsynced() -> (Fixture, PathBuf, Site) {
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "project\n"), ("extra.tex", "more\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();
        (fixture, repo, site)
    }

    fn sync_request(site: &Site, keep: Keep) -> FirstSyncBody {
        FirstSyncBody {
            project: site.project(),
            keep,
            review_token: None,
            branch: None,
        }
    }

    #[tokio::test]
    async fn checking_a_fresh_link_answers_the_first_sync_with_the_preview() {
        if !git_ready().await {
            return;
        }
        let (fixture, _repo, site) = unsynced().await;
        let body = check(&fixture.inner, Some(&site.url), &site.project(), None)
            .await
            .unwrap();
        let first = &body["first_sync"];
        assert_eq!(
            first["preview"]["project_only"],
            json!(["extra.tex"]),
            "{body}"
        );
        assert_eq!(first["preview"]["different"], json!(["main.tex"]), "{body}");
        assert_eq!(first["preview"]["local_only"], json!([]), "{body}");
        assert_eq!(first["branches"], json!([]), "{body}");
        assert_eq!(first["branch"], json!("main"), "{body}");
        assert_eq!(body["project"], Value::Null, "{body}");
        assert_eq!(body["branch"], Value::Null, "{body}");
        assert_eq!(body["origin"], Value::Null, "{body}");
        assert!(body["steps"].is_array(), "{body}");
        assert_eq!(site.posted(), 0);
    }

    #[tokio::test]
    async fn an_empty_origin_has_an_empty_check_and_accepts_its_first_sync() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        plain_git(
            fixture.scratch.path(),
            &["init", "--bare", "-b", "main", "empty.git"],
        );
        let bare = fixture.scratch.path().join("empty.git");
        let site = Site::start(&[("main.tex", "project\n")]).await;
        let connection = fixture.connection_on(&site);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let repo = connection.repo();
        let url = require_remote_allowed(&fixture.inner, &connection)
            .await
            .unwrap();
        let comparison = origin_changes(&repo, &url).await.unwrap();
        assert_eq!(comparison["incoming"], json!([]), "{comparison}");
        assert_eq!(comparison["outgoing_files"], json!([]), "{comparison}");

        let checked = check(&fixture.inner, Some(&site.url), &site.project(), None)
            .await
            .unwrap();
        assert!(checked["first_sync"].is_object(), "{checked}");
        let synced = first_sync(
            &fixture.inner,
            Some(&site.url),
            &sync_request(&site, Keep::Merge),
        )
        .await
        .unwrap();
        assert_eq!(synced["origin"], json!("pushed"), "{synced}");
        assert!(std::process::Command::new("git")
            .arg("--git-dir")
            .arg(&bare)
            .args(["show-ref", "--verify", "--quiet", "refs/heads/main"])
            .status()
            .unwrap()
            .success());
    }

    #[tokio::test]
    async fn an_origin_branch_that_appears_after_an_empty_clone_is_adopted_safely() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        plain_git(
            fixture.scratch.path(),
            &["init", "--bare", "-b", "main", "empty.git"],
        );
        let bare = fixture.scratch.path().join("empty.git");
        let site = Site::start(&[("project.tex", "project\n")]).await;
        let connection = fixture.connection_on(&site);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let seed = fixture.scratch.path().join("seed");
        plain_git(fixture.scratch.path(), &["clone", text(&bare), "seed"]);
        std::fs::write(seed.join("remote.tex"), "origin\n").unwrap();
        plain_git(&seed, &["add", "remote.tex"]);
        plain_git(&seed, &["commit", "-m", "Origin appeared"]);
        plain_git(&seed, &["push", "origin", "HEAD:refs/heads/main"]);

        let repo = connection.repo();
        let ignored = repo.join("remote.tex");
        std::fs::write(repo.join(".git/info/exclude"), "remote.tex\n").unwrap();
        std::fs::write(&ignored, "keep this ignored file\n").unwrap();
        let blocked = check(&fixture.inner, Some(&site.url), &site.project(), None).await;
        assert!(blocked.is_err());
        assert_eq!(
            std::fs::read_to_string(&ignored).unwrap(),
            "keep this ignored file\n"
        );
        assert!(super::super::git::head_id(&repo).await.unwrap().is_none());

        std::fs::remove_file(&ignored).unwrap();
        std::fs::write(repo.join(".git/info/exclude"), "").unwrap();
        let checked = check(&fixture.inner, Some(&site.url), &site.project(), None)
            .await
            .unwrap();
        assert!(checked["first_sync"].is_object(), "{checked}");
        assert_eq!(
            super::super::git::head_id(&repo).await.unwrap(),
            Some(plain_git(&seed, &["rev-parse", "HEAD"])),
        );
        let synced = first_sync(
            &fixture.inner,
            Some(&site.url),
            &sync_request(&site, Keep::Merge),
        )
        .await
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(repo.join("remote.tex")).unwrap(),
            "origin\n"
        );
        assert_eq!(synced["origin"], json!("pushed"), "{synced}");
    }

    #[tokio::test]
    async fn pinned_transport_accepts_equals_in_the_approved_url() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = fixture.scratch.path().join("paper=approved.git");
        plain_git(
            fixture.scratch.path(),
            &["init", "--bare", "-b", "main", "paper=approved.git"],
        );
        let output = super::super::git::run_pinned(
            fixture.scratch.path(),
            Limit::Transport,
            text(&bare),
            &["ls-remote", "--", "@APPROVED_ORIGIN@"],
            &["ls-remote", "origin"],
        )
        .await
        .unwrap();
        assert!(output.success(), "{}", output.said());
    }

    #[tokio::test]
    async fn an_initial_push_retry_keeps_its_verified_creation_intent() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        plain_git(
            fixture.scratch.path(),
            &["init", "--bare", "-b", "main", "empty.git"],
        );
        let bare = fixture.scratch.path().join("empty.git");
        let site = Site::start(&[("main.tex", "project\n")]).await;
        let connection = fixture.connection_on(&site);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let repo = connection.repo();
        std::fs::write(repo.join("main.tex"), "first commit\n").unwrap();
        plain_git(&repo, &["add", "main.tex"]);
        plain_git(&repo, &["commit", "-m", "Initial"]);
        super::super::git::remember_initial_origin_creation(&repo, "refs/heads/main")
            .await
            .unwrap();
        let branch = super::super::git::branch_name(&repo).await.unwrap();
        let url = require_remote_allowed(&fixture.inner, &connection)
            .await
            .unwrap();

        let moved = fixture.scratch.path().join("moved.git");
        std::fs::rename(&bare, &moved).unwrap();
        assert!(super::super::git::run_push_for_branch(&repo, &branch, &url)
            .await
            .is_err());
        std::fs::rename(&moved, &bare).unwrap();
        super::super::git::run_push_for_branch(&repo, &branch, &url)
            .await
            .unwrap();
        assert!(std::process::Command::new("git")
            .arg("--git-dir")
            .arg(&bare)
            .args(["show-ref", "--verify", "--quiet", "refs/heads/main"])
            .status()
            .unwrap()
            .success());
    }

    #[tokio::test]
    async fn ignored_local_file_is_not_deleted_during_first_sync() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let repo = local_repository(fixture.scratch.path());
        std::fs::write(repo.join(".git/info/exclude"), "extra.tex\n").unwrap();
        std::fs::write(repo.join("extra.tex"), "local extra\n").unwrap();
        let site = Site::start(&[("main.tex", "hello\n"), ("extra.tex", "project extra\n")]).await;
        let connection = fixture.connection_on(&site);
        connect_local(&fixture.inner, &connection, &repo, false)
            .await
            .unwrap();

        let checked = check(&fixture.inner, Some(&site.url), &site.project(), None)
            .await
            .unwrap();
        let preview = &checked["first_sync"]["preview"];
        assert_eq!(preview["excluded"], json!(["extra.tex"]), "{checked}");
        assert_eq!(preview["different"], json!([]), "{checked}");
        assert_eq!(preview["blocked"], json!([]), "{checked}");

        let outcome = first_sync(
            &fixture.inner,
            Some(&site.url),
            &sync_request(&site, Keep::Merge),
        )
        .await
        .unwrap();
        assert_eq!(
            site.posted(),
            0,
            "outcome: {outcome}; post: {}",
            site.last_post()
        );
        assert_eq!(
            std::fs::read_to_string(repo.join("extra.tex")).unwrap(),
            "local extra\n"
        );
        // Removing the ignored copy later must not turn a file that
        // never entered the branch into a committed deletion.
        std::fs::remove_file(repo.join("extra.tex")).unwrap();
        std::fs::write(repo.join(".git/info/exclude"), "").unwrap();
        assert!(matches!(
            super::super::connection::web_push(&fixture.inner, &connection)
                .await
                .unwrap(),
            PushOutcome::Nothing
        ));
        assert_eq!(site.posted(), 0);
    }

    #[tokio::test]
    async fn keeping_the_repository_keeps_its_files_and_sends_them_to_the_project() {
        if !git_ready().await {
            return;
        }
        let (fixture, repo, site) = unsynced().await;
        let body = first_sync(
            &fixture.inner,
            Some(&site.url),
            &sync_request(&site, Keep::Repository),
        )
        .await
        .unwrap();
        assert_eq!(body["pushed"], json!({"files": 1}), "{body}");
        assert_eq!(body["origin"], Value::Null, "{body}");
        assert_eq!(
            std::fs::read_to_string(repo.join("main.tex")).unwrap(),
            "hello\n"
        );
        assert_eq!(
            std::fs::read_to_string(repo.join("extra.tex")).unwrap(),
            "more\n"
        );
        assert_eq!(site.posted(), 1);
        assert!(body["steps"]
            .as_array()
            .is_some_and(|steps| !steps.is_empty()));

        // The first sync is done, and cannot be run again.
        let again = first_sync(
            &fixture.inner,
            Some(&site.url),
            &sync_request(&site, Keep::Repository),
        )
        .await
        .unwrap_err();
        assert_eq!((again.0, &again.1["reason"]), (409, &json!("synced")));
    }

    #[tokio::test]
    async fn keeping_the_project_takes_its_files_and_sends_nothing() {
        if !git_ready().await {
            return;
        }
        let (fixture, repo, site) = unsynced().await;
        let body = first_sync(
            &fixture.inner,
            Some(&site.url),
            &sync_request(&site, Keep::Project),
        )
        .await
        .unwrap();
        assert_eq!(body["pushed"], json!({"nothing": true}), "{body}");
        assert_eq!(
            std::fs::read_to_string(repo.join("main.tex")).unwrap(),
            "project\n"
        );
        assert!(repo.join("extra.tex").exists());
        assert_eq!(site.posted(), 0);
    }

    #[tokio::test]
    async fn merging_stops_on_a_conflict_and_finishes_once_it_is_resolved() {
        if !git_ready().await {
            return;
        }
        let (fixture, repo, site) = unsynced().await;
        let stopped = first_sync(
            &fixture.inner,
            Some(&site.url),
            &sync_request(&site, Keep::Merge),
        )
        .await
        .unwrap();
        assert_eq!(stopped["stopped"], json!("conflicts"), "{stopped}");
        assert_eq!(site.posted(), 0);

        std::fs::write(repo.join("main.tex"), "resolved\n").unwrap();
        plain_git(&repo, &["add", "main.tex"]);
        plain_git(&repo, &["commit", "--no-edit"]);

        let body = first_sync(
            &fixture.inner,
            Some(&site.url),
            &sync_request(&site, Keep::Merge),
        )
        .await
        .unwrap();
        assert_eq!(body["pushed"], json!({"files": 1}), "{body}");
        assert_eq!(site.posted(), 1);
        assert_eq!(
            std::fs::read_to_string(repo.join("main.tex")).unwrap(),
            "resolved\n"
        );
    }

    #[tokio::test]
    async fn checking_a_first_sync_on_another_branch_describes_that_branch() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let seed = fixture.scratch.path().join("seed");
        plain_git(&seed, &["checkout", "-b", "feature"]);
        std::fs::write(seed.join("main.tex"), "feature\n").unwrap();
        std::fs::write(seed.join("only.tex"), "only\n").unwrap();
        plain_git(&seed, &["add", "-A"]);
        plain_git(&seed, &["commit", "-m", "Feature"]);
        plain_git(&seed, &["push", "origin", "feature"]);
        let site = Site::start(&[("main.tex", "hello\n")]).await;
        let connection = fixture.connection_on(&site);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();

        let body = check(&fixture.inner, Some(&site.url), &site.project(), None)
            .await
            .unwrap();
        let first = &body["first_sync"];
        assert_eq!(first["branch"], json!("main"), "{body}");
        assert_eq!(first["preview"]["local_only"], json!([]), "{body}");
        assert_eq!(first["preview"]["different"], json!([]), "{body}");

        let body = check(
            &fixture.inner,
            Some(&site.url),
            &site.project(),
            Some("feature"),
        )
        .await
        .unwrap();
        let first = &body["first_sync"];
        assert_eq!(first["branch"], json!("feature"), "{body}");
        assert_eq!(
            first["preview"]["local_only"],
            json!(["only.tex"]),
            "{body}"
        );
        assert_eq!(first["preview"]["different"], json!(["main.tex"]), "{body}");
        assert_eq!(
            plain_git(&connection.repo(), &["symbolic-ref", "--short", "HEAD"]),
            "feature"
        );
    }

    /// A URL connection cloned from a bare remote, with its first sync done
    /// by taking the project's files.
    async fn synced_url() -> (Fixture, Connection, PathBuf, Site) {
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let site = Site::start(&[("main.tex", "hello\n")]).await;
        let connection = fixture.connection_on(&site);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        first_sync(
            &fixture.inner,
            Some(&site.url),
            &sync_request(&site, Keep::Project),
        )
        .await
        .unwrap();
        let repo = connection.repo();
        (fixture, connection, repo, site)
    }

    #[tokio::test]
    async fn an_untracked_file_in_a_url_clone_is_uncommitted() {
        if !git_ready().await {
            return;
        }
        let (fixture, connection, repo, site) = synced_url().await;
        refuse_uncommitted(&connection, &repo).await.unwrap();
        std::fs::write(repo.join("dropped.tex"), "x\n").unwrap();
        let refused = refuse_uncommitted(&connection, &repo).await.unwrap_err();
        assert_eq!(
            (refused.0, &refused.1["reason"], &refused.1["paths"]),
            (409, &json!("dirty"), &json!(["dropped.tex"])),
            "{}",
            refused.1
        );
        let status = status_of(&fixture.inner, &connection).await.unwrap();
        assert_eq!(status["local_changes"], json!(["dropped.tex"]), "{status}");
        assert_eq!(site.posted(), 0);
    }

    #[tokio::test]
    async fn switching_branch_before_the_first_sync_drops_the_old_fetch() {
        if !git_ready().await {
            return;
        }
        let fixture = Fixture::new().await;
        let bare = bare_remote(fixture.scratch.path());
        let seed = fixture.scratch.path().join("seed");
        plain_git(&seed, &["checkout", "-b", "feature"]);
        plain_git(&seed, &["push", "origin", "feature"]);
        let site = Site::start(&[("main.tex", "hello\n")]).await;
        let connection = fixture.connection_on(&site);
        run_connect(&fixture.inner, &connection, text(&bare), false)
            .await
            .unwrap();
        let repo = connection.repo();
        let mut state = load_state(&fixture.inner, &repo).unwrap();
        state.fetched = Some(librepaper_sync::Fetched {
            commit: "abc".to_owned(),
            files: Default::default(),
        });
        store_for(&repo, &fixture.inner.state_home)
            .save(&state)
            .unwrap();
        plain_git(&repo, &["update-ref", "refs/librepaper/main", "HEAD"]);

        switch_branch(&fixture.inner, &repo, &mut state, "feature")
            .await
            .unwrap();
        assert!(state.fetched.is_none());
        assert!(load_state(&fixture.inner, &repo).unwrap().fetched.is_none());
        assert!(!has_ref(&repo, "refs/librepaper/main").await.unwrap());
    }

    #[tokio::test]
    async fn an_unreachable_origin_after_the_first_sync_still_answers_the_project_side() {
        if !git_ready().await {
            return;
        }
        let (fixture, _connection, repo, site) = synced_url().await;
        // Move the fixture away without changing the approved address.
        let moved = fixture.scratch.path().join("moved.git");
        std::fs::rename(fixture.scratch.path().join("paper.git"), &moved).unwrap();
        let body = check(&fixture.inner, Some(&site.url), &site.project(), None)
            .await
            .unwrap();
        assert!(body["origin"]["error"].is_object(), "{body}");
        assert!(body["project"].is_object(), "{body}");
        assert!(body["branch"].is_object(), "{body}");

        // A new destination must be refused even if the same repository is there.
        plain_git(&repo, &["remote", "set-url", "origin", text(&moved)]);
        let (code, failure) = check(&fixture.inner, Some(&site.url), &site.project(), None)
            .await
            .unwrap_err();
        assert_eq!(code, 403);
        assert_eq!(failure["reason"], "remote-not-allowed");
    }

    #[tokio::test]
    async fn a_commit_pushed_to_origin_by_someone_else_is_incoming() {
        if !git_ready().await {
            return;
        }
        let (fixture, _connection, _repo, site) = synced_url().await;
        let seed = fixture.scratch.path().join("seed");
        plain_git(&seed, &["fetch", "origin"]);
        plain_git(&seed, &["merge", "--ff-only", "origin/main"]);
        std::fs::write(seed.join("extra.tex"), "new\n").unwrap();
        plain_git(&seed, &["add", "-A"]);
        plain_git(&seed, &["commit", "-m", "Elsewhere"]);
        plain_git(&seed, &["push", "origin", "main"]);

        let body = check(&fixture.inner, Some(&site.url), &site.project(), None)
            .await
            .unwrap();
        assert_eq!(
            body["origin"]["incoming_files"],
            json!([{"path": "extra.tex", "change": "added"}]),
            "{body}"
        );
        assert_eq!(body["branches"], json!(["main"]), "{body}");
    }

    #[tokio::test]
    async fn a_deleted_upstream_is_shown_as_an_origin_error() {
        if !git_ready().await {
            return;
        }
        let (fixture, _connection, _repo, site) = synced_url().await;
        let bare = fixture.scratch.path().join("paper.git");
        plain_git(&bare, &["update-ref", "-d", "refs/heads/main"]);
        let body = check(&fixture.inner, Some(&site.url), &site.project(), None)
            .await
            .unwrap();
        assert_eq!(body["origin"]["error"]["reason"], json!("upstream-deleted"));
        assert!(body["project"].is_object(), "{body}");
    }

    #[tokio::test]
    async fn origin_comparison_refuses_a_live_tip_newer_than_tracking() {
        if !git_ready().await {
            return;
        }
        let (fixture, connection, repo, _site) = synced_url().await;
        let seed = fixture.scratch.path().join("seed");
        plain_git(&seed, &["fetch", "origin"]);
        plain_git(&seed, &["merge", "--ff-only", "origin/main"]);
        std::fs::write(seed.join("later.tex"), "later\n").unwrap();
        plain_git(&seed, &["add", "later.tex"]);
        plain_git(&seed, &["commit", "-m", "Later"]);
        plain_git(&seed, &["push", "origin", "main"]);
        let url = require_remote_allowed(&fixture.inner, &connection)
            .await
            .unwrap();
        let failure = origin_changes(&repo, &url).await.unwrap_err();
        assert_eq!(failure.1["reason"], json!("origin-changed"));
    }

    /// A local repository whose project version, on a branch of its own, changes
    /// `main.tex` from the first commit. The repository's `main` then changes
    /// `main.tex` again and adds `only.tex` and a binary `data.bin`.
    async fn local_with_a_project_version() -> (Fixture, PathBuf, Site) {
        let (fixture, repo, site) = unsynced().await;
        plain_git(&repo, &["checkout", "-b", "project"]);
        std::fs::write(repo.join("main.tex"), "project\n").unwrap();
        plain_git(&repo, &["commit", "-am", "Project"]);
        plain_git(&repo, &["update-ref", "refs/librepaper/main", "HEAD"]);
        plain_git(&repo, &["checkout", "main"]);
        std::fs::write(repo.join("main.tex"), "local\n").unwrap();
        std::fs::write(repo.join("only.tex"), "only\n").unwrap();
        std::fs::write(repo.join("data.bin"), [0u8, 1, 2]).unwrap();
        plain_git(&repo, &["add", "-A"]);
        plain_git(&repo, &["commit", "-m", "Local"]);
        (fixture, repo, site)
    }

    #[tokio::test]
    async fn a_file_is_read_on_each_side_of_its_diff() {
        if !git_ready().await {
            return;
        }
        let (fixture, _repo, site) = local_with_a_project_version().await;
        let ask = |path: &str, side: &str| FileBody {
            project: site.project(),
            path: path.to_owned(),
            side: side.to_owned(),
            review_token: None,
        };

        let outgoing = file(
            &fixture.inner,
            Some(&site.url),
            &ask("main.tex", "outgoing"),
        )
        .await
        .unwrap();
        assert_eq!(outgoing["old"], json!("local\n"), "{outgoing}");
        assert_eq!(outgoing["new"], json!("project\n"), "{outgoing}");
        assert_eq!(outgoing["binary"], json!(false), "{outgoing}");
        assert_eq!(outgoing["too_large"], json!(false), "{outgoing}");

        let incoming = file(
            &fixture.inner,
            Some(&site.url),
            &ask("main.tex", "incoming"),
        )
        .await
        .unwrap();
        assert_eq!(incoming["old"], json!("project\n"), "{incoming}");
        assert_eq!(incoming["new"], json!("local\n"), "{incoming}");

        // A file the project does not have is absent on the incoming side.
        let added = file(
            &fixture.inner,
            Some(&site.url),
            &ask("only.tex", "incoming"),
        )
        .await
        .unwrap();
        assert_eq!(added["old"], Value::Null, "{added}");
        assert_eq!(added["new"], json!("only\n"), "{added}");

        let binary = file(
            &fixture.inner,
            Some(&site.url),
            &ask("data.bin", "incoming"),
        )
        .await
        .unwrap();
        assert_eq!(binary["binary"], json!(true), "{binary}");
        assert_eq!(binary["old"], Value::Null, "{binary}");
        assert_eq!(binary["new"], Value::Null, "{binary}");

        let refused = file(
            &fixture.inner,
            Some(&site.url),
            &ask("../outside.tex", "incoming"),
        )
        .await
        .unwrap_err();
        assert_eq!(
            (refused.0, &refused.1["reason"]),
            (400, &json!("path")),
            "{}",
            refused.1
        );
        assert_eq!(site.posted(), 0);
    }

    #[tokio::test]
    async fn a_file_over_a_megabyte_is_answered_without_its_text() {
        if !git_ready().await {
            return;
        }
        let (fixture, repo, site) = unsynced().await;
        std::fs::write(repo.join("big.tex"), vec![b'a'; MAX_FILE_BYTES + 1]).unwrap();
        plain_git(&repo, &["add", "-A"]);
        plain_git(&repo, &["commit", "-m", "Big"]);
        let body = FileBody {
            project: site.project(),
            path: "big.tex".to_owned(),
            side: "outgoing".to_owned(),
            review_token: None,
        };
        let answer = file(&fixture.inner, Some(&site.url), &body).await.unwrap();
        assert_eq!(answer["too_large"], json!(true), "{answer}");
        assert_eq!(answer["old"], Value::Null, "{answer}");
        assert_eq!(answer["new"], Value::Null, "{answer}");
        assert_eq!(answer["binary"], json!(false), "{answer}");
    }

    #[tokio::test]
    async fn switching_branch_after_the_first_sync_changes_the_branch_checked_out() {
        if !git_ready().await {
            return;
        }
        let (fixture, connection, repo, site) = synced_url().await;
        let seed = fixture.scratch.path().join("seed");
        plain_git(&seed, &["push", "origin", "main:feature"]);
        let body = BranchBody {
            project: site.project(),
            branch: "feature".to_owned(),
        };
        let answer = change_branch(&fixture.inner, Some(&site.url), &body)
            .await
            .unwrap();
        assert_eq!(answer["status"]["branch"], json!("feature"), "{answer}");
        assert_eq!(
            plain_git(&connection.repo(), &["symbolic-ref", "--short", "HEAD"]),
            "feature"
        );
        assert_eq!(
            plain_git(&repo, &["symbolic-ref", "--short", "HEAD"]),
            "feature"
        );
        let changed = super::super::git::require_same_branch(&repo, "main")
            .await
            .unwrap_err();
        assert_eq!(
            (changed.0, &changed.1["reason"]),
            (409, &json!("branch-changed")),
            "{}",
            changed.1
        );

        let missing = BranchBody {
            project: site.project(),
            branch: "nowhere".to_owned(),
        };
        let refused = change_branch(&fixture.inner, Some(&site.url), &missing)
            .await
            .unwrap_err();
        assert_eq!(
            (refused.0, &refused.1["reason"]),
            (400, &json!("branch")),
            "{}",
            refused.1
        );
    }

    #[tokio::test]
    async fn a_failed_file_comparison_is_an_error() {
        if !git_ready().await {
            return;
        }
        let (_fixture, _connection, repo, _site) = synced_url().await;
        let failure = differs(&repo, "HEAD...missing-reference", "main.tex")
            .await
            .unwrap_err();
        assert_eq!(failure.0, 422, "{}", failure.1);
    }

    #[tokio::test]
    async fn a_pending_push_refuses_branch_switching() {
        if !git_ready().await {
            return;
        }
        let (fixture, _connection, repo, site) = synced_url().await;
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
        let body = BranchBody {
            project: site.project(),
            branch: "main".to_owned(),
        };
        let failure = change_branch(&fixture.inner, Some(&site.url), &body)
            .await
            .unwrap_err();
        assert_eq!(
            (failure.0, &failure.1["reason"]),
            (409, &json!("pending")),
            "{}",
            failure.1
        );
    }

    #[tokio::test]
    async fn a_local_connection_cannot_switch_branches() {
        if !git_ready().await {
            return;
        }
        let (fixture, _repo, site) = unsynced().await;
        let body = BranchBody {
            project: site.project(),
            branch: "main".to_owned(),
        };
        let refused = change_branch(&fixture.inner, Some(&site.url), &body)
            .await
            .unwrap_err();
        assert_eq!(
            (refused.0, &refused.1["reason"]),
            (409, &json!("local")),
            "{}",
            refused.1
        );
    }

    #[tokio::test]
    async fn first_sync_does_not_overwrite_an_ignored_file_after_fetch() {
        if !git_ready().await {
            return;
        }
        let (fixture, repo, site) = unsynced().await;
        let connection = fixture.connection_on(&site);
        web_fetch(&fixture.inner, &connection, None).await.unwrap();

        std::fs::write(repo.join(".git/info/exclude"), "extra.tex\n").unwrap();
        let local = "ignored local copy\n";
        std::fs::write(repo.join("extra.tex"), local).unwrap();
        let outcome = first_sync(
            &fixture.inner,
            Some(&site.url),
            &sync_request(&site, Keep::Repository),
        )
        .await;

        let (status, refusal) = outcome.unwrap_err();
        assert_eq!(status, 422, "{refusal}");
        assert!(
            refusal["error"].as_str().unwrap().contains("extra.tex"),
            "{refusal}"
        );
        assert_eq!(
            std::fs::read_to_string(repo.join("extra.tex")).unwrap(),
            local
        );
        assert_eq!(site.posted(), 0);
    }
}
