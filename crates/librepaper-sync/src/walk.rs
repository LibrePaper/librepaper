//! What a working directory holds that the project would also hold.
//!
//! The walk follows git's rules (`.gitignore`, `.git/info/exclude`, global
//! excludes, hidden entries skipped, symbolic links not followed) whether or
//! not the directory is a repository. Of what remains, a path is synced when
//! the server's path rules accept it and its extension names a text file or an
//! asset. A file git marks `-librepaper` is left out, and so is a path the
//! root `.librepaperignore` matches, such as a file a local render wrote into
//! the folder. Everything else is never read, written or deleted.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Component, Path, PathBuf};

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use librepaper_base::digest::Digest;
use serde::Serialize;

use crate::files::{inside, FileRecord, Kind};
use crate::git::Git;
use crate::rules::Rules;
use crate::Error;
use librepaper_base::paths::{nfc, MAX_SEGMENTS};
use librepaper_base::text::LineEnding;

/// Where the bytes of a synced file are read from.
pub(crate) enum Source {
    /// A file in the directory.
    Disk(PathBuf),
    /// A blob in the repository, which does not change under the push.
    Blob { git: Git, oid: String },
}

/// One synced file as the scan saw it.
pub(crate) struct Local {
    pub kind: Kind,
    /// SHA-256 hex of the LF text, or of the asset's bytes.
    pub sha: String,
    pub raw_sha: String,
    pub source: Source,
    /// The LF text of a text file.
    pub text: Option<String>,
}

impl Local {
    /// The file in the directory, or `None` for a blob.
    pub(crate) fn disk(&self) -> Option<&Path> {
        match &self.source {
            Source::Disk(file) => Some(file),
            Source::Blob { .. } => None,
        }
    }

    /// The raw bytes of `path`, read again from where the scan found them.
    pub(crate) fn bytes(&self, path: &str) -> Result<Vec<u8>, Error> {
        match &self.source {
            Source::Disk(file) => std::fs::read(file).map_err(|error| Error::io(file, error)),
            Source::Blob { git, oid } => blob(git, path, oid),
        }
    }

    /// The bytes of an asset, checked against the hash the scan took.
    pub(crate) fn asset_bytes(&self, path: &str) -> Result<Vec<u8>, Error> {
        let bytes = self.bytes(path)?;
        if Digest::of(&bytes).to_hex() != self.sha {
            return Err(Error::Invalid(format!(
                "{path} changed while it was being sent"
            )));
        }
        Ok(bytes)
    }

    pub(crate) fn record(&self) -> FileRecord {
        FileRecord {
            kind: self.kind,
            sha: self.sha.clone(),
        }
    }
}

/// The bytes of a blob, named by the path it has in the commit.
fn blob(git: &Git, path: &str, oid: &str) -> Result<Vec<u8>, Error> {
    git.read(&["cat-file", "blob", oid])
        .map_err(|error| Error::Invalid(format!("could not read {path} from the commit: {error}")))
}

/// Why a file the project would sync by its name is not synced.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UnsyncedReason {
    /// A text file that is not valid UTF-8.
    NotUtf8,
    /// The path rules refuse the path, for its length or anything else.
    Path,
}

/// A file that is there and is left out, for the person to be told about. It
/// is in no transfer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Unsynced {
    pub path: String,
    pub reason: UnsyncedReason,
}

pub(crate) struct Scan {
    pub files: BTreeMap<String, Local>,
    /// The files to report as not synced. None that was asked to be left out
    /// is among them.
    pub unsynced: BTreeMap<String, UnsyncedReason>,
    /// For a scan of a branch, every path its commit holds, whatever it is,
    /// and how its tree spells that path.
    committed: Option<BTreeMap<String, String>>,
    /// What the ignore file and the attributes keep out of the scan.
    exclusions: Exclusions,
    folder_ignores: BTreeMap<PathBuf, Gitignore>,
    /// For a scan of a branch, the files whose contents are in Git LFS. The
    /// branch holds only a pointer to each, so they are not among `files`.
    pub pointers: BTreeSet<String>,
}

impl Scan {
    pub(crate) fn ignore_revision(&self) -> &str {
        &self.exclusions.revision
    }

    /// Whether the scan saw `path` with exactly the recorded contents.
    pub(crate) fn holds(&self, path: &str, record: &FileRecord) -> bool {
        self.files
            .get(path)
            .is_some_and(|local| local.sha == record.sha)
    }

    pub(crate) fn unsynced(&self) -> Vec<Unsynced> {
        self.unsynced
            .iter()
            .map(|(path, reason)| Unsynced {
                path: path.clone(),
                reason: *reason,
            })
            .collect()
    }

    pub(crate) fn records(&self) -> BTreeMap<String, FileRecord> {
        self.files
            .iter()
            .map(|(path, local)| (path.clone(), local.record()))
            .collect()
    }

    /// How the tree of the scanned commit spells `path`. A path it does not
    /// hold is spelled as the project spells it.
    pub(crate) fn spelling<'a>(&'a self, path: &'a str) -> &'a str {
        self.committed
            .as_ref()
            .and_then(|held| held.get(path))
            .map_or(path, String::as_str)
    }

    /// Whether the scanned commit cannot take `path` as it stands: a file sits
    /// where a directory above it would be, or a directory has its name. Git
    /// would make room by dropping what is there.
    pub(crate) fn obstructs(&self, path: &str) -> bool {
        let Some(held) = &self.committed else {
            return false;
        };
        let below = format!("{path}/");
        path.match_indices('/')
            .any(|(at, _)| held.contains_key(&path[..at]))
            || held
                .range(below.clone()..)
                .next()
                .is_some_and(|(other, _)| other.starts_with(&below))
    }
}

impl Scan {
    /// Whether the scan was asked to leave `path` out. Unlike a path the walk
    /// merely did not yield, it is not the sync's whether or not it is on disk.
    pub(crate) fn excludes(&self, path: &str) -> bool {
        if self.exclusions.matches(path) {
            return true;
        }
        let path = Path::new(path);
        for entry in path.ancestors() {
            let Some(parent) = entry.parent() else { break };
            let hit = parent.ancestors().find_map(|ancestor| {
                let ignore = self.folder_ignores.get(ancestor)?;
                let relative = entry.strip_prefix(ancestor).ok()?;
                let matched = ignore.matched(relative, entry != path);
                (!matched.is_none()).then_some(matched)
            });
            if hit.is_some_and(|matched| matched.is_ignore()) {
                return true;
            }
        }
        false
    }

    pub(crate) fn unavailable<'a>(
        &self,
        dir: &Path,
        paths: impl Clone + IntoIterator<Item = &'a String>,
    ) -> BTreeSet<String> {
        let mut unavailable = self.left_out(dir, paths.clone());
        unavailable.extend(
            paths
                .into_iter()
                .filter(|path| self.excludes(path))
                .cloned(),
        );
        unavailable
    }

    /// The paths among `paths` that sit in the directory although the scan
    /// does not list them: ignored by git, hidden, not UTF-8, not readable,
    /// excluded from sync, or below a directory that cannot be read. The walk
    /// never yields what is ignored or hidden, so these are found by asking
    /// for each path itself. For a scan of a branch the commit answers: a path
    /// it holds but the scan leaves out has left the sync, and a path it does
    /// not hold is gone, whatever the disk has. A path is absent only when the
    /// disk says it is not found; any other answer leaves it counted, so a
    /// failure to look is never taken for a deletion.
    pub(crate) fn left_out<'a>(
        &self,
        dir: &Path,
        paths: impl IntoIterator<Item = &'a String>,
    ) -> BTreeSet<String> {
        paths
            .into_iter()
            .filter(|path| !self.files.contains_key(path.as_str()))
            .filter(|path| match &self.committed {
                Some(held) => held.contains_key(path.as_str()),
                None => inside(dir, path).is_ok_and(|target| may_exist(&target)),
            })
            .cloned()
            .collect()
    }
}

/// Whether something may be at `path`: false only when the disk answers that
/// nothing is found there. Any other error (permission denied, an I/O error)
/// means the path could not be looked at, not that it is empty.
///
/// A path below a directory that cannot be searched answers permission denied
/// on Linux, so a directory made unreadable lands here as present. That was
/// checked on Linux only; a platform that answered not found through an
/// unreadable parent would make those paths read as absent there.
fn may_exist(path: &Path) -> bool {
    match std::fs::symlink_metadata(path) {
        Ok(_) => true,
        // A path under what is now a file cannot exist either.
        Err(error) => !matches!(
            error.kind(),
            std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
        ),
    }
}

/// What a directory has done since the state was recorded.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct LocalChanges {
    pub added: Vec<String>,
    pub changed: Vec<String>,
    pub deleted: Vec<String>,
}

impl LocalChanges {
    pub(crate) fn count(&self) -> usize {
        self.added.len() + self.changed.len() + self.deleted.len()
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.count() == 0
    }
}

/// Whether `path` is one of `exclude` or below one: an entry names a file, or a
/// directory and everything in it.
pub(crate) fn excluded(path: &str, exclude: &[String]) -> bool {
    exclude.iter().any(|entry| {
        path == entry.as_str()
            || path
                .strip_prefix(entry.as_str())
                .is_some_and(|rest| rest.starts_with('/'))
    })
}

const IGNORE_FILE: &str = ".librepaperignore";
pub(crate) const FOLDER_RECOVERY_DIR: &str = ".librepaper-sync-recovery";

pub(crate) struct Exclusions {
    paths: Vec<String>,
    patterns: Gitignore,
    revision: String,
}

impl Exclusions {
    pub(crate) fn for_directory(dir: &Path) -> Result<Self, Error> {
        Self::new(&[], &read_ignore(dir)?)
    }

    fn new(exclude: &[String], contents: &str) -> Result<Self, Error> {
        Ok(Self {
            paths: exclude.iter().map(|entry| nfc(entry)).collect(),
            patterns: patterns(IGNORE_FILE, contents)?,
            revision: Digest::of(contents.as_bytes()).to_hex(),
        })
    }

    pub(crate) fn matches(&self, path: &str) -> bool {
        path == FOLDER_RECOVERY_DIR
            || path
                .strip_prefix(FOLDER_RECOVERY_DIR)
                .is_some_and(|rest| rest.starts_with('/'))
            || excluded(path, &self.paths)
            || self
                .patterns
                .matched_path_or_any_parents(path, false)
                .is_ignore()
    }
}

/// The patterns of the ignore file `name`, matched against paths relative to
/// the directory it is in.
fn patterns(name: &str, contents: &str) -> Result<Gitignore, Error> {
    // All callers supply project-relative paths, including paths absent
    // from the checkout and paths read from another commit.
    let mut builder = GitignoreBuilder::new(".");
    for (index, line) in contents.lines().enumerate() {
        builder
            .add_line(None, &nfc(line))
            .map_err(|error| Error::Invalid(format!("{name}:{}: {error}", index + 1)))?;
    }
    builder
        .build()
        .map_err(|error| Error::Invalid(format!("{name}: {error}")))
}

fn read_ignore(dir: &Path) -> Result<String, Error> {
    let path = dir.join(IGNORE_FILE);
    match std::fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_file() => {
            std::fs::read_to_string(&path).map_err(|error| Error::io(&path, error))
        }
        Ok(_) => Ok(String::new()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(error) => Err(Error::io(&path, error)),
    }
}

/// Reads the directory. `git` is given for a repository, so that its
/// attributes are asked. Entries are relative to `dir` and use `/`.
pub(crate) fn scan(dir: &Path, rules: &Rules, git: Option<&Git>) -> Result<Scan, Error> {
    let exclusions = Exclusions::for_directory(dir)?;
    let mut folder_ignores = BTreeMap::new();
    let mut walk = ignore::WalkBuilder::new(dir);
    walk.standard_filters(true)
        .ignore(false)
        .require_git(false)
        .follow_links(false)
        // One past the limit, so a file that is just too deep is reported.
        .max_depth(Some(MAX_SEGMENTS + 1));

    // The project path, the path as the disk spells it, and the kind.
    let mut found: Vec<(String, String, PathBuf, Kind)> = Vec::new();
    // Project files by their name whose path is refused, spelled both ways.
    let mut refused: Vec<(String, String)> = Vec::new();
    for entry in walk.build() {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                tracing::warn!("sync: {error}");
                continue;
            }
        };
        if entry.file_type().is_some_and(|kind| kind.is_dir()) {
            if git.is_none() {
                let path = entry.path().join(".gitignore");
                match std::fs::symlink_metadata(&path) {
                    Ok(meta) if meta.is_file() => {
                        let mut builder = GitignoreBuilder::new(".");
                        if let Some(error) = builder.add(&path) {
                            return Err(Error::Invalid(format!("{}: {error}", path.display())));
                        }
                        let ignore = builder.build().map_err(|error| {
                            Error::Invalid(format!("{}: {error}", path.display()))
                        })?;
                        if let Ok(relative) = entry.path().strip_prefix(dir) {
                            folder_ignores.insert(relative.to_path_buf(), ignore);
                        }
                    }
                    Ok(_) => {}
                    Err(error)
                        if matches!(
                            error.kind(),
                            std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied
                        ) => {}
                    Err(error) => return Err(Error::io(&path, error)),
                }
            }
            continue;
        }
        if !entry.file_type().is_some_and(|kind| kind.is_file()) {
            continue;
        }
        let Ok(relative) = entry.path().strip_prefix(dir) else {
            continue;
        };
        let Some(spelled) = slashed(relative) else {
            tracing::warn!(
                "sync: leaving out {}: the name is not valid UTF-8",
                relative.display()
            );
            continue;
        };
        let path = nfc(&spelled);
        if exclusions.matches(&path) {
            continue;
        }
        let kind = match rules.check(&path) {
            Ok(kind) => kind,
            Err(why) => {
                // A file the project does not hold is left out without a word.
                if rules.kind_of(&path).is_some() {
                    tracing::warn!("sync: leaving out {why}");
                    if !hidden(&path) {
                        refused.push((path, spelled));
                    }
                }
                continue;
            }
        };
        found.push((path, spelled, entry.into_path(), kind));
    }

    if let Some(git) = git {
        let spelled: Vec<String> = found
            .iter()
            .map(|item| item.1.clone())
            .chain(refused.iter().map(|item| item.1.clone()))
            .collect();
        let excluded = git.unset_librepaper(&spelled)?;
        found.retain(|item| !excluded.contains(&item.1));
        refused.retain(|item| !excluded.contains(&item.1));
    }

    let mut files = BTreeMap::new();
    let mut unsynced: BTreeMap<String, UnsyncedReason> = refused
        .into_iter()
        .map(|(path, _)| (path, UnsyncedReason::Path))
        .collect();
    for (path, _, file, kind) in found {
        let bytes = match std::fs::read(&file) {
            Ok(bytes) => bytes,
            Err(error) => {
                tracing::warn!("sync: leaving out {path}: {error}");
                continue;
            }
        };
        match local_of(&path, kind, bytes, Source::Disk(file)) {
            Some(local) => {
                files.insert(path, local);
            }
            None => {
                unsynced.insert(path, UnsyncedReason::NotUtf8);
            }
        }
    }
    Ok(Scan {
        files,
        unsynced,
        exclusions,
        folder_ignores,
        committed: None,
        pointers: BTreeSet::new(),
    })
}

/// The file the bytes make, or `None` (with a warning) when a text file is not
/// UTF-8. Line endings are normalised to LF before the hash is taken.
fn local_of(path: &str, kind: Kind, bytes: Vec<u8>, source: Source) -> Option<Local> {
    let raw_sha = Digest::of(&bytes).to_hex();
    match kind {
        Kind::Text => match String::from_utf8(bytes) {
            Ok(text) => {
                let text = if text.contains('\r') {
                    LineEnding::normalise(&text).into_owned()
                } else {
                    text
                };
                Some(Local {
                    kind,
                    sha: Digest::of(text.as_bytes()).to_hex(),
                    raw_sha,
                    source,
                    text: Some(text),
                })
            }
            Err(_) => {
                tracing::warn!("sync: leaving out {path}: it is not valid UTF-8");
                None
            }
        },
        Kind::Asset => Some(Local {
            kind,
            sha: raw_sha.clone(),
            raw_sha,
            source,
            text: None,
        }),
    }
}

/// A file of a commit the project could hold.
struct Entry {
    path: String,
    /// The path as the tree spells it.
    spelled: String,
    oid: String,
    kind: Kind,
}

/// What the tree of a commit holds, before any project file is read.
struct Tree {
    /// Every path, whatever it is, and its spelling.
    committed: BTreeMap<String, String>,
    /// The regular files the rules accept.
    found: Vec<Entry>,
    /// The regular project files, by their name, whose path the rules refuse.
    /// Each is spelled both ways.
    refused: Vec<(String, String)>,
    /// The contents of the root `.librepaperignore`.
    ignore: String,
    /// The path and the blob of every `.gitignore`.
    gitignores: Vec<(String, String)>,
}

fn read_tree(git: &Git, commit: &str, rules: &Rules) -> Result<Tree, Error> {
    let mut tree = Tree {
        committed: BTreeMap::new(),
        found: Vec::new(),
        refused: Vec::new(),
        ignore: String::new(),
        gitignores: Vec::new(),
    };
    let listing = git.read(&["ls-tree", "-r", "-z", "--full-tree", commit])?;
    for entry in listing.split(|byte| *byte == 0).filter(|e| !e.is_empty()) {
        // <mode> SP <type> SP <object> TAB <path>
        let Some(tab) = entry.iter().position(|byte| *byte == b'\t') else {
            continue;
        };
        let Ok(meta) = std::str::from_utf8(&entry[..tab]) else {
            continue;
        };
        let mut fields = meta.split(' ');
        let (Some(mode), Some(_), Some(oid)) = (fields.next(), fields.next(), fields.next()) else {
            continue;
        };
        let Ok(spelled) = std::str::from_utf8(&entry[tab + 1..]) else {
            tracing::warn!(
                "sync: leaving out {}: the name is not valid UTF-8",
                String::from_utf8_lossy(&entry[tab + 1..])
            );
            continue;
        };
        let path = nfc(spelled);
        tree.committed.insert(path.clone(), spelled.to_string());
        if !matches!(mode, "100644" | "100755") {
            continue;
        }
        if path == IGNORE_FILE {
            tree.ignore = String::from_utf8(blob(git, IGNORE_FILE, oid)?)
                .map_err(|error| Error::Invalid(format!("{IGNORE_FILE}: {error}")))?;
            continue;
        }
        // A `.gitignore` deeper than the limit is not read.
        if path.rsplit('/').next() == Some(".gitignore")
            && path.split('/').count() <= MAX_SEGMENTS
        {
            tree.gitignores.push((path, oid.to_string()));
            continue;
        }
        let kind = match rules.check(&path) {
            Ok(kind) => kind,
            Err(why) => {
                // A file the project does not hold is left out without a word.
                if rules.kind_of(&path).is_some() {
                    tracing::warn!("sync: leaving out {why}");
                    // A hidden entry is never synced, and a folder walk does
                    // not see one.
                    if !hidden(&path) {
                        tree.refused.push((path, spelled.to_string()));
                    }
                }
                continue;
            }
        };
        tree.found.push(Entry {
            path,
            spelled: spelled.to_string(),
            oid: oid.to_string(),
            kind,
        });
    }
    Ok(tree)
}

/// Whether a part of the path begins with a dot.
fn hidden(path: &str) -> bool {
    path.split('/').any(|part| part.starts_with('.'))
}

/// Reads each blob with its own `git cat-file blob`, so no more than one file
/// is in memory at a time. `wanted` turns away a file by its path and bytes.
fn read_entries(
    git: &Git,
    found: Vec<Entry>,
    mut wanted: impl FnMut(&str, &[u8]) -> bool,
    unsynced: &mut BTreeMap<String, UnsyncedReason>,
) -> Result<BTreeMap<String, Local>, Error> {
    let mut files = BTreeMap::new();
    for entry in found {
        let bytes = blob(git, &entry.path, &entry.oid)?;
        if !wanted(&entry.path, &bytes) {
            continue;
        }
        let source = Source::Blob {
            git: git.clone(),
            oid: entry.oid,
        };
        match local_of(&entry.path, entry.kind, bytes, source) {
            Some(local) => {
                files.insert(entry.path, local);
            }
            None => {
                unsynced.insert(entry.path, UnsyncedReason::NotUtf8);
            }
        }
    }
    Ok(files)
}

/// How the file Git LFS keeps in a commit in place of the contents begins.
const LFS_POINTER: &[u8] = b"version https://git-lfs.github.com/spec/";

/// Reads the files a branch holds at `tip` from a repository without a work
/// tree, with the filters of `scan`. The ignore files and attributes
/// are the commit's own, and they are asked about the `known` paths too, so a
/// project file the branch has no copy of yet is kept out by them as well. A
/// file stored with Git LFS is only named, since its contents are elsewhere.
/// Without a tip the branch does not exist and holds nothing.
pub(crate) fn scan_branch(
    git: &Git,
    tip: Option<&str>,
    rules: &Rules,
    known: &BTreeSet<&String>,
) -> Result<Scan, Error> {
    let Some(tip) = tip else {
        return Ok(Scan {
            files: BTreeMap::new(),
            unsynced: BTreeMap::new(),
            exclusions: Exclusions::new(&[], "")?,
            folder_ignores: BTreeMap::new(),
            committed: Some(BTreeMap::new()),
            pointers: BTreeSet::new(),
        });
    };
    let tree = read_tree(git, tip, rules)?;
    let mut asked: Vec<String> = tree.found.iter().map(|one| one.spelled.clone()).collect();
    // Git gives up on a path that leaves the repository, which the rules refuse.
    let allowed = known.iter().filter(|path| rules.check(path).is_ok());
    asked.extend(allowed.map(|path| (*path).clone()));
    asked.extend(tree.refused.iter().map(|one| one.1.clone()));
    let unset: Vec<String> = git.unset_librepaper_in(tip, &asked)?.into_iter().collect();

    let mut folder_ignores = BTreeMap::new();
    for (path, oid) in &tree.gitignores {
        let bytes = blob(git, path, oid)?;
        let contents = String::from_utf8_lossy(&bytes);
        // Git skips a byte order mark at the start of an ignore file.
        let contents = contents.strip_prefix('\u{feff}').unwrap_or(&contents);
        let dir = Path::new(path).parent().unwrap_or(Path::new(""));
        folder_ignores.insert(dir.to_path_buf(), patterns(path, contents)?);
    }
    let mut scan = Scan {
        files: BTreeMap::new(),
        unsynced: BTreeMap::new(),
        exclusions: Exclusions::new(&unset, &tree.ignore)?,
        folder_ignores,
        committed: Some(tree.committed),
        pointers: BTreeSet::new(),
    };
    let mut found = tree.found;
    found.retain(|entry| !scan.excludes(&entry.path));
    let mut pointers = BTreeSet::new();
    let mut unsynced: BTreeMap<String, UnsyncedReason> = tree
        .refused
        .into_iter()
        .filter(|(path, _)| !scan.excludes(path))
        .map(|(path, _)| (path, UnsyncedReason::Path))
        .collect();
    scan.files = read_entries(
        git,
        found,
        |path, bytes| {
            let pointer = bytes.starts_with(LFS_POINTER);
            if pointer {
                pointers.insert(path.to_string());
            }
            !pointer
        },
        &mut unsynced,
    )?;
    scan.unsynced = unsynced;
    scan.pointers = pointers;
    Ok(scan)
}

/// The path below the directory with `/` between its parts, or `None` when a
/// part is not valid UTF-8.
fn slashed(relative: &Path) -> Option<String> {
    let mut parts: Vec<&str> = Vec::new();
    for component in relative.components() {
        match component {
            Component::Normal(part) => parts.push(part.to_str()?),
            _ => return None,
        }
    }
    Some(parts.join("/"))
}

/// The paths that are new, different or gone against what was recorded. A
/// recorded path the scan does not list but that is still in `dir` (ignored,
/// marked `-librepaper`, not UTF-8, unreadable, excluded, or in a directory
/// that cannot be read) has left the sync and is not gone: excluding a file is
/// not deleting it, and neither is failing to look at it.
pub(crate) fn compare(
    dir: &Path,
    recorded: &BTreeMap<String, FileRecord>,
    scan: &Scan,
) -> LocalChanges {
    let mut changes = LocalChanges::default();
    for (path, local) in &scan.files {
        match recorded.get(path) {
            None => changes.added.push(path.clone()),
            Some(record) if record.sha != local.sha => changes.changed.push(path.clone()),
            Some(_) => {}
        }
    }
    let left_out = scan.left_out(dir, recorded.keys());
    for path in recorded.keys() {
        // An excluded path is outside the sync whether or not it is still on
        // disk: a render output cleaned away is not a deletion to send.
        if !scan.files.contains_key(path) && !left_out.contains(path) && !scan.excludes(path) {
            changes.deleted.push(path.clone());
        }
    }
    changes
}

#[cfg(all(test, unix))]
pub(crate) mod testing {
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};

    /// A directory with every permission taken away. Dropping it gives them
    /// back, so the temporary directory can be removed even when a test fails.
    pub(crate) struct Locked(PathBuf);

    impl Drop for Locked {
        fn drop(&mut self) {
            let _ = std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o755));
        }
    }

    /// Makes `dir` unreadable, or returns `None` when it still reads, as it
    /// does for root. The test that asked has nothing to prove then.
    pub(crate) fn lock(dir: &Path) -> Option<Locked> {
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o000)).unwrap();
        let locked = Locked(dir.to_path_buf());
        if std::fs::read_dir(dir).is_ok() {
            return None;
        }
        Some(locked)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(dir: &Path, path: &str, bytes: &[u8]) {
        let target = dir.join(path);
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::write(target, bytes).unwrap();
    }

    fn names(scan: &Scan) -> Vec<&str> {
        scan.files.keys().map(String::as_str).collect()
    }

    #[test]
    fn the_walk_keeps_project_files_and_honours_ignore_rules() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, ".gitignore", b"build/\n*.bib\n");
        write(root, "main.tex", b"\\documentclass{article}\n");
        write(root, "chapters/one.tex", b"one\n");
        write(root, "fig/plot.PNG", &[0x89, b'P', b'N', b'G']);
        write(root, "build/out.tex", b"ignored by directory\n");
        write(root, "refs.bib", b"ignored by pattern\n");
        write(root, ".hidden.tex", b"hidden\n");
        write(root, ".secret/inner.tex", b"hidden directory\n");
        write(root, "notes.docx", b"not a project file\n");
        write(root, "Makefile", b"all:\n");
        write(root, "a/b/c/d/e/f/g/h/deep.tex", b"too deep\n");

        let scan = scan(root, &Rules::default(), None).unwrap();
        assert_eq!(
            names(&scan),
            ["chapters/one.tex", "fig/plot.PNG", "main.tex"]
        );
        assert_eq!(scan.files["main.tex"].kind, Kind::Text);
        assert_eq!(scan.files["fig/plot.PNG"].kind, Kind::Asset);
    }

    #[test]
    fn an_absent_path_obeys_only_its_own_parent_ignore_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, ".gitignore", b"ignored/\n!ignored/a.tex\n");
        write(root, "one/.gitignore", b"*.tex\n");
        let scan = scan(root, &Rules::default(), None).unwrap();
        assert!(scan.excludes("ignored/a.tex"));
        assert!(scan.excludes("one/absent.tex"));
        assert!(!scan.excludes("two/absent.tex"));
    }

    #[test]
    fn recovery_copies_cannot_be_unignored_by_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(
            root,
            ".gitignore",
            b"!**/.librepaper-sync-recovery/\n!**/*.tex\n",
        );
        write(
            root,
            ".librepaperignore",
            b"!.librepaper-sync-recovery/**\n",
        );
        write(root, ".librepaper-sync-recovery/key/a.tex", b"preimage");
        let scan = scan(root, &Rules::default(), None).unwrap();
        assert!(scan.excludes(".librepaper-sync-recovery/key/a.tex"));
        assert!(scan.files.is_empty());
    }

    #[test]
    fn a_commit_uses_its_own_ignore_file_even_for_absent_paths() {
        let Some((dir, git)) = crate::git::testing::repository() else {
            return;
        };
        let root = dir.path();
        write(root, IGNORE_FILE, b"*.tex\n!main.tex\n");
        write(root, "main.tex", b"main");
        write(root, "draft.tex", b"draft");
        let commit = crate::git::testing::commit_all(&git, "initial");
        write(root, IGNORE_FILE, b"main.tex\n");

        let found = scan_branch(&git, Some(&commit), &Rules::default(), &BTreeSet::new()).unwrap();
        assert_eq!(names(&found), ["main.tex"]);
        assert!(found.excludes("gone.tex"));
        let here = scan(root, &Rules::default(), Some(&git)).unwrap();
        assert_eq!(names(&here), ["draft.tex"]);
    }

    #[cfg(unix)]
    #[test]
    fn an_ignore_file_symlink_is_not_followed() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "main.tex", b"main");
        write(root, ".other", b"*.tex");
        std::os::unix::fs::symlink(".other", root.join(IGNORE_FILE)).unwrap();
        let found = scan(root, &Rules::default(), None).unwrap();
        assert_eq!(names(&found), ["main.tex"]);
    }

    #[test]
    fn text_is_hashed_and_kept_as_lf() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "crlf.tex", b"a\r\nb\r\n");
        write(dir.path(), "lf.tex", b"a\nb\n");
        let scan = scan(dir.path(), &Rules::default(), None).unwrap();
        assert_eq!(scan.files["crlf.tex"].sha, scan.files["lf.tex"].sha);
        assert_eq!(scan.files["crlf.tex"].text.as_deref(), Some("a\nb\n"));
        assert_eq!(scan.files["lf.tex"].sha, Digest::of(b"a\nb\n").to_hex());
    }

    #[test]
    fn an_entry_names_a_file_or_a_directory_and_what_is_in_it() {
        let exclude = ["main.pdf".to_string(), "main_files".to_string()];
        for path in [
            "main.pdf",
            "main_files",
            "main_files/libs/x.css",
            "main_files/x.css",
        ] {
            assert!(excluded(path, &exclude), "{path}");
        }
        for path in [
            "main.pdf.bak",
            "main_files2/x.tex",
            "main_filesx.tex",
            "fig/main.pdf",
            "other/main_files/x.css",
            "main.tex",
        ] {
            assert!(!excluded(path, &exclude), "{path}");
        }
        assert!(!excluded("main.tex", &[]));
        assert!(!excluded("main.tex", &[String::new()]));
    }

    #[test]
    fn a_scan_leaves_out_the_paths_the_ignore_file_names() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "main.tex", b"main\n");
        write(root, "main.pdf", b"%PDF rendered");
        write(root, "main_files/libs/x.css", b"body {}\n");
        write(root, "main_files2/y.tex", b"not a render output\n");
        write(root, "fig/main.pdf", b"%PDF figure");

        let all = scan(root, &Rules::default(), None).unwrap();
        assert_eq!(
            names(&all),
            [
                "fig/main.pdf",
                "main.pdf",
                "main.tex",
                "main_files/libs/x.css",
                "main_files2/y.tex"
            ]
        );

        write(root, IGNORE_FILE, b"/main.pdf\n/main_files/\n");
        let scan = scan(root, &Rules::default(), None).unwrap();
        assert_eq!(
            names(&scan),
            ["fig/main.pdf", "main.tex", "main_files2/y.tex"]
        );
        assert!(scan.excludes("main.pdf"));
        assert!(scan.excludes("main_files/libs/x.css"));
        assert!(!scan.excludes("main_files2/y.tex"));

        // They are in the directory, so they are left out and not gone.
        let asked: Vec<String> = ["main.pdf", "main_files/libs/x.css", "rendered.pdf"]
            .iter()
            .map(|path| path.to_string())
            .collect();
        assert_eq!(
            scan.left_out(root, &asked)
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>(),
            ["main.pdf", "main_files/libs/x.css"]
        );
    }

    #[test]
    fn an_entry_is_matched_in_the_spelling_the_server_stores() {
        let dir = tempfile::tempdir().unwrap();
        // The file is spelled composed (NFC), the entry decomposed (NFD).
        write(dir.path(), "r\u{e9}sum\u{e9}.pdf", b"%PDF");
        write(dir.path(), "main.tex", b"main\n");
        write(
            dir.path(),
            IGNORE_FILE,
            "re\u{301}sume\u{301}.pdf\n".as_bytes(),
        );
        let scan = scan(dir.path(), &Rules::default(), None).unwrap();
        assert_eq!(names(&scan), ["main.tex"]);
        assert!(scan.excludes("r\u{e9}sum\u{e9}.pdf"));
    }

    #[test]
    fn a_recorded_file_that_is_now_excluded_is_not_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "main.tex", b"main\n");
        write(root, "main.pdf", b"%PDF rendered");
        write(root, "main_files/libs/x.css", b"body {}\n");
        let record = |bytes: &[u8], kind| FileRecord {
            kind,
            sha: Digest::of(bytes).to_hex(),
        };
        let recorded = BTreeMap::from([
            ("main.tex".to_string(), record(b"main\n", Kind::Text)),
            ("main.pdf".to_string(), record(b"%PDF older", Kind::Asset)),
            (
                "main_files/libs/x.css".to_string(),
                record(b"body {}\n", Kind::Text),
            ),
        ]);

        // Listed, the render output has changed since it was recorded.
        let listed = scan(root, &Rules::default(), None).unwrap();
        assert_eq!(compare(root, &recorded, &listed).changed, ["main.pdf"]);

        write(root, IGNORE_FILE, b"/main.pdf\n/main_files/\n");
        let kept = scan(root, &Rules::default(), None).unwrap();
        assert_eq!(names(&kept), ["main.tex"]);
        let changes = compare(root, &recorded, &kept);
        assert!(changes.is_empty(), "{changes:?}");
    }

    #[test]
    fn a_new_file_that_is_excluded_is_not_an_addition() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "main.tex", b"main\n");
        write(root, "main.pdf", b"%PDF rendered");
        let recorded = BTreeMap::from([(
            "main.tex".to_string(),
            FileRecord {
                kind: Kind::Text,
                sha: Digest::of(b"main\n").to_hex(),
            },
        )]);
        let listed = scan(root, &Rules::default(), None).unwrap();
        assert_eq!(compare(root, &recorded, &listed).added, ["main.pdf"]);
        write(root, IGNORE_FILE, b"/main.pdf\n");
        let kept = scan(root, &Rules::default(), None).unwrap();
        assert!(compare(root, &recorded, &kept).is_empty());
    }

    #[test]
    fn a_text_file_that_is_not_utf8_is_not_a_deletion() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "good.tex", b"fine\n");
        write(dir.path(), "latin.tex", &[b'c', b'a', b'f', 0xe9]);
        let scan = scan(dir.path(), &Rules::default(), None).unwrap();
        assert_eq!(names(&scan), ["good.tex"]);

        let recorded = BTreeMap::from([(
            "latin.tex".to_string(),
            FileRecord {
                kind: Kind::Text,
                sha: "0".repeat(64),
            },
        )]);
        let changes = compare(dir.path(), &recorded, &scan);
        assert_eq!(changes.added, ["good.tex"]);
        assert!(changes.deleted.is_empty());
    }

    #[test]
    fn a_project_file_that_cannot_be_synced_is_reported_and_an_excluded_one_is_not() {
        let Some((dir, git)) = crate::git::testing::repository() else {
            return;
        };
        let root = dir.path();
        let rules = Rules {
            max_path: 20,
            ..Rules::default()
        };
        let latin = [b'c', b'a', b'f', 0xe9];
        write(root, "good.tex", b"fine\n");
        write(root, "latin.tex", &latin);
        write(root, "a-very-long-name-indeed.tex", b"long\n");
        write(root, "a/b/c/d/e/f/g/h/i.tex", b"deep\n");
        write(root, ".gitattributes", b"marked* -librepaper\n");
        write(root, ".gitignore", b"ignored*\n");
        write(root, IGNORE_FILE, b"skipped*\n");
        write(root, "marked.tex", &latin);
        write(root, "skipped.tex", &latin);
        write(root, "skipped-long-name-indeed.tex", b"x\n");
        write(root, "data.bin", &latin);
        write(root, ".hidden.tex", b"x\n");
        let commit = crate::git::testing::commit_all(&git, "initial");
        write(root, "ignored.tex", &latin);

        let expected = [
            ("a-very-long-name-indeed.tex", UnsyncedReason::Path),
            ("a/b/c/d/e/f/g/h/i.tex", UnsyncedReason::Path),
            ("latin.tex", UnsyncedReason::NotUtf8),
        ]
        .map(|(path, reason)| (path.to_string(), reason));
        let branch = scan_branch(&git, Some(&commit), &rules, &BTreeSet::new()).unwrap();
        let folder = scan(root, &rules, Some(&git)).unwrap();
        for found in [branch, folder] {
            assert_eq!(names(&found), ["good.tex"]);
            assert_eq!(found.unsynced, BTreeMap::from(expected.clone()));
        }
    }

    #[test]
    fn a_path_the_scan_does_not_list_is_found_when_something_is_there() {
        let outer = tempfile::tempdir().unwrap();
        let root = &outer.path().join("folder");
        write(outer.path(), "secret.tex", b"beside the folder\n");
        write(root, ".gitignore", b"build/\n*.bib\n");
        write(root, "main.tex", b"main\n");
        write(root, "build/out.tex", b"ignored by directory\n");
        write(root, "refs.bib", b"ignored by pattern\n");
        write(root, "latin.tex", &[b'c', b'a', b'f', 0xe9]);
        let scan = scan(root, &Rules::default(), None).unwrap();
        assert_eq!(names(&scan), ["main.tex"]);

        let asked: Vec<String> = [
            "main.tex",
            "build/out.tex",
            "refs.bib",
            "latin.tex",
            "new.tex",
        ]
        .iter()
        .map(|path| path.to_string())
        .collect();
        let left_out = scan.left_out(root, &asked);
        assert_eq!(
            left_out.iter().map(String::as_str).collect::<Vec<_>>(),
            ["build/out.tex", "latin.tex", "refs.bib"],
            "listed files and absent ones are not left out"
        );
        // A path that climbs out of the directory is never probed.
        assert!(scan
            .left_out(root, &["../secret.tex".to_string()])
            .is_empty());
    }

    #[test]
    fn compare_finds_new_changed_and_deleted_paths() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "same.tex", b"same\n");
        write(dir.path(), "edited.tex", b"after\n");
        write(dir.path(), "new.tex", b"new\n");
        let scan = scan(dir.path(), &Rules::default(), None).unwrap();
        let record = |text: &str| FileRecord {
            kind: Kind::Text,
            sha: Digest::of(text.as_bytes()).to_hex(),
        };
        let recorded = BTreeMap::from([
            ("same.tex".to_string(), record("same\n")),
            ("edited.tex".to_string(), record("before\n")),
            ("gone.tex".to_string(), record("gone\n")),
        ]);
        let changes = compare(dir.path(), &recorded, &scan);
        assert_eq!(changes.added, ["new.tex"]);
        assert_eq!(changes.changed, ["edited.tex"]);
        assert_eq!(changes.deleted, ["gone.tex"]);
        assert_eq!(changes.count(), 3);
        assert!(compare(dir.path(), &scan.records(), &scan).is_empty());
    }

    #[test]
    fn a_recorded_file_that_is_now_ignored_is_not_deleted_but_one_that_is_gone_is() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, ".gitignore", b"build/\n*.bib\n");
        write(root, "main.tex", b"main\n");
        write(root, "build/out.tex", b"built\n");
        write(root, "refs.bib", b"@book{}\n");
        write(root, "latin.tex", &[b'c', b'a', b'f', 0xe9]);
        let scan = scan(root, &Rules::default(), None).unwrap();
        assert_eq!(names(&scan), ["main.tex"]);

        let record = |text: &str| FileRecord {
            kind: Kind::Text,
            sha: Digest::of(text.as_bytes()).to_hex(),
        };
        let recorded = BTreeMap::from([
            ("main.tex".to_string(), record("main\n")),
            ("build/out.tex".to_string(), record("old build\n")),
            ("refs.bib".to_string(), record("@book{}\n")),
            ("latin.tex".to_string(), record("cafe\n")),
            ("gone.tex".to_string(), record("gone\n")),
        ]);
        let changes = compare(root, &recorded, &scan);
        assert_eq!(
            changes.deleted,
            ["gone.tex"],
            "only the file that is not on disk any more"
        );
        assert!(changes.added.is_empty() && changes.changed.is_empty());
        assert_eq!(changes.count(), 1);

        let without_gone: BTreeMap<String, FileRecord> = recorded
            .into_iter()
            .filter(|(path, _)| path != "gone.tex")
            .collect();
        assert!(compare(root, &without_gone, &scan).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_recorded_file_in_an_unreadable_directory_is_not_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "main.tex", b"main\n");
        write(root, "locked/inner.tex", b"inner\n");
        let record = |text: &str| FileRecord {
            kind: Kind::Text,
            sha: Digest::of(text.as_bytes()).to_hex(),
        };
        let recorded = BTreeMap::from([
            ("main.tex".to_string(), record("main\n")),
            ("locked/inner.tex".to_string(), record("inner\n")),
        ]);
        let Some(_locked) = testing::lock(&root.join("locked")) else {
            return;
        };
        let scan = scan(root, &Rules::default(), None).unwrap();
        assert_eq!(names(&scan), ["main.tex"]);

        let asked = ["locked/inner.tex".to_string(), "locked/new.tex".to_string()];
        assert_eq!(
            scan.left_out(root, &asked)
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>(),
            ["locked/inner.tex", "locked/new.tex"],
            "a path that cannot be looked at is not an absent one"
        );
        let changes = compare(root, &recorded, &scan);
        assert!(changes.is_empty(), "{changes:?}");
    }

    #[test]
    fn a_recorded_file_that_is_not_found_is_deleted_whether_or_not_its_directory_is() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "main.tex", b"main\n");
        std::fs::create_dir(root.join("kept")).unwrap();
        let record = |text: &str| FileRecord {
            kind: Kind::Text,
            sha: Digest::of(text.as_bytes()).to_hex(),
        };
        let recorded = BTreeMap::from([
            ("main.tex".to_string(), record("main\n")),
            ("kept/gone.tex".to_string(), record("gone\n")),
            ("vanished/gone.tex".to_string(), record("gone\n")),
        ]);
        let scan = scan(root, &Rules::default(), None).unwrap();
        assert!(scan.left_out(root, recorded.keys()).is_empty());
        let changes = compare(root, &recorded, &scan);
        assert_eq!(changes.deleted, ["kept/gone.tex", "vanished/gone.tex"]);
        assert_eq!(changes.count(), 2);
    }

    #[test]
    fn a_recorded_file_git_marks_unset_is_not_deleted() {
        let Some((dir, git)) = crate::git::testing::repository() else {
            return;
        };
        write(dir.path(), ".gitattributes", b"private/** -librepaper\n");
        write(dir.path(), "main.tex", b"main\n");
        write(dir.path(), "private/draft.tex", b"draft\n");
        let scan = scan(git.dir(), &Rules::default(), Some(&git)).unwrap();
        assert_eq!(names(&scan), ["main.tex"]);

        let record = |text: &str| FileRecord {
            kind: Kind::Text,
            sha: Digest::of(text.as_bytes()).to_hex(),
        };
        let recorded = BTreeMap::from([
            ("main.tex".to_string(), record("main\n")),
            ("private/draft.tex".to_string(), record("draft\n")),
        ]);
        assert!(compare(git.dir(), &recorded, &scan).is_empty());
    }

    #[test]
    fn a_file_git_marks_unset_is_left_out() {
        let Some((dir, git)) = crate::git::testing::repository() else {
            return;
        };
        write(dir.path(), ".gitattributes", b"private/** -librepaper\n");
        write(dir.path(), "main.tex", b"main\n");
        write(dir.path(), "private/draft.tex", b"draft\n");
        let with_git = scan(git.dir(), &Rules::default(), Some(&git)).unwrap();
        assert_eq!(names(&with_git), ["main.tex"]);
        let without = scan(git.dir(), &Rules::default(), None).unwrap();
        assert_eq!(names(&without), ["main.tex", "private/draft.tex"]);
    }
}
