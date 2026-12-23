//! `pull`: take the web project's named versions, and then the project as it
//! stands, into a directory.
//!
//! In a git repository the versions become commits on `refs/librepaper/main`
//! and git merges them; the working tree is written by git alone. In a plain
//! folder the project as it stands is written into the folder, with a file
//! changed on both sides left for the person to settle.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::Write;
use std::path::{Path, PathBuf};

use librepaper_base::digest::Digest;
use librepaper_base::util::{token, Encoding};

use crate::chain::{Chain, Meta, MAIN_REF};
use crate::client::{version_name, Client, Snapshot};
use crate::files::{inside, FileRecord, Kind};
use crate::git::Git;
use crate::rules::Rules;
use crate::state::{Fetched, FolderStep, State, StateStore};
use crate::walk::{scan, Exclusions, Local, Scan, FOLDER_RECOVERY_DIR};
use crate::Error;
use librepaper_base::text::LineEnding;
use librepaper_document::document::projection::LabelRow;

/// How to pull.
#[derive(Clone, Debug)]
pub struct PullOptions {
    /// In a repository, merge what was fetched. Off, the fetch stops at
    /// `refs/librepaper/main`.
    pub merge: bool,
    /// Outside a repository, files changed on both sides that stay as they
    /// are here.
    pub mine: Vec<String>,
    /// Outside a repository, files changed on both sides that take the web
    /// version.
    pub theirs: Vec<String>,
    /// Paths the pull leaves alone, as if the directory did not hold them:
    /// exact paths, and directories with everything in them, relative to the
    /// directory with `/` between the parts. A version's file at such a path
    /// is never written, trashed or put in a commit.
    pub exclude: Vec<String>,
    /// In a repository, the branch to sync. An unbound repository needs it on
    /// the first transfer; a bound one accepts only its own.
    pub branch: Option<String>,
}

impl Default for PullOptions {
    fn default() -> PullOptions {
        PullOptions {
            merge: true,
            mine: Vec::new(),
            theirs: Vec::new(),
            exclude: Vec::new(),
            branch: None,
        }
    }
}

/// A web version and the commit that stands for it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VersionCommit {
    /// The version's label sha; empty for the current head taken as a base.
    pub sha: String,
    pub label: String,
    pub by: String,
    pub commit: String,
}

/// What git did with `refs/librepaper/main`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MergeOutcome {
    /// The pull was asked not to merge, or has nothing to merge.
    Skipped,
    FastForward,
    Merged,
    /// The branch already held everything fetched.
    AlreadyMerged,
    /// The merge is left in progress for the person, as `git pull` leaves it.
    Conflicts(Vec<String>),
    /// Tracked project files with uncommitted changes. Nothing was fetched.
    DirtyTree(Vec<String>),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PullOutcome {
    UpToDate,
    Repository {
        versions: Vec<VersionCommit>,
        merge: MergeOutcome,
        /// History before the project's trim point is gone, so the newest
        /// version was taken as a fresh base.
        trimmed: bool,
    },
    Folder {
        /// Files written from the web version.
        written: Vec<String>,
        /// Files the web deleted, moved to the trash.
        trashed: Vec<String>,
        /// Files changed only here, left as they are.
        kept: Vec<String>,
        /// Files changed on both sides and not settled by `mine` or `theirs`.
        conflicts: Vec<String>,
        /// Files the web holds that the folder also has but the scan leaves
        /// out (ignored, hidden, not UTF-8): neither written nor trashed.
        skipped: Vec<String>,
        trimmed: bool,
    },
}

pub async fn pull(
    client: &Client,
    dir: &Path,
    store: &dyn StateStore,
    options: &PullOptions,
) -> Result<PullOutcome, Error> {
    let mut state = store.load()?.ok_or(Error::NotLinked)?;
    if store.repository().is_none() {
        state.bind_directory(dir)?;
    }
    state.refuse_while_pending()?;
    if state.pin_branch(store.repository(), options.branch.as_deref())? {
        store.save(&state)?;
    }
    match store.repository() {
        Some(root) => pull_repository(client, root, store, options, state, None).await,
        None => pull_folder(client, dir, store, options, state).await,
    }
}

/// Fetches Git versions only if the current snapshot is the one reviewed.
pub async fn pull_reviewed(
    client: &Client,
    store: &dyn StateStore,
    options: &PullOptions,
    revision: &str,
) -> Result<PullOutcome, Error> {
    let root = store.repository().ok_or(Error::BranchNeedsRepository)?;
    let mut state = store.load()?.ok_or(Error::NotLinked)?;
    state.refuse_while_pending()?;
    if state.pin_branch(Some(root), options.branch.as_deref())? {
        store.save(&state)?;
    }
    pull_repository(client, root, store, options, state, Some(revision)).await
}

/// Merges the saved project tip by object ID, without reading newer versions.
pub fn merge_reviewed(
    store: &dyn StateStore,
    reference: Option<&str>,
) -> Result<PullOutcome, Error> {
    let root = store.repository().ok_or(Error::BranchNeedsRepository)?;
    let git = Git::at(root);
    let mut state = store.load()?.ok_or(Error::NotLinked)?;
    state.refuse_while_pending()?;
    recheck_branch(&git, &mut state)?;
    if git.rev(MAIN_REF).as_deref() != reference {
        return Err(Error::ReviewStale);
    }
    let Some(tip) = reference else {
        return Ok(PullOutcome::UpToDate);
    };
    let Some(fetched) = &state.fetched else {
        return Ok(PullOutcome::UpToDate);
    };
    if fetched.commit != tip {
        return Err(Error::ReviewStale);
    }
    check_fetched_exclusions(&git, &[])?;
    let merge = merge_fetched(&git, tip)?;
    if matches!(
        merge,
        MergeOutcome::FastForward | MergeOutcome::Merged | MergeOutcome::AlreadyMerged
    ) {
        promote(&git, &mut state);
        store.save(&state)?;
    }
    Ok(PullOutcome::Repository {
        versions: Vec::new(),
        merge,
        trimmed: false,
    })
}

// ---------------------------------------------------------------- versions

/// What to take from the project.
#[derive(Debug)]
pub(crate) struct Discovery {
    /// Oldest first.
    pub versions: Vec<LabelRow>,
    pub trimmed: bool,
    /// There is no named version to take, so the project as it stands is the
    /// base.
    pub from_head: bool,
    /// The project's head identity as the first history page gave it, when
    /// the server gave one.
    pub head: Option<String>,
}

impl Discovery {
    /// Whether the pull has nothing to take: no unseen named version, a base
    /// to compare with, and a head identity the state already recorded
    /// reading the project at.
    fn is_quiet(&self, state: &State) -> bool {
        self.versions.is_empty()
            && !self.from_head
            && state.uncertain.is_empty()
            && self.head.is_some()
            && self.head == state.web_head
    }
}

/// The versions newer than `pulled` in a list that runs newest first, oldest
/// first, and whether the list reached `pulled`.
pub(crate) fn select(newest_first: &[LabelRow], pulled: Option<i64>) -> (Vec<LabelRow>, bool) {
    let mut take = Vec::new();
    let mut reached = false;
    for label in newest_first {
        if pulled.is_some_and(|pulled| label.sequence <= pulled) {
            reached = true;
            break;
        }
        take.push(label.clone());
    }
    take.reverse();
    (take, reached)
}

/// Decides what to take. History is trimmed when something was pulled before
/// and nothing at or below it is left to show for it.
pub(crate) fn plan(mut take: Vec<LabelRow>, pulled: Option<i64>, base_found: bool) -> Discovery {
    let trimmed = pulled.is_some() && !base_found;
    if trimmed {
        // What came between is gone or cannot be told apart from what is not,
        // so only the newest version is taken.
        take = take.pop().into_iter().collect();
    }
    let from_head = take.is_empty() && (pulled.is_none() || trimmed);
    Discovery {
        versions: take,
        trimmed,
        from_head,
        head: None,
    }
}

/// `known` is the head the state recorded. When the server confirms it, with
/// nothing newer and the base still held, no history page is read: a quiet
/// poll costs one request. Any other answer, or a server without the check,
/// reads the pages, and the first page stays the authority on the head.
async fn discover(
    client: &Client,
    slug: &str,
    pulled: Option<i64>,
    known: Option<&str>,
) -> Result<Discovery, Error> {
    if let (Some(pulled), Some(known)) = (pulled, known) {
        if let Some(check) = client.quiet_check(slug, pulled).await? {
            if check.head == known && !check.newer && check.base {
                return Ok(Discovery {
                    versions: Vec::new(),
                    trimmed: false,
                    from_head: false,
                    head: Some(check.head),
                });
            }
        }
    }
    let mut seen: Vec<LabelRow> = Vec::new();
    let mut after: Option<i64> = None;
    // The first page is the one read before the project, so its identity is
    // the one an edit landing later cannot hide behind.
    let mut head: Option<String> = None;
    loop {
        let page = client.labels(slug, true, 200, after).await?;
        if after.is_none() {
            head = page.head;
        }
        let reached =
            pulled.is_some_and(|pulled| page.labels.iter().any(|label| label.sequence <= pulled));
        seen.extend(page.labels);
        match page.next {
            Some(cursor) if !reached => {
                if Some(cursor) == after {
                    return Err(Error::Invalid(
                        "the server repeated a page of versions".into(),
                    ));
                }
                after = Some(cursor);
            }
            _ => break,
        }
    }
    let (take, mut base_found) = select(&seen, pulled);
    if !base_found {
        if let Some(pulled) = pulled {
            // The version taken last may be one nobody named, which the named
            // list does not show.
            let older = client.labels(slug, false, 1, Some(pulled + 1)).await?;
            base_found = !older.labels.is_empty();
        }
    }
    let mut found = plan(take, pulled, base_found);
    found.head = head;
    Ok(found)
}

// ---------------------------------------------------------------- repository

async fn pull_repository(
    client: &Client,
    root: &Path,
    store: &dyn StateStore,
    options: &PullOptions,
    mut state: State,
    revision: Option<&str>,
) -> Result<PullOutcome, Error> {
    let git = Git::at(root);
    let settled = settle(&git, &mut state);
    let slug = state.link.slug.clone();
    let found = discover(client, &slug, state.pulled, state.web_head.as_deref()).await?;
    // Read the snapshot after discovery so a concurrently created named
    // version cannot be imported under an approval for an older file map.
    let snapshot = if let Some(revision) = revision {
        let (snapshot, found_revision) = client.head_with_revision(&slug).await?;
        if found_revision != revision {
            return Err(Error::ReviewStale);
        }
        Some(snapshot)
    } else {
        None
    };
    let nothing_new = found.is_quiet(&state);
    let pending = state.fetched.is_some();
    // A trim is said even when the project holds what the chain already has,
    // so the person knows the versions between are gone.
    let unchanged = |trimmed: bool| {
        if trimmed {
            PullOutcome::Repository {
                versions: Vec::new(),
                merge: MergeOutcome::Skipped,
                trimmed: true,
            }
        } else {
            PullOutcome::UpToDate
        }
    };
    if nothing_new && !(pending && options.merge) {
        if settled {
            store.save(&state)?;
        }
        return Ok(unchanged(found.trimmed));
    }
    // Fetched only now, so a quiet pull never asks for the configuration.
    let rules = client.rules().await?;

    // A tree with uncommitted changes refuses before anything is fetched.
    if options.merge {
        let blocked = git.dirty(|path| rules.check(path).is_ok())?;
        if !blocked.is_empty() {
            if settled {
                store.save(&state)?;
            }
            return Ok(PullOutcome::Repository {
                versions: Vec::new(),
                merge: MergeOutcome::DirtyTree(blocked),
                trimmed: found.trimmed,
            });
        }
    }

    let mut versions = Vec::new();
    if !nothing_new {
        versions = fetch(
            client,
            store,
            &mut state,
            &found,
            &rules,
            &options.exclude,
            snapshot,
        )
        .await?;
        if versions.is_empty() && state.fetched.is_none() {
            // The project as it stands is what the branch already has. The
            // head it was read at is recorded, so the next pull can skip it.
            store.save(&state)?;
            return Ok(unchanged(found.trimmed));
        }
    }
    // A new fetch already saved both refs together. Persist any other
    // state changes before a merge can stop for conflict resolution.
    if versions.is_empty() {
        store.save(&state)?;
    }

    let merge = if options.merge {
        recheck_branch(&git, &mut state)?;
        if git.rev(MAIN_REF).is_some() {
            check_fetched_exclusions(&git, &options.exclude)?;
        }
        merge_fetched(&git, MAIN_REF)?
    } else {
        MergeOutcome::Skipped
    };
    if matches!(
        merge,
        MergeOutcome::FastForward | MergeOutcome::Merged | MergeOutcome::AlreadyMerged
    ) {
        promote(&git, &mut state);
        store.save(&state)?;
    }
    Ok(PullOutcome::Repository {
        versions,
        merge,
        trimmed: found.trimmed,
    })
}

/// Refuse to merge a fetched tree if the caller switched branches while the
/// network reads were in progress.
fn recheck_branch(git: &Git, state: &mut State) -> Result<(), Error> {
    state.pin_branch(Some(git.dir()), None)?;
    Ok(())
}

/// Chains each version onto `refs/librepaper/main` and records the newest as
/// fetched. Answers the commits it made.
async fn fetch(
    client: &Client,
    store: &dyn StateStore,
    state: &mut State,
    found: &Discovery,
    rules: &Rules,
    exclude: &[String],
    current: Option<Snapshot>,
) -> Result<Vec<VersionCommit>, Error> {
    let git = Git::at(store.repository().ok_or(Error::BranchNeedsRepository)?);
    let slug = state.link.slug.clone();
    let host = state
        .link
        .site
        .host_str()
        .unwrap_or("librepaper.org")
        .to_string();
    let local = scan(git.dir(), rules, Some(&git), exclude)?;
    state.trust_legacy(|path, record| local.holds(path, record));
    let mut known: BTreeSet<String> = state.files.keys().cloned().collect();
    known.extend(state.synced.iter().cloned());
    known.extend(state.uncertain.iter().cloned());
    if let Some(fetched) = &state.fetched {
        known.extend(fetched.files.keys().cloned());
    }
    // Paths the working tree keeps out of the sync (ignored, marked
    // `-librepaper`, not UTF-8, unreadable). The chain neither writes nor
    // removes them, so a merge cannot overwrite or delete what the person
    // excluded. Each snapshot adds its own below.
    let mut excluded = git_exclusions(&git, &local, &known)?;
    excluded.extend(
        known
            .iter()
            .filter(|path| rules.check(path).is_err())
            .cloned(),
    );
    // The chain goes on from what was fetched last; a repository that has
    // fetched nothing yet starts from the commit it was published at.
    let before = git.rev(MAIN_REF).or_else(|| {
        state
            .head
            .clone()
            .filter(|head| git.has_commit(head.as_str()))
    });
    let mut chain = Chain::new(&git, &host, before.clone(), known)?;

    let mut commits = Vec::new();
    let mut taken: Vec<String> = Vec::new();
    // The current snapshot has no sequence, so only named versions move it.
    let mut pulled = state.pulled;

    for label in &found.versions {
        let mut snapshot = client.version(&slug, &label.sha).await?;
        // A path the rules refuse never enters the chain, whatever the web holds.
        snapshot.retain_synced(rules);
        excluded.extend(git_exclusions(&git, &local, snapshot.files.keys())?);
        leave_excluded_out(&mut snapshot, &local, git.dir(), &mut excluded);
        let assets = asset_bytes(client, &slug, &local, &snapshot, &chain).await?;
        let name = version_name(label);
        let meta = Meta {
            by: &label.by,
            at: &label.at,
            message: &name,
            version: Some(&label.sha),
            skip_if_unchanged: false,
        };
        let own = state
            .pushed
            .iter()
            .find(|pushed| pushed.label == label.sha)
            .and_then(|pushed| pushed.commit.as_deref());
        let commit = chain.commit(
            &snapshot.files,
            &snapshot.texts,
            &assets,
            &meta,
            own,
            &excluded,
        )?;
        commits.push(VersionCommit {
            sha: label.sha.clone(),
            label: name.clone(),
            by: label.by.clone(),
            commit,
        });
        taken.push(label.sha.clone());
        state.synced.extend(snapshot.files.keys().cloned());
        pulled = Some(label.sequence);
    }

    // The project as it stands comes after the named versions, so an edit
    // nobody named still lands, and lands last. The history page was read
    // first, so its identity cannot be newer than what is read here.
    let mut snapshot = match current {
        Some(snapshot) => snapshot,
        None => client.head(&slug).await?,
    };
    snapshot.retain_synced(rules);
    excluded.extend(git_exclusions(&git, &local, snapshot.files.keys())?);
    leave_excluded_out(&mut snapshot, &local, git.dir(), &mut excluded);
    // Promotion replaces the comparison map after merge. Carry only the last
    // agreement for paths the commit does not touch.
    let mut held = snapshot.files.clone();
    held.extend(
        state
            .files
            .iter()
            .filter(|(path, _)| excluded.contains(*path))
            .map(|(path, record)| (path.clone(), record.clone())),
    );
    state.fetched_resolves = state.uncertain.difference(&excluded).cloned().collect();
    state.mark_uncertain(excluded.iter().cloned());
    let assets = asset_bytes(client, &slug, &local, &snapshot, &chain).await?;
    let meta = Meta {
        by: "LibrePaper",
        at: "",
        message: "Current version",
        version: None,
        skip_if_unchanged: true,
    };
    let prior = chain.tip().map(str::to_string);
    let commit = chain.commit(
        &snapshot.files,
        &snapshot.texts,
        &assets,
        &meta,
        None,
        &excluded,
    )?;
    if Some(&commit) != prior.as_ref() {
        commits.push(VersionCommit {
            sha: String::new(),
            label: meta.message.to_string(),
            by: meta.by.to_string(),
            commit,
        });
    }
    state.synced.extend(snapshot.files.keys().cloned());
    if found.from_head {
        // With no named version to stand on, the snapshot is the base.
        pulled = None;
    }
    if found.head.is_some() {
        state.web_head = found.head.clone();
    }

    let Some(tip) = chain.tip().map(str::to_string) else {
        return Ok(commits);
    };
    if commits.is_empty()
        && state
            .fetched
            .as_ref()
            .map_or(&state.files, |fetched| &fetched.files)
            == &held
    {
        if state.fetched.is_none() && git.is_ancestor(&tip, "HEAD") {
            resolve_fetched_paths(state);
        }
        return Ok(commits);
    }
    state.pulled = pulled;
    state.fetched = Some(Fetched {
        commit: tip,
        files: held,
    });
    state.pushed.retain(|pushed| !taken.contains(&pushed.label));
    store.save_fetch(state)?;
    Ok(commits)
}

fn git_exclusions<'a>(
    git: &Git,
    local: &Scan,
    paths: impl Clone + IntoIterator<Item = &'a String>,
) -> Result<BTreeSet<String>, Error> {
    let mut excluded = local.unavailable(git.dir(), paths.clone());
    let missing: Vec<String> = paths
        .into_iter()
        .filter(|path| !local.files.contains_key(*path))
        .cloned()
        .collect();
    excluded.extend(git.ignored(&missing)?);
    excluded.extend(git.unset_librepaper(&missing)?);
    excluded.extend(git.skip_worktree(&missing)?);
    Ok(excluded)
}

/// Keeps excluded paths out of the web commit, including their deletions.
fn leave_excluded_out(
    snapshot: &mut Snapshot,
    local: &Scan,
    dir: &Path,
    excluded: &mut BTreeSet<String>,
) {
    excluded.extend(local.unavailable(dir, snapshot.files.keys()));
    snapshot.files.retain(|path, _| !excluded.contains(path));
    snapshot.texts.retain(|path, _| !excluded.contains(path));
}

/// A fetch may have preceded edits to the checkout's ignore rules. Check the
/// incoming changes against the rules that apply immediately before merging.
fn check_fetched_exclusions(git: &Git, exclude: &[String]) -> Result<(), Error> {
    let exclusions = Exclusions::for_directory(git.dir(), exclude)?;
    let changed = |before: &str| {
        git.read(&[
            "diff",
            "--name-only",
            "--no-renames",
            "-z",
            before,
            MAIN_REF,
        ])
    };
    let paths = if git.rev("HEAD").is_some() {
        changed("HEAD")?
    } else {
        git.read(&["ls-tree", "-r", "-z", "--name-only", MAIN_REF])?
    };
    let incoming = git
        .line(&["merge-base", "HEAD", MAIN_REF])
        .ok()
        .map(|base| changed(&base))
        .transpose()?;
    let incoming = incoming
        .as_ref()
        .map(|paths| paths.split(|byte| *byte == 0).collect::<BTreeSet<_>>());
    if let Some(path) = paths
        .split(|byte| *byte == 0)
        .filter(|path| incoming.as_ref().is_none_or(|listed| listed.contains(path)))
        .filter_map(|path| std::str::from_utf8(path).ok())
        .map(librepaper_base::paths::nfc)
        .find(|path| !path.is_empty() && exclusions.matches(path))
    {
        return Err(Error::Git(format!(
            "merge would change a path excluded from sync: {path}"
        )));
    }
    Ok(())
}

/// The bytes of every asset in the snapshot that git does not have yet, from
/// the working tree when it holds them and from the project otherwise.
async fn asset_bytes(
    client: &Client,
    slug: &str,
    local: &Scan,
    snapshot: &Snapshot,
    chain: &Chain<'_>,
) -> Result<HashMap<String, Vec<u8>>, Error> {
    let mut bytes = HashMap::new();
    for record in snapshot.files.values() {
        if record.kind != Kind::Asset
            || chain.has_blob(&record.sha)
            || bytes.contains_key(&record.sha)
        {
            continue;
        }
        let held = local
            .files
            .values()
            .find(|file| file.kind == Kind::Asset && file.sha == record.sha)
            .and_then(|file| file.disk())
            .and_then(|file| std::fs::read(file).ok())
            .filter(|data| Digest::of(data).to_hex() == record.sha);
        let data = match held {
            Some(data) => data,
            None => client.asset(slug, &record.sha).await?,
        };
        bytes.insert(record.sha.clone(), data);
    }
    Ok(bytes)
}

/// What git wrote to stdout and stderr, trimmed.
fn said(output: &crate::git::Output) -> String {
    format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    )
    .trim()
    .to_string()
}

fn merge_fetched(git: &Git, tip: &str) -> Result<MergeOutcome, Error> {
    crate::check_merge_ignored(git.dir(), tip)?;
    let before = git.rev("HEAD");
    let mut output = git.output(
        &["merge", "--no-edit", "--no-overwrite-ignore", tip],
        None,
        &[],
    )?;
    if !output.status.success() && said(&output).contains("unrelated histories") {
        // The repository and the project describe the same project, so the
        // first merge joins their histories. Git still reports each file that
        // differs on both sides as a conflict.
        output = git.output(
            &[
                "merge",
                "--no-edit",
                "--allow-unrelated-histories",
                "--no-overwrite-ignore",
                tip,
            ],
            None,
            &[],
        )?;
    }
    if output.status.success() {
        let after = git.rev("HEAD");
        return Ok(if after == before {
            MergeOutcome::AlreadyMerged
        } else if after == git.rev(tip) {
            MergeOutcome::FastForward
        } else {
            MergeOutcome::Merged
        });
    }
    let unmerged = git.unmerged()?;
    if !unmerged.is_empty() {
        return Ok(MergeOutcome::Conflicts(unmerged));
    }
    Err(Error::Git(format!("merge: {}", said(&output))))
}

/// Makes a fetched version the one the directory is based on.
fn promote(git: &Git, state: &mut State) {
    let Some(fetched) = state.fetched.take() else {
        return;
    };
    // A push made since is newer than the fetch it was merged after.
    let newer = state
        .head
        .as_deref()
        .is_none_or(|head| git.is_ancestor(head, &fetched.commit));
    if newer {
        state.head = Some(fetched.commit);
    }
    state.files = fetched.files;
    resolve_fetched_paths(state);
}

fn resolve_fetched_paths(state: &mut State) {
    for path in std::mem::take(&mut state.fetched_resolves) {
        state.uncertain.remove(&path);
    }
}

/// Promotes a fetch that git has merged since, perhaps by hand. Answers
/// whether the state changed.
pub(crate) fn settle(git: &Git, state: &mut State) -> bool {
    let merged = state
        .fetched
        .as_ref()
        .is_some_and(|fetched| git.is_ancestor(&fetched.commit, "HEAD"));
    if merged {
        promote(git, state);
    }
    merged
}

// ---------------------------------------------------------------- folder

/// What a folder pull does with each path.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Reconciliation {
    /// Paths to write from the web version, or to trash when the web has no
    /// such file.
    pub apply: Vec<String>,
    /// Paths changed only here, or on both sides and settled as mine.
    pub kept: Vec<String>,
    pub conflicts: Vec<String>,
    /// Paths the web changed that the folder holds but the scan leaves out.
    /// Their records stay as they were.
    pub skipped: Vec<String>,
    /// The recorded files once `apply` is done.
    pub records: BTreeMap<String, FileRecord>,
}

/// Compares the recorded files, the folder and the web version, path by path.
/// `local` is the hash of each file in the folder, and `excluded` the paths
/// that are in the folder although `local` does not list them.
pub(crate) fn reconcile(
    recorded: &BTreeMap<String, FileRecord>,
    local: &BTreeMap<String, String>,
    web: &BTreeMap<String, FileRecord>,
    excluded: &BTreeSet<String>,
    uncertain: &BTreeSet<String>,
    mine: &[String],
    theirs: &[String],
) -> Reconciliation {
    let mut outcome = Reconciliation {
        records: recorded.clone(),
        ..Reconciliation::default()
    };
    let paths: BTreeSet<&String> = recorded
        .keys()
        .chain(local.keys())
        .chain(web.keys())
        .chain(uncertain)
        .collect();
    for path in paths {
        let base = recorded.get(path).map(|record| record.sha.as_str());
        let here = local.get(path).map(String::as_str);
        let there = web.get(path).map(|record| record.sha.as_str());
        let adopt = |records: &mut BTreeMap<String, FileRecord>| match web.get(path) {
            Some(record) => {
                records.insert(path.clone(), record.clone());
            }
            None => {
                records.remove(path);
            }
        };
        if excluded.contains(path) {
            // The scan could not observe this path. Preserve the last agreed
            // version (or no record on first pull) so it cannot later turn
            // into a deletion or stale overwrite without a fresh comparison.
            outcome.skipped.push(path.clone());
        } else if here == there {
            adopt(&mut outcome.records);
        } else if here == base && !uncertain.contains(path) {
            adopt(&mut outcome.records);
            outcome.apply.push(path.clone());
        } else if there == base && !uncertain.contains(path) {
            outcome.kept.push(path.clone());
        } else if theirs.contains(path) {
            adopt(&mut outcome.records);
            outcome.apply.push(path.clone());
        } else if mine.contains(path) {
            // Kept here, and from now on measured against the web version, so
            // the next push replaces it.
            adopt(&mut outcome.records);
            outcome.kept.push(path.clone());
        } else {
            outcome.conflicts.push(path.clone());
        }
    }
    outcome
}

async fn pull_folder(
    client: &Client,
    dir: &Path,
    store: &dyn StateStore,
    options: &PullOptions,
    mut state: State,
) -> Result<PullOutcome, Error> {
    recover_folder_step(dir, store, &mut state)?;
    let slug = state.link.slug.clone();
    let found = discover(client, &slug, state.pulled, state.web_head.as_deref()).await?;
    let rules = client.rules().await?;
    let here = scan(dir, &rules, None, &options.exclude)?;
    state.trust_legacy(|path, record| here.holds(path, record));
    let known = state.files.keys().chain(&state.uncertain);
    let unavailable = here.unavailable(dir, known.clone());
    if found.is_quiet(&state) && unavailable.is_empty() && options.exclude.is_empty() {
        store.save(&state)?;
        return Ok(PullOutcome::UpToDate);
    }
    // The project as it stands is newer than every named version. The first
    // history page was read before this snapshot, so its identity is safe to save.
    let mut web = client.head(&slug).await?;
    let sequence = match found.versions.last() {
        Some(label) => Some(label.sequence),
        None if found.from_head => None,
        None => state.pulled,
    };
    web.retain_synced(&rules);
    let mut excluded = here.unavailable(dir, known.chain(web.files.keys()));
    excluded.extend(
        state
            .files
            .keys()
            .filter(|path| rules.check(path).is_err())
            .cloned(),
    );
    let plan = reconcile_scan(
        &state,
        &here,
        &web,
        &excluded,
        &options.mine,
        &options.theirs,
    );

    let staged = stage_folder_writes(client, &slug, &web, &here, &plan.apply).await?;
    state.bind_directory(dir)?;
    // Keep unresolved comparisons blocked even if a later write in this
    // batch fails. Uncertainty for an applied path clears only after its write.
    state.mark_uncertain(plan.skipped.iter().cloned());
    store.save(&state)?;
    let (written, trashed) =
        apply_folder_writes(dir, store, &mut state, &web, &here, &plan.apply, &staged)?;

    state.files = plan.records;
    state.uncertain.retain(|path| plan.conflicts.contains(path));
    state.mark_uncertain(plan.skipped.iter().cloned());
    let paths: Vec<String> = state.files.keys().cloned().collect();
    state.synced.extend(paths);
    // With a file unsettled the same version is met again, so the next call
    // can settle it.
    if plan.conflicts.is_empty() {
        state.pulled = sequence;
        if found.head.is_some() {
            state.web_head = found.head.clone();
        }
    }
    store.save(&state)?;
    Ok(PullOutcome::Folder {
        written,
        trashed,
        kept: plan.kept,
        conflicts: plan.conflicts,
        skipped: plan.skipped,
        trimmed: found.trimmed,
    })
}

pub(crate) fn reconcile_scan(
    state: &State,
    here: &Scan,
    web: &Snapshot,
    excluded: &BTreeSet<String>,
    mine: &[String],
    theirs: &[String],
) -> Reconciliation {
    let hashes = here
        .files
        .iter()
        .map(|(path, file)| (path.clone(), file.sha.clone()))
        .collect();
    reconcile(
        &state.files,
        &hashes,
        &web.files,
        excluded,
        &state.uncertain,
        mine,
        theirs,
    )
}

pub(crate) async fn stage_folder_writes(
    client: &Client,
    slug: &str,
    web: &Snapshot,
    here: &Scan,
    paths: &[String],
) -> Result<BTreeMap<String, Vec<u8>>, Error> {
    // Finish every remote read before changing the folder. A failed download
    // therefore leaves all targets and the saved baseline untouched.
    let mut staged = BTreeMap::new();
    for path in paths {
        if let Some(record) = web.files.get(path) {
            staged.insert(
                path.clone(),
                remote_bytes(client, slug, path, record, web, here.files.get(path)).await?,
            );
        }
    }
    Ok(staged)
}

pub(crate) fn apply_folder_writes(
    dir: &Path,
    store: &dyn StateStore,
    state: &mut State,
    web: &Snapshot,
    here: &Scan,
    paths: &[String],
    staged: &BTreeMap<String, Vec<u8>>,
) -> Result<(Vec<String>, Vec<String>), Error> {
    let mut written = Vec::new();
    let mut trashed = Vec::new();
    for path in paths {
        state.bind_directory(dir)?;
        let existing = here.files.get(path);
        let relative = match existing.and_then(Local::disk) {
            Some(file) => disk_relative(dir, file)?,
            None => path.clone(),
        };
        let bytes = staged.get(path);
        let step = FolderStep {
            path: path.clone(),
            relative,
            before: existing.map(|file| file.raw_sha.clone()),
            after: bytes.map(|bytes| Digest::of(bytes).to_hex()),
            record: web.files.get(path).cloned(),
        };
        let target = checked_target(dir, &step.relative)?;
        let current = target_bytes(&target)?;
        if current.as_deref().map(|bytes| Digest::of(bytes).to_hex()) != step.before {
            return Err(folder_changed(path));
        }
        if let Some(current) = current {
            back_up(dir, &step.relative, &current)?;
        }
        state.folder_step = Some(step.clone());
        store.save(state)?;
        if let Some(bytes) = bytes {
            write_file(dir, &step.relative, bytes, step.before.as_deref())?;
            written.push(path.clone());
        } else {
            recheck_target(&target, step.before.as_deref())?;
            move_to_trash(&target)?;
            sync_directory(target.parent().unwrap_or(dir))?;
            trashed.push(path.clone());
        }
        finish_folder_step(state, step);
        store.save(state)?;
    }
    Ok((written, trashed))
}

/// Reads one file of the web version. A text file keeps the line ending it
/// has; a new one gets LF.
async fn remote_bytes(
    client: &Client,
    slug: &str,
    path: &str,
    record: &FileRecord,
    web: &Snapshot,
    existing: Option<&Local>,
) -> Result<Vec<u8>, Error> {
    let bytes = match record.kind {
        Kind::Text => {
            let text = web
                .texts
                .get(path)
                .ok_or_else(|| Error::Invalid(format!("the version has no text for {path}")))?;
            let ending = existing
                .and_then(|file| file.bytes(path).ok())
                .map_or(LineEnding::Lf, |current| LineEnding::detect(&current));
            ending.apply(text).into_bytes()
        }
        Kind::Asset => client.asset(slug, &record.sha).await?,
    };
    let observed = match record.kind {
        Kind::Text => {
            let text = std::str::from_utf8(&bytes)
                .map_err(|error| Error::Invalid(format!("{path}: {error}")))?;
            Digest::of(LineEnding::normalise(text).as_bytes()).to_hex()
        }
        Kind::Asset => Digest::of(&bytes).to_hex(),
    };
    if observed != record.sha {
        return Err(Error::Invalid(format!(
            "the downloaded contents of {path} did not match"
        )));
    }
    Ok(bytes)
}

fn folder_changed(path: &str) -> Error {
    Error::Invalid(format!("{path} changed while the pull was in progress"))
}

fn disk_relative(dir: &Path, file: &Path) -> Result<String, Error> {
    file.strip_prefix(dir)
        .ok()
        .and_then(Path::to_str)
        .map(|path| path.replace(std::path::MAIN_SEPARATOR, "/"))
        .ok_or_else(|| Error::Invalid(format!("{} leaves the folder", file.display())))
}

fn target_bytes(target: &Path) -> Result<Option<Vec<u8>>, Error> {
    match std::fs::symlink_metadata(target) {
        Ok(meta) if meta.is_file() => std::fs::read(target)
            .map(Some)
            .map_err(|error| Error::io(target, error)),
        Ok(_) => Err(Error::Invalid(format!(
            "{} is not a regular file",
            target.display()
        ))),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(Error::io(target, error)),
    }
}

fn target_sha(target: &Path) -> Result<Option<String>, Error> {
    Ok(target_bytes(target)?.map(|bytes| Digest::of(&bytes).to_hex()))
}

fn recheck_target(target: &Path, before: Option<&str>) -> Result<(), Error> {
    if target_sha(target)?.as_deref() != before {
        return Err(folder_changed(&target.display().to_string()));
    }
    Ok(())
}

fn finish_folder_step(state: &mut State, step: FolderStep) {
    state.uncertain.remove(&step.path);
    if let Some(record) = step.record {
        state.synced.insert(step.path.clone());
        state.files.insert(step.path, record);
    } else {
        state.files.remove(&step.path);
    }
    state.folder_step = None;
}

pub(crate) fn recover_folder_step(
    dir: &Path,
    store: &dyn StateStore,
    state: &mut State,
) -> Result<(), Error> {
    if state.folder_step.is_none() {
        return Ok(());
    }
    let mut recovered = state.clone();
    if let Some(parent) = inspect_folder_step(dir, &mut recovered)? {
        sync_directory(&parent)?;
    }
    *state = recovered;
    store.save(state)
}

/// Computes the journal's outcome from disk without changing the saved state.
pub(crate) fn inspect_folder_step(dir: &Path, state: &mut State) -> Result<Option<PathBuf>, Error> {
    let Some(step) = state.folder_step.clone() else {
        return Ok(None);
    };
    let target = checked_target(dir, &step.relative)?;
    let current = target_sha(&target)?;
    if current == step.after {
        finish_folder_step(state, step);
        Ok(Some(target.parent().unwrap_or(dir).to_path_buf()))
    } else {
        if current != step.before {
            // A save following an interrupted operation has unknown ancestry.
            state.mark_uncertain([step.path]);
        }
        state.folder_step = None;
        Ok(None)
    }
}

/// Checks parent components before reading or creating anything.
pub(crate) fn checked_target(dir: &Path, relative: &str) -> Result<PathBuf, Error> {
    let target = inside(dir, relative)?;
    let parent = target.parent().unwrap_or(dir);
    let mut walked = dir.to_path_buf();
    for part in parent
        .strip_prefix(dir)
        .unwrap_or(Path::new(""))
        .components()
    {
        walked.push(part);
        match std::fs::symlink_metadata(&walked) {
            Ok(meta) if meta.is_dir() => {}
            Ok(meta) if meta.is_symlink() => {
                return Err(Error::Invalid(format!(
                    "{relative} is behind a symbolic link"
                )));
            }
            Ok(_) => {
                return Err(Error::Invalid(format!(
                    "{relative} is behind a regular file"
                )))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
            Err(error) => return Err(Error::io(&walked, error)),
        }
    }
    Ok(target)
}

fn sync_directory(path: &Path) -> Result<(), Error> {
    #[cfg(unix)]
    std::fs::File::open(path)
        .and_then(|directory| directory.sync_all())
        .map_err(|error| Error::io(path, error))?;
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn create_directories(dir: &Path) -> Result<(), Error> {
    if !dir.exists() {
        if let Some(parent) = dir.parent() {
            create_directories(parent)?;
            match std::fs::create_dir(dir) {
                Ok(()) => sync_directory(parent)?,
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(Error::io(dir, error)),
            }
        }
    }
    Ok(())
}

fn back_up(dir: &Path, relative: &str, bytes: &[u8]) -> Result<(), Error> {
    let key = token::<16>(Encoding::Hex);
    let path = format!("{FOLDER_RECOVERY_DIR}/{key}/{relative}");
    let target = checked_target(dir, &path)?;
    create_directories(target.parent().unwrap_or(dir))?;
    librepaper_base::private_files::publish(&target, bytes, "sync recovery copy")
        .map_err(Error::State)
}

/// Publishes a complete file in one step, with create-only semantics when
/// the scan saw no file.
fn write_file(dir: &Path, relative: &str, bytes: &[u8], before: Option<&str>) -> Result<(), Error> {
    let target = checked_target(dir, relative)?;
    let parent = target.parent().unwrap_or(dir);
    create_directories(parent)?;
    let mut builder = tempfile::Builder::new();
    // A temporary file is private by default. A new file gets the usual mode
    // instead, less what the umask takes away.
    #[cfg(unix)]
    if before.is_none() {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o666));
    }
    let mut temporary = builder
        .tempfile_in(parent)
        .map_err(|error| Error::io(parent, error))?;
    if before.is_some() {
        let meta = std::fs::symlink_metadata(&target).map_err(|error| Error::io(&target, error))?;
        temporary
            .as_file()
            .set_permissions(meta.permissions())
            .map_err(|error| Error::io(temporary.path(), error))?;
    }
    temporary
        .write_all(bytes)
        .and_then(|()| temporary.as_file().sync_all())
        .map_err(|error| Error::io(temporary.path(), error))?;
    recheck_target(&target, before)?;
    let published = if before.is_some() {
        temporary.persist(&target)
    } else {
        temporary.persist_noclobber(&target)
    };
    published.map_err(|error| Error::io(&target, error.error))?;
    sync_directory(parent)
}

/// Moves a file or a folder to the operating system trash, which the person
/// can undo.
#[cfg(not(test))]
pub fn move_to_trash(path: &Path) -> Result<(), Error> {
    #[cfg(target_os = "macos")]
    let moved = {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        // The default method drives Finder through `osascript`, which needs an
        // automation permission the app does not have.
        let mut context = trash::TrashContext::new();
        context.set_delete_method(DeleteMethod::NsFileManager);
        context.delete(path)
    };
    #[cfg(not(target_os = "macos"))]
    let moved = trash::delete(path);
    moved.map_err(|error| Error::io(path, std::io::Error::other(error.to_string())))
}

/// Tests cannot rely on a desktop trash being present.
#[cfg(test)]
pub fn move_to_trash(path: &Path) -> Result<(), Error> {
    std::fs::remove_file(path).map_err(|error| Error::io(path, error))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::testing::{commit_all, identify, repository};

    #[test]
    fn branch_recheck_refuses_a_branch_switch_before_merge() {
        let Some((dir, git)) = repository() else {
            return;
        };
        let bound = git.branch().unwrap();
        let mut state = State::new(
            crate::link::Link::parse("https://app.librepaper.org/docs/paper-abc").unwrap(),
        );
        state.branch = Some(bound);
        git.run(&["symbolic-ref", "HEAD", "refs/heads/switched"], None, &[])
            .unwrap();

        assert!(matches!(
            recheck_branch(&git, &mut state),
            Err(Error::BranchMismatch { .. })
        ));
        drop(dir);
    }

    fn label(sequence: i64) -> LabelRow {
        LabelRow {
            sha: format!("sha-{sequence}"),
            sequence,
            at: String::new(),
            by: "Bob".into(),
            label: Some(format!("Version {sequence}")),
            reason: String::new(),
            tree_sha: None,
            frontier: String::new(),
            archive_status: String::new(),
        }
    }

    fn sequences(labels: &[LabelRow]) -> Vec<i64> {
        labels.iter().map(|label| label.sequence).collect()
    }

    fn text(sha: &str) -> FileRecord {
        FileRecord {
            kind: Kind::Text,
            sha: sha.into(),
        }
    }

    #[test]
    fn versions_after_the_last_pull_come_oldest_first() {
        let list = [label(9), label(7), label(5), label(3)];
        let (take, reached) = select(&list, Some(5));
        assert_eq!(sequences(&take), [7, 9]);
        assert!(reached);
        let (take, reached) = select(&list, Some(9));
        assert!(take.is_empty());
        assert!(reached);
        let (take, reached) = select(&list, None);
        assert_eq!(sequences(&take), [3, 5, 7, 9]);
        assert!(!reached, "a first pull has no base to reach");
    }

    #[test]
    fn a_list_that_never_reaches_the_last_pull_means_the_history_was_trimmed() {
        // Pulled at 5, but the project now lists nothing at or below 5.
        let list = [label(20), label(12)];
        let (take, reached) = select(&list, Some(5));
        assert!(!reached);
        let found = plan(take, Some(5), reached);
        assert!(found.trimmed);
        assert_eq!(sequences(&found.versions), [20], "only the newest is taken");
        assert!(!found.from_head);
    }

    #[test]
    fn an_unnamed_base_label_is_not_a_trim() {
        let list = [label(20), label(12)];
        let (take, reached) = select(&list, Some(5));
        assert!(!reached);
        // The base label exists, but nobody named it, so the named list does
        // not show it.
        let found = plan(take, Some(5), true);
        assert!(!found.trimmed);
        assert_eq!(sequences(&found.versions), [12, 20]);
    }

    #[test]
    fn a_trim_that_left_no_version_takes_the_project_as_it_stands() {
        let found = plan(Vec::new(), Some(5), false);
        assert!(found.trimmed);
        assert!(found.versions.is_empty());
        assert!(found.from_head);
    }

    #[test]
    fn nothing_new_is_up_to_date_except_on_a_first_pull() {
        let found = plan(Vec::new(), Some(5), true);
        assert!(!found.trimmed && !found.from_head && found.versions.is_empty());
        let first = plan(Vec::new(), None, false);
        assert!(!first.trimmed);
        assert!(first.from_head);
        let first = plan(vec![label(1), label(2)], None, false);
        assert_eq!(sequences(&first.versions), [1, 2]);
        assert!(!first.from_head);
    }

    fn files(entries: &[(&str, &str)]) -> BTreeMap<String, FileRecord> {
        entries
            .iter()
            .map(|(path, sha)| (path.to_string(), text(sha)))
            .collect()
    }

    #[test]
    fn shared_sync_contract_matches_folder_reconciliation() {
        #[derive(serde::Deserialize)]
        struct Case {
            name: String,
            base: Option<String>,
            project: Option<String>,
            target: Option<String>,
            expected: String,
        }
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("../../../tests/sync-contract.json"))
                .expect("shared sync contract fixture");
        for case in cases {
            let hash = |value: &Option<String>| {
                value
                    .as_ref()
                    .map(|value| Digest::of(value.as_bytes()).to_hex())
            };
            let to_record = |value: &Option<String>| {
                hash(value).map(|sha| FileRecord {
                    kind: Kind::Text,
                    sha,
                })
            };
            let recorded = to_record(&case.base)
                .map(|record| BTreeMap::from([("file.tex".to_string(), record)]))
                .unwrap_or_default();
            let local = hash(&case.target)
                .map(|sha| BTreeMap::from([("file.tex".to_string(), sha)]))
                .unwrap_or_default();
            let web = to_record(&case.project)
                .map(|record| BTreeMap::from([("file.tex".to_string(), record)]))
                .unwrap_or_default();
            let plan = reconcile(&recorded, &local, &web, &BTreeSet::new(), &none(), &[], &[]);
            let expected = match case.expected.as_str() {
                "same" => plan.apply.is_empty() && plan.conflicts.is_empty(),
                "toTarget" => plan.apply == ["file.tex"] && plan.conflicts.is_empty(),
                "toProject" => plan.kept == ["file.tex"] && plan.conflicts.is_empty(),
                "deleteTarget" => plan.apply == ["file.tex"] && !web.contains_key("file.tex"),
                "deleteProject" => plan.kept == ["file.tex"] && !local.contains_key("file.tex"),
                "conflict" => plan.conflicts == ["file.tex"],
                other => panic!("unknown contract outcome {other}"),
            };
            assert!(expected, "sync contract case: {}", case.name);
        }
    }

    fn none() -> BTreeSet<String> {
        BTreeSet::new()
    }

    fn hashes(entries: &[(&str, &str)]) -> BTreeMap<String, String> {
        entries
            .iter()
            .map(|(path, sha)| (path.to_string(), sha.to_string()))
            .collect()
    }

    #[test]
    fn a_folder_takes_web_changes_and_keeps_its_own() {
        let recorded = files(&[
            ("web.tex", "1"),
            ("here.tex", "1"),
            ("same.tex", "1"),
            ("gone.tex", "1"),
        ]);
        let local = hashes(&[
            ("web.tex", "1"),
            ("here.tex", "2"),
            ("same.tex", "1"),
            ("gone.tex", "1"),
        ]);
        let web = files(&[
            ("web.tex", "2"),
            ("here.tex", "1"),
            ("same.tex", "1"),
            ("new.tex", "1"),
        ]);
        let plan = reconcile(&recorded, &local, &web, &none(), &none(), &[], &[]);
        assert_eq!(plan.apply, ["gone.tex", "new.tex", "web.tex"]);
        assert_eq!(plan.kept, ["here.tex"]);
        assert!(plan.conflicts.is_empty());
        assert_eq!(plan.records["web.tex"].sha, "2");
        assert_eq!(
            plan.records["here.tex"].sha, "1",
            "still measured against the base"
        );
        assert!(!plan.records.contains_key("gone.tex"));
        assert_eq!(plan.records["new.tex"].sha, "1");
    }

    #[test]
    fn a_file_changed_on_both_sides_waits_for_an_answer() {
        let recorded = files(&[("a.tex", "1"), ("b.tex", "1"), ("c.tex", "1")]);
        let local = hashes(&[("a.tex", "2"), ("b.tex", "2"), ("c.tex", "2")]);
        let web = files(&[("a.tex", "3"), ("b.tex", "3"), ("c.tex", "3")]);

        let open = reconcile(&recorded, &local, &web, &none(), &none(), &[], &[]);
        assert_eq!(open.conflicts, ["a.tex", "b.tex", "c.tex"]);
        assert!(open.apply.is_empty());
        assert_eq!(open.records, recorded, "nothing is confirmed");

        let settled = reconcile(
            &recorded,
            &local,
            &web,
            &none(),
            &none(),
            &["b.tex".to_string()],
            &["a.tex".to_string()],
        );
        assert_eq!(settled.conflicts, ["c.tex"]);
        assert_eq!(settled.apply, ["a.tex"]);
        assert_eq!(settled.kept, ["b.tex"]);
        assert_eq!(settled.records["a.tex"].sha, "3");
        assert_eq!(
            settled.records["b.tex"].sha, "3",
            "the next push replaces the web version"
        );
        assert_eq!(settled.records["c.tex"].sha, "1");
    }

    #[test]
    fn deletions_follow_the_same_rule() {
        let recorded = files(&[("web.tex", "1"), ("here.tex", "1"), ("both.tex", "1")]);
        // Deleted on the web only, here only, and here with an edit on the web.
        let local = hashes(&[("web.tex", "1"), ("both.tex", "2")]);
        let web = files(&[("here.tex", "1")]);
        let plan = reconcile(&recorded, &local, &web, &none(), &none(), &[], &[]);
        assert_eq!(plan.apply, ["web.tex"]);
        assert_eq!(plan.kept, ["here.tex"]);
        assert_eq!(plan.conflicts, ["both.tex"]);
        assert!(!plan.records.contains_key("web.tex"));

        // Mine keeps the edited file and drops the record, so a push creates it.
        let plan = reconcile(
            &recorded,
            &local,
            &web,
            &none(),
            &none(),
            &["both.tex".to_string()],
            &[],
        );
        assert!(plan.conflicts.is_empty());
        assert!(!plan.records.contains_key("both.tex"));
        assert!(plan.kept.contains(&"both.tex".to_string()));
    }

    #[test]
    fn a_first_pull_into_a_folder_with_the_same_files_confirms_them() {
        let local = hashes(&[("a.tex", "1"), ("b.tex", "2")]);
        let web = files(&[("a.tex", "1"), ("b.tex", "3"), ("c.tex", "1")]);
        let plan = reconcile(&BTreeMap::new(), &local, &web, &none(), &none(), &[], &[]);
        assert_eq!(plan.conflicts, ["b.tex"]);
        assert_eq!(plan.apply, ["c.tex"]);
        assert_eq!(plan.records["a.tex"].sha, "1");
    }

    #[test]
    fn an_excluded_path_preserves_the_previous_agreement() {
        let recorded = files(&[("changed.tex", "1"), ("same.tex", "1"), ("gone.tex", "1")]);
        let web = files(&[("changed.tex", "2"), ("same.tex", "1"), ("fresh.tex", "1")]);
        let excluded: BTreeSet<String> =
            BTreeSet::from(["changed.tex", "same.tex", "gone.tex", "fresh.tex"].map(String::from));
        let plan = reconcile(&recorded, &hashes(&[]), &web, &excluded, &none(), &[], &[]);
        assert_eq!(
            plan.skipped,
            ["changed.tex", "fresh.tex", "gone.tex", "same.tex"]
        );
        assert!(plan.apply.is_empty() && plan.kept.is_empty() && plan.conflicts.is_empty());
        assert_eq!(plan.records, recorded);
    }

    #[test]
    fn a_folder_file_the_scan_skips_is_not_written_over_by_the_web() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join(".gitignore"), "build/\n").unwrap();
        std::fs::create_dir_all(root.join("build")).unwrap();
        std::fs::write(root.join("build/out.tex"), "mine\n").unwrap();
        std::fs::write(root.join("latin.tex"), [b'c', b'a', b'f', 0xe9]).unwrap();
        std::fs::write(root.join("main.tex"), "same\n").unwrap();

        let same = Digest::of(b"same\n").to_hex();
        let web = files(&[
            ("build/out.tex", "1"),
            ("latin.tex", "1"),
            ("main.tex", same.as_str()),
            ("new.tex", "1"),
        ]);
        let here = scan(root, &Rules::default(), None, &[]).unwrap();
        assert!(
            here.excludes("build/out.tex"),
            "ignore rules cover absent candidates too"
        );
        let excluded = here.left_out(root, web.keys());
        assert_eq!(
            excluded.iter().map(String::as_str).collect::<Vec<_>>(),
            ["build/out.tex", "latin.tex"]
        );
        let local: BTreeMap<String, String> = here
            .files
            .iter()
            .map(|(path, file)| (path.clone(), file.sha.clone()))
            .collect();

        let plan = reconcile(&BTreeMap::new(), &local, &web, &excluded, &none(), &[], &[]);
        assert_eq!(plan.apply, ["new.tex"]);
        assert_eq!(plan.skipped, ["build/out.tex", "latin.tex"]);
        assert!(plan.conflicts.is_empty());
        assert!(!plan.records.contains_key("build/out.tex"));
        assert!(!plan.records.contains_key("latin.tex"));
        assert_eq!(plan.records["main.tex"].sha, same);

        // Taking the web version for the path does not write it either.
        let theirs = ["build/out.tex".to_string()];
        let plan = reconcile(
            &BTreeMap::new(),
            &local,
            &web,
            &excluded,
            &none(),
            &[],
            &theirs,
        );
        assert_eq!(plan.apply, ["new.tex"]);
        assert_eq!(plan.skipped, ["build/out.tex", "latin.tex"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_web_change_under_an_unreadable_directory_is_not_written() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("locked")).unwrap();
        std::fs::write(root.join("locked/inner.tex"), "mine\n").unwrap();
        std::fs::write(root.join("main.tex"), "main\n").unwrap();
        let recorded = files(&[("locked/inner.tex", "1"), ("locked/gone.tex", "1")]);
        // Changed on the web, deleted on the web, and new on the web.
        let web = files(&[("locked/inner.tex", "2"), ("locked/new.tex", "1")]);
        let Some(_locked) = crate::walk::testing::lock(&root.join("locked")) else {
            return;
        };
        let here = scan(root, &Rules::default(), None, &[]).unwrap();
        assert!(here.files.keys().all(|path| path == "main.tex"));
        let excluded = here.left_out(root, web.keys());
        assert_eq!(
            excluded.iter().map(String::as_str).collect::<Vec<_>>(),
            ["locked/inner.tex", "locked/new.tex"]
        );
        let local: BTreeMap<String, String> = here
            .files
            .iter()
            .map(|(path, file)| (path.clone(), file.sha.clone()))
            .collect();

        for theirs in [Vec::new(), vec!["locked/inner.tex".to_string()]] {
            let plan = reconcile(&recorded, &local, &web, &excluded, &none(), &[], &theirs);
            assert!(plan.apply.is_empty(), "nothing is written or trashed");
            assert!(plan.conflicts.is_empty());
            assert_eq!(plan.skipped, ["locked/inner.tex", "locked/new.tex"]);
        }
    }

    #[test]
    fn a_snapshot_loses_the_paths_the_working_tree_keeps_out_of_the_sync() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join(".gitignore"), "build/\n").unwrap();
        std::fs::create_dir_all(root.join("build")).unwrap();
        std::fs::write(root.join("build/out.tex"), "mine\n").unwrap();
        std::fs::write(root.join("main.tex"), "main\n").unwrap();
        let here = scan(root, &Rules::default(), None, &[]).unwrap();

        let listed = files(&[("main.tex", "1"), ("build/out.tex", "1"), ("new.tex", "1")]);
        let mut snapshot = Snapshot {
            texts: listed
                .keys()
                .map(|path| (path.clone(), "text\n".to_string()))
                .collect(),
            files: listed.clone(),
        };
        // A path kept out because it was synced before and is not here now.
        let mut excluded = BTreeSet::from(["old.tex".to_string()]);
        leave_excluded_out(&mut snapshot, &here, root, &mut excluded);

        let kept: Vec<&str> = snapshot.files.keys().map(String::as_str).collect();
        assert_eq!(kept, ["main.tex", "new.tex"]);
        let kept: Vec<&str> = snapshot.texts.keys().map(String::as_str).collect();
        assert_eq!(kept, ["main.tex", "new.tex"]);
        assert_eq!(
            excluded.iter().map(String::as_str).collect::<Vec<_>>(),
            ["build/out.tex", "old.tex"]
        );
    }

    #[test]
    fn librepaperignore_keeps_remote_additions_and_deletions_out_of_a_folder_pull() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join(".librepaperignore"), "*.tex\n").unwrap();
        std::fs::write(root.join("old.tex"), "old").unwrap();
        let recorded = files(&[("old.tex", "1")]);
        let web = files(&[("new.tex", "2")]);
        let here = scan(root, &Rules::default(), None, &[]).unwrap();
        assert!(here.files.is_empty());
        let excluded = here.unavailable(root, recorded.keys().chain(web.keys()));
        let plan = reconcile(&recorded, &hashes(&[]), &web, &excluded, &none(), &[], &[]);
        assert!(plan.apply.is_empty());
        assert_eq!(plan.skipped, ["new.tex", "old.tex"]);
        assert_eq!(plan.records, recorded);
    }

    #[test]
    fn a_folder_pull_never_writes_or_records_an_excluded_path() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("main.tex"), "same\n").unwrap();
        std::fs::write(root.join("main.pdf"), "%PDF rendered").unwrap();
        let same = Digest::of(b"same\n").to_hex();

        // The web holds the render's files, though the folder has only the pdf.
        let recorded = files(&[("main.tex", same.as_str()), ("main.pdf", "1")]);
        let listed = files(&[
            ("main.tex", same.as_str()),
            ("main.pdf", "2"),
            ("main_files/libs/x.css", "1"),
            ("new.tex", "1"),
        ]);
        let exclude = ["main.pdf".to_string(), "main_files".to_string()];
        let here = scan(root, &Rules::default(), None, &exclude).unwrap();
        let excluded = here.unavailable(root, recorded.keys().chain(listed.keys()));
        let local: BTreeMap<String, String> = here
            .files
            .iter()
            .map(|(path, file)| (path.clone(), file.sha.clone()))
            .collect();
        let plan = reconcile(&recorded, &local, &listed, &excluded, &none(), &[], &[]);
        assert_eq!(plan.apply, ["new.tex"]);
        assert_eq!(plan.skipped, ["main.pdf", "main_files/libs/x.css"]);
        assert!(plan.kept.is_empty() && plan.conflicts.is_empty());
        assert_eq!(plan.records["main.pdf"], recorded["main.pdf"]);
        assert!(!plan.records.contains_key("main_files/libs/x.css"));
        assert!(
            root.join("main.pdf").exists(),
            "and the file is not touched"
        );
    }

    #[test]
    fn a_repository_pull_neither_writes_nor_removes_an_excluded_path() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("main.tex"), "main\n").unwrap();
        // Not in the folder at all: only the exclusion keeps it out.
        let exclude = ["main.pdf".to_string()];
        let here = scan(root, &Rules::default(), None, &exclude).unwrap();

        let listed = files(&[("main.tex", "1"), ("main.pdf", "1")]);
        let mut snapshot = Snapshot {
            texts: BTreeMap::from([("main.tex".to_string(), "main\n".to_string())]),
            files: listed.clone(),
        };
        let mut excluded = BTreeSet::new();
        leave_excluded_out(&mut snapshot, &here, root, &mut excluded);
        let kept: Vec<&str> = snapshot.files.keys().map(String::as_str).collect();
        assert_eq!(kept, ["main.tex"]);
        assert_eq!(
            excluded.iter().map(String::as_str).collect::<Vec<_>>(),
            ["main.pdf"]
        );
    }

    #[test]
    fn the_git_chain_keeps_the_local_blob_of_a_first_skipped_path() {
        let Some((_dir, git)) = repository() else {
            return;
        };
        let root = git.dir();
        std::fs::write(root.join(".gitattributes"), "a.tex -librepaper\n").unwrap();
        std::fs::write(root.join("a.tex"), "mine\n").unwrap();
        std::fs::write(root.join("main.tex"), "main\n").unwrap();
        let base = commit_all(&git, "base");
        let rules = Rules::default();
        let here = scan(root, &rules, Some(&git), &[]).unwrap();
        assert_eq!(here.files.keys().collect::<Vec<_>>(), ["main.tex"]);

        // The web version holds the excluded path under a hash of its own.
        let listed = BTreeMap::from([
            (
                "a.tex".to_string(),
                text(&Digest::of(b"the web's\n").to_hex()),
            ),
            (
                "main.tex".to_string(),
                text(&Digest::of(b"main\n").to_hex()),
            ),
        ]);
        let mut snapshot = Snapshot {
            texts: BTreeMap::from([
                ("a.tex".to_string(), "the web's\n".to_string()),
                ("main.tex".to_string(), "main\n".to_string()),
            ]),
            files: listed.clone(),
        };
        let mut excluded = BTreeSet::new();
        leave_excluded_out(&mut snapshot, &here, root, &mut excluded);
        let mut chain = Chain::new(&git, "app.example.org", Some(base), BTreeSet::new()).unwrap();
        let meta = Meta {
            by: "Bob",
            at: "2026-10-25T12:00:00Z",
            message: "Edit a",
            version: Some("sha-1"),
            skip_if_unchanged: false,
        };
        let tip = chain
            .commit(
                &snapshot.files,
                &snapshot.texts,
                &HashMap::new(),
                &meta,
                None,
                &excluded,
            )
            .unwrap();

        let shown = git
            .line(&["show", format!("{tip}:a.tex").as_str()])
            .unwrap();
        assert_eq!(shown, "mine");
        assert!(!snapshot.files.contains_key("a.tex"));
        assert!(excluded.contains("a.tex"));
    }

    #[test]
    fn a_path_that_is_not_plain_names_is_refused_before_anything_is_made() {
        let outer = tempfile::tempdir().unwrap();
        let dir = outer.path().join("folder");
        std::fs::create_dir(&dir).unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        let absolute = elsewhere.path().join("abs.tex");
        for bad in [
            "../escape.tex",
            "chapters/../../escape.tex",
            "./one.tex",
            absolute.to_str().unwrap(),
        ] {
            let error = write_file(&dir, bad, b"x", None).unwrap_err().to_string();
            assert!(error.ends_with("leaves the folder"), "{bad}: {error}");
        }
        assert!(!outer.path().join("escape.tex").exists());
        assert!(!absolute.exists());
        assert_eq!(
            std::fs::read_dir(&dir).unwrap().count(),
            0,
            "nothing was created"
        );

        write_file(&dir, "chapters/part/one.tex", b"x", None).unwrap();
        assert_eq!(
            std::fs::read(dir.join("chapters/part/one.tex")).unwrap(),
            b"x"
        );
    }

    #[cfg(windows)]
    #[test]
    fn a_drive_letter_path_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        for bad in ["C:/outside/paper.tex", "C:paper.tex"] {
            let error = write_file(dir.path(), bad, b"x", None)
                .unwrap_err()
                .to_string();
            assert!(error.ends_with("leaves the folder"), "{bad}: {error}");
        }
    }

    #[test]
    fn written_files_keep_their_line_endings_and_replace_in_one_step() {
        let dir = tempfile::tempdir().unwrap();
        write_file(dir.path(), "chapters/one.tex", b"first\n", None).unwrap();
        assert_eq!(
            std::fs::read(dir.path().join("chapters/one.tex")).unwrap(),
            b"first\n"
        );
        write_file(
            dir.path(),
            "chapters/one.tex",
            b"second\r\n",
            Some(&Digest::of(b"first\n").to_hex()),
        )
        .unwrap();
        assert_eq!(
            std::fs::read(dir.path().join("chapters/one.tex")).unwrap(),
            b"second\r\n"
        );
        let names: Vec<_> = std::fs::read_dir(dir.path().join("chapters"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names.len(), 1, "no temporary file is left behind");
    }

    #[cfg(unix)]
    #[test]
    fn a_symbolic_link_on_the_way_in_is_not_followed() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), dir.path().join("linked")).unwrap();
        assert!(write_file(dir.path(), "linked/escape.tex", b"x", None).is_err());
        assert!(!outside.path().join("escape.tex").exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_on_the_way_in_stops_the_write_before_any_directory_is_made() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), dir.path().join("linked")).unwrap();
        let error = write_file(dir.path(), "linked/new/file.tex", b"x", None)
            .unwrap_err()
            .to_string();
        assert!(error.ends_with("is behind a symbolic link"), "{error}");
        assert_eq!(
            std::fs::read_dir(outside.path()).unwrap().count(),
            0,
            "nothing was made outside the folder"
        );
    }

    fn write(git: &Git, path: &str, text: &str) {
        std::fs::write(git.dir().join(path), text).unwrap();
    }

    /// Writes `MAIN_REF` the way a first pull does: one commit per version,
    /// the first with no parent, so the chain shares no history with the
    /// repository it is merged into.
    fn project_versions(git: &Git, versions: &[Vec<(&str, &str)>]) {
        let known: BTreeSet<String> = versions
            .iter()
            .flatten()
            .map(|(path, _)| path.to_string())
            .collect();
        let mut chain = Chain::new(git, "app.example.org", None, known).unwrap();
        let mut tip = None;
        for entries in versions {
            let files: BTreeMap<String, FileRecord> = entries
                .iter()
                .map(|(path, text)| {
                    let record = FileRecord {
                        kind: Kind::Text,
                        sha: Digest::of(text.as_bytes()).to_hex(),
                    };
                    (path.to_string(), record)
                })
                .collect();
            let texts: BTreeMap<String, String> = entries
                .iter()
                .map(|(path, text)| (path.to_string(), text.to_string()))
                .collect();
            let meta = Meta {
                by: "Bob Jones",
                at: "2026-10-25T12:00:00Z",
                message: "Edit",
                version: None,
                skip_if_unchanged: false,
            };
            tip = Some(
                chain
                    .commit(
                        &files,
                        &texts,
                        &HashMap::new(),
                        &meta,
                        None,
                        &BTreeSet::new(),
                    )
                    .unwrap(),
            );
        }
        let tip = tip.unwrap();
        git.run(&["update-ref", MAIN_REF, tip.as_str()], None, &[])
            .unwrap();
    }

    #[test]
    fn a_first_merge_joins_a_repository_with_the_project_it_is_linked_to() {
        let Some((_dir, git)) = repository() else {
            return;
        };
        identify(&git);
        write(&git, "notes.txt", "mine\n");
        commit_all(&git, "Mine");
        project_versions(
            &git,
            &[
                vec![("a.tex", "one\n")],
                vec![("a.tex", "two\n"), ("b.tex", "added\n")],
            ],
        );

        assert_eq!(merge_fetched(&git, MAIN_REF).unwrap(), MergeOutcome::Merged);
        assert_eq!(git.line(&["show", "HEAD:notes.txt"]).unwrap(), "mine");
        assert_eq!(git.line(&["show", "HEAD:a.tex"]).unwrap(), "two");
        assert_eq!(git.line(&["show", "HEAD:b.tex"]).unwrap(), "added");
        assert!(git.is_ancestor(MAIN_REF, "HEAD"));
        assert!(!git.succeeds(&["rev-parse", "-q", "--verify", "MERGE_HEAD"]));
    }

    #[test]
    fn a_first_merge_leaves_a_file_changed_on_both_sides_as_a_conflict() {
        let Some((_dir, git)) = repository() else {
            return;
        };
        identify(&git);
        write(&git, "a.tex", "mine\n");
        commit_all(&git, "Mine");
        project_versions(&git, &[vec![("a.tex", "theirs\n")]]);

        assert_eq!(
            merge_fetched(&git, MAIN_REF).unwrap(),
            MergeOutcome::Conflicts(vec!["a.tex".into()])
        );
        assert!(git.succeeds(&["rev-parse", "-q", "--verify", "MERGE_HEAD"]));
    }

    // ------------------------------------------------ current version import

    use crate::fake::{self, Fake};
    use crate::state::{FileStore, GitRefStore};

    fn fetch_only() -> PullOptions {
        PullOptions {
            merge: false,
            ..PullOptions::default()
        }
    }

    /// A linked repository and the server it is linked to.
    async fn linked() -> Option<(Fake, tempfile::TempDir, Git, GitRefStore)> {
        let (dir, git) = repository()?;
        let fake = Fake::start().await;
        let store = GitRefStore::open(git.dir()).unwrap();
        let mut state = State::new(fake.link());
        state.branch = Some(git.branch().unwrap());
        store.save(&state).unwrap();
        Some((fake, dir, git, store))
    }

    fn chain_length(git: &Git) -> usize {
        git.line(&["rev-list", "--count", MAIN_REF])
            .unwrap()
            .parse()
            .unwrap()
    }

    fn chain_subjects(git: &Git) -> Vec<String> {
        git.line(&["log", "--format=%s", "--reverse", MAIN_REF])
            .unwrap()
            .lines()
            .map(str::to_string)
            .collect()
    }

    fn versions_of(outcome: PullOutcome) -> Vec<String> {
        match outcome {
            PullOutcome::Repository { versions, .. } => {
                versions.into_iter().map(|version| version.label).collect()
            }
            other => panic!("{other:?}"),
        }
    }

    #[tokio::test]
    async fn a_named_version_the_project_still_holds_adds_no_snapshot() {
        let Some((fake, _dir, git, store)) = linked().await else {
            return;
        };
        let same = fake::files(&[("a.tex", "one\n")]);
        fake.name(1, same.clone());
        fake.set_current(same);
        fake.set_head(Some("h1"));

        let outcome = pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();
        assert_eq!(versions_of(outcome), ["Version 1"]);
        assert_eq!(chain_length(&git), 1);
        let state = store.load().unwrap().unwrap();
        assert_eq!(state.pulled, Some(1));
        assert_eq!(state.web_head.as_deref(), Some("h1"));
    }

    #[tokio::test]
    async fn named_versions_come_first_and_an_unnamed_edit_after_them() {
        let Some((fake, _dir, git, store)) = linked().await else {
            return;
        };
        fake.name(1, fake::files(&[("a.tex", "one\n")]));
        fake.name(2, fake::files(&[("a.tex", "two\n")]));
        fake.set_current(fake::files(&[("a.tex", "three\n")]));
        fake.set_head(Some("h1"));

        let outcome = pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();
        assert_eq!(
            versions_of(outcome),
            ["Version 1", "Version 2", "Current version"]
        );
        assert_eq!(
            chain_subjects(&git),
            ["Version 1", "Version 2", "Current version"]
        );
        assert_eq!(
            git.line(&["show", format!("{MAIN_REF}:a.tex").as_str()])
                .unwrap(),
            "three"
        );
        let state = store.load().unwrap().unwrap();
        assert_eq!(state.pulled, Some(2), "the snapshot has no sequence");
        assert_eq!(
            state.fetched.unwrap().files["a.tex"].sha,
            librepaper_base::digest::Digest::of(b"three\n").to_hex()
        );
    }

    #[tokio::test]
    async fn an_unnamed_edit_alone_is_one_snapshot() {
        let Some((fake, _dir, git, store)) = linked().await else {
            return;
        };
        let first = fake::files(&[("a.tex", "one\n")]);
        fake.name(1, first.clone());
        fake.set_current(first);
        fake.set_head(Some("h1"));
        pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();

        fake.set_current(fake::files(&[("a.tex", "edited\n")]));
        fake.set_head(Some("h2"));
        let outcome = pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();
        assert_eq!(versions_of(outcome), ["Current version"]);
        assert_eq!(chain_subjects(&git), ["Version 1", "Current version"]);
        let state = store.load().unwrap().unwrap();
        assert_eq!(state.pulled, Some(1));
        assert_eq!(state.web_head.as_deref(), Some("h2"));
    }

    #[tokio::test]
    async fn pulling_again_adds_nothing_even_for_a_crlf_project() {
        let Some((fake, _dir, git, store)) = linked().await else {
            return;
        };
        let crlf = fake::files(&[("a.tex", "one\r\ntwo\r\n")]);
        fake.name(1, crlf.clone());
        fake.set_current(crlf);
        // An older server sends no head, so every pull reads the project.
        fake.set_head(None);
        pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();
        let outcome = pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();
        // The first fetch is still unmerged, so the outcome is a fetch that
        // took nothing new.
        assert!(versions_of(outcome).is_empty());
        assert_eq!(chain_length(&git), 1);
        assert_eq!(fake.count("/project"), 2, "no head means a read each time");
        assert_eq!(store.load().unwrap().unwrap().web_head, None);
    }

    #[tokio::test]
    async fn an_unchanged_head_reads_no_project() {
        let Some((fake, _dir, git, store)) = linked().await else {
            return;
        };
        let same = fake::files(&[("a.tex", "one\n")]);
        fake.name(1, same.clone());
        fake.set_current(same);
        fake.set_head(Some("h1"));
        pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();
        assert_eq!(fake.count("/project"), 1);

        let outcome = pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();
        assert_eq!(outcome, PullOutcome::UpToDate);
        assert_eq!(fake.count("/project"), 1);
        assert_eq!(chain_length(&git), 1);
    }

    #[tokio::test]
    async fn a_quiet_first_pull_still_keeps_the_branch_it_was_given() {
        let Some((_dir, git)) = repository() else {
            return;
        };
        let fake = Fake::start().await;
        let store = GitRefStore::open(git.dir()).unwrap();
        fake.name(1, fake::files(&[("a.tex", "one\n")]));
        fake.set_current(fake::files(&[("a.tex", "one\n")]));
        fake.set_head(Some("h1"));
        let mut state = State::new(fake.link());
        state.pulled = Some(1);
        state.web_head = Some("h1".into());
        store.save(&state).unwrap();
        let branch = git.branch().unwrap();

        let given = PullOptions {
            branch: Some(branch.clone()),
            ..fetch_only()
        };
        let outcome = pull(&fake.client(), git.dir(), &store, &given)
            .await
            .unwrap();
        assert_eq!(outcome, PullOutcome::UpToDate);
        assert_eq!(
            store.load().unwrap().unwrap().branch.as_deref(),
            Some(branch.as_str())
        );

        let outcome = pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();
        assert_eq!(outcome, PullOutcome::UpToDate);
    }

    /// A linked repository that has pulled the fake's one named version.
    async fn pulled_once() -> Option<(Fake, tempfile::TempDir, Git, GitRefStore)> {
        let (fake, dir, git, store) = linked().await?;
        let first = fake::files(&[("a.tex", "one\n")]);
        fake.name(1, first.clone());
        fake.set_current(first);
        fake.set_head(Some("h1"));
        pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();
        Some((fake, dir, git, store))
    }

    #[tokio::test]
    async fn git_keeps_the_original_agreement_until_an_excluded_file_is_fetched_and_merged() {
        let Some((fake, _dir, git, store)) = pulled_once().await else {
            return;
        };
        let client = fake.client();
        let options = PullOptions::default();
        pull(&client, git.dir(), &store, &options).await.unwrap();
        let original = store.load().unwrap().unwrap().files["a.tex"].clone();

        write(&git, ".librepaperignore", "a.tex\n");
        let project = fake::files(&[("a.tex", "new from web\n")]);
        fake.name(2, project.clone());
        fake.set_current(project);
        fake.set_head(Some("h2"));
        pull(&client, git.dir(), &store, &options).await.unwrap();
        let skipped = store.load().unwrap().unwrap();
        assert_eq!(skipped.files["a.tex"], original);
        assert!(skipped.uncertain.contains("a.tex"));
        assert_eq!(std::fs::read(git.dir().join("a.tex")).unwrap(), b"one\n");

        std::fs::remove_file(git.dir().join(".librepaperignore")).unwrap();
        pull(&client, git.dir(), &store, &fetch_only())
            .await
            .unwrap();
        let fetched = store.load().unwrap().unwrap();
        assert!(fetched.fetched.is_some());
        assert_eq!(fetched.files["a.tex"], original);
        assert!(fetched.uncertain.contains("a.tex"));

        pull(&client, git.dir(), &store, &options).await.unwrap();
        let merged = store.load().unwrap().unwrap();
        assert_eq!(
            std::fs::read(git.dir().join("a.tex")).unwrap(),
            b"new from web\n"
        );
        assert_eq!(
            merged.files["a.tex"].sha,
            Digest::of(b"new from web\n").to_hex()
        );
        assert!(!merged.uncertain.contains("a.tex"));
    }

    #[tokio::test]
    async fn merge_refuses_to_overwrite_a_newly_ignored_file() {
        let Some((fake, _dir, git, store)) = pulled_once().await else {
            return;
        };
        pull(&fake.client(), git.dir(), &store, &PullOptions::default())
            .await
            .unwrap();
        let site = fake::files(&[("a.tex", "one\n"), ("extra.tex", "from site\n")]);
        fake.name(2, site.clone());
        fake.set_current(site);
        fake.set_head(Some("h2"));

        let fetched = pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();
        assert_eq!(versions_of(fetched), ["Version 2"]);
        std::fs::write(git.dir().join(".git/info/exclude"), "extra.tex\n").unwrap();
        let unique = "local ignored content\n";
        write(&git, "extra.tex", unique);

        let merged = pull(&fake.client(), git.dir(), &store, &PullOptions::default()).await;
        assert!(
            matches!(&merged, Err(Error::Git(message)) if message.contains("extra.tex")),
            "merge should name and refuse the ignored path: {merged:?}"
        );
        let contents = std::fs::read_to_string(git.dir().join("extra.tex")).unwrap();
        assert_eq!(contents, unique, "merge outcome: {merged:?}");
    }

    #[tokio::test]
    async fn a_diverged_head_cannot_overwrite_a_newly_ignored_file() {
        let Some((fake, _dir, git, store)) = pulled_once().await else {
            return;
        };
        pull(&fake.client(), git.dir(), &store, &PullOptions::default())
            .await
            .unwrap();
        let site = fake::files(&[("a.tex", "one\n"), ("extra.tex", "from site\n")]);
        fake.name(2, site.clone());
        fake.set_current(site);
        fake.set_head(Some("h2"));
        let fetched = pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();
        assert_eq!(versions_of(fetched), ["Version 2"]);

        std::fs::write(git.dir().join(".git/info/exclude"), "extra.tex\n").unwrap();
        let unique = "local ignored content\n";
        write(&git, "extra.tex", unique);
        write(&git, "independent.tex", "local commit\n");
        commit_all(&git, "Independent local change");

        let merged = pull(&fake.client(), git.dir(), &store, &PullOptions::default()).await;
        assert!(
            matches!(&merged, Err(Error::Git(message)) if message.contains("extra.tex")),
            "non-fast-forward merge should name and refuse the ignored path: {merged:?}"
        );
        assert_eq!(
            std::fs::read_to_string(git.dir().join("extra.tex")).unwrap(),
            unique
        );
    }

    #[tokio::test]
    async fn a_quiet_pull_costs_one_request() {
        let Some((fake, _dir, git, store)) = pulled_once().await else {
            return;
        };
        let configs = fake.count("/api/config");
        let pages = fake.count("/history");
        let outcome = pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();
        assert_eq!(outcome, PullOutcome::UpToDate);
        assert_eq!(fake.count("/history/head"), 1);
        assert_eq!(fake.count("/api/config"), configs);
        assert_eq!(fake.count("/history"), pages);
    }

    #[tokio::test]
    async fn a_new_named_version_is_pulled_though_the_head_is_known() {
        let Some((fake, _dir, git, store)) = pulled_once().await else {
            return;
        };
        let second = fake::files(&[("a.tex", "two\n")]);
        fake.name(2, second.clone());
        fake.set_current(second);
        let outcome = pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();
        assert_eq!(versions_of(outcome), ["Version 2"]);
    }

    #[tokio::test]
    async fn an_edit_that_moves_only_the_head_is_still_seen() {
        let Some((fake, _dir, git, store)) = pulled_once().await else {
            return;
        };
        fake.set_current(fake::files(&[("a.tex", "edited\n")]));
        fake.set_head(Some("h2"));
        let outcome = pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();
        assert_eq!(versions_of(outcome), ["Current version"]);
        assert_eq!(
            store.load().unwrap().unwrap().web_head.as_deref(),
            Some("h2")
        );
    }

    #[tokio::test]
    async fn a_server_without_the_check_is_read_page_by_page() {
        let Some((fake, _dir, git, store)) = pulled_once().await else {
            return;
        };
        fake.set_head_check(false);
        let pages = fake.count("/history");
        let outcome = pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();
        assert_eq!(outcome, PullOutcome::UpToDate);
        assert_eq!(fake.count("/history"), pages + 1);
    }

    #[tokio::test]
    async fn trimmed_history_is_not_called_quiet() {
        let Some((fake, _dir, git, store)) = pulled_once().await else {
            return;
        };
        // The state remembers a version older than any the project still holds.
        let mut state = store.load().unwrap().unwrap();
        state.pulled = Some(0);
        store.save(&state).unwrap();
        let outcome = pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();
        match outcome {
            PullOutcome::Repository { trimmed, .. } => assert!(trimmed),
            other => panic!("{other:?}"),
        }
    }

    #[tokio::test]
    async fn a_moved_head_with_the_same_files_reads_once_and_adds_nothing() {
        let Some((fake, _dir, git, store)) = linked().await else {
            return;
        };
        let same = fake::files(&[("a.tex", "one\n")]);
        fake.name(1, same.clone());
        fake.set_current(same);
        fake.set_head(Some("h1"));
        pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();

        fake.set_head(Some("h2"));
        let outcome = pull(&fake.client(), git.dir(), &store, &fetch_only())
            .await
            .unwrap();
        assert!(versions_of(outcome).is_empty());
        assert_eq!(fake.count("/project"), 2);
        assert_eq!(chain_length(&git), 1);
        assert_eq!(
            store.load().unwrap().unwrap().web_head.as_deref(),
            Some("h2")
        );
    }

    #[tokio::test]
    async fn a_dirty_repository_can_retry_the_pull_after_committing() {
        let Some((fake, _dir, git, store)) = linked().await else {
            return;
        };
        identify(&git);
        write(&git, "local.tex", "before\n");
        commit_all(&git, "Local");
        write(&git, "local.tex", "edited\n");
        fake.set_current(fake::files(&[("a.tex", "from web\n")]));
        fake.set_head(Some("h1"));

        let client = fake.client();
        let options = PullOptions::default();
        let blocked = pull(&client, git.dir(), &store, &options).await.unwrap();
        assert!(matches!(
            blocked,
            PullOutcome::Repository {
                versions,
                merge: MergeOutcome::DirtyTree(paths),
                ..
            } if versions.is_empty() && paths == ["local.tex"]
        ));
        assert_eq!(fake.count("/project"), 0);
        assert!(store.load().unwrap().unwrap().fetched.is_none());

        commit_all(&git, "Keep local edit");
        pull(&client, git.dir(), &store, &options).await.unwrap();
        assert_eq!(
            std::fs::read(git.dir().join("local.tex")).unwrap(),
            b"edited\n"
        );
        assert_eq!(
            std::fs::read(git.dir().join("a.tex")).unwrap(),
            b"from web\n"
        );
    }

    #[test]
    fn merging_a_version_twice_keeps_the_same_commit() {
        let Some((_dir, git)) = repository() else {
            return;
        };
        identify(&git);
        write(&git, "local.tex", "local\n");
        commit_all(&git, "Local");
        project_versions(&git, &[vec![("a.tex", "web\n")]]);
        merge_fetched(&git, MAIN_REF).unwrap();
        let merged = git.rev("HEAD");

        assert_eq!(
            merge_fetched(&git, MAIN_REF).unwrap(),
            MergeOutcome::AlreadyMerged
        );
        assert_eq!(git.rev("HEAD"), merged);
    }

    #[tokio::test]
    async fn a_folder_rechecks_saves_creates_and_deletes_after_its_scan() {
        for (local, project, concurrent) in [
            (Some("old\n"), Some("web\n"), Some("save\n")),
            (None, Some("web\n"), Some("create\n")),
            (Some("old\n"), None, Some("save before trash\n")),
            (Some("old\n"), Some("web\n"), None),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let home = tempfile::tempdir().unwrap();
            let store = FileStore::for_dir(home.path(), dir.path());
            let fake = Fake::start().await;
            let mut state = State::new(fake.link());
            let target = dir.path().join("a.tex");
            if let Some(local) = local {
                std::fs::write(&target, local).unwrap();
                state.files = files(&[("a.tex", &Digest::of(local.as_bytes()).to_hex())]);
            }
            store.save(&state).unwrap();
            if let Some(project) = project {
                fake.set_current(fake::files(&[("a.tex", project)]));
            }
            let changed = target.clone();
            fake.asset_download("z.png", b"figure", move || match concurrent {
                Some(contents) => std::fs::write(&changed, contents).unwrap(),
                None => std::fs::remove_file(&changed).unwrap(),
            });

            let outcome = pull(&fake.client(), dir.path(), &store, &PullOptions::default()).await;
            assert!(
                matches!(&outcome, Err(Error::Invalid(message)) if message.contains("changed")),
                "local {local:?}, project {project:?}, concurrent {concurrent:?}: {outcome:?}"
            );
            assert_eq!(std::fs::read_to_string(target).ok().as_deref(), concurrent);
            assert!(!dir.path().join("z.png").exists());
            assert_eq!(store.load().unwrap().unwrap().files, state.files);
        }
    }

    struct InterruptedFolderStore {
        file: FileStore,
        fail_once: std::sync::atomic::AtomicBool,
    }

    impl StateStore for InterruptedFolderStore {
        fn load(&self) -> Result<Option<State>, Error> {
            self.file.load()
        }

        fn save(&self, state: &State) -> Result<(), Error> {
            if state.folder_step.is_none()
                && state.files.get("a.tex") == Some(&text(&Digest::of(b"new a\n").to_hex()))
                && self
                    .fail_once
                    .swap(false, std::sync::atomic::Ordering::Relaxed)
            {
                return Err(Error::State("interrupted after file replacement".into()));
            }
            self.file.save(state)
        }

        fn clear(&self) -> Result<(), Error> {
            self.file.clear()
        }
    }

    #[tokio::test]
    async fn a_folder_retry_recovers_the_first_write_and_keeps_its_preimage() {
        for edited_after_failure in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let home = tempfile::tempdir().unwrap();
            let store = InterruptedFolderStore {
                file: FileStore::for_dir(home.path(), dir.path()),
                fail_once: true.into(),
            };
            let fake = Fake::start().await;
            let mut state = State::new(fake.link());
            state.files = files(&[
                ("a.tex", &Digest::of(b"old a\n").to_hex()),
                ("b.tex", &Digest::of(b"old b\n").to_hex()),
            ]);
            std::fs::write(dir.path().join("a.tex"), "old a\n").unwrap();
            std::fs::write(dir.path().join("b.tex"), "old b\n").unwrap();
            store.save(&state).unwrap();
            fake.set_current(fake::files(&[("a.tex", "new a\n"), ("b.tex", "new b\n")]));

            let interrupted =
                pull(&fake.client(), dir.path(), &store, &PullOptions::default()).await;
            assert!(matches!(interrupted, Err(Error::State(_))));
            assert!(store.load().unwrap().unwrap().folder_step.is_some());
            assert_eq!(std::fs::read(dir.path().join("a.tex")).unwrap(), b"new a\n");
            assert_eq!(std::fs::read(dir.path().join("b.tex")).unwrap(), b"old b\n");
            let backups = dir.path().join(FOLDER_RECOVERY_DIR);
            let original = std::fs::read_dir(&backups)
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path()
                .join("a.tex");
            if edited_after_failure {
                std::fs::write(dir.path().join("a.tex"), "new local save\n").unwrap();
            }

            let retried = pull(&fake.client(), dir.path(), &store, &PullOptions::default())
                .await
                .unwrap();
            let PullOutcome::Folder {
                written, conflicts, ..
            } = retried
            else {
                panic!("{retried:?}");
            };
            assert_eq!(written, ["b.tex"]);
            if edited_after_failure {
                assert_eq!(conflicts, ["a.tex"]);
                assert_eq!(
                    std::fs::read(dir.path().join("a.tex")).unwrap(),
                    b"new local save\n"
                );
            } else {
                assert!(conflicts.is_empty());
                assert_eq!(
                    store.load().unwrap().unwrap().files["a.tex"].sha,
                    Digest::of(b"new a\n").to_hex()
                );
            }
            assert!(store.load().unwrap().unwrap().folder_step.is_none());
            assert_eq!(std::fs::read(original).unwrap(), b"old a\n");
        }
    }

    #[tokio::test]
    async fn a_skipped_folder_file_requires_review_after_reappearing_at_the_same_project_head() {
        use crate::push::{push, PushOptions, PushOutcome};

        for was_synced in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let home = tempfile::tempdir().unwrap();
            let store = FileStore::for_dir(home.path(), dir.path());
            let fake = Fake::start().await;
            let mut state = State::new(fake.link());
            let root = dir.path();
            let main_sha = Digest::of(b"main\n").to_hex();
            let original_sha = Digest::of(b"old\n").to_hex();
            state.files = files(&[("main.tex", &main_sha)]);
            if was_synced {
                state
                    .files
                    .insert("build/a.tex".into(), text(&original_sha));
            }
            store.save(&state).unwrap();
            std::fs::write(root.join("main.tex"), "main\n").unwrap();
            std::fs::create_dir(root.join("build")).unwrap();
            std::fs::write(root.join("build/a.tex"), "old\n").unwrap();
            std::fs::write(root.join(".gitignore"), "build/\n").unwrap();
            let project = fake::files(&[("main.tex", "main\n"), ("build/a.tex", "web\n")]);
            fake.name(1, project.clone());
            fake.set_current(project);
            fake.set_head(Some("h1"));

            let client = fake.client();
            let options = PullOptions::default();
            let skipped = pull(&client, root, &store, &options).await.unwrap();
            assert!(
                matches!(skipped, PullOutcome::Folder { skipped, .. } if skipped == ["build/a.tex"])
            );
            assert_eq!(
                store.load().unwrap().unwrap().files.get("build/a.tex"),
                state.files.get("build/a.tex")
            );
            std::fs::remove_file(root.join("build/a.tex")).unwrap();
            let send = PushOptions {
                message: "Local update".into(),
                author: None,
                exclude: Vec::new(),
                branch: None,
                from_commit: None,
            };
            assert_eq!(
                push(&client, root, &store, &send).await.unwrap(),
                PushOutcome::Nothing
            );

            std::fs::remove_file(root.join(".gitignore")).unwrap();
            if was_synced {
                let refused = push(&client, root, &store, &send).await.unwrap();
                assert!(
                    matches!(refused, PushOutcome::Refused { paths } if paths == ["build/a.tex"])
                );
            }
            std::fs::write(root.join("build/a.tex"), "old\n").unwrap();
            if !was_synced {
                let refused = push(&client, root, &store, &send).await.unwrap();
                assert!(
                    matches!(refused, PushOutcome::Refused { paths } if paths == ["build/a.tex"])
                );
            }
            assert!(fake.posted().is_empty());
            let reviewed = pull(&client, root, &store, &options).await.unwrap();
            assert!(
                matches!(reviewed, PullOutcome::Folder { conflicts, .. } if conflicts == ["build/a.tex"])
            );
            assert_eq!(std::fs::read(root.join("build/a.tex")).unwrap(), b"old\n");
        }
    }

    #[tokio::test]
    async fn a_folder_pull_applies_an_unnamed_web_deletion() {
        let dir = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let store = FileStore::for_dir(home.path(), dir.path());
        let fake = Fake::start().await;
        let mut state = State::new(fake.link());
        state.files = files(&[("a.tex", &Digest::of(b"old\n").to_hex())]);
        store.save(&state).unwrap();
        std::fs::write(dir.path().join("a.tex"), "old\n").unwrap();
        fake.set_head(Some("h1"));

        let outcome = pull(&fake.client(), dir.path(), &store, &PullOptions::default())
            .await
            .unwrap();
        assert!(matches!(outcome, PullOutcome::Folder { trashed, .. } if trashed == ["a.tex"]));
        assert!(!dir.path().join("a.tex").exists());
        let state = store.load().unwrap().unwrap();
        assert!(state.files.is_empty());
        assert_eq!(state.pulled, None);
        assert_eq!(state.web_head.as_deref(), Some("h1"));
    }

    #[tokio::test]
    async fn a_folder_pull_preserves_existing_crlf_endings() {
        let dir = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let store = FileStore::for_dir(home.path(), dir.path());
        let fake = Fake::start().await;
        let mut state = State::new(fake.link());
        state.files = files(&[("a.tex", &Digest::of(b"old\n").to_hex())]);
        store.save(&state).unwrap();
        std::fs::write(dir.path().join("a.tex"), "old\r\n").unwrap();
        fake.set_current(fake::files(&[("a.tex", "new\nline\n")]));

        let outcome = pull(&fake.client(), dir.path(), &store, &PullOptions::default())
            .await
            .unwrap();
        assert!(matches!(outcome, PullOutcome::Folder { written, .. } if written == ["a.tex"]));
        assert_eq!(
            std::fs::read(dir.path().join("a.tex")).unwrap(),
            b"new\r\nline\r\n"
        );
    }

    #[test]
    fn a_failed_file_replacement_preserves_the_directory_and_removes_its_temporary_file() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("a.tex");
        std::fs::create_dir(&target).unwrap();
        std::fs::write(target.join("notes.txt"), "keep\n").unwrap();

        assert!(write_file(dir.path(), "a.tex", b"web\n", None).is_err());
        assert_eq!(std::fs::read(target.join("notes.txt")).unwrap(), b"keep\n");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn a_folder_takes_the_current_project_after_the_named_versions() {
        let dir = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let store = FileStore::for_dir(home.path(), dir.path());
        let fake = Fake::start().await;
        store.save(&State::new(fake.link())).unwrap();
        fake.name(1, fake::files(&[("a.tex", "one\n")]));
        fake.set_current(fake::files(&[("a.tex", "unnamed\n")]));
        fake.set_head(Some("h1"));

        let outcome = pull(&fake.client(), dir.path(), &store, &PullOptions::default())
            .await
            .unwrap();
        match outcome {
            PullOutcome::Folder { written, .. } => assert_eq!(written, ["a.tex"]),
            other => panic!("{other:?}"),
        }
        assert_eq!(
            std::fs::read_to_string(dir.path().join("a.tex")).unwrap(),
            "unnamed\n"
        );
        let state = store.load().unwrap().unwrap();
        assert_eq!(state.pulled, Some(1));
        assert_eq!(state.web_head.as_deref(), Some("h1"));

        let again = pull(&fake.client(), dir.path(), &store, &PullOptions::default())
            .await
            .unwrap();
        assert_eq!(again, PullOutcome::UpToDate);
        assert_eq!(fake.count("/project"), 1);
    }

    #[tokio::test]
    async fn a_folder_conflict_is_met_again_because_its_head_is_not_recorded() {
        let dir = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let store = FileStore::for_dir(home.path(), dir.path());
        let fake = Fake::start().await;
        let mut state = State::new(fake.link());
        state.files = BTreeMap::from([(
            "a.tex".to_string(),
            text(&librepaper_base::digest::Digest::of(b"base\n").to_hex()),
        )]);
        store.save(&state).unwrap();
        std::fs::write(dir.path().join("a.tex"), "mine\n").unwrap();
        fake.name(1, fake::files(&[("a.tex", "web\n")]));
        fake.set_current(fake::files(&[("a.tex", "web\n")]));
        fake.set_head(Some("h1"));

        for _ in 0..2 {
            let outcome = pull(&fake.client(), dir.path(), &store, &PullOptions::default())
                .await
                .unwrap();
            match outcome {
                PullOutcome::Folder { conflicts, .. } => assert_eq!(conflicts, ["a.tex"]),
                other => panic!("{other:?}"),
            }
        }
        assert_eq!(store.load().unwrap().unwrap().web_head, None);
    }

    #[tokio::test]
    async fn a_v0_0_105_record_is_trusted_only_where_the_file_still_holds_it() {
        let dir = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let store = FileStore::for_dir(home.path(), dir.path());
        let fake = Fake::start().await;
        let mut state = State::new(fake.link());
        state.files = files(&[
            ("a.tex", &Digest::of(b"one\n").to_hex()),
            ("b.tex", &Digest::of(b"two\n").to_hex()),
        ]);
        store.save(&crate::state::as_v0_0_105(&state)).unwrap();
        std::fs::write(dir.path().join("a.tex"), "one\n").unwrap();
        std::fs::write(dir.path().join("b.tex"), "mine\n").unwrap();
        let project = fake::files(&[("a.tex", "one web\n"), ("b.tex", "two web\n")]);
        fake.name(1, project.clone());
        fake.set_current(project);
        fake.set_head(Some("h1"));

        let outcome = pull(&fake.client(), dir.path(), &store, &PullOptions::default())
            .await
            .unwrap();
        let PullOutcome::Folder {
            written, conflicts, ..
        } = outcome
        else {
            panic!("{outcome:?}");
        };
        assert_eq!(written, ["a.tex"]);
        assert_eq!(conflicts, ["b.tex"]);
        assert_eq!(std::fs::read(dir.path().join("b.tex")).unwrap(), b"mine\n");
    }

    #[cfg(unix)]
    #[test]
    fn a_new_file_gets_the_usual_mode_and_an_existing_one_keeps_its_own() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let mode = |name: &str| {
            std::fs::metadata(dir.path().join(name))
                .unwrap()
                .permissions()
                .mode()
                & 0o777
        };
        // Whatever the umask is, this is what it leaves of a new file.
        std::fs::write(dir.path().join("usual.tex"), "").unwrap();
        write_file(dir.path(), "new.tex", b"one\n", None).unwrap();
        assert_eq!(mode("new.tex"), mode("usual.tex"));

        std::fs::set_permissions(
            dir.path().join("new.tex"),
            std::fs::Permissions::from_mode(0o640),
        )
        .unwrap();
        let before = Digest::of(b"one\n").to_hex();
        write_file(dir.path(), "new.tex", b"two\n", Some(&before)).unwrap();
        assert_eq!(mode("new.tex"), 0o640);
    }
}
