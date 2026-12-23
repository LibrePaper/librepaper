use std::path::{Path, PathBuf};

/// What can go wrong in a sync, in the terms a caller acts on.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// The text is not a project URL.
    #[error("{0}")]
    Link(String),
    /// The directory has no recorded link to a project.
    #[error("this directory is not linked to a project")]
    NotLinked,
    /// The repository has a merge in progress, so its files may hold conflict
    /// markers.
    #[error("a merge is in progress; resolve the conflicts and commit, then push")]
    Merging,
    /// What these paths were last agreed to hold is unknown, so they cannot be
    /// sent until a pull has compared them.
    #[error("pull to compare these paths again: {}", .0.join(", "))]
    MustCompare(Vec<String>),
    /// The folder at this path is not the one the state was bound to.
    #[error("this folder is not the one that was synced here before (it was replaced or restored); run `librepaper pull --rebind` to link it again and compare every file")]
    ReplacedDirectory,
    /// HEAD names no branch, so there is none to sync.
    #[error("HEAD is detached, so there is no branch to sync; check out the branch first, such as `git switch main`")]
    DetachedHead,
    /// The repository has no branch chosen for sync yet.
    #[error("this repository has no branch chosen for sync; it is on `{checked_out}`, so run again with `--branch {checked_out}` to sync that branch")]
    BranchUnbound { checked_out: String },
    /// The checkout is not on the branch sync is bound to.
    #[error("this checkout is on `{checked_out}` but sync uses `{expected}`; run `git switch {expected}` and try again")]
    BranchMismatch {
        expected: String,
        checked_out: String,
    },
    /// The branch asked for is not the one sync is bound to.
    #[error("sync is bound to `{bound}`, not `{requested}`; run `git switch {bound}` and leave out `--branch` or name `{bound}`")]
    BranchRebind { bound: String, requested: String },
    /// A branch was named for a directory that is not a repository.
    #[error("a branch applies only to a git repository, and this directory is a plain folder")]
    BranchNeedsRepository,
    /// Another CLI or desktop operation holds this repository's sync lock.
    #[error("another LibrePaper sync is already running in this repository")]
    SyncBusy,
    /// A web push was sent and its outcome is not known yet.
    #[error("an earlier push was interrupted before its outcome was known; run `librepaper push` to settle it first")]
    PendingPush,
    /// The working inputs no longer match the reviewed comparison.
    #[error("The connection changed after comparison. Compare again before syncing.")]
    ReviewStale,
    /// A reviewed transfer would delete paths outside the confirmation.
    #[error("The files to delete changed after comparison. Compare again before syncing.")]
    UnreviewedDeletions(Vec<String>),
    /// An empty previously synced folder may be unavailable or unmounted.
    #[error("The folder has no synced files. Check the folder before pulling.")]
    FolderEmpty,
    /// Every conflict needs an explicit choice or skip.
    #[error("Choose a side or skip each conflict before syncing.")]
    FolderConflicts(Vec<String>),
    /// A pending suggestion prevents the selected project file from changing.
    #[error("A pending suggestion prevents syncing {0}.")]
    FolderSuggestion(String),
    /// The interrupted push was sent under another sign-in.
    #[error("the interrupted push was sent under a different sign-in; sign in as the same account and run `librepaper push` again")]
    PendingActor,
    /// The directory is linked to another project than the one named.
    #[error(
        "this directory is linked to {linked}, not {named}; unlink it before using another project"
    )]
    OtherProject { linked: String, named: String },
    /// The server answered with a failure status.
    #[error("{detail} ({status})")]
    Http { status: u16, detail: String },
    /// The server could not be reached, or did not finish answering.
    #[error("{0}")]
    Network(String),
    /// A git command failed, or git is not there.
    #[error("git: {0}")]
    Git(String),
    /// A git command ran past its time limit and was stopped with its children.
    #[error("git {command} took too long (more than {seconds} seconds) and was stopped; a hook or filter in the repository may be stuck")]
    GitTimeout { command: String, seconds: u64 },
    /// A git command wrote more than sync will read.
    #[error("git {command} wrote more output than sync will read, so it was stopped")]
    GitOutput { command: String },
    #[error("{}: {source}", .path.display())]
    Io {
        path: PathBuf,
        source: std::io::Error,
    },
    /// The directory holds more than the deployment's rules allow.
    #[error("{0}")]
    Rules(String),
    /// The version asked for is before the project's trim point.
    #[error("the project's history before its trim point is gone")]
    Trimmed,
    /// The recorded state cannot be read or written.
    #[error("sync state: {0}")]
    State(String),
    /// A caller's mistake, or a reply that makes no sense.
    #[error("{0}")]
    Invalid(String),
}

impl Error {
    pub(crate) fn io(path: &Path, source: std::io::Error) -> Error {
        Error::Io {
            path: path.to_path_buf(),
            source,
        }
    }
}
