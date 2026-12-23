//! Review and apply one direction of a plain-folder transfer.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use librepaper_base::digest::Digest;
use librepaper_base::paths::nfc;
use serde::{Deserialize, Serialize};

use crate::client::Snapshot;
use crate::pull::{
    apply_folder_writes, checked_target, inspect_folder_step, reconcile_scan, recover_folder_step,
    stage_folder_writes, Reconciliation,
};
use crate::push::{PushContext, Transfer};
use crate::walk::{scan, Local, Scan, Unsynced};
use crate::{Client, Error, FileRecord, Kind, PushOptions, PushOutcome, Rules, State, StateStore};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FolderRowKind {
    /// The folder version can be brought into the project.
    Import,
    /// The project version can be copied to the folder.
    Export,
    /// The project no longer has the file.
    DeletedLocal,
    /// The folder no longer has the file.
    DeletedRemote,
    /// Both sides changed the file and the changes fit together. Either
    /// direction carries the merged text. Only a branch has these.
    Combined,
    Conflict,
    Blocked,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct FolderRow {
    pub path: String,
    pub kind: FolderRowKind,
    /// The project holds an accepted copy.
    pub local: bool,
    /// The scan found an eligible copy in the folder.
    pub remote: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// Evidence for carrying a two-sided conflict choice into another review.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub choice_revision: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct FolderComparison {
    pub review_token: String,
    pub rows: Vec<FolderRow>,
    pub empty_target: bool,
    /// Files in the target that are not synced. They are in no transfer, and
    /// the review token does not depend on them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub unsynced: Vec<Unsynced>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FolderDirection {
    ToProject,
    ToTarget,
}

#[derive(Clone, Debug)]
pub struct FolderApplyOptions {
    pub review_token: String,
    pub direction: FolderDirection,
    /// The files to transfer, including conflicts decided for this direction.
    pub paths: Vec<String>,
    /// Conflicts skipped or decided for the other direction.
    pub leave: Vec<String>,
    pub deletions: Vec<String>,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderDiff {
    pub old_text: Option<String>,
    pub new_text: Option<String>,
    pub binary: bool,
    pub too_large: bool,
}

/// Checks the two sides and records any eligible paths already in agreement.
/// Neither side's files nor any unsettled path are changed.
pub async fn review_folder(
    client: &Client,
    dir: &Path,
    store: &dyn StateStore,
) -> Result<FolderComparison, Error> {
    let mut review = FolderReview::read(client, dir, store).await?;
    recover_journal(dir, store)?;
    let previous = review.state.clone();
    agree(
        &mut review.state,
        &review.web,
        &review.disk.here,
        &review.disk.excluded,
    );
    if review.state != previous {
        store.save(&review.state)?;
    }
    review.comparison()
}

/// Reads the two reviewed versions with the project version on the left.
pub async fn folder_diff(
    client: &Client,
    dir: &Path,
    store: &dyn StateStore,
    path: &str,
    review_token: &str,
) -> Result<FolderDiff, Error> {
    let review = FolderReview::read(client, dir, store).await?;
    let comparison = review.approve(review_token)?;
    if !comparison
        .rows
        .iter()
        .any(|row| row.path == path && row.kind != FolderRowKind::Blocked)
    {
        return Err(Error::Invalid(
            "this file is not in the folder comparison".into(),
        ));
    }
    Ok(diff_of(&review.web, &review.disk.here, path))
}

/// The two texts of one file, where they can be shown.
pub(crate) fn diff_of(web: &Snapshot, here: &Scan, path: &str) -> FolderDiff {
    let remote = here.files.get(path);
    let binary = web
        .files
        .get(path)
        .is_some_and(|file| file.kind == Kind::Asset)
        || remote.is_some_and(|file| file.kind == Kind::Asset);
    let old = web.texts.get(path);
    let new = remote.and_then(|file| file.text.as_ref());
    const DIFF_LIMIT: usize = 1024 * 1024;
    let too_large = old
        .into_iter()
        .chain(new)
        .any(|text| text.len() > DIFF_LIMIT);
    let show_text = !binary && !too_large;
    FolderDiff {
        old_text: old.filter(|_| show_text).cloned(),
        new_text: new.filter(|_| show_text).cloned(),
        binary,
        too_large,
    }
}

/// Transfers only the selected files from the reviewed source to its destination.
/// Callers hold the shared folder lock while applying.
pub async fn apply_folder(
    client: &Client,
    dir: &Path,
    store: &dyn StateStore,
    options: &FolderApplyOptions,
) -> Result<(), Error> {
    let mut review = FolderReview::read(client, dir, store).await?;
    let comparison = review.approve(&options.review_token)?;
    let paths = comparison.selection(options)?;
    if paths.is_empty() {
        return Ok(());
    }
    let recheck = || {
        let mut state = load_state(dir, store)?;
        let disk = DiskReview::read(dir, &review.rules, &mut state, &review.web)?;
        let current = disk.token(&state, &review.rules, &review.revision)?;
        if current != options.review_token {
            return Err(Error::ReviewStale);
        }
        Ok(())
    };
    match options.direction {
        FolderDirection::ToProject => {
            check_file_limit(&review.rules, &review.web, &review.disk.here, &paths)?;
            let push = PushOptions {
                message: options.message.clone(),
                author: None,
                branch: None,
            };
            recheck()?;
            recover_journal(dir, store)?;
            // The selected conflict bases come from the reviewed project,
            // while the persisted baseline advances only on acceptance.
            let context = PushContext {
                client,
                dir,
                store,
                options: &push,
            };
            match context
                .send_folder(
                    &mut review.state,
                    &Transfer {
                        found: &review.disk.here,
                        web: &review.web,
                        paths: &paths,
                        revision: &review.revision,
                        agreed: None,
                    },
                    recheck,
                )
                .await?
            {
                PushOutcome::Pushed { .. } | PushOutcome::Nothing => Ok(()),
                PushOutcome::Refused { .. } | PushOutcome::Uncompared { .. } => {
                    Err(Error::ReviewStale)
                }
                PushOutcome::Suggestion { path } => Err(Error::FolderSuggestion(path)),
            }
        }
        FolderDirection::ToTarget => {
            let staged = stage_folder_writes(
                client,
                &review.state.link.slug,
                &review.web,
                &review.disk.here,
                &paths,
            )
            .await?;
            if crate::preview::project_revision(client, &review.state.link).await?
                != review.revision
            {
                return Err(Error::ReviewStale);
            }
            recheck()?;
            recover_journal(dir, store)?;
            apply_folder_writes(
                dir,
                store,
                &mut review.state,
                &review.web,
                &review.disk.here,
                &paths,
                &staged,
            )?;
            Ok(())
        }
    }
}

impl FolderComparison {
    pub(crate) fn selection(&self, options: &FolderApplyOptions) -> Result<Vec<String>, Error> {
        if options.direction == FolderDirection::ToProject && self.empty_target {
            return Err(Error::FolderEmpty);
        }
        let selected: BTreeSet<&str> = options.paths.iter().map(String::as_str).collect();
        let left: BTreeSet<&str> = options.leave.iter().map(String::as_str).collect();
        let conflicts = self
            .rows
            .iter()
            .filter(|row| row.kind == FolderRowKind::Conflict)
            .filter(|row| {
                !selected.contains(row.path.as_str()) && !left.contains(row.path.as_str())
            })
            .map(|row| row.path.clone())
            .collect::<Vec<_>>();
        if !conflicts.is_empty() {
            return Err(Error::FolderConflicts(conflicts));
        }
        let permitted: Vec<&FolderRow> = self
            .rows
            .iter()
            .filter(|row| selected.contains(row.path.as_str()))
            .filter(|row| !left.contains(row.path.as_str()))
            .filter(|row| {
                matches!(
                    (options.direction, row.kind),
                    (_, FolderRowKind::Conflict | FolderRowKind::Combined)
                        | (
                            FolderDirection::ToProject,
                            FolderRowKind::Import | FolderRowKind::DeletedRemote
                        )
                        | (
                            FolderDirection::ToTarget,
                            FolderRowKind::Export | FolderRowKind::DeletedLocal
                        )
                )
            })
            .collect();
        if permitted.len() != selected.len() {
            return Err(Error::ReviewStale);
        }
        let deletes: BTreeSet<&str> = permitted
            .iter()
            .filter(|row| match options.direction {
                FolderDirection::ToProject => !row.remote,
                FolderDirection::ToTarget => !row.local,
            })
            .map(|row| row.path.as_str())
            .collect();
        let approved: BTreeSet<&str> = options.deletions.iter().map(String::as_str).collect();
        if deletes != approved {
            return Err(Error::UnreviewedDeletions(
                deletes
                    .symmetric_difference(&approved)
                    .map(|path| (*path).to_owned())
                    .collect(),
            ));
        }
        Ok(permitted.into_iter().map(|row| row.path.clone()).collect())
    }
}

struct FolderReview {
    dir: PathBuf,
    state: State,
    rules: Rules,
    web: Snapshot,
    revision: String,
    disk: DiskReview,
}

impl FolderReview {
    async fn read(client: &Client, dir: &Path, store: &dyn StateStore) -> Result<Self, Error> {
        let mut state = load_state(dir, store)?;
        let rules = client.rules().await?;
        let (web, revision) = client.head_with_revision(&state.link.slug).await?;
        let disk = DiskReview::read(dir, &rules, &mut state, &web)?;
        Ok(Self {
            dir: dir.to_owned(),
            state,
            rules,
            web,
            revision,
            disk,
        })
    }

    fn comparison(&self) -> Result<FolderComparison, Error> {
        let empty_target = !self.state.files.is_empty() && self.disk.here.files.is_empty();
        let plan = reconcile_scan(
            &self.state,
            &self.disk.here,
            &self.web,
            &self.disk.excluded,
            &[],
            &[],
        );
        let rows = compared_rows(
            plan,
            &self.web,
            &self.disk.here,
            &self.disk.blocked,
            empty_target,
            |_| FolderRowKind::Conflict,
            |path, local, remote| {
                fingerprint(&(
                    self.state.link.project_url(),
                    self.dir.to_string_lossy(),
                    &self.state.directory_identity,
                    self.disk.here.ignore_revision(),
                    path,
                    &local.sha,
                    &remote.raw_sha,
                    remote.disk().map(Path::to_string_lossy),
                ))
            },
        )?;
        Ok(FolderComparison {
            review_token: self.disk.token(&self.state, &self.rules, &self.revision)?,
            rows,
            empty_target,
            unsynced: self.disk.here.unsynced(),
        })
    }

    fn approve(&self, token: &str) -> Result<FolderComparison, Error> {
        let comparison = self.comparison()?;
        if comparison.review_token != token {
            return Err(Error::ReviewStale);
        }
        Ok(comparison)
    }
}

/// The rows of a comparison, in path order. `both_changed` says what a file
/// changed on both sides comes to, and `choice` is the evidence a two-sided
/// conflict carries.
pub(crate) fn compared_rows(
    plan: Reconciliation,
    web: &Snapshot,
    here: &Scan,
    blocked: &BTreeMap<String, String>,
    empty_target: bool,
    both_changed: impl Fn(&str) -> FolderRowKind,
    choice: impl Fn(&str, &FileRecord, &Local) -> Result<String, Error>,
) -> Result<Vec<FolderRow>, Error> {
    let mut rows = BTreeMap::new();
    let mut put = |path: String, kind, reason| {
        let local = web.files.get(&path);
        let remote = here.files.get(&path);
        let choice_revision = match (kind, local, remote) {
            (FolderRowKind::Conflict, Some(local), Some(remote)) => {
                Some(choice(&path, local, remote)?)
            }
            _ => None,
        };
        rows.insert(
            path.clone(),
            FolderRow {
                path,
                kind,
                local: local.is_some(),
                remote: remote.is_some(),
                reason,
                choice_revision,
            },
        );
        Ok::<_, Error>(())
    };
    for path in plan.apply {
        let kind = if web.files.contains_key(&path) {
            FolderRowKind::Export
        } else {
            FolderRowKind::DeletedLocal
        };
        put(path, kind, None)?;
    }
    for path in plan.kept {
        let kind = if here.files.contains_key(&path) {
            FolderRowKind::Import
        } else if empty_target {
            // A missing target can be restored from the project without
            // allowing an empty-folder transfer to delete the project.
            FolderRowKind::Conflict
        } else {
            FolderRowKind::DeletedRemote
        };
        put(path, kind, None)?;
    }
    for path in plan.conflicts {
        let kind = both_changed(&path);
        put(path, kind, None)?;
    }
    for (path, reason) in blocked {
        put(path.clone(), FolderRowKind::Blocked, Some(reason.clone()))?;
    }
    Ok(rows.into_values().collect())
}

/// Refuses a transfer that would leave the project with too many files.
pub(crate) fn check_file_limit(
    rules: &Rules,
    web: &Snapshot,
    here: &Scan,
    paths: &[String],
) -> Result<(), Error> {
    let added = paths
        .iter()
        .filter(|path| !web.files.contains_key(*path))
        .count();
    let deleted = paths
        .iter()
        .filter(|path| !here.files.contains_key(*path))
        .count();
    if added > deleted && web.files.len() + added - deleted > rules.max_files {
        return Err(Error::Rules(format!(
            "the project can hold at most {} files",
            rules.max_files
        )));
    }
    Ok(())
}

/// One name for everything in `inputs`.
pub(crate) fn fingerprint(inputs: &impl Serialize) -> Result<String, Error> {
    let bytes = serde_json::to_vec(inputs).map_err(|error| Error::State(error.to_string()))?;
    Ok(Digest::of(&bytes).to_hex())
}

fn load_state(dir: &Path, store: &dyn StateStore) -> Result<State, Error> {
    if store.repository().is_some() {
        return Err(Error::Invalid("folder sync needs a plain folder".into()));
    }
    let mut state = store.load()?.ok_or(Error::NotLinked)?;
    state.refuse_while_pending()?;
    state.bind_directory(dir)?;
    inspect_folder_step(dir, &mut state)?;
    Ok(state)
}

fn recover_journal(dir: &Path, store: &dyn StateStore) -> Result<(), Error> {
    let mut state = store.load()?.ok_or(Error::NotLinked)?;
    state.bind_directory(dir)?;
    recover_folder_step(dir, store, &mut state)
}

struct DiskReview {
    here: Scan,
    excluded: BTreeSet<String>,
    blocked: BTreeMap<String, String>,
}

impl DiskReview {
    fn read(dir: &Path, rules: &Rules, state: &mut State, web: &Snapshot) -> Result<Self, Error> {
        let here = scan(dir, rules, None)?;
        state.trust_legacy(|path, record| here.holds(path, record));
        let known: BTreeSet<&String> = state
            .files
            .keys()
            .chain(&state.uncertain)
            .chain(web.files.keys())
            .chain(here.files.keys())
            .collect();
        let mut excluded = here.unavailable(dir, known.iter().copied());
        let agreed_case_names: BTreeSet<String> =
            here.files
                .iter()
                .filter(|(path, file)| {
                    !excluded.contains(*path)
                        && web.files.get(*path).is_some_and(|record| {
                            record.kind == file.kind && record.sha == file.sha
                        })
                })
                .map(|(path, _)| path.to_lowercase())
                .collect();
        let blocked = blocked_paths(
            rules,
            web,
            &here,
            known,
            &mut excluded,
            // On a case-insensitive volume the old spelling can still
            // resolve to the newly agreed file. Check directory entries.
            |path| {
                agreed_case_names.contains(&path.to_lowercase())
                    && checked_target(dir, path).is_ok()
                    && missing_spelling(dir, path).unwrap_or(false)
            },
            |path, unread| {
                if unread {
                    return Some(format!("{path} could not be read as a folder file"));
                }
                checked_target(dir, path)
                    .err()
                    .map(|error| error.to_string())
            },
        );
        Ok(Self {
            here,
            excluded,
            blocked,
        })
    }

    fn token(&self, state: &State, rules: &Rules, project: &str) -> Result<String, Error> {
        let folder = self
            .here
            .files
            .iter()
            .map(|(path, file)| (path, file.disk().map(Path::to_string_lossy), &file.raw_sha))
            .collect::<Vec<_>>();
        fingerprint(&(
            state.to_json()?,
            project,
            folder,
            self.here.ignore_revision(),
            &self.excluded,
            &self.blocked,
            &rules.text_extensions,
            &rules.asset_extensions,
            rules.max_files,
            rules.max_path,
        ))
    }
}

/// Finds the known paths no transfer may touch and why, and adds them to
/// `excluded`. `renamed` says whether a path the scan could not read is only
/// the old spelling of a file agreed on since. `refused` gives the target's
/// own reason, told whether the scan found the path but could not read it.
pub(crate) fn blocked_paths(
    rules: &Rules,
    web: &Snapshot,
    here: &Scan,
    known: BTreeSet<&String>,
    excluded: &mut BTreeSet<String>,
    renamed: impl Fn(&str) -> bool,
    refused: impl Fn(&str, bool) -> Option<String>,
) -> BTreeMap<String, String> {
    let mut blocked = BTreeMap::new();
    let mut case_names = BTreeMap::new();
    for path in known {
        if here.excludes(path) {
            continue;
        }
        let live = web.files.contains_key(path) || here.files.contains_key(path);
        if !live && excluded.contains(path) && renamed(path) {
            excluded.remove(path);
            continue;
        }
        let reason = match rules.check(path) {
            Err(reason) if rules.kind_of(path).is_some() => Some(reason),
            Err(_) => {
                excluded.insert(path.clone());
                continue;
            }
            Ok(kind)
                if web
                    .files
                    .get(path)
                    .is_some_and(|record| record.kind != kind) =>
            {
                Some(format!("{path} has an incompatible project file type"))
            }
            Ok(_) => refused(path, excluded.contains(path)),
        };
        if let Some(reason) = reason {
            blocked.insert(path.clone(), reason);
        }
        // An absent baseline entry can outlive a case-only rename.
        if !live && !excluded.contains(path) {
            continue;
        }
        if let Some(other) = case_names.insert(path.to_lowercase(), path) {
            blocked.insert(
                other.clone(),
                format!("{other} differs from {path} only by case"),
            );
            blocked.insert(
                path.clone(),
                format!("{path} differs from {other} only by case"),
            );
        }
    }
    excluded.extend(blocked.keys().cloned());
    blocked
}

/// Records the files both sides hold alike as agreed, and forgets those
/// neither side has any more.
pub(crate) fn agree(state: &mut State, web: &Snapshot, here: &Scan, excluded: &BTreeSet<String>) {
    for (path, file) in &here.files {
        if excluded.contains(path) {
            continue;
        }
        if let Some(record) = web
            .files
            .get(path)
            .filter(|record| record.kind == file.kind && record.sha == file.sha)
        {
            state.files.insert(path.clone(), record.clone());
            state.synced.insert(path.clone());
            state.uncertain.remove(path);
        }
    }
    let keep = |path: &String| {
        excluded.contains(path) || web.files.contains_key(path) || here.files.contains_key(path)
    };
    state.files.retain(|path, _| keep(path));
    state.uncertain.retain(keep);
}

fn missing_spelling(dir: &Path, path: &str) -> std::io::Result<bool> {
    let mut parent = dir.to_path_buf();
    for part in path.split('/') {
        let mut matching = None;
        for entry in std::fs::read_dir(&parent)? {
            let entry = entry?;
            if entry
                .file_name()
                .to_str()
                .is_some_and(|name| nfc(name) == part)
            {
                if matching.is_some() {
                    return Ok(false);
                }
                matching = Some(entry.path());
            }
        }
        let Some(entry) = matching else {
            return Ok(true);
        };
        parent = entry;
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::fake::{files, Fake};
    use crate::FileStore;

    struct Fixture {
        fake: Fake,
        dir: tempfile::TempDir,
        _home: tempfile::TempDir,
        store: FileStore,
    }

    impl Fixture {
        async fn new(shared: &[(&str, &str)]) -> Self {
            let fake = Fake::start().await;
            let dir = tempfile::tempdir().unwrap();
            let home = tempfile::tempdir().unwrap();
            let store = FileStore::for_dir(home.path(), dir.path());
            store.save(&State::new(fake.link())).unwrap();
            for (path, body) in shared {
                fs::write(dir.path().join(path), body).unwrap();
            }
            fake.set_current(files(shared));
            Self {
                fake,
                dir,
                _home: home,
                store,
            }
        }

        async fn check(&self) -> FolderComparison {
            review_folder(&self.fake.client(), self.dir.path(), &self.store)
                .await
                .unwrap()
        }

        async fn apply(&self, options: &FolderApplyOptions) -> Result<(), Error> {
            apply_folder(&self.fake.client(), self.dir.path(), &self.store, options).await
        }

        fn put(&self, path: &str, body: &str) {
            fs::write(self.dir.path().join(path), body).unwrap();
        }

        fn remove(&self, path: &str) {
            fs::remove_file(self.dir.path().join(path)).unwrap();
        }

        fn read(&self, path: &str) -> String {
            fs::read_to_string(self.dir.path().join(path)).unwrap()
        }
    }

    fn options(
        comparison: &FolderComparison,
        direction: FolderDirection,
        paths: &[&str],
        leave: &[&str],
        deletions: &[&str],
    ) -> FolderApplyOptions {
        let owned = |strings: &[&str]| strings.iter().map(|path| (*path).to_owned()).collect();
        FolderApplyOptions {
            review_token: comparison.review_token.clone(),
            direction,
            paths: owned(paths),
            leave: owned(leave),
            deletions: owned(deletions),
            message: "Reviewed transfer".into(),
        }
    }

    #[tokio::test]
    async fn comparison_does_not_save_and_check_records_equal_files() {
        let fixture = Fixture::new(&[("same.tex", "same\n")]).await;
        let before = fixture.store.load().unwrap().unwrap();
        let comparison =
            FolderReview::read(&fixture.fake.client(), fixture.dir.path(), &fixture.store)
                .await
                .unwrap()
                .comparison()
                .unwrap();
        assert!(comparison.rows.is_empty());
        assert_eq!(fixture.store.load().unwrap().unwrap(), before);
        assert!(fixture.check().await.rows.is_empty());
        assert!(fixture
            .store
            .load()
            .unwrap()
            .unwrap()
            .files
            .contains_key("same.tex"));

        fixture
            .fake
            .set_current(files(&[("same.tex", "edited on the web\n")]));
        let moved = fixture.check().await;
        assert_eq!(moved.rows[0].kind, FolderRowKind::Export);
        let diff = folder_diff(
            &fixture.fake.client(),
            fixture.dir.path(),
            &fixture.store,
            "same.tex",
            &moved.review_token,
        )
        .await
        .unwrap();
        assert_eq!(diff.old_text.as_deref(), Some("edited on the web\n"));
        assert_eq!(diff.new_text.as_deref(), Some("same\n"));
    }

    #[tokio::test]
    async fn case_only_rename_recovers_when_both_sides_use_the_new_spelling() {
        let fixture = Fixture::new(&[("Paper.tex", "original\n")]).await;
        fixture.check().await;
        fixture.remove("Paper.tex");
        fixture.put("paper.tex", "original\n");

        let comparison = fixture.check().await;
        assert_eq!(comparison.rows.len(), 2);
        assert!(comparison
            .rows
            .iter()
            .all(|row| row.kind == FolderRowKind::Blocked));

        fixture
            .fake
            .set_current(files(&[("paper.tex", "original\n")]));
        let comparison = fixture.check().await;
        assert!(comparison.rows.is_empty());
        let state = fixture.store.load().unwrap().unwrap();
        assert!(state.files.contains_key("paper.tex"));
        assert!(!state.files.contains_key("Paper.tex"));
        assert_eq!(fixture.read("paper.tex"), "original\n");
        assert!(fixture.fake.posted().is_empty());
    }

    #[tokio::test]
    async fn each_side_and_ignore_rules_invalidate_an_approval() {
        let fixture = Fixture::new(&[]).await;
        fixture.put("paper.tex", "before\n");
        let comparison = fixture.check().await;
        let apply = options(
            &comparison,
            FolderDirection::ToProject,
            &["paper.tex"],
            &[],
            &[],
        );

        fixture.put("paper.tex", "after\n");
        assert!(matches!(
            fixture.apply(&apply).await,
            Err(Error::ReviewStale)
        ));
        fixture.put("paper.tex", "before\n");
        fixture.fake.set_current(files(&[("other.tex", "web\n")]));
        assert!(matches!(
            fixture.apply(&apply).await,
            Err(Error::ReviewStale)
        ));
        fixture.fake.set_current(files(&[]));

        // Even when no file would be excluded, the rules changed after review.
        fixture.put(".librepaperignore", "# changed\n");
        assert!(matches!(
            fixture.apply(&apply).await,
            Err(Error::ReviewStale)
        ));
        assert!(fixture.fake.posted().is_empty());
        assert!(fixture.store.load().unwrap().unwrap().files.is_empty());
    }

    #[tokio::test]
    async fn pulling_selected_folder_changes_conditions_conflicts_and_excludes_sibling_changes() {
        let fixture = Fixture::new(&[
            ("chosen.tex", "original\n"),
            ("skipped.tex", "original\n"),
            ("opposite.tex", "original\n"),
            ("gone.tex", "gone\n"),
            ("moved.tex", "moved\n"),
        ])
        .await;
        fixture.check().await;
        let baseline = fixture.store.load().unwrap().unwrap();
        fixture.put("chosen.tex", "folder chosen\n");
        fixture.put("skipped.tex", "folder skipped\n");
        fixture.remove("gone.tex");
        fixture.remove("moved.tex");
        fixture.put("renamed.tex", "moved\n");
        fixture.fake.set_current(files(&[
            ("chosen.tex", "web chosen\n"),
            ("skipped.tex", "web skipped\n"),
            ("opposite.tex", "web only\n"),
            ("gone.tex", "gone\n"),
            ("moved.tex", "web moved\n"),
        ]));
        fixture.fake.set_after_push(files(&[
            ("chosen.tex", "folder chosen\n"),
            ("skipped.tex", "web skipped\n"),
            ("opposite.tex", "web only\n"),
            ("moved.tex", "web moved\n"),
        ]));
        let comparison = fixture.check().await;
        let mut apply = options(
            &comparison,
            FolderDirection::ToProject,
            &["chosen.tex", "gone.tex"],
            &[],
            &[],
        );
        assert!(matches!(
            fixture.apply(&apply).await,
            Err(Error::FolderConflicts(_))
        ));
        apply.leave = vec!["skipped.tex".into(), "moved.tex".into()];
        assert!(matches!(
            fixture.apply(&apply).await,
            Err(Error::UnreviewedDeletions(_))
        ));
        apply.deletions = vec!["gone.tex".into()];
        fixture.apply(&apply).await.unwrap();

        let posted = fixture.fake.posted();
        assert_eq!(posted.len(), 1);
        let sent = &posted[0]["change"];
        assert_eq!(sent["dependencies"][0]["path"], "chosen.tex");
        assert_eq!(
            sent["dependencies"][0]["file_hash"],
            Digest::of(b"web chosen\n").to_hex()
        );
        assert_eq!(sent["delete"][0]["path"], "gone.tex");
        assert_eq!(sent["delete"].as_array().unwrap().len(), 1);
        assert!(sent["create"].as_array().unwrap().is_empty());
        assert!(sent.get("rename_checked").is_none());
        for path in ["opposite.tex", "skipped.tex", "moved.tex"] {
            assert_eq!(
                fixture.store.load().unwrap().unwrap().files[path],
                baseline.files[path]
            );
        }
        assert_eq!(fixture.read("opposite.tex"), "original\n");
        assert_eq!(fixture.read("skipped.tex"), "folder skipped\n");
        assert_eq!(fixture.read("renamed.tex"), "moved\n");
        assert!(!fixture.dir.path().join("moved.tex").exists());
    }

    #[tokio::test]
    async fn pushing_to_the_folder_only_writes_selected_files_and_requires_deletion_approval() {
        let fixture = Fixture::new(&[
            ("gone.tex", "gone\n"),
            ("conflict.tex", "original\n"),
            ("ours.tex", "original\n"),
            ("unselected.tex", "original\n"),
            ("ignored.tex", "original\n"),
        ])
        .await;
        fixture.check().await;
        fixture.put("conflict.tex", "folder edits\r\n");
        fixture.put("ours.tex", "folder only\n");
        fixture.put(".librepaperignore", "ignored.tex\n");
        fixture.fake.set_current(files(&[
            ("conflict.tex", "web edits\n"),
            ("ours.tex", "original\n"),
            ("unselected.tex", "web only\n"),
        ]));
        let comparison = fixture.check().await;
        assert!(!comparison.rows.iter().any(|row| row.path == "ignored.tex"));
        let mut apply = options(
            &comparison,
            FolderDirection::ToTarget,
            &["conflict.tex", "gone.tex"],
            &[],
            &[],
        );
        assert!(matches!(
            fixture.apply(&apply).await,
            Err(Error::UnreviewedDeletions(_))
        ));
        assert_eq!(fixture.read("gone.tex"), "gone\n");
        apply.deletions = vec!["gone.tex".into()];
        fixture.apply(&apply).await.unwrap();

        assert!(!fixture.dir.path().join("gone.tex").exists());
        assert_eq!(fixture.read("conflict.tex"), "web edits\r\n");
        assert_eq!(fixture.read("ours.tex"), "folder only\n");
        assert_eq!(fixture.read("unselected.tex"), "original\n");
        assert_eq!(fixture.read("ignored.tex"), "original\n");
        assert!(fixture.fake.posted().is_empty());
    }

    #[tokio::test]
    async fn an_empty_previously_synced_folder_can_be_restored_but_cannot_delete_the_project() {
        let fixture = Fixture::new(&[("paper.tex", "original\n")]).await;
        fixture.check().await;
        fixture.remove("paper.tex");
        let comparison = fixture.check().await;
        assert!(comparison.empty_target);
        assert_eq!(comparison.rows[0].kind, FolderRowKind::Conflict);
        let pull = options(
            &comparison,
            FolderDirection::ToProject,
            &["paper.tex"],
            &[],
            &["paper.tex"],
        );
        assert!(matches!(
            fixture.apply(&pull).await,
            Err(Error::FolderEmpty)
        ));
        let push = options(
            &comparison,
            FolderDirection::ToTarget,
            &["paper.tex"],
            &[],
            &[],
        );
        fixture.apply(&push).await.unwrap();
        assert_eq!(fixture.read("paper.tex"), "original\n");
        assert!(fixture.fake.posted().is_empty());
    }
}
