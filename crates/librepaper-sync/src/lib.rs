//! Internal to librepaper: no stable API, versioned in lockstep with it.
//!
//! Sync between a working directory and a web project. This is the logic
//! behind `librepaper pull` and `librepaper push`, and what the desktop app
//! runs in process.
//!
//! The web project is the truth. A directory records which version of it it
//! last took in and the hash of every synced file as of then (`State`). `pull`
//! brings the project's named versions in: in a git repository as commits on
//! `refs/librepaper/main` that git merges, elsewhere as files written into the
//! folder. `push` sends what the directory changed since, as one named
//! version, and is refused when the web changed a file it touches. `branch`
//! needs no directory: it treats a fetched branch as a set of files, and is
//! the only part that merges text itself. Nothing here holds a credential for
//! a forge or speaks the git protocol.

pub mod branch;
mod chain;
mod client;
mod diff;
mod error;
#[cfg(test)]
mod fake;
mod files;
mod folder;
mod git;
mod link;
mod lock;
mod preview;
mod pull;
mod push;
mod rules;
mod state;
mod walk;

pub use client::Client;
pub use error::Error;
pub use files::{FileRecord, Kind};
pub use folder::{
    apply_folder, folder_diff, review_folder, FolderApplyOptions, FolderComparison, FolderDiff,
    FolderDirection, FolderRow, FolderRowKind,
};
pub use git::check_merge_ignored;
pub use link::Link;
pub use lock::{lock_folder, lock_repository, SyncLock};
pub use preview::{preview, preview_with_revision, project_revision, Preview};
pub use pull::{
    merge_reviewed, move_to_trash, pull, pull_reviewed, MergeOutcome, PullOptions, PullOutcome,
    VersionCommit,
};
pub use push::{
    changes_here, commit_summary, plan, publish, push, push_reviewed, retry_pending, web_changed,
    CommitSummary, PlannedChange, PushOptions, PushOutcome,
};
pub use rules::Rules;
pub use state::{
    current_branch, directory_identity, rebind_folder, same_directory, store_for, Fetched,
    FileStore, GitRefStore, PendingPush, Pushed, State, StateStore,
};
