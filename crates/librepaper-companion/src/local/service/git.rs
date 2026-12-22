//! Running the person's own Git in a repository, for the hidden connection of
//! a project.
//!
//! This file refuses what must not run and shapes the answers. The runtime in
//! `crate::local::git` finds Git, makes it non-interactive and bounds it.
//!
//! LibrePaper never merges text, never holds a forge credential and never
//! permits a non-fast-forward push. A pull merges the exact fetched upstream:
//! a conflicting one leaves the merge in progress with markers in the files. A push never
//! pulls; a branch that fell behind is a 409 with the reason `behind`. A
//! network failure, missing credential or missing repository is a 502 with the
//! reason `network`, `auth` or `not-found` and the redacted words of Git as
//! `detail`. Any other refusal by Git is a 422 with its words as `error`.

use super::connection::must;
use super::*;

use crate::local::git::status::{self, Status};
use crate::local::git::{self, remote, validate, Limit, Output, RunError};

/// The message `sync` commits with when the request names none.
pub(super) const SYNC_MESSAGE: &str = "Edits from LibrePaper";

/// A refusal: the status and the JSON body to answer with.
type Failure = (u16, Value);

fn refuse(status: u16, error: &str) -> Failure {
    (status, json!({"error": error}))
}

pub(super) fn refuse_because(status: u16, reason: &str, error: &str) -> Failure {
    (status, json!({"reason": reason, "error": error}))
}

/* ---------------------------------------------------------- running Git */

/// Runs Git in `root`. A Git that is missing or too old, or a command that
/// ran out of time, is already the answer to send.
pub(super) async fn run(root: &Path, limit: Limit, args: &[&str]) -> Result<Output, Failure> {
    let output = git::run(root, limit, args)
        .await
        .map_err(|error| run_failure(error, limit))?;
    note_step(args, &output);
    Ok(output)
}

/// Runs a command against the approved effective URL through a one-command
/// synthetic address. The destination and its config never enter step logs.
pub(super) async fn run_pinned(
    root: &Path,
    limit: Limit,
    url: &str,
    args: &[&str],
    safe_args: &[&str],
) -> Result<Output, Failure> {
    let synthetic = format!(
        "librepaper-pinned-{}://origin",
        librepaper_base::util::new_request_key()
    );
    let instead_of_key = format!("url.{url}.insteadOf");
    let push_instead_of_key = format!("url.{url}.pushInsteadOf");
    let mut owned = Vec::new();
    owned.extend(args.iter().map(|arg| {
        if *arg == "@APPROVED_ORIGIN@" {
            synthetic.clone()
        } else {
            (*arg).to_owned()
        }
    }));
    let pinned_args: Vec<&str> = owned.iter().map(String::as_str).collect();
    let env = [
        ("GIT_CONFIG_COUNT", "2"),
        ("GIT_CONFIG_KEY_0", instead_of_key.as_str()),
        ("GIT_CONFIG_VALUE_0", synthetic.as_str()),
        ("GIT_CONFIG_KEY_1", push_instead_of_key.as_str()),
        ("GIT_CONFIG_VALUE_1", synthetic.as_str()),
    ];
    let output = git::run_input_with_env(root, limit, &pinned_args, None, &env)
        .await
        .map_err(|error| run_failure(error, limit))?;
    note_step(safe_args, &output);
    Ok(output)
}

/// Fetches branch heads into the origin tracking namespace while pinning the connection
/// to the URL the person approved.
pub(super) async fn fetch_origin_pinned(root: &Path, url: &str) -> Result<Output, Failure> {
    let args = [
        "fetch",
        "--",
        "@APPROVED_ORIGIN@",
        "+refs/heads/*:refs/remotes/origin/*",
    ];
    run_pinned(root, Limit::Transport, url, &args, &["fetch", "origin"]).await
}

/// Fetches the exact live branch object without sharing FETCH_HEAD, so the
/// caller can merge its verified object rather than a stale tracking ref.
pub(super) async fn fetch_branch_head(
    root: &Path,
    url: &str,
    source_ref: &str,
) -> Result<String, Failure> {
    let Some(oid) = live_branch_tip(root, url, source_ref).await? else {
        return Err(refuse_because(
            409,
            "upstream-deleted",
            "The origin branch this repository follows was deleted. Choose a new upstream before pulling.",
        ));
    };
    fetch_object(root, url, source_ref, &oid).await?;
    Ok(oid)
}

async fn fetch_object(root: &Path, url: &str, source_ref: &str, oid: &str) -> Result<(), Failure> {
    let output = run_pinned(
        root,
        Limit::Transport,
        url,
        &[
            "fetch",
            "--no-tags",
            "--no-write-fetch-head",
            "--",
            "@APPROVED_ORIGIN@",
            oid,
        ],
        &["fetch", "origin", source_ref],
    )
    .await?;
    if !output.success() {
        return Err(remote_failure(&output));
    }
    let commit_spec = format!("{oid}^{{commit}}");
    let exists = run(
        root,
        Limit::Local,
        &["cat-file", "-e", commit_spec.as_str()],
    )
    .await?;
    if !exists.success() {
        return Err(declined(&exists));
    }
    Ok(())
}

/// If an empty clone's origin branch appeared after clone, safely adopt that
/// exact live commit so the preview and first sync start from it.
pub(super) async fn adopt_live_unborn_origin(
    root: &Path,
    url: &str,
    expected_branch: &str,
) -> Result<bool, Failure> {
    require_same_branch(root, expected_branch).await?;
    if head_id(root).await?.is_some() {
        return Ok(false);
    }
    let Some(destination) = require_origin_upstream(root).await? else {
        return Ok(false);
    };
    let Some(oid) = live_branch_tip(root, url, &destination).await? else {
        return Ok(false);
    };
    fetch_object(root, url, &destination, &oid).await?;
    let status = read_status(root).await?;
    if !status.changes.is_empty() {
        return Err(refuse_because(
            409,
            "unborn-worktree-dirty",
            "The empty branch has local changes. Save or move them before joining the origin branch.",
        ));
    }
    let ignored = run(
        root,
        Limit::Local,
        &[
            "ls-files",
            "--others",
            "--ignored",
            "--exclude-standard",
            "-z",
        ],
    )
    .await?;
    if !ignored.success() {
        return Err(declined(&ignored));
    }
    if !ignored.stdout.is_empty() {
        return Err(refuse_because(
            409,
            "unborn-worktree-dirty",
            "The empty branch has ignored files. Move them before joining the origin branch.",
        ));
    }
    run_pull(root, expected_branch, &oid).await?;
    if let Some(branch) = destination.strip_prefix("refs/heads/") {
        let tracking = format!("refs/remotes/origin/{branch}");
        must(
            root,
            Limit::Local,
            &["update-ref", tracking.as_str(), oid.as_str()],
        )
        .await?;
    }
    Ok(true)
}

const INITIAL_CREATE_KEY: &str = "librepaper.initialCreate";

pub(super) async fn remember_initial_origin_creation(
    root: &Path,
    destination: &str,
) -> Result<(), Failure> {
    let branch = branch_name(root).await?;
    let value = format!("{branch} {destination}");
    must(
        root,
        Limit::Local,
        &[
            "config",
            "--local",
            "--replace-all",
            INITIAL_CREATE_KEY,
            &value,
        ],
    )
    .await?;
    Ok(())
}

async fn clear_initial_origin_creation(root: &Path) -> Result<(), Failure> {
    let existing = run(
        root,
        Limit::Local,
        &["config", "--local", "--get", INITIAL_CREATE_KEY],
    )
    .await?;
    if existing.code == 1 {
        return Ok(());
    }
    if !existing.success() {
        return Err(declined(&existing));
    }
    let output = run(
        root,
        Limit::Local,
        &["config", "--local", "--unset-all", INITIAL_CREATE_KEY],
    )
    .await?;
    if !output.success() {
        return Err(declined(&output));
    }
    Ok(())
}

pub(super) async fn initial_origin_creation_allowed(
    root: &Path,
    destination: &str,
) -> Result<bool, Failure> {
    let branch = branch_name(root).await?;
    let expected = format!("{branch} {destination}");
    let stored = run(
        root,
        Limit::Local,
        &["config", "--local", "--get", INITIAL_CREATE_KEY],
    )
    .await?;
    if stored.code == 1 {
        return Ok(false);
    }
    if !stored.success() {
        return Err(declined(&stored));
    }
    if stored.text() != expected {
        return Ok(false);
    }
    if !no_tracking_ref(root, destination).await? {
        clear_initial_origin_creation(root).await?;
        return Ok(false);
    }
    Ok(true)
}

/// The origin destination and the exact commit shown in a comparison.
#[derive(serde::Serialize)]
pub(super) struct ReviewedOrigin {
    pub destination: String,
    pub tip: Option<String>,
    tracked: bool,
}

pub(super) async fn reviewed_origin(root: &Path, branch: &str) -> Result<ReviewedOrigin, Failure> {
    let upstream = require_origin_upstream(root).await?;
    let tracked = upstream.is_some();
    let destination = upstream.unwrap_or_else(|| format!("refs/heads/{branch}"));
    let tip = if tracked {
        let tracking = format!(
            "refs/remotes/origin/{}",
            destination.trim_start_matches("refs/heads/")
        );
        commit_id(root, &tracking).await?
    } else {
        None
    };
    Ok(ReviewedOrigin {
        destination,
        tip,
        tracked,
    })
}

impl ReviewedOrigin {
    pub(super) async fn require_live(&self, root: &Path, url: &str) -> Result<(), Failure> {
        if live_branch_tip(root, url, &self.destination).await? != self.tip {
            return Err(super::connection_plan::stale_review());
        }
        if self.tracked
            && self.tip.is_none()
            && !initial_origin_creation_is_valid(root, url, &self.destination).await?
        {
            return Err(refuse_because(
                409,
                "upstream-deleted",
                "The origin branch this repository follows was deleted. Choose a new upstream before syncing.",
            ));
        }
        Ok(())
    }
}

/// The live tip of one origin branch; a deleted ref is distinct from outage.
pub(super) async fn live_branch_tip(
    root: &Path,
    url: &str,
    source_ref: &str,
) -> Result<Option<String>, Failure> {
    let output = run_pinned(
        root,
        Limit::Transport,
        url,
        &[
            "ls-remote",
            "--heads",
            "--exit-code",
            "--",
            "@APPROVED_ORIGIN@",
            source_ref,
        ],
        &["ls-remote", "origin", source_ref],
    )
    .await?;
    if output.code == 2 {
        return Ok(None);
    }
    if !output.success() {
        return Err(remote_failure(&output));
    }
    let listing = output.text();
    let Some((oid, name)) = listing.trim().split_once('\t') else {
        return Err(refuse(
            500,
            "Git returned an invalid remote branch listing.",
        ));
    };
    if name != source_ref {
        return Err(refuse(500, "Git returned a different remote branch."));
    }
    Ok(Some(oid.to_owned()))
}

/// Whether the configured tracking branch is an initial unborn origin branch,
/// rather than a branch whose tracking ref used to exist and was deleted.
async fn no_tracking_ref(root: &Path, destination: &str) -> Result<bool, Failure> {
    let Some(branch) = destination.strip_prefix("refs/heads/") else {
        return Ok(false);
    };
    let tracking = format!("refs/remotes/origin/{branch}");
    let prior = run(
        root,
        Limit::Local,
        &["rev-parse", "-q", "--verify", tracking.as_str()],
    )
    .await?;
    match prior.code {
        0 => Ok(false),
        1 => Ok(true),
        _ => Err(declined(&prior)),
    }
}

pub(super) async fn initial_origin_creation_is_valid(
    root: &Path,
    url: &str,
    destination: &str,
) -> Result<bool, Failure> {
    let fresh_unborn = head_id(root).await?.is_none() && no_tracking_ref(root, destination).await?;
    if !fresh_unborn && !initial_origin_creation_allowed(root, destination).await? {
        return Ok(false);
    }
    if live_branch_tip(root, url, destination).await?.is_some() {
        clear_initial_origin_creation(root).await?;
        return Ok(false);
    }
    Ok(true)
}

/// Pushes an explicit refspec to the approved effective URL without changing
/// which remote name the branch follows.
pub(super) async fn push_pinned(
    root: &Path,
    url: &str,
    refspec: &str,
    lease: Option<&str>,
) -> Result<Output, Failure> {
    let mut args = vec!["push"];
    if let Some(lease) = lease {
        args.push(lease);
    }
    args.extend(["--", "@APPROVED_ORIGIN@", refspec]);
    let mut safe = vec!["push", "origin"];
    if let Some(lease) = lease {
        safe.push(lease);
    }
    safe.push(refspec);
    run_pinned(root, Limit::Transport, url, &args, &safe).await
}

/// The commands the steps log shows: the ones that change the repository or
/// talk to a remote.
const NOTED: [&str; 12] = [
    "clone",
    "fetch",
    "pull",
    "merge",
    "push",
    "commit",
    "add",
    "rm",
    "checkout",
    "switch",
    "update-ref",
    "merge-file",
];

/// Adds a command that ran to the steps log of the route, when it is one the
/// log shows.
fn note_step(args: &[&str], output: &Output) {
    if !args.first().is_some_and(|first| NOTED.contains(first)) {
        return;
    }
    let command = validate::redact(&format!("git {}", args.join(" ")));
    let detail = (!output.success()).then(|| {
        let line = output
            .stderr
            .lines()
            .rev()
            .map(str::trim)
            .find(|line| !line.is_empty())
            .unwrap_or_default();
        validate::redact(line).chars().take(300).collect::<String>()
    });
    steps::note(command, output.success(), detail);
}

fn run_failure(error: RunError, limit: Limit) -> Failure {
    match error {
        RunError::Missing => refuse_because(
            409,
            "git-missing",
            "Git is not installed on this computer. Install Git 2.38 or newer.",
        ),
        RunError::TooOld(version) => refuse_because(
            409,
            "git-old",
            &format!("Git {version} is too old. The Git panel needs Git 2.38 or newer."),
        ),
        RunError::Spawn(message) => refuse(500, &message),
        RunError::Timeout if limit == Limit::Transport => network_failure(
            remote::Kind::Network,
            "Git took too long to reach the remote.",
        ),
        RunError::Timeout => refuse(500, "Git took too long to answer."),
        RunError::TooLarge => refuse(500, "Git produced more output than allowed."),
    }
}

/// What Git said, without the credentials of any URL in it.
fn words(output: &Output) -> String {
    if output.stderr.trim().is_empty() {
        validate::redact(&output.said())
    } else {
        validate::redact(&output.stderr)
    }
}

/// Git refused, and the reason is its own words.
pub(super) fn declined(output: &Output) -> Failure {
    refuse(422, &words(output))
}

/// A failure of the remote, for the sign-in help and the retry.
fn network_failure(kind: remote::Kind, detail: &str) -> Failure {
    (
        502,
        json!({"reason": kind.as_str(), "detail": detail, "error": detail}),
    )
}

/// A failed command that talks to a remote: the remote's doing when what Git
/// said shows it, else Git's own refusal.
pub(super) fn remote_failure(output: &Output) -> Failure {
    match remote::classify(&output.said()) {
        Some(kind) => network_failure(kind, &words(output)),
        None => declined(output),
    }
}

/* ---------------------------------------------------------- the repository */

fn has_repository(root: &Path) -> bool {
    root.join(".git").exists()
}

fn require_repository(root: &Path) -> Result<(), Failure> {
    if has_repository(root) {
        Ok(())
    } else {
        Err(refuse_because(
            409,
            "no-repository",
            "The copy of the repository on this computer is missing. Disconnect, then connect again.",
        ))
    }
}

fn detached() -> Failure {
    refuse_because(
        409,
        "detached",
        "The repository is not on a branch. Switch to a branch first.",
    )
}

fn no_remote() -> Failure {
    refuse_because(
        409,
        "no-remote",
        "This repository has no remote. Set one first.",
    )
}

async fn read_status(root: &Path) -> Result<Status, Failure> {
    let output = run(
        root,
        Limit::Local,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=all",
        ],
    )
    .await?;
    if !output.success() {
        return Err(declined(&output));
    }
    Ok(status::parse(&output.stdout))
}

/// The remotes of the repository as `(name, url)`, with the credentials of
/// the URLs removed.
async fn read_remotes(root: &Path) -> Result<Vec<(String, String)>, Failure> {
    let output = run(
        root,
        Limit::Local,
        &["config", "-z", "--get-regexp", r"^remote\..+\.url$"],
    )
    .await?;
    // Exit 1 means nothing matched.
    if output.code > 1 {
        return Err(declined(&output));
    }
    let mut remotes: Vec<(String, String)> = Vec::new();
    for entry in String::from_utf8_lossy(&output.stdout).split('\0') {
        let Some((key, url)) = entry.split_once('\n') else {
            continue;
        };
        let Some(name) = key
            .strip_prefix("remote.")
            .and_then(|rest| rest.strip_suffix(".url"))
        else {
            continue;
        };
        // A name the config spells with anything but letters, digits, dots,
        // dashes and underscores is left out: the panel puts names into a
        // command the person copies.
        if validate::valid_remote_name(name) && !remotes.iter().any(|(seen, _)| seen == name) {
            remotes.push((name.to_string(), validate::display_url(url)));
        }
    }
    Ok(remotes)
}

/// The effective URLs Git will use for origin. `remote get-url` applies
/// `insteadOf`, and `--push` additionally applies push URLs and rewrites.
pub(super) async fn origin_urls(root: &Path, push: bool) -> Result<Vec<String>, Failure> {
    let mut args = vec!["remote", "get-url", "--all"];
    if push {
        args.push("--push");
    }
    args.push("origin");
    let output = run(root, Limit::Local, &args).await?;
    if !output.success() {
        return Err(declined(&output));
    }
    let urls: Vec<String> = output.text().lines().map(str::to_owned).collect();
    if urls.is_empty() {
        return Err(no_remote());
    }
    Ok(urls)
}

/// Resolves Git URL rewrite rules without contacting the remote.
pub(super) async fn effective_url(root: &Path, url: &str) -> Result<String, Failure> {
    let output = run(root, Limit::Local, &["ls-remote", "--get-url", "--", url]).await?;
    if !output.success() {
        return Err(declined(&output));
    }
    let resolved = output.text();
    if resolved.is_empty() {
        return Err(declined(&output));
    }
    Ok(resolved)
}

/// The configured upstream for the current branch, constrained to origin and
/// a branch destination. No upstream is valid before a branch's first push.
pub(super) async fn require_origin_upstream(root: &Path) -> Result<Option<String>, Failure> {
    let status = read_status(root).await?;
    let branch = status.branch.as_deref().ok_or_else(detached)?;
    let remote_key = format!("branch.{branch}.remote");
    let remote = run(root, Limit::Local, &["config", "--get", &remote_key]).await?;
    let merge_key = format!("branch.{branch}.merge");
    let merge = run(root, Limit::Local, &["config", "--get", &merge_key]).await?;
    if remote.code == 1 && merge.code == 1 && status.upstream.is_none() {
        return Ok(None);
    }
    if !remote.success() {
        return Err(declined(&remote));
    }
    if remote.text() != "origin" {
        return Err(refuse_because(
            409,
            "upstream",
            "The branch must follow origin before LibrePaper can transfer it.",
        ));
    }
    if !merge.success() {
        return Err(declined(&merge));
    }
    let destination = merge.text();
    if !destination.starts_with("refs/heads/") {
        return Err(refuse_because(
            409,
            "upstream",
            "The branch must follow a branch on origin before LibrePaper can transfer it.",
        ));
    }
    let valid = run(root, Limit::Local, &["check-ref-format", &destination]).await?;
    if !valid.success() {
        return Err(declined(&valid));
    }
    Ok(Some(destination))
}

/// The attached branch at the time an operation begins.
pub(super) async fn branch_name(root: &Path) -> Result<String, Failure> {
    let output = run(
        root,
        Limit::Local,
        &["symbolic-ref", "--short", "-q", "HEAD"],
    )
    .await?;
    if output.success() {
        Ok(output.text())
    } else if output.code == 1 {
        Err(detached())
    } else {
        Err(declined(&output))
    }
}

/// Refuses to continue a transfer after another process switches branches.
pub(super) async fn require_same_branch(root: &Path, expected: &str) -> Result<(), Failure> {
    let found = branch_name(root).await?;
    if found == expected {
        Ok(())
    } else {
        Err(refuse_because(
            409,
            "branch-changed",
            "The repository switched branches during the transfer. Check the repository state, then retry.",
        ))
    }
}

/// Whether a merge was started and not finished.
pub(super) async fn merge_in_progress(root: &Path) -> Result<bool, Failure> {
    let output = run(
        root,
        Limit::Local,
        &["rev-parse", "-q", "--verify", "MERGE_HEAD"],
    )
    .await?;
    Ok(output.success())
}

/// The commit `HEAD` names, or `None` before the first commit.
pub(super) async fn head_id(root: &Path) -> Result<Option<String>, Failure> {
    let output = run(root, Limit::Local, &["rev-parse", "-q", "--verify", "HEAD"]).await?;
    match output.code {
        0 => Ok(Some(output.text())),
        1 => Ok(None),
        _ => Err(declined(&output)),
    }
}

pub(super) async fn commit_id(root: &Path, reference: &str) -> Result<Option<String>, Failure> {
    let spec = format!("{reference}^{{commit}}");
    let output = run(
        root,
        Limit::Local,
        &["rev-parse", "-q", "--verify", spec.as_str()],
    )
    .await?;
    match output.code {
        0 => Ok(Some(output.text())),
        1 => Ok(None),
        _ => Err(declined(&output)),
    }
}

/// The files with unresolved conflicts.
pub(super) async fn conflicted_paths(root: &Path) -> Result<Vec<String>, Failure> {
    let output = run(
        root,
        Limit::Local,
        &["diff", "--name-only", "--diff-filter=U", "-z"],
    )
    .await?;
    if !output.success() {
        return Err(declined(&output));
    }
    let mut paths: Vec<String> = String::from_utf8_lossy(&output.stdout)
        .split('\0')
        .filter(|path| !path.is_empty())
        .map(str::to_string)
        .collect();
    paths.sort();
    Ok(paths)
}

/// Refuses a merge that would overwrite ignored untracked files.
pub(super) async fn check_merge_ignored(root: &Path, incoming: &str) -> Result<(), Failure> {
    let root = root.to_path_buf();
    let incoming = incoming.to_owned();
    tokio::task::spawn_blocking(move || librepaper_sync::check_merge_ignored(&root, &incoming))
        .await
        .map_err(|_| refuse(500, "the merge safety check stopped"))?
        .map_err(|error| refuse(422, &error.to_string()))
}

/// The remote a managed push is allowed to talk to.
fn pick_remote(remotes: &[(String, String)]) -> Result<String, Failure> {
    remotes
        .iter()
        .find(|(name, _)| name == "origin")
        .map(|(name, _)| name.clone())
        .ok_or_else(no_remote)
}

/// Directories and files the project never lists, besides anything hidden.
const IGNORED_NAMES: [&str; 5] = ["node_modules", "renv", "__pycache__", ".quarto", "_freeze"];

/// Why a directory entry named `name` is never listed, when it is not.
fn skip_reason(name: &str) -> Option<&'static str> {
    if name.starts_with('.') {
        Some("hidden")
    } else if IGNORED_NAMES.contains(&name) {
        Some("ignored")
    } else {
        None
    }
}

/// Whether the project holds `path`. Hidden entries and the ignored names are
/// not the editor's, so a change to `.gitignore` or to a build folder does not
/// make a pull wait.
fn held(path: &str) -> bool {
    librepaper_base::paths::RelPath::is_local(path)
        && !path.split('/').any(|part| skip_reason(part).is_some())
}

/// The tracked files of the project with changes not committed. Untracked
/// files are not among them: they cannot be overwritten silently, since Git
/// refuses a merge that would.
fn dirty_paths(status: &Status) -> Vec<String> {
    status
        .changes
        .iter()
        .filter(|change| change.tracked && held(&change.path))
        .map(|change| change.path.clone())
        .collect()
}

/* ----------------------------------------------------------------- pull */

/// Merges the upstream fetched and verified by `pull_remote_on_branch`. The project's
/// tracked files must be committed first, and a merge in progress must be
/// finished. `--no-overwrite-ignore` protects ignored files from being replaced.
pub(super) async fn run_pull(
    root: &Path,
    expected_branch: &str,
    upstream_oid: &str,
) -> Result<Value, Failure> {
    require_repository(root)?;
    require_same_branch(root, expected_branch).await?;
    let status = read_status(root).await?;
    if merge_in_progress(root).await? {
        return Err(ConflictReply::Merging {
            error: "Finish the merge in progress first: resolve the conflicts, then commit."
                .to_owned(),
        }
        .reply());
    }
    let dirty = dirty_paths(&status);
    if !dirty.is_empty() {
        return Err(ConflictReply::Dirty { paths: dirty }.reply());
    }
    check_merge_ignored(root, upstream_oid).await?;
    let before = head_id(root).await?;
    require_same_branch(root, expected_branch).await?;
    let args = ["merge", "--no-edit", "--no-overwrite-ignore", upstream_oid];
    let output = run(root, Limit::Local, &args).await?;
    if output.success() {
        let after = head_id(root).await?;
        let state = if after == before {
            protocol::PullOutcome::UpToDate
        } else if before.is_none() || output.said().contains("Fast-forward") {
            protocol::PullOutcome::FastForward
        } else {
            protocol::PullOutcome::Merged
        };
        return Ok(json!({"status": state, "conflicts": []}));
    }
    let conflicts = conflicted_paths(root).await?;
    if !conflicts.is_empty() {
        return Ok(json!({"status": protocol::PullOutcome::Conflicts, "conflicts": conflicts}));
    }
    Err(declined(&output))
}

/* ----------------------------------------------------------------- push */

/// Pushes the captured commit only when it contains the live origin tip. The
/// lease closes the check-to-push race without allowing a non-fast-forward.
/// The push names one refspec: the captured commit, to the branch on the remote that
/// `branch.<name>.merge` names. A branch with no upstream goes to the branch of
/// its own name. The repository's `push.default` and `remote.<name>.push`
/// settings do not choose what goes. The first push of a branch sets its
/// upstream.
/// Pushes only while the branch captured before the preceding pull remains
/// checked out.
#[cfg(test)]
pub(super) async fn run_push_for_branch(
    root: &Path,
    expected_branch: &str,
    approved_url: &str,
) -> Result<Value, Failure> {
    run_push_reviewed(root, expected_branch, approved_url, None, None).await
}

pub(super) async fn run_push_reviewed(
    root: &Path,
    expected_branch: &str,
    approved_url: &str,
    review: Option<&ReviewedOrigin>,
    expected_head: Option<&str>,
) -> Result<Value, Failure> {
    require_repository(root)?;
    require_same_branch(root, expected_branch).await?;
    let status = read_status(root).await?;
    let Some(branch) = status.branch.clone() else {
        return Err(detached());
    };
    if branch != expected_branch {
        return Err(refuse_because(
            409,
            "branch-changed",
            "The repository switched branches during the transfer. Check the repository state, then retry.",
        ));
    }
    let source_oid = must(root, Limit::Local, &["rev-parse", "--verify", "HEAD"])
        .await?
        .text();
    if expected_head.is_some_and(|head| head != source_oid) {
        return Err(super::connection_plan::stale_review());
    }
    let remotes = read_remotes(root).await?;
    let remote = pick_remote(&remotes)?;
    let configured_destination = require_origin_upstream(root).await?;
    let was_untracked = configured_destination.is_none();
    let (destination, lease) = if let Some(destination) = configured_destination {
        let tip = if let Some(review) = review {
            if !review.tracked || review.destination != destination {
                return Err(super::connection_plan::stale_review());
            }
            review.tip.clone()
        } else {
            live_branch_tip(root, approved_url, &destination).await?
        };
        match tip {
            Some(tip) => {
                clear_initial_origin_creation(root).await?;
                let ancestry = run(
                    root,
                    Limit::Local,
                    &[
                        "--no-replace-objects",
                        "merge-base",
                        "--is-ancestor",
                        tip.as_str(),
                        source_oid.as_str(),
                    ],
                )
                .await?;
                match ancestry.code {
                    0 => {}
                    1 => {
                        return Err(refuse_because(
                            409,
                            "behind",
                            "The live origin branch has commits this copy does not have. Pull first.",
                        ));
                    }
                    _ => return Err(declined(&ancestry)),
                }
                let lease = format!("--force-with-lease={destination}:{tip}");
                (destination, Some(lease))
            }
            None if initial_origin_creation_allowed(root, &destination).await? => {
                let lease = format!("--force-with-lease={destination}:");
                (destination, Some(lease))
            }
            None => {
                return Err(refuse_because(
                    409,
                    "upstream-deleted",
                    "The origin branch this repository follows was deleted. Choose a new upstream before pushing.",
                ));
            }
        }
    } else {
        let destination = format!("refs/heads/{branch}");
        let lease = if let Some(review) = review {
            if review.tracked || review.destination != destination || review.tip.is_some() {
                return Err(super::connection_plan::stale_review());
            }
            Some(format!("--force-with-lease={destination}:"))
        } else {
            None
        };
        (destination, lease)
    };
    let refspec = format!("{source_oid}:{destination}");
    require_same_branch(root, expected_branch).await?;
    if head_id(root).await?.as_deref() != Some(source_oid.as_str()) {
        return Err(refuse_because(
            409,
            "branch-changed",
            "The branch tip changed during the transfer. Check the repository state, then retry.",
        ));
    }
    let output = push_pinned(root, approved_url, &refspec, lease.as_deref()).await?;
    if output.success() {
        if was_untracked {
            let remote_key = format!("branch.{branch}.remote");
            let merge_key = format!("branch.{branch}.merge");
            must(
                root,
                Limit::Local,
                &["config", "--replace-all", &remote_key, "origin"],
            )
            .await?;
            must(
                root,
                Limit::Local,
                &["config", "--replace-all", &merge_key, &destination],
            )
            .await?;
        }
        if let Some(branch) = destination.strip_prefix("refs/heads/") {
            let tracking = format!("refs/remotes/origin/{branch}");
            must(
                root,
                Limit::Local,
                &["update-ref", tracking.as_str(), source_oid.as_str()],
            )
            .await?;
        }
        clear_initial_origin_creation(root).await?;
        let state = if output
            .said()
            .to_lowercase()
            .contains("everything up-to-date")
        {
            "up-to-date"
        } else {
            "pushed"
        };
        return Ok(json!({"status": state, "branch": branch, "remote": remote}));
    }
    if review.is_some() && output.said().contains("stale info") {
        return Err(super::connection_plan::stale_review());
    }
    if remote::behind(&output.said()) {
        return Err(refuse_because(
            409,
            "behind",
            "The remote has commits you do not have. Pull first.",
        ));
    }
    Err(remote_failure(&output))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_command_is_sorted_into_what_the_panel_acts_on() {
        let failed = |stderr: &str| Output {
            code: 128,
            stdout: Vec::new(),
            stderr: stderr.to_string(),
        };

        let (status, body) = remote_failure(&failed(
            "fatal: could not read Username for 'https://token@github.com': terminal prompts disabled\n",
        ));
        assert_eq!((status, &body["reason"]), (502, &json!("auth")));
        let detail = body["detail"].as_str().unwrap();
        assert!(detail.contains("terminal prompts disabled"), "{detail}");
        assert!(!detail.contains("token@"), "{detail}");
        assert_eq!(body["error"], body["detail"]);

        let (status, body) = remote_failure(&failed(
            "fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com",
        ));
        assert_eq!((status, &body["reason"]), (502, &json!("network")));

        let (status, body) = remote_failure(&failed("remote: Repository not found."));
        assert_eq!((status, &body["reason"]), (502, &json!("not-found")));

        // Not the remote's doing: Git's own words, as a refusal.
        let (status, body) = remote_failure(&failed(
            "error: Your local changes to the following files would be overwritten by merge:\n\ta.txt",
        ));
        assert_eq!(status, 422);
        assert!(body["error"].as_str().unwrap().contains("a.txt"));
        assert!(body.get("reason").is_none());
    }

    #[test]
    fn a_missing_git_and_a_slow_remote_have_their_own_answers() {
        let (status, body) = run_failure(RunError::Missing, Limit::Local);
        assert_eq!((status, &body["reason"]), (409, &json!("git-missing")));
        let (status, body) = run_failure(RunError::TooOld("2.30.1".into()), Limit::Local);
        assert_eq!((status, &body["reason"]), (409, &json!("git-old")));
        assert!(body["error"].as_str().unwrap().contains("2.30.1"));
        let (status, body) = run_failure(RunError::Timeout, Limit::Transport);
        assert_eq!((status, &body["reason"]), (502, &json!("network")));
        assert_eq!(run_failure(RunError::Timeout, Limit::Local).0, 500);
        assert_eq!(run_failure(RunError::TooLarge, Limit::Local).0, 500);
    }

    #[test]
    fn only_the_files_the_project_holds_can_make_a_pull_wait() {
        let change = |path: &str, tracked: bool| status::Change {
            path: path.to_string(),
            tracked,
        };
        let status = Status {
            changes: vec![
                change("main.tex", true),
                change("chapters/one.tex", true),
                change("notes.txt", false),
                change(".gitignore", true),
                change(".github/workflows/librepaper.yml", true),
                change("node_modules/pkg/index.js", true),
            ],
            ..Status::default()
        };
        assert_eq!(
            dirty_paths(&status),
            vec!["main.tex".to_string(), "chapters/one.tex".to_string()]
        );
    }
}
