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
use serde::Serialize;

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
    /// What the project held at each path when it was reviewed. `None` is a
    /// file it no longer had.
    agreed: BTreeMap<String, Option<FileRecord>>,
    /// The texts those records name, by their hash.
    texts: BTreeMap<String, String>,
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
        let mut state = State::new(link);
        state.bind_directory(&self.dir)?;
        self.store().save(&state)
    }

    fn git(&self) -> Git {
        Git::bare(&self.git_dir())
    }

    fn state(&self) -> Result<State, Error> {
        let mut state = self.store().load()?.ok_or(Error::NotLinked)?;
        state.bind_directory(&self.dir)?;
        Ok(state)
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

    /// Drops the texts no record names. One that stays costs only its room.
    fn prune(&self, state: &State) {
        let pending = state
            .pending
            .iter()
            .flat_map(|pending| pending.upsert_files.values());
        let named: BTreeSet<&str> = state
            .files
            .values()
            .chain(pending)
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
/// alike. Neither side is changed.
pub async fn review(
    client: &Client,
    copy: &BranchCopy,
    tip: Option<&str>,
) -> Result<BranchComparison, Error> {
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
        let combined = clean(&review.merges, path);
        if let Some(text) = options.resolutions.get(path).or(combined) {
            let text = LineEnding::normalise(text).into_owned();
            file.sha = Digest::of(text.as_bytes()).to_hex();
            file.text = Some(text);
        }
    }

    let push = PushOptions {
        message: options.message.clone(),
        author: None,
        exclude: Vec::new(),
        branch: None,
        from_commit: None,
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
        PushOutcome::Refused { .. } => Err(Error::ReviewStale),
        PushOutcome::Suggestion { path } => Err(Error::FolderSuggestion(path)),
    }
}

/// Builds the commit that brings the chosen project files to the branch, on
/// top of `tip`. The caller pushes it, without force, and then calls
/// `confirm`. Files that are not chosen stay as the branch has them.
pub async fn commit(
    client: &Client,
    copy: &BranchCopy,
    tip: Option<&str>,
    options: &BranchOptions,
) -> Result<BuiltCommit, Error> {
    if !options.resolutions.is_empty() {
        return Err(Error::Invalid(
            "a text written by hand goes into the project first".into(),
        ));
    }
    // The history comes before the project, so whoever saves a version in
    // between is credited by the next push instead of by none.
    let (people, newest) = contributors(client, &copy.state()?).await?;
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
        if let Some(combined) = clean(&review.merges, path) {
            record.sha = Digest::of(combined.as_bytes()).to_hex();
            text.clone_from(combined);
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
    Ok(BuiltCommit {
        oid,
        parent: review.tip,
        agreed,
        texts,
        version: newest.filter(|_| !behind),
    })
}

/// Records the agreement once the remote has accepted the push. A commit that
/// went to another branch for review settles nothing: the branch does not have
/// it yet.
pub fn confirm(copy: &BranchCopy, built: &BuiltCommit, onto_branch: bool) -> Result<(), Error> {
    if !onto_branch {
        return Ok(());
    }
    let mut state = copy.state()?;
    for (sha, text) in &built.texts {
        copy.keep(sha, text)?;
    }
    for (path, record) in &built.agreed {
        settle(&mut state, path, record.as_ref());
    }
    state.pulled = state.pulled.max(built.version);
    copy.save(&state)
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
}

/// The merged text of a file whose changes fit together.
fn clean<'a>(merges: &'a BTreeMap<String, Merge>, path: &str) -> Option<&'a String> {
    merges
        .get(path)
        .filter(|merge| merge.conflicts == 0)
        .map(|merge| &merge.text)
}

/// Merges the changes `web` and `branch` made to `base`.
fn merge(git: &Git, web: &str, base: &str, branch: &str) -> Result<Option<Merge>, Error> {
    // Git takes a text with a NUL in it for a binary file and refuses it.
    if [web, base, branch].iter().any(|text| text.contains('\0')) {
        return Ok(None);
    }
    let scratch = tempfile::tempdir().map_err(|error| Error::io(&std::env::temp_dir(), error))?;
    let mut args: Vec<String> = [
        // A person's own style would put the base between the two sides.
        "-c",
        "merge.conflictStyle=merge",
        "merge-file",
        "-p",
        "-L",
        "LibrePaper",
        "-L",
        "base",
        "-L",
        "Git",
    ]
    .map(String::from)
    .to_vec();
    for (name, text) in [("web", web), ("base", base), ("branch", branch)] {
        let file = scratch.path().join(name);
        std::fs::write(&file, text).map_err(|error| Error::io(&file, error))?;
        args.push(file.to_string_lossy().into_owned());
    }
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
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
    Ok(Some(Merge { text, conflicts }))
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
}

impl Review {
    async fn read(client: &Client, copy: &BranchCopy, tip: Option<&str>) -> Result<Self, Error> {
        let state = copy.state()?;
        state.refuse_while_pending()?;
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
        let known: BTreeSet<&String> = known.into_iter().chain(here.files.keys()).collect();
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
        )?;
        Ok(BranchComparison {
            review_token,
            rows,
            empty_target,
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
            let texts = self.web.texts.contains_key(path)
                && branch.is_some_and(|file| file.text.is_some());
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
/// for one side.
fn review_token(
    state: &State,
    rules: &Rules,
    revision: &str,
    tip: Option<&str>,
    merges: &BTreeMap<String, Merge>,
) -> Result<String, Error> {
    fingerprint(&(
        state.to_json()?,
        revision,
        tip,
        merges,
        &rules.text_extensions,
        &rules.asset_extensions,
        rules.max_files,
        rules.max_path,
    ))
}
