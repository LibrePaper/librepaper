//! What a directory remembers about its project, and where that is kept: in a
//! git repository, a blob under `refs/librepaper/state`, so a runner can push
//! and fetch it; elsewhere, a file in the user's state home.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use librepaper_base::digest::Digest;
use serde::{Deserialize, Serialize};
use url::Url;

use crate::files::FileRecord;
use crate::git::Git;
use crate::link::Link;
use crate::Error;

/// A version this directory pushed, and the commit that held it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pushed {
    /// The sha of the label the push wrote.
    pub label: String,
    /// `HEAD` when the push ran, in a repository.
    pub commit: Option<String>,
}

/// A web version fetched into `refs/librepaper/main` and not yet merged into
/// the branch. Its hashes become `files` once git has merged it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Fetched {
    pub commit: String,
    pub files: BTreeMap<String, FileRecord>,
}

/// A web push saved before it is posted, so a retry after a lost answer sends
/// the same request under the same key and applies the effects recorded here,
/// never ones read again from a working tree that has moved on.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingPush {
    /// The operation key the request was first sent with.
    pub request_key: String,
    /// A nonsecret fingerprint of the principal that sent it.
    pub actor: String,
    /// The source-change request body, as posted.
    pub request: serde_json::Value,
    /// Paths and records `files` takes once the push is accepted.
    #[serde(default)]
    pub upsert_files: BTreeMap<String, FileRecord>,
    /// Paths `files` drops once the push is accepted.
    #[serde(default)]
    pub deleted_paths: Vec<String>,
    /// `HEAD` when the push was planned, in a repository.
    #[serde(default)]
    pub commit: Option<String>,
}

/// Intent saved before a plain-folder operation changes one path.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct FolderStep {
    pub path: String,
    /// The original local spelling, which may differ from the project path.
    pub relative: String,
    pub before: Option<String>,
    pub after: Option<String>,
    pub record: Option<FileRecord>,
}

/// One record per working directory.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct State {
    pub link: Link,
    /// The history sequence of the newest version taken in.
    pub pulled: Option<i64>,
    /// The commit that stands for the last version pulled or pushed.
    pub head: Option<String>,
    /// The hash of every synced path as the working tree last agreed with the
    /// project: after a pull or a push, and after git merged a fetch.
    pub files: BTreeMap<String, FileRecord>,
    /// Versions this directory pushed, until a pull has met them again.
    pub pushed: Vec<Pushed>,
    pub fetched: Option<Fetched>,
    /// Every path this directory has ever synced, so one the web later drops
    /// is dropped from the chain's tree too.
    pub synced: BTreeSet<String>,
    /// In a repository, the one branch this state syncs. `None` until a
    /// transfer binds it explicitly.
    pub branch: Option<String>,
    /// The project's head identity when its files were last read or written.
    pub web_head: Option<String>,
    /// A web push posted and not yet known to have been settled.
    pub pending: Option<PendingPush>,
    /// Identity of the directory bound to this state. Detects a folder
    /// removed and recreated at the same pathname.
    pub directory_identity: Option<String>,
    /// Paths that need a fresh comparison before they can be sent again.
    pub(crate) uncertain: BTreeSet<String>,
    /// The paths in `uncertain` only because an earlier client wrote their
    /// record. Such a record is trusted once the file it names is seen to
    /// hold exactly the recorded contents.
    pub(crate) legacy: BTreeSet<String>,
    /// Paths whose comparison can be trusted once the fetched commit merges.
    pub(crate) fetched_resolves: BTreeSet<String>,
    pub(crate) folder_step: Option<FolderStep>,
}

/// The state file's shape: the link flattened beside the rest.
#[derive(Serialize, Deserialize)]
struct Record {
    site: String,
    slug: String,
    pulled: Option<i64>,
    head: Option<String>,
    #[serde(default)]
    files: BTreeMap<String, FileRecord>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pushed: Vec<Pushed>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    fetched: Option<Fetched>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    synced: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    web_head: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending: Option<PendingPush>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    directory_identity: Option<String>,
    #[serde(default)]
    agreement_format: u32,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    uncertain: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    legacy: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    fetched_resolves: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    folder_step: Option<FolderStep>,
}

impl State {
    /// A directory just linked: nothing pulled, nothing recorded.
    pub fn new(link: Link) -> State {
        State {
            link,
            pulled: None,
            head: None,
            files: BTreeMap::new(),
            pushed: Vec::new(),
            fetched: None,
            synced: BTreeSet::new(),
            branch: None,
            web_head: None,
            pending: None,
            directory_identity: None,
            uncertain: BTreeSet::new(),
            legacy: BTreeSet::new(),
            fetched_resolves: BTreeSet::new(),
            folder_step: None,
        }
    }

    /// Stops a caller that would move the baseline while a web push is
    /// waiting to be settled.
    pub fn refuse_while_pending(&self) -> Result<(), Error> {
        match self.pending {
            Some(_) => Err(Error::PendingPush),
            None => Ok(()),
        }
    }

    /// Whether a plain-folder write still needs to be reconciled.
    pub fn has_unfinished_folder_write(&self) -> bool {
        self.folder_step.is_some()
    }

    /// Binds unbound state to this directory or rejects a replacement. An
    /// identity an earlier client wrote is rewritten in the present format.
    pub fn bind_directory(&mut self, dir: &Path) -> Result<(), Error> {
        if let Some(previous) = &self.directory_identity {
            if !same_directory(previous, dir)? {
                return Err(Error::ReplacedDirectory);
            }
        }
        self.directory_identity = Some(directory_identity(dir)?);
        Ok(())
    }

    /// Binds the state to the directory now at its path, on the person's
    /// explicit choice. Nothing recorded is taken as agreed any more, so each
    /// path is compared again and none is overwritten or deleted on the
    /// strength of the old record.
    fn rebind(&mut self, dir: &Path) -> Result<(), Error> {
        self.refuse_while_pending()?;
        self.directory_identity = Some(directory_identity(dir)?);
        let mut paths: BTreeSet<String> = self.files.keys().chain(&self.synced).cloned().collect();
        if let Some(fetched) = &self.fetched {
            paths.extend(fetched.files.keys().cloned());
        }
        // The journal describes a write to the folder that was replaced.
        paths.extend(self.folder_step.take().map(|step| step.path));
        self.mark_uncertain(paths);
        self.fetched_resolves.clear();
        self.web_head = None;
        Ok(())
    }

    /// Requires a fresh comparison of these paths, for a reason that seeing
    /// the recorded contents again does not answer.
    pub(crate) fn mark_uncertain(&mut self, paths: impl IntoIterator<Item = String>) {
        for path in paths {
            self.legacy.remove(&path);
            self.uncertain.insert(path);
        }
    }

    /// Trusts the record an earlier client wrote for each path where `holds`
    /// finds exactly the recorded contents. A path a pending fetch records
    /// differently waits until the fetch is merged.
    pub(crate) fn trust_legacy(&mut self, holds: impl Fn(&str, &FileRecord) -> bool) {
        let trusted: Vec<String> = self
            .legacy
            .iter()
            .filter(|path| {
                self.files.get(*path).is_some_and(|record| {
                    self.fetched
                        .as_ref()
                        .is_none_or(|fetched| fetched.files.get(*path) == Some(record))
                        && holds(path, record)
                })
            })
            .cloned()
            .collect();
        for path in trusted {
            self.legacy.remove(&path);
            self.uncertain.remove(&path);
        }
    }

    /// Checks the checkout against the branch this state syncs and the one the
    /// caller asked for, and binds the branch when none is bound yet. Returns
    /// whether it bound one just now. The binding is held in memory, so the
    /// caller saves the state when this is true. A plain folder has no branch,
    /// and never switches one.
    pub(crate) fn pin_branch(
        &mut self,
        repository: Option<&Path>,
        requested: Option<&str>,
    ) -> Result<bool, Error> {
        let Some(root) = repository else {
            return match requested {
                Some(_) => Err(Error::BranchNeedsRepository),
                None => Ok(false),
            };
        };
        let checked_out = Git::at(root).branch()?;
        let bound = self.branch.clone();
        match (bound.as_deref(), requested) {
            (None, None) => Err(Error::BranchUnbound { checked_out }),
            (None, Some(requested)) if requested != checked_out => Err(Error::BranchMismatch {
                expected: requested.to_string(),
                checked_out,
            }),
            (None, Some(requested)) => {
                self.branch = Some(requested.to_string());
                Ok(true)
            }
            (Some(bound), Some(requested)) if bound != requested => Err(Error::BranchRebind {
                bound: bound.to_string(),
                requested: requested.to_string(),
            }),
            (Some(bound), _) if bound != checked_out => Err(Error::BranchMismatch {
                expected: bound.to_string(),
                checked_out,
            }),
            (Some(_), _) => Ok(false),
        }
    }

    pub fn to_json(&self) -> Result<Vec<u8>, Error> {
        let record = Record {
            site: self.link.origin(),
            slug: self.link.slug.clone(),
            pulled: self.pulled,
            head: self.head.clone(),
            files: self.files.clone(),
            pushed: self.pushed.clone(),
            fetched: self.fetched.clone(),
            synced: self.synced.clone(),
            branch: self.branch.clone(),
            web_head: self.web_head.clone(),
            pending: self.pending.clone(),
            directory_identity: self.directory_identity.clone(),
            agreement_format: 1,
            uncertain: self.uncertain.clone(),
            legacy: self.legacy.intersection(&self.uncertain).cloned().collect(),
            fetched_resolves: self.fetched_resolves.clone(),
            folder_step: self.folder_step.clone(),
        };
        serde_json::to_vec_pretty(&record).map_err(|error| Error::State(error.to_string()))
    }

    pub fn from_json(bytes: &[u8]) -> Result<State, Error> {
        let mut record: Record = serde_json::from_slice(bytes)
            .map_err(|error| Error::State(format!("the record is unreadable: {error}")))?;
        let site = Url::parse(&record.site)
            .map_err(|error| Error::State(format!("the recorded site is unreadable: {error}")))?;
        if record.agreement_format == 0 {
            // Earlier clients could record the project version of a skipped
            // file. Keep it as historical context until the next comparison.
            record.legacy.extend(record.files.keys().cloned());
            if let Some(fetched) = &record.fetched {
                record.legacy.extend(fetched.files.keys().cloned());
            }
            record.uncertain.extend(record.legacy.iter().cloned());
        }
        Ok(State {
            link: Link::at(&site, record.slug),
            pulled: record.pulled,
            head: record.head,
            files: record.files,
            pushed: record.pushed,
            fetched: record.fetched,
            synced: record.synced,
            branch: record.branch,
            web_head: record.web_head,
            pending: record.pending,
            directory_identity: record.directory_identity,
            uncertain: record.uncertain,
            legacy: record.legacy,
            fetched_resolves: record.fetched_resolves,
            folder_step: record.folder_step,
        })
    }
}

/// Identifies a directory independently of whether it has been linked. The
/// device number is left out: a remount or a reboot can change it.
pub fn directory_identity(dir: &Path) -> Result<String, Error> {
    let (canonical, metadata) = inspect_directory(dir)?;
    let created =
        metadata
            .created()
            .ok()
            .map(|time| match time.duration_since(std::time::UNIX_EPOCH) {
                Ok(since) => since.as_nanos().to_string(),
                Err(before) => format!("-{}", before.duration().as_nanos()),
            });
    let created = created.unwrap_or_default();
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        let _ = canonical;
        format!("v2:{}:{created}", metadata.ino())
    };
    #[cfg(not(unix))]
    let identity = format!("v2:{}:{created}", canonical.display());
    Ok(identity)
}

/// Whether `dir` is still the directory `recorded` identifies. Earlier
/// clients wrote the device number first on Unix, and the creation time as
/// Rust's debug text.
pub fn same_directory(recorded: &str, dir: &Path) -> Result<bool, Error> {
    if recorded == directory_identity(dir)? {
        return Ok(true);
    }
    let (canonical, metadata) = inspect_directory(dir)?;
    let created = metadata.created().ok();
    #[cfg(unix)]
    let same = {
        use std::os::unix::fs::MetadataExt;
        let _ = canonical;
        let expected = format!("{}:{created:?}", metadata.ino());
        recorded
            .split_once(':')
            .is_some_and(|(_device, rest)| rest == expected)
    };
    #[cfg(not(unix))]
    let same = recorded == format!("{}:{created:?}", canonical.display());
    Ok(same)
}

fn inspect_directory(dir: &Path) -> Result<(PathBuf, std::fs::Metadata), Error> {
    let canonical = std::fs::canonicalize(dir).map_err(|error| Error::io(dir, error))?;
    let metadata = std::fs::metadata(&canonical).map_err(|error| Error::io(&canonical, error))?;
    Ok((canonical, metadata))
}

/// Binds a plain folder's state to a folder that replaced the one it was bound
/// to, on the person's explicit choice. Answers whether it did: a repository,
/// an unlinked folder and the folder already bound are left as they are.
/// Refused while a push is pending, which must be settled first.
pub fn rebind_folder(dir: &Path, store: &dyn StateStore) -> Result<bool, Error> {
    if !store.binds_directory() {
        return Ok(false);
    }
    let Some(mut state) = store.load()? else {
        return Ok(false);
    };
    match state.bind_directory(dir) {
        Ok(()) => Ok(false),
        Err(Error::ReplacedDirectory) => {
            state.rebind(dir)?;
            store.save(&state)?;
            Ok(true)
        }
        Err(error) => Err(error),
    }
}

/// Where one directory's state is kept.
pub trait StateStore: Send + Sync {
    fn load(&self) -> Result<Option<State>, Error>;
    fn save(&self, state: &State) -> Result<(), Error>;
    /// Saves the state that describes a fetched commit. Stores without git
    /// refs save it as ordinary state; the ref store overrides this to advance
    /// the fetched commit and state in one ref transaction.
    fn save_fetch(&self, state: &State) -> Result<(), Error> {
        self.save(state)
    }
    fn clear(&self) -> Result<(), Error>;

    /// The top of the git work tree the state lives in. `pull` and `push`
    /// work through git when this is `Some` and on plain files otherwise.
    fn repository(&self) -> Option<&Path> {
        None
    }

    /// Whether the state belongs to one folder a person owns, and so is bound
    /// to that folder's identity.
    fn binds_directory(&self) -> bool {
        self.repository().is_none()
    }
}

/// The branch a repository's work tree is on, which may have no commit yet.
/// Detached HEAD is an error.
pub fn current_branch(dir: &Path) -> Result<String, Error> {
    Git::at(dir).branch()
}

const STATE_REF: &str = "refs/librepaper/state";

/// The state as a blob that `refs/librepaper/state` points at.
pub struct GitRefStore {
    git: Git,
}

impl GitRefStore {
    /// The store for `dir` when it is the top level of a git work tree.
    pub fn open(dir: &Path) -> Option<GitRefStore> {
        Git::toplevel(dir).map(|git| GitRefStore { git })
    }
}

impl StateStore for GitRefStore {
    fn load(&self) -> Result<Option<State>, Error> {
        if !self
            .git
            .succeeds(&["rev-parse", "--verify", "--quiet", STATE_REF])
        {
            return Ok(None);
        }
        let bytes = self.git.read(&["cat-file", "blob", STATE_REF])?;
        State::from_json(&bytes).map(Some)
    }

    fn save(&self, state: &State) -> Result<(), Error> {
        let json = state.to_json()?;
        let blob = self
            .git
            .text(&["hash-object", "-w", "--stdin"], Some(&json), &[])?;
        self.git
            .run(&["update-ref", STATE_REF, blob.as_str()], None, &[])?;
        Ok(())
    }

    fn save_fetch(&self, state: &State) -> Result<(), Error> {
        let fetched = state
            .fetched
            .as_ref()
            .ok_or_else(|| Error::State("a fetched ref has no saved fetch state".into()))?;
        let json = state.to_json()?;
        let blob = self
            .git
            .text(&["hash-object", "-w", "--stdin"], Some(&json), &[])?;
        let transaction = format!(
            "start\nupdate {} {}\nupdate {} {}\nprepare\ncommit\n",
            crate::chain::MAIN_REF,
            fetched.commit,
            STATE_REF,
            blob
        );
        self.git.run(
            &["update-ref", "--stdin"],
            Some(transaction.as_bytes()),
            &[],
        )?;
        Ok(())
    }

    fn clear(&self) -> Result<(), Error> {
        if self
            .git
            .succeeds(&["rev-parse", "--verify", "--quiet", STATE_REF])
        {
            self.git.run(&["update-ref", "-d", STATE_REF], None, &[])?;
        }
        Ok(())
    }

    fn repository(&self) -> Option<&Path> {
        Some(self.git.dir())
    }
}

/// The state as a file named by a hash of the directory it belongs to.
pub struct FileStore {
    path: PathBuf,
    binds: bool,
}

impl FileStore {
    /// The store for `dir` under `<state_home>/librepaper/sync`.
    pub fn for_dir(state_home: &Path, dir: &Path) -> FileStore {
        let canonical = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
        Self::for_canonical_dir(state_home, &canonical)
    }

    /// The store that keeps the state at `path` itself, for a copy the app
    /// owns, whose directory is not bound.
    pub(crate) fn at(path: PathBuf) -> FileStore {
        FileStore { path, binds: false }
    }

    /// The store for a previously resolved directory, even if it no longer exists.
    pub fn for_canonical_dir(state_home: &Path, dir: &Path) -> FileStore {
        let key = Digest::of(dir.to_string_lossy().as_bytes()).to_hex();
        FileStore {
            path: state_home
                .join("librepaper")
                .join("sync")
                .join(format!("{key}.json")),
            binds: true,
        }
    }
}

impl StateStore for FileStore {
    fn load(&self) -> Result<Option<State>, Error> {
        match std::fs::read(&self.path) {
            Ok(bytes) => State::from_json(&bytes).map(Some),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(Error::io(&self.path, error)),
        }
    }

    fn save(&self, state: &State) -> Result<(), Error> {
        let json = state.to_json()?;
        librepaper_base::private_files::publish(&self.path, &json, "sync state")
            .map_err(Error::State)
    }

    fn binds_directory(&self) -> bool {
        self.binds
    }

    fn clear(&self) -> Result<(), Error> {
        match std::fs::remove_file(&self.path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(Error::io(&self.path, error)),
        }
    }
}

/// The store a directory should use: git's when it is a repository. A folder
/// linked before it became a repository keeps its link: its state moves from
/// the state home into the repository's refs, where it travels with the
/// repository as it does for every other one. Any error leaves the state where
/// it is and returns git's store.
pub fn store_for(dir: &Path, state_home: &Path) -> Box<dyn StateStore> {
    let Some(store) = GitRefStore::open(dir) else {
        return Box::new(FileStore::for_dir(state_home, dir));
    };
    if let Ok(None) = store.load() {
        let file = FileStore::for_dir(state_home, dir);
        if let Ok(Some(state)) = file.load() {
            if store.save(&state).is_ok() {
                let _ = file.clear();
            }
        }
    }
    Box::new(store)
}

/// The state as read back from the record a v0.0.105 client wrote for it.
#[cfg(test)]
pub(crate) fn as_v0_0_105(state: &State) -> State {
    let mut json: serde_json::Value = serde_json::from_slice(&state.to_json().unwrap()).unwrap();
    json.as_object_mut().unwrap().remove("agreement_format");
    State::from_json(&serde_json::to_vec(&json).unwrap()).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::Kind;
    use crate::git::testing::{commit_all, repository};

    fn sample() -> State {
        let mut state =
            State::new(Link::parse("https://app.librepaper.org/docs/paper-abc").unwrap());
        state.pulled = Some(418);
        state.head = Some("a".repeat(40));
        state.files.insert(
            "intro.tex".into(),
            FileRecord {
                kind: Kind::Text,
                sha: "1".repeat(64),
            },
        );
        state.files.insert(
            "fig/a.png".into(),
            FileRecord {
                kind: Kind::Asset,
                sha: "2".repeat(64),
            },
        );
        state.pushed.push(Pushed {
            label: "label-1".into(),
            commit: Some("b".repeat(40)),
        });
        state
    }

    #[cfg(unix)]
    #[test]
    fn state_refuses_a_directory_recreated_at_the_same_path() {
        let parent = tempfile::tempdir().unwrap();
        let path = parent.path().join("workspace");
        std::fs::create_dir(&path).unwrap();
        let mut state = State::new(Link::parse("https://app.librepaper.org/docs/paper").unwrap());
        state.bind_directory(&path).unwrap();
        std::fs::rename(&path, parent.path().join("old-workspace")).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert!(state.bind_directory(&path).is_err());
    }

    /// The identity an earlier client wrote for `dir`, with these numbers
    /// added to its device and inode.
    #[cfg(unix)]
    fn old_identity(dir: &Path, device: u64, inode: u64) -> String {
        use std::os::unix::fs::MetadataExt;
        let metadata = std::fs::metadata(dir).unwrap();
        format!(
            "{}:{}:{:?}",
            metadata.dev() + device,
            metadata.ino() + inode,
            metadata.created().ok()
        )
    }

    #[cfg(unix)]
    #[test]
    fn an_old_identity_is_accepted_even_when_the_device_number_changed() {
        let dir = tempfile::tempdir().unwrap();
        let current = directory_identity(dir.path()).unwrap();
        for device in [0, 7] {
            let mut state = sample();
            state.directory_identity = Some(old_identity(dir.path(), device, 0));
            state.bind_directory(dir.path()).unwrap();
            assert_eq!(state.directory_identity.as_ref(), Some(&current));
            assert!(state.uncertain.is_empty());
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_identity_holds_the_inode_and_a_number_and_no_device() {
        use std::os::unix::fs::MetadataExt;
        let dir = tempfile::tempdir().unwrap();
        let identity = directory_identity(dir.path()).unwrap();
        let parts: Vec<&str> = identity.split(':').collect();
        let inode = std::fs::metadata(dir.path()).unwrap().ino().to_string();
        assert_eq!(parts[..2], ["v2", inode.as_str()]);
        assert!(
            parts[2].chars().all(|digit| digit.is_ascii_digit()),
            "{identity}"
        );
        assert!(!same_directory(&old_identity(dir.path(), 0, 1), dir.path()).unwrap());
    }

    #[test]
    fn choosing_a_replaced_folder_again_keeps_the_records_and_trusts_none() {
        let parent = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let path = parent.path().join("workspace");
        std::fs::create_dir(&path).unwrap();
        let store = FileStore::for_dir(home.path(), &path);
        let mut state = sample();
        state.legacy = state.files.keys().cloned().collect();
        state.uncertain = state.legacy.clone();
        state.bind_directory(&path).unwrap();
        store.save(&state).unwrap();
        assert!(!rebind_folder(&path, &store).unwrap());

        std::fs::rename(&path, parent.path().join("old-workspace")).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert!(matches!(
            store.load().unwrap().unwrap().bind_directory(&path),
            Err(Error::ReplacedDirectory)
        ));
        assert!(rebind_folder(&path, &store).unwrap());
        let mut rebound = store.load().unwrap().unwrap();
        rebound.bind_directory(&path).unwrap();
        assert_eq!(rebound.files, state.files);
        assert_eq!(rebound.uncertain, state.files.keys().cloned().collect());
        assert!(rebound.legacy.is_empty());
    }

    #[test]
    fn json_follows_the_documented_shape() {
        let json = String::from_utf8(sample().to_json().unwrap()).unwrap();
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(value["site"], "https://app.librepaper.org");
        assert_eq!(value["slug"], "paper-abc");
        assert_eq!(value["pulled"], 418);
        assert_eq!(value["files"]["fig/a.png"]["kind"], "asset");
        assert!(value.get("fetched").is_none());
        assert_eq!(State::from_json(json.as_bytes()).unwrap(), sample());
    }

    #[test]
    fn legacy_records_keep_the_hash_but_require_a_new_comparison() {
        let mut json: serde_json::Value =
            serde_json::from_slice(&sample().to_json().unwrap()).unwrap();
        json.as_object_mut().unwrap().remove("agreement_format");
        let state = State::from_json(&serde_json::to_vec(&json).unwrap()).unwrap();
        assert_eq!(state.files, sample().files);
        assert_eq!(state.uncertain, state.files.keys().cloned().collect());
        assert_eq!(state.legacy, state.uncertain);
        let new = State::from_json(&state.to_json().unwrap()).unwrap();
        assert_eq!(new, state);
    }

    #[test]
    fn a_bare_record_reads_as_an_empty_directory() {
        let state = State::from_json(
            br#"{"site":"https://app.librepaper.org","slug":"paper-abc","pulled":null,"head":null}"#,
        )
        .unwrap();
        assert_eq!(state, State::new(state.link.clone()));
    }

    #[test]
    fn the_file_store_round_trips_and_clears() {
        let home = tempfile::tempdir().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let store = FileStore::for_dir(home.path(), dir.path());
        assert_eq!(store.load().unwrap(), None);
        store.save(&sample()).unwrap();
        assert_eq!(store.load().unwrap(), Some(sample()));
        assert!(home.path().join("librepaper").join("sync").is_dir());
        let other = tempfile::tempdir().unwrap();
        assert_eq!(
            FileStore::for_dir(home.path(), other.path())
                .load()
                .unwrap(),
            None
        );
        store.clear().unwrap();
        store.clear().unwrap();
        assert_eq!(store.load().unwrap(), None);
    }

    #[test]
    fn the_ref_store_round_trips_in_a_repository() {
        let Some((dir, _git)) = repository() else {
            return;
        };
        let store = GitRefStore::open(dir.path()).expect("the temp repository is a work tree");
        assert!(store.repository().is_some());
        assert_eq!(store.load().unwrap(), None);
        store.save(&sample()).unwrap();
        assert_eq!(store.load().unwrap(), Some(sample()));
        let mut changed = sample();
        changed.pulled = Some(419);
        store.save(&changed).unwrap();
        assert_eq!(store.load().unwrap(), Some(changed));
        store.clear().unwrap();
        assert_eq!(store.load().unwrap(), None);
    }

    #[test]
    fn a_fetch_saves_its_main_ref_and_state_in_one_transaction() {
        let Some((dir, git)) = repository() else {
            return;
        };
        std::fs::write(dir.path().join("base.tex"), "base\n").unwrap();
        let commit = commit_all(&git, "Base");
        let store = GitRefStore::open(dir.path()).unwrap();
        let baseline = sample();
        store.save(&baseline).unwrap();

        let mut fetched = baseline.clone();
        fetched.fetched = Some(Fetched {
            commit: "a".repeat(40),
            files: BTreeMap::new(),
        });
        assert!(store.save_fetch(&fetched).is_err());
        assert_eq!(store.load().unwrap(), Some(baseline));
        assert!(git.rev(crate::chain::MAIN_REF).is_none());

        fetched.fetched.as_mut().unwrap().commit = commit.clone();
        store.save_fetch(&fetched).unwrap();
        assert_eq!(
            git.rev(crate::chain::MAIN_REF).as_deref(),
            Some(commit.as_str())
        );
        assert_eq!(store.load().unwrap(), Some(fetched));
    }

    #[test]
    fn a_repository_gets_the_ref_store_and_a_plain_folder_the_file_store() {
        let home = tempfile::tempdir().unwrap();
        let plain = tempfile::tempdir().unwrap();
        assert!(store_for(plain.path(), home.path()).repository().is_none());
        let Some((dir, _git)) = repository() else {
            return;
        };
        assert!(store_for(dir.path(), home.path()).repository().is_some());
    }

    #[test]
    fn a_folder_that_became_a_repository_keeps_its_link() {
        let home = tempfile::tempdir().unwrap();
        let Some((dir, _git)) = repository() else {
            return;
        };
        // A plain folder holds no head.
        let state = State {
            head: None,
            ..sample()
        };
        FileStore::for_dir(home.path(), dir.path())
            .save(&state)
            .unwrap();
        let store = store_for(dir.path(), home.path());
        assert_eq!(store.load().unwrap(), Some(state.clone()));
        assert_eq!(
            GitRefStore::open(dir.path()).unwrap().load().unwrap(),
            Some(state)
        );
        assert_eq!(
            FileStore::for_dir(home.path(), dir.path()).load().unwrap(),
            None
        );
    }

    fn branch_state() -> State {
        State::new(Link::parse("https://app.librepaper.org/docs/paper-abc").unwrap())
    }

    #[test]
    fn an_unborn_named_branch_can_be_bound_and_a_plain_folder_has_none() {
        let Some((dir, git)) = repository() else {
            return;
        };
        git.run(&["symbolic-ref", "HEAD", "refs/heads/trunk"], None, &[])
            .unwrap();
        assert!(git.rev("HEAD").is_none(), "the branch has no commit yet");
        let mut state = branch_state();
        assert!(matches!(
            state.pin_branch(Some(dir.path()), None),
            Err(Error::BranchUnbound { .. })
        ));
        assert!(matches!(
            state.pin_branch(Some(dir.path()), Some("main")),
            Err(Error::BranchMismatch { .. })
        ));
        assert!(state.pin_branch(Some(dir.path()), Some("trunk")).unwrap());
        assert_eq!(state.branch.as_deref(), Some("trunk"));
        assert!(!state.pin_branch(Some(dir.path()), None).unwrap());

        let mut plain = branch_state();
        assert!(!plain.pin_branch(None, None).unwrap());
        assert!(matches!(
            plain.pin_branch(None, Some("main")),
            Err(Error::BranchNeedsRepository)
        ));
    }
}
