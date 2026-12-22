//! A process-wide lock for operations that read or update a repository's sync
//! refs. Linked worktrees share their common Git directory and therefore this
//! lock.

use librepaper_base::digest::Digest;
use std::fs::File;
use std::path::Path;
use std::process::Command;

use crate::error::Error;
use crate::state::GitRefStore;

/// Holds a repository's sync lock until dropped.
#[derive(Debug)]
pub struct SyncLock {
    file: File,
}

/// Closing the file alone is not enough: a child process started at that moment
/// holds a copy of it until it runs its program, and the lock with it.
impl Drop for SyncLock {
    fn drop(&mut self) {
        let _ = self.file.unlock();
    }
}

/// Locks the common Git directory for a top-level worktree. Plain folders and
/// subdirectories of a larger worktree have no Git sync refs to serialize.
pub fn lock_repository(dir: &Path) -> Result<Option<SyncLock>, Error> {
    let git_marker = dir.join(".git");
    if !git_marker
        .try_exists()
        .map_err(|error| Error::io(&git_marker, error))?
    {
        return Ok(None);
    }
    if GitRefStore::open(dir).is_none() {
        return Err(Error::Git(
            "could not find the shared Git directory for sync".into(),
        ));
    }
    let mut command = Command::new("git");
    librepaper_base::git_env::scrub(&mut command, true);
    let output = command
        .arg("-C")
        .arg(dir)
        .args(["rev-parse", "--git-common-dir"])
        .output()
        .map_err(|error| Error::io(dir, error))?;
    if !output.status.success() {
        return Err(Error::Git(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }
    let common = String::from_utf8(output.stdout).map_err(|error| {
        Error::Invalid(format!("Git returned an unreadable common dir: {error}"))
    })?;
    let common = Path::new(common.trim_end_matches(['\r', '\n']));
    let common = if common.is_absolute() {
        common.to_path_buf()
    } else {
        dir.join(common)
    };
    let lock_path = common.join("librepaper-sync.lock");
    let file = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(&lock_path)
        .map_err(|error| Error::io(&lock_path, error))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(SyncLock { file })),
        Err(std::fs::TryLockError::WouldBlock) => Err(Error::SyncBusy),
        Err(std::fs::TryLockError::Error(error)) => Err(Error::io(&lock_path, error)),
    }
}

/// Locks sync operations for a plain folder. The lock lives beside the
/// per-folder state key, so concurrent CLI processes serialize state loading,
/// file changes, and the final state save as one operation.
pub fn lock_folder(dir: &Path, state_home: &Path) -> Result<SyncLock, Error> {
    let canonical = std::fs::canonicalize(dir).map_err(|error| Error::io(dir, error))?;
    let key = Digest::of(canonical.to_string_lossy().as_bytes()).to_hex();
    let lock_path = state_home
        .join("librepaper")
        .join("sync")
        .join(format!("{key}.lock"));
    if let Some(parent) = lock_path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| Error::io(parent, error))?;
    }
    let file = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(&lock_path)
        .map_err(|error| Error::io(&lock_path, error))?;
    match file.try_lock() {
        Ok(()) => Ok(SyncLock { file }),
        Err(std::fs::TryLockError::WouldBlock) => Err(Error::SyncBusy),
        Err(std::fs::TryLockError::Error(error)) => Err(Error::io(&lock_path, error)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dropped_lock_is_free_while_a_child_still_holds_its_file() {
        let (folder, state) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let lock = lock_folder(folder.path(), state.path()).unwrap();
        // What a process forked at this moment has: another handle on the same open file.
        let _inherited = lock.file.try_clone().unwrap();
        assert!(matches!(
            lock_folder(folder.path(), state.path()),
            Err(Error::SyncBusy)
        ));
        drop(lock);
        lock_folder(folder.path(), state.path()).unwrap();
    }
}
