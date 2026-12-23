//! A remote branch as a set of files, without a working tree.
//!
//! A branch is treated the way a folder is: the files of the commit fetched
//! for it are compared with the project, and the chosen ones move one way or
//! the other. A bare repository caches the fetched objects and nothing else,
//! so there is no checkout and no merge left open. A file both sides changed
//! is merged on its way into either of them, from the text they last agreed
//! on.
//!
//! The caller fetches and pushes: the network and the credentials are its
//! business. Each call takes `tip`, the commit fetched for the branch, or
//! `None` for a branch that does not exist yet. The caller also sees to it
//! that no two calls work on one copy at once.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use librepaper_base::digest::Digest;
use librepaper_base::text::LineEnding;
use serde::{Deserialize, Serialize};

use crate::chain::{write_blob, Chain, Meta};
use crate::client::Snapshot;
use crate::folder::{
    agree, blocked_paths, check_file_limit, compared_rows, diff_of, fingerprint, FolderApplyOptions,
};
use crate::git::Git;
use crate::pull::{reconcile_scan, select, stage_folder_writes};
use crate::push::{PushContext, Transfer};
use crate::walk::{scan_branch, Scan};
use crate::{
    retry_pending, Client, Error, FileRecord, FileStore, FolderComparison, FolderDirection,
    FolderRowKind, Kind, Link, PushOptions, PushOutcome, Rules, State, StateStore,
};

/// How many pages of the project's history are read for the people to credit.
const HISTORY_PAGES: usize = 5;

/// The rows of a branch read like those of a folder. A file both sides changed
/// is `Combined` when the changes fit together.
pub type BranchComparison = FolderComparison;

/// What to transfer out of a reviewed comparison.
#[derive(Clone, Debug, Default)]
pub struct BranchOptions {
    pub review_token: String,
    /// The files to transfer, including conflicts decided for this direction.
    /// Such a decision settles the places where the changes overlap. The other
    /// side's changes elsewhere in the file are kept, unless there is no text
    /// both sides once agreed on to tell them by.
    pub paths: Vec<String>,
    /// Conflicts skipped or decided for the other direction.
    pub leave: Vec<String>,
    /// Exactly the files the transfer will delete.
    pub deletions: Vec<String>,
    /// Texts written by hand for conflicts among `paths`. Only a pull takes
    /// them: the project has to hold a text before the branch can.
    pub resolutions: BTreeMap<String, String>,
    pub message: String,
}

impl BranchOptions {
    fn toward(&self, direction: FolderDirection) -> FolderApplyOptions {
        FolderApplyOptions {
            review_token: self.review_token.clone(),
            direction,
            paths: self.paths.clone(),
            leave: self.leave.clone(),
            deletions: self.deletions.clone(),
            message: self.message.clone(),
        }
    }
}

/// The versions of one file, with the project's on the left.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchFile {
    pub old_text: Option<String>,
    pub new_text: Option<String>,
    /// The merge of a file both sides changed, with markers around the places
    /// where the changes overlap.
    pub merged_text: Option<String>,
    /// How many such places there are.
    pub conflicts: u32,
    pub binary: bool,
    pub too_large: bool,
}

/// A commit that carries project files to the branch and is not pushed yet.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BuiltCommit {
    pub oid: String,
    /// The tip it was built on. The push must fail when the branch has left it.
    pub parent: Option<String>,
}

/// What a commit settles once the branch has it. This is saved before the
/// push, so that an app stopped in between learns from the branch itself that
/// the push arrived.
#[derive(Serialize, Deserialize)]
struct Pushing {
    oid: String,
    /// What the project held at each path when it was reviewed. `None` is a
    /// file it no longer had.
    agreed: BTreeMap<String, Option<FileRecord>>,
    /// The newest project version whose changes are all accounted for.
    version: Option<i64>,
}

/// One project's copy of a remote branch: a bare repository that caches
/// objects, the agreement with the project, and the texts agreed on.
#[derive(Clone, Debug)]
pub struct BranchCopy {
    dir: PathBuf,
}

impl BranchCopy {
    /// The copy kept in `dir`, which `create` makes.
    pub fn open(dir: &Path) -> BranchCopy {
        BranchCopy {
            dir: dir.to_path_buf(),
        }
    }

    /// The bare repository the caller fetches into and pushes from.
    pub fn git_dir(&self) -> PathBuf {
        self.dir.join("repo.git")
    }

    /// Where the agreement with the project is kept.
    pub fn store(&self) -> FileStore {
        FileStore::at(self.dir.join("state.json"))
    }

    /// Makes the copy for a project. One that exists for the same project
    /// keeps its agreement, and gets back a repository it has lost.
    pub fn create(&self, link: Link) -> Result<(), Error> {
        let existing = self.store().load()?;
        if let Some(state) = existing.as_ref().filter(|state| state.link != link) {
            return Err(Error::OtherProject {
                linked: state.link.project_url(),
                named: link.project_url(),
            });
        }
        let git_dir = self.git_dir();
        std::fs::create_dir_all(&git_dir).map_err(|error| Error::io(&git_dir, error))?;
        Git::at(&git_dir).run(&["init", "--bare", "--quiet"], None, &[])?;
        if existing.is_some() {
            return Ok(());
        }
        self.store().save(&State::new(link))
    }

    fn git(&self) -> Git {
        Git::bare(&self.git_dir())
    }

    fn state(&self) -> Result<State, Error> {
        self.store().load()?.ok_or(Error::NotLinked)
    }

    fn save(&self, state: &State) -> Result<(), Error> {
        self.store().save(state)?;
        self.prune(state);
        Ok(())
    }

    fn bases(&self) -> PathBuf {
        self.dir.join("bases")
    }

    /// Keeps the text a record names. This comes before the record is saved,
    /// so an interruption leaves a text too many and never one too few.
    fn keep(&self, sha: &str, text: &str) -> Result<(), Error> {
        let file = self.bases().join(sha);
        if file.exists() {
            return Ok(());
        }
        librepaper_base::private_files::publish(&file, text.as_bytes(), "agreed text")
            .map_err(Error::State)
    }

    /// The text a record names, or `None` when it is gone or damaged. Its file
    /// can then not be combined, and nothing else is lost.
    fn base(&self, sha: &str) -> Option<String> {
        let text = std::fs::read_to_string(self.bases().join(sha)).ok()?;
        (Digest::of(text.as_bytes()).to_hex() == sha).then_some(text)
    }

    fn pushing_file(&self) -> PathBuf {
        self.dir.join("pushing.json")
    }

    /// The commit last built for the branch, while nothing says that it
    /// arrived. A damaged file is as good as none: the next comparison then
    /// starts from the older agreement.
    fn pushing(&self) -> Result<Option<Pushing>, Error> {
        let file = self.pushing_file();
        let bytes = match std::fs::read(&file) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(Error::io(&file, error)),
        };
        Ok(serde_json::from_slice(&bytes)
            .inspect_err(|error| tracing::warn!("sync: {}: {error}", file.display()))
            .ok())
    }

    fn save_pushing(&self, pushing: &Pushing) -> Result<(), Error> {
        let json = serde_json::to_vec(pushing).map_err(|error| Error::State(error.to_string()))?;
        librepaper_base::private_files::publish(&self.pushing_file(), &json, "pushed commit")
            .map_err(Error::State)
    }

    /// Settles the last commit when the branch at `tip` has it, whoever built
    /// on it since. Until then it may still arrive, so it is kept.
    fn settle_landed(&self, tip: Option<&str>) -> Result<(), Error> {
        let (Some(tip), Some(pushing)) = (tip, self.pushing()?) else {
            return Ok(());
        };
        if self.git().is_ancestor(&pushing.oid, tip) {
            self.settle_pushing(&pushing)?;
        }
        Ok(())
    }

    fn settle_pushing(&self, pushing: &Pushing) -> Result<(), Error> {
        let mut state = self.state()?;
        // The records of a pull that still waits for its answer are older, and
        // must not come after these. A comparison waits for that answer too,
        // and finds the commit then.
        if state.pending.is_some() {
            return Ok(());
        }
        for (path, record) in &pushing.agreed {
            settle(&mut state, path, record.as_ref());
        }
        state.pulled = state.pulled.max(pushing.version);
        self.store().save(&state)?;
        // Left behind, the file would undo later agreements.
        let file = self.pushing_file();
        std::fs::remove_file(&file).map_err(|error| Error::io(&file, error))?;
        self.prune(&state);
        Ok(())
    }

    /// Drops the texts no record names. One that stays costs only its room.
    fn prune(&self, state: &State) {
        let Ok(pushing) = self.pushing() else {
            return;
        };
        let pushed = pushing
            .iter()
            .flat_map(|pushing| pushing.agreed.values().flatten());
        let pending = state
            .pending
            .iter()
            .flat_map(|pending| pending.upsert_files.values());
        let named: BTreeSet<&str> = state
            .files
            .values()
            .chain(pending)
            .chain(pushed)
            .map(|record| record.sha.as_str())
            .collect();
        let Ok(entries) = std::fs::read_dir(self.bases()) else {
            return;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            if name.to_str().is_none_or(|name| !named.contains(name)) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
}

/// Compares the project with the branch and records the files that are already
/// alike, and what a push settled that was never confirmed. Neither side is
/// changed.
pub async fn review(
    client: &Client,
    copy: &BranchCopy,
    tip: Option<&str>,
) -> Result<BranchComparison, Error> {
    copy.settle_landed(tip)?;
    let mut review = Review::read(client, copy, tip).await?;
    let previous = review.state.clone();
    agree(
        &mut review.state,
        &review.web,
        &review.here,
        &review.excluded,
    );
    for (path, record) in &review.state.files {
        if review.web.files.get(path) == Some(record) {
            if let Some(text) = review.web.texts.get(path) {
                copy.keep(&record.sha, text)?;
            }
        }
    }
    if review.state != previous {
        copy.save(&review.state)?;
    }
    review.comparison()
}

/// Reads the reviewed versions of one file, and their merge when both sides
/// changed it.
pub async fn file(
    client: &Client,
    copy: &BranchCopy,
    tip: Option<&str>,
    path: &str,
    review_token: &str,
) -> Result<BranchFile, Error> {
    let review = Review::read(client, copy, tip).await?;
    let comparison = review.approve(review_token)?;
    let row = comparison
        .rows
        .iter()
        .find(|row| row.path == path && row.kind != FolderRowKind::Blocked)
        .ok_or_else(|| Error::Invalid("this file is not in the branch comparison".into()))?;
    let undecided = matches!(row.kind, FolderRowKind::Combined | FolderRowKind::Conflict);
    let diff = diff_of(&review.web, &review.here, path);
    let shown = undecided && !diff.too_large;
    let merge = review.merges.get(path).filter(|_| shown);
    Ok(BranchFile {
        old_text: diff.old_text,
        new_text: diff.new_text,
        merged_text: merge.map(|merge| merge.text.clone()),
        conflicts: merge.map_or(0, |merge| merge.conflicts),
        binary: diff.binary,
        too_large: diff.too_large,
    })
}

/// Brings the chosen files of the branch into the project as one named
/// version. The branch is left as it is.
pub async fn pull(
    client: &Client,
    copy: &BranchCopy,
    tip: Option<&str>,
    options: &BranchOptions,
) -> Result<(), Error> {
    let mut review = Review::read(client, copy, tip).await?;
    let comparison = review.approve(&options.review_token)?;
    let paths = comparison.selection(&options.toward(FolderDirection::ToProject))?;
    review.check_resolutions(&comparison, &paths, &options.resolutions)?;
    if paths.is_empty() {
        return Ok(());
    }
    check_file_limit(&review.rules, &review.web, &review.here, &paths)?;

    // What both sides then share is the version the branch holds. The project
    // gets that version with its own changes in it, which the branch has not
    // seen and the next comparison has to offer it.
    let mut agreed = BTreeMap::new();
    for path in &paths {
        let Some(file) = review.here.files.get_mut(path) else {
            continue;
        };
        let record = file.record();
        if let Some(text) = &file.text {
            copy.keep(&record.sha, text)?;
        }
        agreed.insert(path.clone(), record);
        let merged = merged(&review.merges, path, FolderDirection::ToProject);
        if let Some(text) = options.resolutions.get(path).or(merged) {
            let text = LineEnding::normalise(text).into_owned();
            file.sha = Digest::of(text.as_bytes()).to_hex();
            file.text = Some(text);
        }
    }

    let push = PushOptions {
        message: options.message.clone(),
        author: None,
        branch: None,
    };
    let store = copy.store();
    let context = PushContext {
        client,
        dir: &copy.dir,
        store: &store,
        options: &push,
    };
    let transfer = Transfer {
        found: &review.here,
        web: &review.web,
        paths: &paths,
        revision: &review.revision,
        agreed: Some(&agreed),
    };
    // The tip cannot change under its name, and the project is checked by the
    // send itself. That leaves the saved agreement.
    let recheck = || {
        let current = review_token(
            &copy.state()?,
            &review.rules,
            &review.revision,
            review.tip.as_deref(),
            &review.merges,
            copy.pushing()?.map(|pushing| pushing.oid).as_deref(),
        )?;
        if current != options.review_token {
            return Err(Error::ReviewStale);
        }
        Ok(())
    };
    let outcome = context
        .send_folder(&mut review.state, &transfer, recheck)
        .await?;
    match outcome {
        PushOutcome::Pushed { .. } => {
            copy.prune(&review.state);
            Ok(())
        }
        PushOutcome::Nothing => {
            // Conflicts settled with the text the project already has send
            // nothing, and settle what the branch holds all the same.
            for (path, record) in &agreed {
                settle(&mut review.state, path, Some(record));
            }
            copy.save(&review.state)
        }
        PushOutcome::Refused { .. } | PushOutcome::Uncompared { .. } => Err(Error::ReviewStale),
        PushOutcome::Suggestion { path } => Err(Error::FolderSuggestion(path)),
    }
}

/// Builds the commit that brings the chosen project files to the branch, on
/// top of `tip`. The caller pushes it, without force, and then calls
/// `confirm`. Files that are not chosen stay as the branch has them.
///
/// `onto_branch` is false for a commit that goes to another branch for review.
/// It settles nothing, because the branch does not have it yet. One meant for
/// the branch withdraws the approval it was built from: whether or not its
/// push arrives, the next transfer needs a new comparison.
pub async fn commit(
    client: &Client,
    copy: &BranchCopy,
    tip: Option<&str>,
    options: &BranchOptions,
    onto_branch: bool,
) -> Result<BuiltCommit, Error> {
    if !options.resolutions.is_empty() {
        return Err(Error::Invalid(
            "a text written by hand goes into the project first".into(),
        ));
    }
    // The history comes before the project, so whoever saves a version in
    // between is credited by the next push instead of by none.
    let (mut people, newest) = contributors(client, &copy.state()?).await?;
    if people.is_empty() {
        // Edits made since the last saved version name nobody. The person who
        // sends them is the best answer there is.
        people.extend(client.person().await?);
    }
    let mut review = Review::read(client, copy, tip).await?;
    let comparison = review.approve(&options.review_token)?;
    let paths = comparison.selection(&options.toward(FolderDirection::ToTarget))?;
    if paths.is_empty() {
        return Err(Error::Invalid("no file was chosen for the branch".into()));
    }

    // Both sides then share the version the project holds. The branch may get
    // more than that, which the next comparison has to offer the project.
    let mut agreed = BTreeMap::new();
    let mut texts = BTreeMap::new();
    for path in &paths {
        let record = review.web.files.get_mut(path);
        agreed.insert(path.clone(), record.as_deref().cloned());
        let (Some(record), Some(text)) = (record, review.web.texts.get_mut(path)) else {
            continue;
        };
        texts.insert(record.sha.clone(), text.clone());
        if let Some(merged) = merged(&review.merges, path, FolderDirection::ToTarget) {
            record.sha = Digest::of(merged.as_bytes()).to_hex();
            text.clone_from(merged);
        }
    }

    let link = &review.state.link;
    let staged = stage_folder_writes(client, &link.slug, &review.web, &review.here, &paths).await?;
    let git = copy.git();
    let mut entries = Vec::new();
    let mut removals = Vec::new();
    for path in &paths {
        let spelled = review.here.spelling(path).to_string();
        match staged.get(path) {
            Some(bytes) => entries.push((spelled, write_blob(&git, bytes)?)),
            None => removals.push(spelled),
        }
    }
    let host = link.site.host_str().unwrap_or("librepaper.org");
    let chain = Chain::new(&git, host, review.tip.clone(), BTreeSet::new())?;
    let tree = chain.overlay(review.tip.as_deref(), &entries, &removals)?;
    let parents: Vec<String> = review.tip.iter().cloned().collect();
    let meta = Meta {
        by: people.first().map_or("LibrePaper", String::as_str),
        at: "",
        message: &options.message,
        version: None,
        skip_if_unchanged: false,
    };
    let oid = chain.create(&tree, &parents, &meta, people.get(1..).unwrap_or_default())?;

    // The history does not say which files a version changed. While a project
    // file stays behind, its people are still to be credited.
    let behind = comparison.rows.iter().any(|row| {
        !agreed.contains_key(&row.path)
            && !matches!(
                row.kind,
                FolderRowKind::Import | FolderRowKind::DeletedRemote | FolderRowKind::Blocked
            )
    });
    if onto_branch {
        for (sha, text) in &texts {
            copy.keep(sha, text)?;
        }
        copy.save_pushing(&Pushing {
            oid: oid.clone(),
            agreed,
            version: newest.filter(|_| !behind),
        })?;
    }
    Ok(BuiltCommit {
        oid,
        parent: review.tip,
    })
}

/// Records the agreement once the remote has accepted the push. Without this
/// call the next comparison does it, when it finds the commit on the branch.
pub fn confirm(copy: &BranchCopy, built: &BuiltCommit) -> Result<(), Error> {
    match copy.pushing()? {
        Some(pushing) if pushing.oid == built.oid => copy.settle_pushing(&pushing),
        _ => Ok(()),
    }
}

/// Settles a pull whose answer was lost, by sending the same request again.
/// Nothing read since takes part in it.
pub async fn retry(client: &Client, copy: &BranchCopy) -> Result<Option<PushOutcome>, Error> {
    let outcome = retry_pending(client, &copy.store()).await?;
    copy.prune(&copy.state()?);
    Ok(outcome)
}

/// Makes `record` what both sides last agreed on for a path.
fn settle(state: &mut State, path: &str, record: Option<&FileRecord>) {
    match record {
        Some(record) => {
            state.files.insert(path.to_string(), record.clone());
        }
        None => {
            state.files.remove(path);
        }
    }
    state.synced.insert(path.to_string());
    state.uncertain.remove(path);
}

/// The people who saved a version since the last agreement, oldest first, and
/// the newest version there is.
async fn contributors(client: &Client, state: &State) -> Result<(Vec<String>, Option<i64>), Error> {
    let mut seen = Vec::new();
    let mut after = None;
    for _ in 0..HISTORY_PAGES {
        let page = client.labels(&state.link.slug, false, 200, after).await?;
        seen.extend(page.labels);
        after = page.next;
        let (_, reached) = select(&seen, state.pulled);
        if reached || after.is_none() {
            break;
        }
    }
    let (versions, _) = select(&seen, state.pulled);
    let newest = versions.last().map(|version| version.sequence);
    let mut people: Vec<String> = Vec::new();
    for version in versions {
        // A push brought in commits that name their own authors.
        if version.reason != "push" && is_person(&version.by) && !people.contains(&version.by) {
            people.push(version.by);
        }
    }
    Ok((people, newest))
}

/// Whether the history names a person here. A save by a machine names the
/// system or carries an identifier.
fn is_person(by: &str) -> bool {
    let identifier = by.len() == 36
        && by.bytes().enumerate().all(|(at, byte)| match at {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        });
    !by.trim().is_empty() && by != "system" && !identifier
}

/// What `git merge-file` made of a text both sides changed.
#[derive(Serialize)]
struct Merge {
    text: String,
    /// The places where the changes overlap, marked in the text.
    conflicts: u32,
    /// The text with each of those places settled for the project, and for the
    /// branch. Only a merge with conflicts has them.
    sides: Option<(String, String)>,
}

/// The merged text of a file whose changes fit together.
fn clean<'a>(merges: &'a BTreeMap<String, Merge>, path: &str) -> Option<&'a String> {
    merges
        .get(path)
        .filter(|merge| merge.conflicts == 0)
        .map(|merge| &merge.text)
}

/// The text that goes in a direction for a file both sides changed: the merge,
/// with its overlaps settled for the side it comes from. `None` when there is
/// no merge, and the file goes as it is.
fn merged<'a>(
    merges: &'a BTreeMap<String, Merge>,
    path: &str,
    direction: FolderDirection,
) -> Option<&'a String> {
    let merge = merges.get(path)?;
    Some(match (&merge.sides, direction) {
        (None, _) => &merge.text,
        (Some((project, _)), FolderDirection::ToTarget) => project,
        (Some((_, branch)), FolderDirection::ToProject) => branch,
    })
}

/// Merges the changes `web` and `branch` made to `base`.
fn merge(git: &Git, web: &str, base: &str, branch: &str) -> Result<Option<Merge>, Error> {
    // Git takes a text with a NUL in it for a binary file and refuses it.
    if [web, base, branch].iter().any(|text| text.contains('\0')) {
        return Ok(None);
    }
    let scratch = tempfile::tempdir().map_err(|error| Error::io(&std::env::temp_dir(), error))?;
    let mut names = Vec::new();
    for (name, text) in [("web", web), ("base", base), ("branch", branch)] {
        let file = scratch.path().join(name);
        std::fs::write(&file, text).map_err(|error| Error::io(&file, error))?;
        names.push(file.to_string_lossy().into_owned());
    }
    let (text, conflicts) = merge_files(git, &names, &[])?;
    let sides = if conflicts == 0 {
        None
    } else {
        let (project, _) = merge_files(git, &names, &["--ours"])?;
        let (branch, _) = merge_files(git, &names, &["--theirs"])?;
        Some((project, branch))
    };
    Ok(Some(Merge {
        text,
        conflicts,
        sides,
    }))
}

/// Runs `git merge-file` on the files of the project, the base and the branch.
/// Answers the text and the number of conflicts left in it.
fn merge_files(git: &Git, names: &[String], favor: &[&str]) -> Result<(String, u32), Error> {
    // A person's own style would put the base between the two sides.
    let mut args = vec!["-c", "merge.conflictStyle=merge", "merge-file", "-p"];
    args.extend(["-L", "LibrePaper", "-L", "base", "-L", "Git"]);
    args.extend(favor);
    args.extend(names.iter().map(String::as_str));
    let output = git.output(&args, None, &[])?;
    // Git exits with the number of conflicts, or above 127 for an error.
    let conflicts = output
        .status
        .code()
        .and_then(|code| u32::try_from(code).ok())
        .filter(|code| *code <= 127)
        .ok_or_else(|| {
            let said = String::from_utf8_lossy(&output.stderr);
            Error::Git(format!("merge-file: {}", said.trim()))
        })?;
    let text = String::from_utf8(output.stdout)
        .map_err(|error| Error::Git(format!("merge-file: {error}")))?;
    Ok((text, conflicts))
}

/// Whether a line still opens or closes a conflict.
fn has_markers(text: &str) -> bool {
    text.lines()
        .any(|line| line.starts_with("<<<<<<<") || line.starts_with(">>>>>>>"))
}

/// Both sides at one moment.
struct Review {
    state: State,
    rules: Rules,
    web: Snapshot,
    revision: String,
    tip: Option<String>,
    /// The files of the branch.
    here: Scan,
    excluded: BTreeSet<String>,
    blocked: BTreeMap<String, String>,
    /// The merge of every text both sides changed whose base is known.
    merges: BTreeMap<String, Merge>,
    /// The commit that may be on its way to the branch.
    pushing: Option<String>,
}

impl Review {
    async fn read(client: &Client, copy: &BranchCopy, tip: Option<&str>) -> Result<Self, Error> {
        let state = copy.state()?;
        state.refuse_while_pending()?;
        let pushing = copy.pushing()?.map(|pushing| pushing.oid);
        let git = copy.git();
        let tip = match tip {
            Some(tip) => Some(git.rev(tip).ok_or_else(|| {
                Error::Invalid(format!("{tip} was not fetched into the copy of the branch"))
            })?),
            None => None,
        };
        let rules = client.rules().await?;
        let (web, revision) = client.head_with_revision(&state.link.slug).await?;

        let known: BTreeSet<&String> = state
            .files
            .keys()
            .chain(&state.uncertain)
            .chain(web.files.keys())
            .collect();
        let here = scan_branch(&git, tip.as_deref(), &rules, &known)?;
        let known: BTreeSet<&String> = known
            .into_iter()
            .chain(here.files.keys())
            .chain(&here.pointers)
            .collect();
        // The commit answers for the paths it holds, so no directory is asked.
        let mut excluded = here.unavailable(Path::new(""), known.iter().copied());
        let blocked = blocked_paths(
            &rules,
            &web,
            &here,
            known,
            &mut excluded,
            |_| false,
            |path, unread| {
                if here.pointers.contains(path) {
                    return Some(format!("{path} is stored with Git LFS in the branch"));
                }
                if unread {
                    return Some(format!("{path} could not be read as a branch file"));
                }
                let below_a_file = path
                    .match_indices('/')
                    .any(|(at, _)| web.files.contains_key(&path[..at]));
                // Only a file of the project still has to find its place.
                let taken = web.files.contains_key(path) && (below_a_file || here.obstructs(path));
                taken.then(|| format!("{path} would replace a file or a directory in the branch"))
            },
        );

        let plan = reconcile_scan(&state, &here, &web, &excluded, &[], &[]);
        let mut merges = BTreeMap::new();
        for path in plan.conflicts {
            // After a send whose outcome was never learned, the record may be
            // older than what the two sides last shared, and a merge from it
            // could take back what a person has undone since.
            if state.uncertain.contains(&path) {
                continue;
            }
            let base = state
                .files
                .get(&path)
                .filter(|record| record.kind == Kind::Text)
                .and_then(|record| copy.base(&record.sha));
            let branch = here.files.get(&path).and_then(|file| file.text.as_ref());
            if let (Some(web), Some(base), Some(branch)) = (web.texts.get(&path), base, branch) {
                if let Some(merge) = merge(&git, web, &base, branch)? {
                    merges.insert(path, merge);
                }
            }
        }
        Ok(Self {
            state,
            rules,
            web,
            revision,
            tip,
            here,
            excluded,
            blocked,
            merges,
            pushing,
        })
    }

    fn comparison(&self) -> Result<BranchComparison, Error> {
        let empty_target = !self.state.files.is_empty() && self.here.files.is_empty();
        let plan = reconcile_scan(&self.state, &self.here, &self.web, &self.excluded, &[], &[]);
        let rows = compared_rows(
            plan,
            &self.web,
            &self.here,
            &self.blocked,
            empty_target,
            |path| self.both_changed(path),
            |path, local, remote| {
                let link = self.state.link.project_url();
                fingerprint(&(link, path, &local.sha, &remote.sha))
            },
        )?;
        let review_token = review_token(
            &self.state,
            &self.rules,
            &self.revision,
            self.tip.as_deref(),
            &self.merges,
            self.pushing.as_deref(),
        )?;
        Ok(BranchComparison {
            review_token,
            rows,
            empty_target,
            unsynced: self.here.unsynced(),
        })
    }

    /// What a file both sides changed comes to. A side whose text is already
    /// the merge has the other's changes and only has to hand over its own.
    fn both_changed(&self, path: &str) -> FolderRowKind {
        let Some(merged) = clean(&self.merges, path) else {
            return FolderRowKind::Conflict;
        };
        let branch = self.here.files.get(path);
        if self.web.texts.get(path) == Some(merged) {
            FolderRowKind::Export
        } else if branch.and_then(|file| file.text.as_ref()) == Some(merged) {
            FolderRowKind::Import
        } else {
            FolderRowKind::Combined
        }
    }

    fn approve(&self, token: &str) -> Result<BranchComparison, Error> {
        let comparison = self.comparison()?;
        if comparison.review_token != token {
            return Err(Error::ReviewStale);
        }
        Ok(comparison)
    }

    /// Accepts a text written by hand only for a chosen conflict between two
    /// texts, and only once every overlap in it is settled.
    fn check_resolutions(
        &self,
        comparison: &BranchComparison,
        paths: &[String],
        resolutions: &BTreeMap<String, String>,
    ) -> Result<(), Error> {
        for (path, text) in resolutions {
            let conflict = comparison
                .rows
                .iter()
                .any(|row| row.path == *path && row.kind == FolderRowKind::Conflict);
            let branch = self.here.files.get(path);
            let texts =
                self.web.texts.contains_key(path) && branch.is_some_and(|file| file.text.is_some());
            if !conflict || !texts || !paths.contains(path) {
                return Err(Error::Invalid(format!(
                    "{path} is not a conflict that can be settled by hand"
                )));
            }
            if has_markers(text) {
                return Err(Error::Invalid(format!("{path} still has conflict markers")));
            }
        }
        Ok(())
    }
}

/// Names everything an approval rests on. The merges are part of it because
/// they can change while both sides stand still: a base text that is lost
/// turns a combined file into a conflict, which the same approval would decide
/// for one side. A commit on its way to the branch is part of it because its
/// push may have arrived, and then the comparison is out of date.
fn review_token(
    state: &State,
    rules: &Rules,
    revision: &str,
    tip: Option<&str>,
    merges: &BTreeMap<String, Merge>,
    pushing: Option<&str>,
) -> Result<String, Error> {
    fingerprint(&(
        state.to_json()?,
        revision,
        tip,
        merges,
        pushing,
        &rules.text_extensions,
        &rules.asset_extensions,
        rules.max_files,
        rules.max_path,
    ))
}

#[cfg(test)]
mod tests {
    use std::fs;

    use serde_json::json;

    use super::*;
    use crate::fake::{files, Answer, Fake, Files};
    use crate::git::testing::{commit_all, identify, repository};

    const START: &str = "one\ntwo\nthree\nfour\nfive\n";
    /// The coauthor's edit, the person's edit, and both together.
    const GIT_EDIT: &str = "ONE\ntwo\nthree\nfour\nfive\n";
    const WEB_EDIT: &str = "one\ntwo\nthree\nfour\nFIVE\n";
    const BOTH: &str = "ONE\ntwo\nthree\nfour\nFIVE\n";

    /// A project, a remote with one branch, the app's copy of that branch, and
    /// the clone of a coauthor who works with plain git.
    struct Fixture {
        fake: Fake,
        home: tempfile::TempDir,
        copy: BranchCopy,
        coauthor: Git,
        _clone: tempfile::TempDir,
    }

    impl Fixture {
        /// Both sides hold `shared` and have been compared once. Without any
        /// file the branch does not exist yet. `None` when git is missing.
        async fn new(shared: &[(&str, &str)]) -> Option<Fixture> {
            let (clone, coauthor) = repository()?;
            identify(&coauthor);
            let home = tempfile::tempdir().unwrap();
            let remote = home.path().join("remote.git");
            fs::create_dir(&remote).unwrap();
            let git = Git::at(&remote);
            git.run(&["init", "--bare", "--quiet"], None, &[]).unwrap();
            let url = remote.to_string_lossy().into_owned();
            coauthor
                .run(&["symbolic-ref", "HEAD", "refs/heads/main"], None, &[])
                .unwrap();
            coauthor
                .run(&["remote", "add", "origin", &url], None, &[])
                .unwrap();
            let fake = Fake::start().await;
            fake.apply_changes();
            let copy = BranchCopy::open(&home.path().join("copy"));
            copy.create(fake.link()).unwrap();
            let fixture = Fixture {
                fake,
                home,
                copy,
                coauthor,
                _clone: clone,
            };
            if !shared.is_empty() {
                fixture.fake.set_current(files(shared));
                fixture.edit_branch(shared);
                assert!(fixture.review().await.rows.is_empty());
            }
            Some(fixture)
        }

        fn remote(&self) -> Git {
            Git::bare(&self.home.path().join("remote.git"))
        }

        fn url(&self) -> String {
            self.remote().dir().to_string_lossy().into_owned()
        }

        /// Brings the coauthor's clone up to the branch.
        fn refresh(&self) {
            self.coauthor
                .run(&["fetch", "-q", "origin"], None, &[])
                .unwrap();
            if self.coauthor.rev("origin/main").is_some() {
                self.coauthor
                    .run(&["reset", "-q", "--hard", "origin/main"], None, &[])
                    .unwrap();
            }
        }

        fn write(&self, path: &str, body: &[u8]) {
            let target = self.coauthor.dir().join(path);
            fs::create_dir_all(target.parent().unwrap()).unwrap();
            fs::write(target, body).unwrap();
        }

        /// Commits the coauthor's clone as it stands and pushes it.
        fn share(&self) {
            commit_all(&self.coauthor, "Coauthor");
            self.coauthor
                .run(&["push", "-q", "origin", "HEAD:refs/heads/main"], None, &[])
                .unwrap();
        }

        /// The coauthor's edit of whole files, on top of the branch.
        fn edit_branch(&self, edits: &[(&str, &str)]) {
            self.refresh();
            for (path, body) in edits {
                self.write(path, body.as_bytes());
            }
            self.share();
        }

        fn drop_from_branch(&self, path: &str) {
            self.refresh();
            fs::remove_file(self.coauthor.dir().join(path)).unwrap();
            self.share();
        }

        fn branch_bytes(&self, path: &str) -> Option<Vec<u8>> {
            let spec = format!("main:{path}");
            self.remote().read(&["cat-file", "blob", &spec]).ok()
        }

        fn branch(&self, path: &str) -> Option<String> {
            String::from_utf8(self.branch_bytes(path)?).ok()
        }

        /// The mode, object and name of everything on the branch.
        fn listing(&self) -> Vec<String> {
            let out = self
                .remote()
                .read(&["ls-tree", "-r", "-z", "main"])
                .unwrap();
            out.split(|byte| *byte == 0)
                .filter(|entry| !entry.is_empty())
                .map(|entry| String::from_utf8_lossy(entry).into_owned())
                .collect()
        }

        /// Edits project files without saving a version.
        fn edit_project(&self, edits: &[(&str, &str)]) {
            let mut current = self.fake.current();
            current.extend(files(edits));
            self.fake.set_current(current);
        }

        fn drop_from_project(&self, path: &str) {
            let mut current = self.fake.current();
            current.remove(path).unwrap();
            self.fake.set_current(current);
        }

        /// Fetches the branch into the copy, as the desktop app does.
        fn fetch(&self) -> Option<String> {
            let git = self.copy.git();
            let url = self.url();
            let refs = "+refs/heads/*:refs/remotes/origin/*";
            git.run(&["fetch", "-q", &url, refs], None, &[]).unwrap();
            git.rev("refs/remotes/origin/main")
        }

        async fn review(&self) -> BranchComparison {
            let tip = self.fetch();
            review(&self.fake.client(), &self.copy, tip.as_deref())
                .await
                .unwrap()
        }

        async fn file(&self, comparison: &BranchComparison, path: &str) -> BranchFile {
            let tip = self.fetch();
            let token = &comparison.review_token;
            file(&self.fake.client(), &self.copy, tip.as_deref(), path, token)
                .await
                .unwrap()
        }

        async fn pull(&self, options: &BranchOptions) -> Result<(), Error> {
            let tip = self.fetch();
            pull(&self.fake.client(), &self.copy, tip.as_deref(), options).await
        }

        async fn commit(&self, options: &BranchOptions) -> Result<BuiltCommit, Error> {
            self.commit_for(options, true).await
        }

        async fn commit_for(
            &self,
            options: &BranchOptions,
            onto_branch: bool,
        ) -> Result<BuiltCommit, Error> {
            let tip = self.fetch();
            let client = self.fake.client();
            commit(&client, &self.copy, tip.as_deref(), options, onto_branch).await
        }

        /// A push that reaches the remote just before the app stops.
        async fn push_and_stop(&self, options: &BranchOptions) -> BuiltCommit {
            let built = self.commit(options).await.unwrap();
            assert!(self.send(&built));
            built
        }

        /// Pushes a built commit with plain git and says whether it landed.
        fn send(&self, built: &BuiltCommit) -> bool {
            let refs = format!("{}:refs/heads/main", built.oid);
            self.copy
                .git()
                .succeeds(&["push", "-q", &self.url(), &refs])
        }

        async fn push(&self, options: &BranchOptions) -> BuiltCommit {
            let built = self.push_and_stop(options).await;
            confirm(&self.copy, &built).unwrap();
            built
        }

        fn state(&self) -> State {
            self.copy.store().load().unwrap().unwrap()
        }

        /// Checks that nothing is left to transfer and both sides hold the
        /// same project files.
        async fn assert_equal(&self) {
            let comparison = self.review().await;
            assert!(comparison.rows.is_empty(), "{:?}", comparison.rows);
            for (path, body) in self.fake.current() {
                assert_eq!(self.branch(&path).as_ref(), Some(&body), "{path}");
            }
        }
    }

    fn kinds(comparison: &BranchComparison) -> Vec<(&str, FolderRowKind)> {
        comparison
            .rows
            .iter()
            .map(|row| (row.path.as_str(), row.kind))
            .collect()
    }

    fn choose(comparison: &BranchComparison, paths: &[&str]) -> BranchOptions {
        BranchOptions {
            review_token: comparison.review_token.clone(),
            paths: owned(paths),
            message: "Reviewed transfer".into(),
            ..BranchOptions::default()
        }
    }

    fn owned(paths: &[&str]) -> Vec<String> {
        paths.iter().map(|path| (*path).to_string()).collect()
    }

    #[tokio::test]
    async fn edits_to_different_lines_reach_the_project_together() {
        let Some(fixture) = Fixture::new(&[("paper.tex", START)]).await else {
            return;
        };
        fixture.edit_branch(&[("paper.tex", GIT_EDIT)]);
        fixture.edit_project(&[("paper.tex", WEB_EDIT)]);

        let comparison = fixture.review().await;
        assert_eq!(kinds(&comparison), [("paper.tex", FolderRowKind::Combined)]);
        let shown = fixture.file(&comparison, "paper.tex").await;
        assert_eq!(shown.old_text.as_deref(), Some(WEB_EDIT));
        assert_eq!(shown.new_text.as_deref(), Some(GIT_EDIT));
        assert_eq!(shown.merged_text.as_deref(), Some(BOTH));
        assert_eq!(shown.conflicts, 0);

        let tip = fixture.fetch();
        fixture
            .pull(&choose(&comparison, &["paper.tex"]))
            .await
            .unwrap();
        assert_eq!(fixture.fake.current()["paper.tex"], BOTH);
        assert_eq!(fixture.fetch(), tip, "a pull leaves the branch alone");

        // The branch has not seen the person's edit, so it is offered next.
        let comparison = fixture.review().await;
        assert_eq!(kinds(&comparison), [("paper.tex", FolderRowKind::Export)]);
        fixture.push(&choose(&comparison, &["paper.tex"])).await;
        assert_eq!(fixture.branch("paper.tex").as_deref(), Some(BOTH));
        fixture.assert_equal().await;
    }

    #[tokio::test]
    async fn edits_to_different_lines_reach_the_branch_in_one_commit() {
        let Some(fixture) = Fixture::new(&[("paper.tex", START)]).await else {
            return;
        };
        fixture.edit_branch(&[("paper.tex", GIT_EDIT)]);
        fixture.edit_project(&[("paper.tex", WEB_EDIT)]);
        let comparison = fixture.review().await;
        let tip = fixture.fetch().unwrap();
        let options = choose(&comparison, &["paper.tex"]);

        // A commit that goes to a branch of its own settles nothing, and leaves
        // the approval as it was.
        let before = fixture.state();
        let built = fixture.commit_for(&options, false).await.unwrap();
        assert!(fixture.copy.pushing().unwrap().is_none());
        confirm(&fixture.copy, &built).unwrap();
        assert_eq!(fixture.state(), before);

        let built = fixture.push(&options).await;
        assert_eq!(built.parent.as_ref(), Some(&tip));
        let parents = fixture
            .remote()
            .line(&["rev-list", "--parents", "-n", "1", "main"])
            .unwrap();
        assert_eq!(parents, format!("{} {tip}", built.oid));
        assert_eq!(fixture.branch("paper.tex").as_deref(), Some(BOTH));
        assert_eq!(fixture.fake.current()["paper.tex"], WEB_EDIT);

        let comparison = fixture.review().await;
        assert_eq!(kinds(&comparison), [("paper.tex", FolderRowKind::Import)]);
        fixture
            .pull(&choose(&comparison, &["paper.tex"]))
            .await
            .unwrap();
        fixture.assert_equal().await;
    }

    #[tokio::test]
    async fn overlapping_edits_wait_for_an_answer_while_other_files_move() {
        let by_hand = "one\nboth\nthree\n";
        for answer in ["git", "project", "by hand", "as the project has it"] {
            let shared = [
                ("here.tex", "here\n"),
                ("paper.tex", "one\ntwo\nthree\n"),
                ("there.tex", "there\n"),
            ];
            let Some(fixture) = Fixture::new(&shared).await else {
                return;
            };
            fixture.edit_branch(&[
                ("paper.tex", "one\ngit\nthree\n"),
                ("there.tex", "there, edited\n"),
            ]);
            fixture.edit_project(&[
                ("paper.tex", "one\nweb\nthree\n"),
                ("here.tex", "here, edited\n"),
            ]);

            let comparison = fixture.review().await;
            assert_eq!(
                kinds(&comparison),
                [
                    ("here.tex", FolderRowKind::Export),
                    ("paper.tex", FolderRowKind::Conflict),
                    ("there.tex", FolderRowKind::Import),
                ]
            );
            let mut options = choose(&comparison, &["there.tex"]);
            assert!(matches!(
                fixture.pull(&options).await,
                Err(Error::FolderConflicts(_))
            ));
            options.leave = owned(&["paper.tex"]);
            fixture.pull(&options).await.unwrap();
            let comparison = fixture.review().await;
            let mut options = choose(&comparison, &["here.tex"]);
            options.leave = owned(&["paper.tex"]);
            fixture.push(&options).await;

            let comparison = fixture.review().await;
            assert_eq!(kinds(&comparison), [("paper.tex", FolderRowKind::Conflict)]);
            let shown = fixture.file(&comparison, "paper.tex").await;
            assert_eq!(shown.conflicts, 1);
            let marked = shown.merged_text.unwrap();
            assert!(marked.contains("<<<<<<< LibrePaper\nweb\n"), "{marked}");
            assert!(marked.contains("git\n>>>>>>> Git\n"), "{marked}");

            let mut options = choose(&comparison, &["paper.tex"]);
            let settled = match answer {
                "git" => {
                    fixture.pull(&options).await.unwrap();
                    "one\ngit\nthree\n"
                }
                "project" => {
                    fixture.push(&options).await;
                    "one\nweb\nthree\n"
                }
                _ => {
                    let text = if answer == "by hand" {
                        by_hand
                    } else {
                        "one\nweb\nthree\n"
                    };
                    let mut resolve = |text: &str| {
                        options.resolutions = files(&[("paper.tex", text)]);
                        options.clone()
                    };
                    let unsettled = resolve(&marked);
                    assert!(matches!(
                        fixture.pull(&unsettled).await,
                        Err(Error::Invalid(_))
                    ));
                    let resolved = resolve(text);
                    fixture.pull(&resolved).await.unwrap();
                    assert_eq!(fixture.fake.current()["paper.tex"], text);
                    let comparison = fixture.review().await;
                    assert_eq!(kinds(&comparison), [("paper.tex", FolderRowKind::Export)]);
                    fixture.push(&choose(&comparison, &["paper.tex"])).await;
                    text
                }
            };
            assert_eq!(fixture.fake.current()["paper.tex"], settled, "{answer}");
            assert_eq!(fixture.fake.current()["there.tex"], "there, edited\n");
            fixture.assert_equal().await;
        }
    }

    #[tokio::test]
    async fn a_branch_that_moves_after_the_review_stops_both_transfers() {
        let Some(fixture) = Fixture::new(&[("paper.tex", START)]).await else {
            return;
        };
        fixture.edit_branch(&[("paper.tex", GIT_EDIT)]);
        fixture.edit_project(&[("paper.tex", WEB_EDIT)]);
        let comparison = fixture.review().await;
        let options = choose(&comparison, &["paper.tex"]);
        let built = fixture.commit(&options).await.unwrap();

        // The coauthor is faster. The remote itself refuses the commit.
        let theirs = "ONE\ntwo\nTHREE\nfour\nfive\n";
        fixture.edit_branch(&[("paper.tex", theirs)]);
        assert!(!fixture.send(&built));
        assert_eq!(fixture.branch("paper.tex").as_deref(), Some(theirs));
        assert!(matches!(
            fixture.pull(&options).await,
            Err(Error::ReviewStale)
        ));
        assert!(matches!(
            fixture.commit(&options).await,
            Err(Error::ReviewStale)
        ));
        assert!(fixture.fake.posted().is_empty());

        let comparison = fixture.review().await;
        assert_eq!(kinds(&comparison), [("paper.tex", FolderRowKind::Combined)]);
        // The project moving stops them too.
        let options = choose(&comparison, &["paper.tex"]);
        fixture.edit_project(&[("other.tex", "new\n")]);
        assert!(matches!(
            fixture.pull(&options).await,
            Err(Error::ReviewStale)
        ));
        let comparison = fixture.review().await;
        fixture
            .push(&choose(&comparison, &["other.tex", "paper.tex"]))
            .await;
        let all = "ONE\ntwo\nTHREE\nfour\nFIVE\n";
        assert_eq!(fixture.branch("paper.tex").as_deref(), Some(all));
        let comparison = fixture.review().await;
        fixture
            .pull(&choose(&comparison, &["paper.tex"]))
            .await
            .unwrap();
        fixture.assert_equal().await;
    }

    #[tokio::test]
    async fn a_lost_answer_does_not_make_the_branch_look_newer() {
        let Some(fixture) = Fixture::new(&[("paper.tex", START)]).await else {
            return;
        };
        fixture.edit_branch(&[("paper.tex", GIT_EDIT)]);
        fixture.edit_project(&[("paper.tex", WEB_EDIT)]);
        let comparison = fixture.review().await;
        fixture.fake.lose_answer();
        assert!(fixture
            .pull(&choose(&comparison, &["paper.tex"]))
            .await
            .is_err());
        assert_eq!(fixture.fake.current()["paper.tex"], BOTH);
        let tip = fixture.fetch();
        assert!(matches!(
            review(&fixture.fake.client(), &fixture.copy, tip.as_deref()).await,
            Err(Error::PendingPush)
        ));

        // The person goes on writing before the send is settled.
        let later = "ONE\ntwo\nthree\nfour\nFIVE, later\n";
        fixture.edit_project(&[("paper.tex", later)]);
        let outcome = retry(&fixture.fake.client(), &fixture.copy).await.unwrap();
        assert!(matches!(outcome, Some(PushOutcome::Pushed { .. })));
        assert_eq!(fixture.fake.current()["paper.tex"], later);

        let comparison = fixture.review().await;
        assert_eq!(kinds(&comparison), [("paper.tex", FolderRowKind::Export)]);
        fixture.push(&choose(&comparison, &["paper.tex"])).await;
        assert_eq!(fixture.branch("paper.tex").as_deref(), Some(later));
        fixture.assert_equal().await;
    }

    #[tokio::test]
    async fn a_push_that_was_never_confirmed_is_found_again() {
        let Some(fixture) = Fixture::new(&[("paper.tex", START)]).await else {
            return;
        };
        fixture.edit_branch(&[("paper.tex", GIT_EDIT)]);
        fixture.edit_project(&[("paper.tex", WEB_EDIT), ("new.tex", "new\n")]);
        let comparison = fixture.review().await;
        let options = choose(&comparison, &["new.tex", "paper.tex"]);
        let tip = fixture.fetch();
        let built = fixture.push_and_stop(&options).await;
        // The push may have arrived, so what was approved before it is not
        // enough for another transfer, not even from the tip it was read at.
        let client = fixture.fake.client();
        let again = pull(&client, &fixture.copy, tip.as_deref(), &options).await;
        assert!(matches!(again, Err(Error::ReviewStale)));

        let comparison = fixture.review().await;
        assert_eq!(kinds(&comparison), [("paper.tex", FolderRowKind::Import)]);
        assert!(fixture.copy.pushing().unwrap().is_none());
        let settled = fixture.state();
        confirm(&fixture.copy, &built).unwrap();
        assert_eq!(fixture.state(), settled, "it was settled already");
        fixture
            .pull(&choose(&comparison, &["paper.tex"]))
            .await
            .unwrap();
        assert_eq!(fixture.fake.current()["paper.tex"], BOTH);
        fixture.assert_equal().await;
    }

    #[tokio::test]
    async fn an_edit_undone_after_an_unconfirmed_push_stays_undone() {
        for followed in [false, true] {
            let Some(fixture) = Fixture::new(&[("paper.tex", START)]).await else {
                return;
            };
            fixture.edit_project(&[("paper.tex", WEB_EDIT)]);
            let comparison = fixture.review().await;
            let options = choose(&comparison, &["paper.tex"]);
            fixture.push_and_stop(&options).await;
            fixture.edit_project(&[("paper.tex", START)]);
            if followed {
                // The branch holds the commit under one of the coauthor's.
                fixture.edit_branch(&[("paper.tex", BOTH)]);
            }

            let comparison = fixture.review().await;
            let kind = if followed {
                FolderRowKind::Combined
            } else {
                FolderRowKind::Export
            };
            assert_eq!(kinds(&comparison), [("paper.tex", kind)]);
            fixture.push(&choose(&comparison, &["paper.tex"])).await;
            let expected = if followed { GIT_EDIT } else { START };
            assert_eq!(fixture.branch("paper.tex").as_deref(), Some(expected));
            let comparison = fixture.review().await;
            let left: Vec<&str> = kinds(&comparison).iter().map(|(path, _)| *path).collect();
            if !left.is_empty() {
                fixture.pull(&choose(&comparison, &left)).await.unwrap();
            }
            assert_eq!(fixture.fake.current()["paper.tex"], expected);
            fixture.assert_equal().await;
        }
    }

    #[tokio::test]
    async fn a_file_restored_after_an_unconfirmed_deletion_stays() {
        let shared = [("kept.tex", "kept\n"), ("restored.tex", "wanted\n")];
        let Some(fixture) = Fixture::new(&shared).await else {
            return;
        };
        fixture.drop_from_project("restored.tex");
        let comparison = fixture.review().await;
        let mut options = choose(&comparison, &["restored.tex"]);
        options.deletions = owned(&["restored.tex"]);
        fixture.push_and_stop(&options).await;
        assert_eq!(fixture.branch("restored.tex"), None);
        fixture.edit_project(&[("restored.tex", "wanted\n")]);

        let comparison = fixture.review().await;
        assert_eq!(
            kinds(&comparison),
            [("restored.tex", FolderRowKind::Export)]
        );
        fixture.push(&choose(&comparison, &["restored.tex"])).await;
        fixture.assert_equal().await;
        assert_eq!(fixture.fake.current(), files(&shared));
    }

    #[tokio::test]
    async fn a_push_that_never_arrived_changes_nothing_until_it_does() {
        let Some(fixture) = Fixture::new(&[("paper.tex", START)]).await else {
            return;
        };
        fixture.edit_branch(&[("paper.tex", GIT_EDIT)]);
        fixture.edit_project(&[("paper.tex", WEB_EDIT)]);
        let comparison = fixture.review().await;
        let before = fixture.state();
        let built = fixture
            .commit(&choose(&comparison, &["paper.tex"]))
            .await
            .unwrap();
        let comparison = fixture.review().await;
        assert_eq!(kinds(&comparison), [("paper.tex", FolderRowKind::Combined)]);
        assert_eq!(fixture.state(), before);
        assert_eq!(fixture.branch("paper.tex").as_deref(), Some(GIT_EDIT));

        // Nobody has moved the branch, so the commit can still land. The text
        // it agreed on outlives a clearing of those no record names.
        fixture.copy.prune(&before);
        assert!(fixture.send(&built));
        let comparison = fixture.review().await;
        assert_eq!(kinds(&comparison), [("paper.tex", FolderRowKind::Import)]);
        let agreed = fixture.state().files["paper.tex"].sha.clone();
        assert_eq!(fixture.copy.base(&agreed).as_deref(), Some(WEB_EDIT));
        fixture
            .pull(&choose(&comparison, &["paper.tex"]))
            .await
            .unwrap();
        fixture.assert_equal().await;
    }

    #[tokio::test]
    async fn a_side_is_chosen_only_where_the_edits_overlap() {
        let shared = "1\n2\n3\n4\n5\n6\n7\n8\n9\n";
        let web = "1\n2\n3\n4\nweb\n6\n7\n8\nnine\n";
        let git = "one\n2\n3\n4\ngit\n6\n7\n8\n9\n";
        for into_project in [true, false] {
            let Some(fixture) = Fixture::new(&[("paper.tex", shared)]).await else {
                return;
            };
            fixture.edit_branch(&[("paper.tex", git)]);
            fixture.edit_project(&[("paper.tex", web)]);
            let comparison = fixture.review().await;
            assert_eq!(kinds(&comparison), [("paper.tex", FolderRowKind::Conflict)]);
            let options = choose(&comparison, &["paper.tex"]);
            let (settled, next) = if into_project {
                fixture.pull(&options).await.unwrap();
                let settled = "one\n2\n3\n4\ngit\n6\n7\n8\nnine\n";
                assert_eq!(fixture.fake.current()["paper.tex"], settled);
                (settled, FolderRowKind::Export)
            } else {
                fixture.push(&options).await;
                let settled = "one\n2\n3\n4\nweb\n6\n7\n8\nnine\n";
                assert_eq!(fixture.branch("paper.tex").as_deref(), Some(settled));
                (settled, FolderRowKind::Import)
            };

            // The other side is offered what it does not have yet.
            let comparison = fixture.review().await;
            assert_eq!(kinds(&comparison), [("paper.tex", next)]);
            let options = choose(&comparison, &["paper.tex"]);
            if into_project {
                fixture.push(&options).await;
            } else {
                fixture.pull(&options).await.unwrap();
            }
            assert_eq!(fixture.fake.current()["paper.tex"], settled);
            fixture.assert_equal().await;
        }
    }

    #[tokio::test]
    async fn a_file_stored_with_git_lfs_does_not_move_either_way() {
        let Some(fixture) = Fixture::new(&[("paper.tex", "one\n")]).await else {
            return;
        };
        let pointer = "version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 9\n";
        fixture.edit_branch(&[("data.csv", pointer), ("figure.pdf", pointer)]);
        fixture.edit_project(&[("data.csv", "a,b\n")]);
        let comparison = fixture.review().await;
        assert_eq!(
            kinds(&comparison),
            [
                ("data.csv", FolderRowKind::Blocked),
                ("figure.pdf", FolderRowKind::Blocked),
            ]
        );
        for row in &comparison.rows {
            let reason = row.reason.as_deref().unwrap();
            assert!(reason.contains("Git LFS"), "{reason}");
            let options = choose(&comparison, &[&row.path]);
            assert!(fixture.pull(&options).await.is_err());
            assert!(fixture.commit(&options).await.is_err());
        }
        assert!(fixture.fake.posted().is_empty());
        assert_eq!(fixture.fake.current()["data.csv"], "a,b\n");
        assert_eq!(fixture.branch("data.csv").as_deref(), Some(pointer));
    }

    #[tokio::test]
    async fn a_file_that_cannot_be_synced_is_listed_and_moves_nowhere() {
        let Some(fixture) = Fixture::new(&[("paper.tex", "one\n")]).await else {
            return;
        };
        fixture.refresh();
        fixture.write("paper.tex", &[0xff, b'\n']);
        fixture.write("latin.md", &[0xff, b'\n']);
        fixture.write("data.bin", &[0xff]);
        fixture.share();
        let comparison = fixture.review().await;
        let listed: Vec<&str> = comparison
            .unsynced
            .iter()
            .map(|file| file.path.as_str())
            .collect();
        assert_eq!(listed, ["latin.md", "paper.tex"]);
        // The file the project holds has left the sync and is not deleted.
        assert_eq!(kinds(&comparison), [("paper.tex", FolderRowKind::Blocked)]);
    }

    #[tokio::test]
    async fn a_lost_base_text_withdraws_the_approval_of_a_combined_file() {
        let Some(fixture) = Fixture::new(&[("paper.tex", START)]).await else {
            return;
        };
        fixture.edit_branch(&[("paper.tex", GIT_EDIT)]);
        fixture.edit_project(&[("paper.tex", WEB_EDIT)]);
        let comparison = fixture.review().await;
        fs::remove_dir_all(fixture.copy.bases()).unwrap();
        // Without the check the file would now count as decided for Git.
        assert!(matches!(
            fixture.pull(&choose(&comparison, &["paper.tex"])).await,
            Err(Error::ReviewStale)
        ));
        let comparison = fixture.review().await;
        assert_eq!(kinds(&comparison), [("paper.tex", FolderRowKind::Conflict)]);
        let shown = fixture.file(&comparison, "paper.tex").await;
        assert_eq!(shown.merged_text, None);
        assert_eq!(fixture.fake.current()["paper.tex"], WEB_EDIT);
    }

    #[tokio::test]
    async fn a_first_connection_only_asks_about_files_that_differ() {
        let Some(fixture) = Fixture::new(&[]).await else {
            return;
        };
        fixture.edit_branch(&[
            ("both.tex", "git\n"),
            ("git.tex", "only in git\n"),
            ("same.tex", "same\n"),
        ]);
        fixture.edit_project(&[
            ("both.tex", "web\n"),
            ("same.tex", "same\n"),
            ("web.tex", "only on the web\n"),
        ]);
        let comparison = fixture.review().await;
        assert_eq!(
            kinds(&comparison),
            [
                ("both.tex", FolderRowKind::Conflict),
                ("git.tex", FolderRowKind::Import),
                ("web.tex", FolderRowKind::Export),
            ]
        );
        assert!(!comparison.empty_target);
        let shown = fixture.file(&comparison, "both.tex").await;
        assert_eq!(shown.merged_text, None);
        let recorded = fixture.state().files;
        assert_eq!(recorded.keys().collect::<Vec<_>>(), ["same.tex"]);

        fixture
            .pull(&choose(&comparison, &["both.tex", "git.tex"]))
            .await
            .unwrap();
        let comparison = fixture.review().await;
        fixture.push(&choose(&comparison, &["web.tex"])).await;
        fixture.assert_equal().await;
        assert_eq!(fixture.fake.current()["both.tex"], "git\n");
    }

    #[tokio::test]
    async fn a_push_creates_a_branch_that_does_not_exist_yet() {
        let Some(fixture) = Fixture::new(&[]).await else {
            return;
        };
        fixture.edit_project(&[("paper.tex", "one\n")]);
        assert_eq!(fixture.fetch(), None);
        let comparison = fixture.review().await;
        assert_eq!(kinds(&comparison), [("paper.tex", FolderRowKind::Export)]);
        let built = fixture.push(&choose(&comparison, &["paper.tex"])).await;
        assert_eq!(built.parent, None);
        fixture.assert_equal().await;
    }

    #[tokio::test]
    async fn deletions_are_confirmed_one_by_one_and_never_win_over_an_edit() {
        let shared = [
            ("edited-here.tex", "a\n"),
            ("edited-there.tex", "b\n"),
            ("gone-here.tex", "c\n"),
            ("gone-there.tex", "d\n"),
            ("kept.tex", "e\n"),
        ];
        let Some(fixture) = Fixture::new(&shared).await else {
            return;
        };
        fixture.drop_from_branch("edited-here.tex");
        fixture.drop_from_branch("gone-there.tex");
        fixture.edit_branch(&[("edited-there.tex", "b, edited\n")]);
        fixture.drop_from_project("edited-there.tex");
        fixture.drop_from_project("gone-here.tex");
        fixture.edit_project(&[("edited-here.tex", "a, edited\n")]);

        let conflicts = owned(&["edited-here.tex", "edited-there.tex"]);
        let comparison = fixture.review().await;
        assert_eq!(
            kinds(&comparison),
            [
                ("edited-here.tex", FolderRowKind::Conflict),
                ("edited-there.tex", FolderRowKind::Conflict),
                ("gone-here.tex", FolderRowKind::DeletedLocal),
                ("gone-there.tex", FolderRowKind::DeletedRemote),
            ]
        );
        let mut options = choose(&comparison, &["gone-there.tex"]);
        options.leave.clone_from(&conflicts);
        assert!(matches!(
            fixture.pull(&options).await,
            Err(Error::UnreviewedDeletions(_))
        ));
        options.deletions = owned(&["gone-there.tex"]);
        fixture.pull(&options).await.unwrap();
        assert!(!fixture.fake.current().contains_key("gone-there.tex"));

        let comparison = fixture.review().await;
        let mut options = choose(&comparison, &["gone-here.tex"]);
        options.leave.clone_from(&conflicts);
        assert!(matches!(
            fixture.commit(&options).await,
            Err(Error::UnreviewedDeletions(_))
        ));
        options.deletions = owned(&["gone-here.tex"]);
        fixture.push(&options).await;
        assert_eq!(fixture.branch("gone-here.tex"), None);

        // Each edit comes back to the side that had deleted its file.
        let comparison = fixture.review().await;
        let mut options = choose(&comparison, &["edited-here.tex"]);
        options.leave = owned(&["edited-there.tex"]);
        fixture.push(&options).await;
        let comparison = fixture.review().await;
        fixture
            .pull(&choose(&comparison, &["edited-there.tex"]))
            .await
            .unwrap();
        fixture.assert_equal().await;
        assert_eq!(
            fixture.fake.current(),
            files(&[
                ("edited-here.tex", "a, edited\n"),
                ("edited-there.tex", "b, edited\n"),
                ("kept.tex", "e\n"),
            ])
        );
    }

    #[tokio::test]
    async fn an_emptied_branch_cannot_delete_the_files_of_the_project() {
        let Some(fixture) = Fixture::new(&[("paper.tex", "one\n")]).await else {
            return;
        };
        fixture.drop_from_branch("paper.tex");
        let comparison = fixture.review().await;
        assert!(comparison.empty_target);
        assert_eq!(kinds(&comparison), [("paper.tex", FolderRowKind::Conflict)]);
        let mut options = choose(&comparison, &["paper.tex"]);
        options.deletions = owned(&["paper.tex"]);
        assert!(matches!(
            fixture.pull(&options).await,
            Err(Error::FolderEmpty)
        ));
        fixture.push(&choose(&comparison, &["paper.tex"])).await;
        fixture.assert_equal().await;
        assert_eq!(fixture.fake.current().len(), 1);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_push_touches_nothing_but_the_chosen_files() {
        use std::os::unix::fs::PermissionsExt;

        let shared = [("filter.lua", "return {}\n"), ("paper.tex", "one\ntwo\n")];
        let Some(fixture) = Fixture::new(&shared).await else {
            return;
        };
        fixture.refresh();
        for (path, body) in [
            ("README.md", "readme\n"),
            (".github/workflows/build.yml", "on: push\n"),
            ("LICENSE", "a file, not a directory\n"),
            ("paper.tex", "one\r\ntwo\r\n"),
            ("tools/run.sh", "#!/bin/sh\n"),
            ("ignored/notes.tex", "the branch's own\n"),
            ("private/notes.tex", "the branch's own\n"),
            ("drafts/notes.tex", "the branch's own\n"),
        ] {
            fixture.write(path, body.as_bytes());
        }
        for path in ["tools/run.sh", "filter.lua"] {
            let file = fixture.coauthor.dir().join(path);
            fs::set_permissions(file, fs::Permissions::from_mode(0o755)).unwrap();
        }
        fixture.share();
        // The rules come after the files, so git goes on tracking those.
        for (path, body) in [
            (".gitignore", "ignored/\n"),
            ("chapters/.gitignore", "*.txt\n"),
            (".gitattributes", "private/** -librepaper\n"),
            (".librepaperignore", "drafts/\n"),
        ] {
            fixture.write(path, body.as_bytes());
        }
        fixture.share();

        fixture.edit_project(&[
            ("LICENSE/terms.tex", "no room for this\n"),
            ("chapters/log.txt", "ignored one level down\n"),
            ("drafts/new.tex", "the project's own\n"),
            ("filter.lua", "return { edited }\n"),
            ("ignored/new.tex", "the project's own\n"),
            ("ignored/notes.tex", "the project's own\n"),
            ("new.tex", "new\n"),
            ("paper.tex", "one\ntwo, edited\n"),
            ("private/new.tex", "the project's own\n"),
        ]);
        let comparison = fixture.review().await;
        assert_eq!(
            kinds(&comparison),
            [
                ("LICENSE/terms.tex", FolderRowKind::Blocked),
                ("README.md", FolderRowKind::Import),
                ("filter.lua", FolderRowKind::Export),
                ("new.tex", FolderRowKind::Export),
                ("paper.tex", FolderRowKind::Export),
            ]
        );

        let before = fixture.listing();
        let chosen = ["filter.lua", "new.tex", "paper.tex"];
        fixture.push(&choose(&comparison, &chosen)).await;
        let after = fixture.listing();
        let others = |listing: &[String]| {
            let mut others = listing.to_vec();
            others.retain(|entry| {
                let path = entry.split_once('\t').map_or("", |(_, path)| path);
                !chosen.contains(&path)
            });
            others
        };
        assert_eq!(others(&after), others(&before));
        assert_eq!(after.len(), before.len() + 1);
        let script = after
            .iter()
            .find(|entry| entry.ends_with("\tfilter.lua"))
            .unwrap();
        assert!(script.starts_with("100755 "), "{script}");
        assert_eq!(
            fixture.branch("paper.tex").as_deref(),
            Some("one\r\ntwo, edited\r\n")
        );
        let left = fixture.review().await;
        assert_eq!(
            kinds(&left),
            [
                ("LICENSE/terms.tex", FolderRowKind::Blocked),
                ("README.md", FolderRowKind::Import),
            ]
        );
    }

    // macOS spells every name one way, so git there cannot commit the other.
    #[cfg(not(target_os = "macos"))]
    #[tokio::test]
    async fn a_file_keeps_the_spelling_the_branch_gave_its_name() {
        let Some(fixture) = Fixture::new(&[]).await else {
            return;
        };
        let decomposed = "re\u{301}sume\u{301}.tex";
        let composed = "r\u{e9}sum\u{e9}.tex";
        fixture.edit_branch(&[(decomposed, "one\n")]);
        fixture.edit_project(&[(composed, "one\n")]);
        assert!(fixture.review().await.rows.is_empty());
        fixture.edit_project(&[(composed, "two\n")]);
        let comparison = fixture.review().await;
        assert_eq!(kinds(&comparison), [(composed, FolderRowKind::Export)]);
        fixture.push(&choose(&comparison, &[composed])).await;
        assert_eq!(fixture.listing().len(), 1);
        assert_eq!(fixture.branch(decomposed).as_deref(), Some("two\n"));
        assert!(fixture.review().await.rows.is_empty());
    }

    #[tokio::test]
    async fn an_asset_changed_on_both_sides_is_chosen_whole() {
        let Some(fixture) = Fixture::new(&[]).await else {
            return;
        };
        fixture.write("figure.png", b"from git");
        fixture.share();
        fixture
            .fake
            .asset_download("figure.png", b"from the web", || {});
        let comparison = fixture.review().await;
        assert_eq!(
            kinds(&comparison),
            [("figure.png", FolderRowKind::Conflict)]
        );
        let shown = fixture.file(&comparison, "figure.png").await;
        assert!(shown.binary);
        assert_eq!(shown.merged_text, None);
        let mut by_hand = choose(&comparison, &["figure.png"]);
        by_hand.resolutions = files(&[("figure.png", "text")]);
        assert!(matches!(
            fixture.pull(&by_hand).await,
            Err(Error::Invalid(_))
        ));
        fixture.push(&choose(&comparison, &["figure.png"])).await;
        assert_eq!(
            fixture.branch_bytes("figure.png").as_deref(),
            Some(b"from the web".as_slice())
        );
        assert!(fixture.review().await.rows.is_empty());
    }

    #[tokio::test]
    async fn a_commit_credits_the_people_who_saved_since_the_last_push() {
        let Some(fixture) = Fixture::new(&[("paper.tex", "one\n")]).await else {
            return;
        };
        let machine = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
        for (by, text) in [
            ("Ann Lee", "two\n"),
            ("system", "three\n"),
            (machine, "four\n"),
            ("Ben", "five\n"),
            ("Ann Lee", "six\n"),
        ] {
            fixture.fake.save_as(by, files(&[("paper.tex", text)]));
        }
        let comparison = fixture.review().await;
        fixture.push(&choose(&comparison, &["paper.tex"])).await;
        let last = || {
            fixture
                .remote()
                .line(&["log", "-1", "--format=%an <%ae>%n%s%n%(trailers)", "main"])
                .unwrap()
        };
        assert_eq!(
            last(),
            "Ann Lee <Ann-Lee@127.0.0.1>\nReviewed transfer\n\
             Co-authored-by: Ben <Ben@127.0.0.1>"
        );

        // They have had their credit. An edit in no saved version goes to the
        // person who pushes it.
        fixture.edit_project(&[("paper.tex", "seven\n")]);
        let comparison = fixture.review().await;
        fixture.push(&choose(&comparison, &["paper.tex"])).await;
        assert_eq!(last(), "Dana <Dana@127.0.0.1>\nReviewed transfer");

        // A pull is a version too, and its authors are in the branch already.
        fixture.edit_branch(&[("paper.tex", "eight\n")]);
        let comparison = fixture.review().await;
        fixture
            .pull(&choose(&comparison, &["paper.tex"]))
            .await
            .unwrap();
        fixture
            .fake
            .save_as("Cat", files(&[("paper.tex", "nine\n")]));
        let comparison = fixture.review().await;
        fixture.push(&choose(&comparison, &["paper.tex"])).await;
        assert_eq!(last(), "Cat <Cat@127.0.0.1>\nReviewed transfer");
    }

    #[tokio::test]
    async fn a_copy_belongs_to_one_project() {
        let Some(fixture) = Fixture::new(&[("paper.tex", "one\n")]).await else {
            return;
        };
        let state = fixture.state();
        fixture.copy.create(fixture.fake.link()).unwrap();
        assert_eq!(fixture.state(), state);
        let other = Link::parse("https://app.librepaper.org/docs/other").unwrap();
        assert!(matches!(
            fixture.copy.create(other),
            Err(Error::OtherProject { .. })
        ));
    }

    // ------------------------------------------------------------ simulation

    /// A tiny generator, so that a failure can be run again.
    struct Dice(u64);

    impl Dice {
        fn below(&mut self, limit: usize) -> usize {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            (self.0 % limit as u64) as usize
        }

        fn once_in(&mut self, times: usize) -> bool {
            self.below(times) == 0
        }
    }

    /// Two people at work on the same files of lines no two of which are alike.
    struct World {
        fixture: Fixture,
        dice: Dice,
        /// The files on the branch.
        branch: Files,
        /// Every line that was written, less those an edit replaced or removed
        /// and those a choice between two sides gave up.
        alive: BTreeSet<String>,
        written: usize,
    }

    impl World {
        async fn new(seed: u64) -> Option<World> {
            let mut world = World {
                fixture: Fixture::new(&[]).await?,
                dice: Dice(seed),
                branch: Files::new(),
                alive: BTreeSet::new(),
                written: 0,
            };
            for path in ["a.tex", "b.tex", "chapters/c.tex", "notes.md"] {
                let lines: Vec<String> = (0..12).map(|_| world.line()).collect();
                world.branch.insert(path.into(), lines.join("\n") + "\n");
            }
            let shared: Vec<(&str, &str)> = world
                .branch
                .iter()
                .map(|(path, body)| (path.as_str(), body.as_str()))
                .collect();
            world.fixture.edit_branch(&shared);
            world.fixture.fake.set_current(world.branch.clone());
            assert!(world.fixture.review().await.rows.is_empty());
            Some(world)
        }

        fn line(&mut self) -> String {
            self.written += 1;
            let line = format!("line {}", self.written);
            self.alive.insert(line.clone());
            line
        }

        /// Inserts, removes or replaces one line of one file.
        fn edit(&mut self, files: &mut Files) {
            let at = self.dice.below(files.len());
            let body = files.values_mut().nth(at).unwrap();
            let mut lines: Vec<String> = body.lines().map(str::to_string).collect();
            let at = self.dice.below(lines.len());
            match self.dice.below(3) {
                0 => lines.insert(at, self.line()),
                1 if lines.len() > 3 => {
                    self.alive.remove(&lines.remove(at));
                }
                _ => {
                    self.alive.remove(&lines[at]);
                    lines[at] = self.line();
                }
            }
            *body = lines.join("\n") + "\n";
        }

        fn edit_project(&mut self) {
            let mut files = self.fixture.fake.current();
            self.edit(&mut files);
            self.fixture.fake.set_current(files);
        }

        fn edit_branch(&mut self) {
            let mut files = self.branch.clone();
            self.edit(&mut files);
            let edits: Vec<(&str, &str)> = files
                .iter()
                .map(|(path, body)| (path.as_str(), body.as_str()))
                .collect();
            self.fixture.edit_branch(&edits);
            self.branch = files;
        }

        /// What to transfer: everything, or a part of it at random. A conflict
        /// that goes along is decided for the side it comes from.
        async fn choices(
            &mut self,
            comparison: &BranchComparison,
            direction: FolderDirection,
            everything: bool,
        ) -> BranchOptions {
            let mut options = choose(comparison, &[]);
            for row in &comparison.rows {
                let goes = match row.kind {
                    FolderRowKind::Conflict | FolderRowKind::Combined => true,
                    FolderRowKind::Import => direction == FolderDirection::ToProject,
                    FolderRowKind::Export => direction == FolderDirection::ToTarget,
                    _ => panic!("nobody deletes a file here: {row:?}"),
                };
                if !goes {
                    continue;
                }
                if !everything && self.dice.once_in(3) {
                    options.leave.push(row.path.clone());
                    continue;
                }
                options.paths.push(row.path.clone());
                if row.kind == FolderRowKind::Conflict {
                    let shown = self.fixture.file(comparison, &row.path).await;
                    self.give_up(&shown.merged_text.unwrap(), direction);
                }
            }
            options
        }

        /// Strikes the lines a choice loses: those of the other side between
        /// the markers of an overlap, and no others.
        fn give_up(&mut self, marked: &str, direction: FolderDirection) {
            // Within an overlap, the direction its lines would go in.
            let mut overlap = None;
            let mut kept = BTreeSet::new();
            let mut lost = Vec::new();
            for line in marked.lines() {
                match line {
                    "<<<<<<< LibrePaper" => overlap = Some(FolderDirection::ToTarget),
                    "=======" => overlap = Some(FolderDirection::ToProject),
                    ">>>>>>> Git" => overlap = None,
                    _ if overlap.is_some_and(|side| side != direction) => lost.push(line),
                    _ => {
                        kept.insert(line);
                    }
                }
            }
            for line in lost.into_iter().filter(|line| !kept.contains(line)) {
                self.alive.remove(line);
            }
        }

        async fn pull(&mut self, everything: bool) {
            let comparison = self.fixture.review().await;
            let direction = FolderDirection::ToProject;
            let options = self.choices(&comparison, direction, everything).await;
            if options.paths.is_empty() {
                return;
            }
            match self.dice.below(6) {
                // The change lands and its answer is lost.
                0 if !everything => self.fixture.fake.lose_answer(),
                // The change itself is lost.
                1 if !everything => {
                    let answer = Answer::Reply(502, json!({"error": "nobody there"}));
                    self.fixture.fake.script(vec![answer]);
                }
                _ => return self.fixture.pull(&options).await.unwrap(),
            }
            eprintln!("  without an answer");
            assert!(self.fixture.pull(&options).await.is_err());
            if self.dice.once_in(2) {
                self.edit_project();
            }
            let client = self.fixture.fake.client();
            let outcome = retry(&client, &self.fixture.copy).await.unwrap();
            assert!(outcome.is_some());
        }

        async fn push(&mut self, everything: bool) {
            let comparison = self.fixture.review().await;
            let alive = self.alive.clone();
            let direction = FolderDirection::ToTarget;
            let options = self.choices(&comparison, direction, everything).await;
            if options.paths.is_empty() {
                return;
            }
            let built = self.fixture.commit(&options).await.unwrap();
            let fate = self.dice.below(8);
            if fate == 0 && !everything {
                eprintln!("  never sent");
                self.alive = alive;
                return;
            }
            assert!(self.fixture.send(&built));
            if fate <= 2 && !everything {
                eprintln!("  never confirmed");
            } else {
                confirm(&self.fixture.copy, &built).unwrap();
            }
            for (path, body) in &mut self.branch {
                *body = self.fixture.branch(path).unwrap();
            }
        }

        fn check(&self) {
            let web = self.fixture.fake.current();
            let held: BTreeSet<&str> = web
                .values()
                .chain(self.branch.values())
                .flat_map(|body| body.lines())
                .collect();
            let lost: Vec<&String> = self
                .alive
                .iter()
                .filter(|line| !held.contains(line.as_str()))
                .collect();
            assert!(lost.is_empty(), "nobody gave up {lost:?}");
        }
    }

    #[tokio::test]
    async fn no_line_is_lost_however_edits_and_transfers_interleave() {
        const SEED: u64 = 6_840_156_760_006_070_818;
        const STEPS: usize = 300;
        let seed = std::env::var("LIBREPAPER_SIM_SEED").map_or(SEED, |seed| {
            seed.parse().expect("LIBREPAPER_SIM_SEED is a whole number")
        });
        assert_ne!(seed, 0, "the generator never leaves zero");
        let Some(mut world) = World::new(seed).await else {
            return;
        };
        // The last line printed names the step that failed.
        for step in 0..STEPS {
            let action = world.dice.below(10);
            eprintln!("seed {seed}, step {step}, action {action}");
            match action {
                0..=2 => world.edit_project(),
                3..=5 => world.edit_branch(),
                6 | 7 => world.pull(false).await,
                _ => world.push(false).await,
            }
            world.check();
        }
        eprintln!("seed {seed}, the last pull and push");
        world.pull(true).await;
        world.check();
        world.push(true).await;
        world.check();
        assert_eq!(world.fixture.fake.current(), world.branch);
        world.fixture.assert_equal().await;
    }
}
