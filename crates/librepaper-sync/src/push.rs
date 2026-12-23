//! `push` and `publish`, and the cheap questions a desktop asks between them.

use std::collections::BTreeMap;
use std::path::Path;

use librepaper_base::digest::Digest;
use librepaper_base::text::LineEnding;
use serde_json::{json, Value};

use crate::client::{refusal, Client, Snapshot};
use crate::diff::{self, Patch};
use crate::files::{FileRecord, Kind};
use crate::git::Git;
use crate::link::Link;
use crate::pull::settle;
use crate::rules::Rules;
use crate::state::{PendingPush, Pushed, State, StateStore};
use crate::walk::{compare, scan, scan_commit, Local, LocalChanges, Scan};
use crate::Error;

/// How many pushed versions a state remembers until a pull meets them.
const MAX_PUSHED: usize = 200;

// Older servers only identify expired keys by this exact conflict message.
const LEGACY_EXPIRED_SYNC_KEY: &str = "the sync operation key expired or is dated too far in the future; refresh the project before trying again";

#[derive(Clone, Debug)]
pub struct PushOptions {
    /// What the version is called in the project's history.
    pub message: String,
    /// Who made the change, as git would say it. The account behind the
    /// credentials is recorded beside it.
    pub author: Option<String>,
    /// Paths the push leaves out, as if the directory did not hold them: exact
    /// paths, and directories with everything in them, relative to the
    /// directory with `/` between the parts. A file the caller makes in the
    /// directory that is not part of the project, such as a local render's
    /// output, goes here.
    pub exclude: Vec<String>,
    /// In a repository, the branch to sync. An unbound repository needs it on
    /// the first transfer; a bound one accepts only its own.
    pub branch: Option<String>,
    /// A commit of the repository to send instead of the working tree, such as
    /// `HEAD`. The files are read from that commit, so an edit saved since or
    /// a file git does not track is never sent, and a file the commit no
    /// longer holds is deleted on the web whatever the disk has. A directory
    /// that is not a repository refuses it.
    pub from_commit: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PushOutcome {
    /// The directory holds what the project last agreed on.
    Nothing,
    Pushed {
        label_sha: String,
        sequence: i64,
        /// How many files the push added, changed or deleted.
        files: usize,
    },
    /// These files changed on the web since they were last pulled.
    Refused { paths: Vec<String> },
    /// These files differ from a record an earlier version of LibrePaper
    /// wrote, which is not trusted until a pull has compared them.
    Uncompared { paths: Vec<String> },
    /// A pending suggestion is in the way of this file.
    Suggestion { path: String },
}

/// The change a push sends, before the assets it needs are uploaded.
struct Plan<'a> {
    dependencies: Vec<Value>,
    patches: Vec<Patch>,
    create: Vec<Value>,
    delete: Vec<Value>,
    put_binary: Vec<Value>,
    rename: Vec<Value>,
    uploads: Vec<(String, &'a Local)>,
}

impl Plan<'_> {
    fn is_empty(&self) -> bool {
        self.patches.is_empty()
            && self.create.is_empty()
            && self.delete.is_empty()
            && self.put_binary.is_empty()
            && self.rename.is_empty()
    }

    fn body(&self, operation: &str, sync: Value) -> Value {
        let mut change = json!({
            "dependencies": self.dependencies,
            "patches": self.patches,
            "create": self.create,
            "delete": self.delete,
            "put_binary": self.put_binary,
        });
        // Only a push with a rename carries the key: an older server refuses
        // this checked field, and sends without renames must keep working on
        // it. The distinct name prevents an older server from silently
        // ignoring the hash nested in a legacy `rename` payload.
        if !self.rename.is_empty() {
            change["rename_checked"] = json!(self.rename);
        }
        json!({
            "operation": operation,
            "change": change,
            "sync": sync,
        })
    }
}

/// Pairs each deleted text file with an added text file of the same LF text,
/// which is a rename on disk. A file that was also edited has another hash
/// and stays a delete and a create. Each path pairs once, and a deleted path
/// takes the first unpaired match in sorted order. Returns `(from, to)`.
fn find_renames(
    recorded: &BTreeMap<String, FileRecord>,
    found: &Scan,
    changes: &LocalChanges,
) -> Vec<(String, String)> {
    let mut taken: Vec<&String> = Vec::new();
    let mut pairs = Vec::new();
    for from in &changes.deleted {
        let Some(before) = recorded.get(from) else {
            continue;
        };
        if before.kind != Kind::Text {
            continue;
        }
        let to = changes.added.iter().find(|to| {
            let file = &found.files[*to];
            !taken.contains(to) && file.kind == Kind::Text && file.sha == before.sha
        });
        if let Some(to) = to {
            taken.push(to);
            pairs.push((from.clone(), to.clone()));
        }
    }
    pairs
}

/// What to send for the paths that differ. `bases` holds the LF text each
/// changed text file was last agreed on. With `pair_renames` off, a rename is
/// sent as the delete and the create it was before.
fn plan_change<'a>(
    recorded: &BTreeMap<String, FileRecord>,
    found: &'a Scan,
    changes: &LocalChanges,
    bases: &BTreeMap<String, String>,
    pair_renames_too: bool,
) -> Plan<'a> {
    let mut plan = Plan {
        dependencies: Vec::new(),
        patches: Vec::new(),
        create: Vec::new(),
        delete: Vec::new(),
        put_binary: Vec::new(),
        rename: Vec::new(),
        uploads: Vec::new(),
    };
    // The source hash makes the rename conditional on the tree the push read.
    let renames = if pair_renames_too {
        find_renames(recorded, found, changes)
    } else {
        Vec::new()
    };
    let renamed_from = |path: &String| renames.iter().any(|(from, _)| from == path);
    let renamed_to = |path: &String| renames.iter().any(|(_, to)| to == path);
    for (from, to) in &renames {
        let expect = &recorded[from].sha;
        plan.rename
            .push(json!({"from": from, "to": to, "expect": expect}));
    }
    for path in changes.added.iter().filter(|path| !renamed_to(path)) {
        let file = &found.files[path];
        match file.kind {
            Kind::Text => plan.create.push(json!({
                "path": path,
                "text": file.text.as_deref().unwrap_or_default(),
            })),
            Kind::Asset => {
                plan.uploads.push((path.clone(), file));
                plan.put_binary
                    .push(json!({"path": path, "hash": file.sha, "expect": Value::Null}));
            }
        }
    }
    for path in &changes.changed {
        let file = &found.files[path];
        let Some(before) = recorded.get(path) else {
            continue;
        };
        match file.kind {
            Kind::Text => {
                let Some(base) = bases.get(path) else {
                    continue;
                };
                let edits = diff::patches(path, base, file.text.as_deref().unwrap_or_default());
                if edits.is_empty() {
                    continue;
                }
                plan.dependencies.push(dependency(path, &before.sha));
                plan.patches.extend(edits);
            }
            Kind::Asset => {
                plan.uploads.push((path.clone(), file));
                plan.put_binary
                    .push(json!({"path": path, "hash": file.sha, "expect": before.sha}));
            }
        }
    }
    for path in changes.deleted.iter().filter(|path| !renamed_from(path)) {
        let Some(before) = recorded.get(path) else {
            continue;
        };
        if before.kind == Kind::Text {
            plan.dependencies.push(dependency(path, &before.sha));
        }
        plan.delete
            .push(json!({"path": path, "expect": before.sha}));
    }
    plan
}

/// A text file the change reads: it must still hash to what was recorded.
fn dependency(path: &str, hash: &str) -> Value {
    json!({"path": path, "file_hash": hash, "start": 0, "end": 0, "exact": ""})
}

/// What the server said to a source change.
enum Sent {
    Accepted {
        sha: String,
        sequence: i64,
    },
    /// A definitive refusal: the change was not made.
    Refused(PushOutcome),
    /// The server cannot establish the outcome of the original attempt.
    SyncExpired,
}

/// Posts a source change and reads the answer. An answer that is neither an
/// acceptance nor a known refusal is an error, and settles nothing.
async fn send(client: &Client, slug: &str, body: &Value) -> Result<Sent, Error> {
    let (status, reply) = client.source_change(slug, body).await?;
    match status {
        200 => {}
        409 => match reply.get("reason").and_then(Value::as_str) {
            Some("changed") => {
                let listed = reply.get("paths").or_else(|| reply.get("files"));
                return Ok(Sent::Refused(PushOutcome::Refused {
                    paths: strings(listed),
                }));
            }
            Some("suggestion") => {
                return Ok(Sent::Refused(PushOutcome::Suggestion {
                    path: reply
                        .get("path")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                }));
            }
            Some("sync-expired") => return Ok(Sent::SyncExpired),
            Some("conflict") | None => {
                let error = refusal(status, &reply);
                if matches!(&error, Error::Http { detail, .. } if detail == LEGACY_EXPIRED_SYNC_KEY)
                {
                    return Ok(Sent::SyncExpired);
                }
                return Err(error);
            }
            _ => return Err(refusal(status, &reply)),
        },
        _ => return Err(refusal(status, &reply)),
    }
    let label = reply.get("label");
    let sha = label
        .and_then(|label| label.get("sha"))
        .and_then(Value::as_str)
        .ok_or_else(|| Error::Invalid("the server did not name the version it recorded".into()))?
        .to_string();
    let sequence = label
        .and_then(|label| label.get("sequence"))
        .and_then(Value::as_i64)
        .ok_or_else(|| {
            Error::Invalid("the server did not number the version it recorded".into())
        })?;
    Ok(Sent::Accepted { sha, sequence })
}

// The server rejects these before applying the operation. Older clients
// may already have saved one. Other HTTP errors remain ambiguous.
fn is_sync_validation_refusal(error: &Error) -> bool {
    matches!(
        error,
        Error::Http {
            status: 400 | 413 | 422,
            ..
        }
    )
}

// These responses identify validation of fields in this specific operation.
// A generic status such as 413 can be produced before the server looks up the
// operation key, so it cannot settle a replay whose first response was lost.
fn is_operation_validation_refusal(error: &Error, request: &Value) -> bool {
    matches!(error, Error::Http { status: 400, detail }
    if (detail.contains("sync.message must be") && request["sync"]["message"].as_str().is_some_and(|value| value.trim().is_empty() || value.chars().count() > 200))
        || (detail.contains("sync.author must be") && request["sync"]["author"].as_str().is_some_and(|value| value.trim().is_empty() || value.chars().count() > 100))
        || (detail == "the change is malformed: a legacy sync rename requires a source hash"
            && request["change"]["rename"].as_array().is_some_and(|renames| {
                renames.iter().any(|rename| {
                    matches!(rename.get("expect"), None | Some(Value::Null))
                })
            })))
}

/// Posts the request a pending push holds and settles the state by what the
/// server said. Only the effects saved with the request are applied. A
/// refusal clears the attempt and leaves the baseline where it was. An
/// expired key requires a fresh comparison of its paths. Other ambiguous
/// errors keep the attempt, key and effects for the next push. `renamed` is how
/// many of the files are renames, which the summary counts once.
async fn settle_pending(
    client: &Client,
    store: &dyn StateStore,
    state: &mut State,
    pending: &PendingPush,
    renamed: usize,
    replay: bool,
) -> Result<PushOutcome, Error> {
    let slug = state.link.slug.clone();
    let sent = match send(client, &slug, &pending.request).await {
        Err(error)
            if is_sync_validation_refusal(&error)
                && (!replay || is_operation_validation_refusal(&error, &pending.request)) =>
        {
            state.pending = None;
            store.save(state)?;
            return Err(error);
        }
        result => result?,
    };
    match sent {
        Sent::SyncExpired => {
            // An unavailable receipt leaves the original outcome unknown.
            state.mark_uncertain(
                pending
                    .upsert_files
                    .keys()
                    .chain(&pending.deleted_paths)
                    .cloned(),
            );
            state.pending = None;
            store.save(state)?;
            Err(Error::Http {
                status: 409,
                detail: "The server can no longer confirm the previous push. Refresh the project and review your local changes before pushing again.".into(),
            })
        }
        Sent::Refused(outcome) => {
            state.pending = None;
            store.save(state)?;
            Ok(outcome)
        }
        Sent::Accepted { sha, sequence } => {
            state.uncertain.retain(|path| {
                !pending.upsert_files.contains_key(path) && !pending.deleted_paths.contains(path)
            });
            state.files.extend(pending.upsert_files.clone());
            for path in &pending.deleted_paths {
                state.files.remove(path);
            }
            state.synced.extend(
                pending
                    .upsert_files
                    .keys()
                    .chain(&pending.deleted_paths)
                    .cloned(),
            );
            state.pushed.push(Pushed {
                label: sha.clone(),
                commit: pending.commit.clone(),
            });
            let excess = state.pushed.len().saturating_sub(MAX_PUSHED);
            state.pushed.drain(..excess);
            if pending.commit.is_some() {
                state.head = pending.commit.clone();
            }
            // The project's head moved with this push, so the next pull reads
            // it once.
            state.web_head = None;
            state.pending = None;
            store.save(state)?;
            Ok(PushOutcome::Pushed {
                label_sha: sha,
                sequence,
                files: (pending.upsert_files.len() + pending.deleted_paths.len())
                    .saturating_sub(renamed),
            })
        }
    }
}

/// How many renames a pending push carries. Each one is a file in both the
/// upserts and the deletes, and counts once.
fn renames_in(pending: &PendingPush) -> usize {
    pending.request["change"]["rename_checked"]
        .as_array()
        .or_else(|| pending.request["change"]["rename"].as_array())
        .map_or(0, Vec::len)
}

fn validate_sync_metadata(options: &PushOptions) -> Result<(), Error> {
    let message_len = options.message.chars().count();
    if options.message.trim().is_empty() || !(1..=200).contains(&message_len) {
        return Err(Error::Invalid(
            "a push message must be 1 to 200 characters".into(),
        ));
    }
    if options
        .author
        .as_deref()
        .map(str::trim)
        .is_some_and(|author| author.chars().count() > 100)
    {
        return Err(Error::Invalid(
            "a push author must be at most 100 characters".into(),
        ));
    }
    Ok(())
}

/// Sends the directory's changes to the project as one named version. A push
/// that was posted and never settled is settled first, from the request and
/// effects saved before it was posted; files changed since are new work for
/// the same call.
pub async fn push(
    client: &Client,
    dir: &Path,
    store: &dyn StateStore,
    options: &PushOptions,
) -> Result<PushOutcome, Error> {
    push_inner(client, dir, store, options, None).await
}

/// Sends only the committed source and checked project snapshot that were approved.
pub async fn push_reviewed(
    client: &Client,
    dir: &Path,
    store: &dyn StateStore,
    options: &PushOptions,
    revision: &str,
    deletions: &[String],
) -> Result<PushOutcome, Error> {
    let reviewed = Reviewed {
        revision,
        deletions,
    };
    push_inner(client, dir, store, options, Some(reviewed)).await
}

async fn push_inner(
    client: &Client,
    dir: &Path,
    store: &dyn StateStore,
    options: &PushOptions,
    reviewed: Option<Reviewed<'_>>,
) -> Result<PushOutcome, Error> {
    let mut state = store.load()?.ok_or(Error::NotLinked)?;
    if store.repository().is_none() {
        state.bind_directory(dir)?;
        crate::pull::recover_folder_step(dir, store, &mut state)?;
    }
    if reviewed.is_some() {
        state.refuse_while_pending()?;
    }
    let git = store.repository().map(Git::at);
    // A merge that stopped with conflicts leaves markers in the files.
    if let Some(git) = &git {
        if git.succeeds(&["rev-parse", "-q", "--verify", "MERGE_HEAD"])
            || !git.unmerged()?.is_empty()
        {
            return Err(Error::Merging);
        }
    }
    if state.pin_branch(store.repository(), options.branch.as_deref())? {
        store.save(&state)?;
    }
    let mut settled = None;
    if let Some(pending) = state.pending.clone() {
        let actor = client.actor().await?;
        if pending.actor != actor && pending.actor != client.legacy_actor() {
            return Err(Error::PendingActor);
        }
        let resumed = renames_in(&pending);
        match settle_pending(client, store, &mut state, &pending, resumed, true).await? {
            outcome @ PushOutcome::Pushed { .. } => settled = Some(outcome),
            refused => return Ok(refused),
        }
    }
    let rules = client.rules().await?;
    state.pin_branch(store.repository(), None)?;
    if let Some(git) = &git {
        if settle(git, &mut state) {
            store.save(&state)?;
        }
    }
    // The commit a push from a commit reads. The pending push records this
    // one, not whatever HEAD is once the network has answered.
    let (found, source_commit) = scan_source(dir, &rules, git.as_ref(), options)?;
    let previous = (state.uncertain.clone(), state.legacy.clone());
    state.mark_uncertain(found.unavailable(dir, state.files.keys()));
    let refused: Vec<String> = state
        .files
        .keys()
        .filter(|path| rules.check(path).is_err())
        .cloned()
        .collect();
    state.mark_uncertain(refused);
    state.trust_legacy(|path, record| found.holds(path, record));
    if previous != (state.uncertain.clone(), state.legacy.clone()) {
        store.save(&state)?;
    }
    let changes = sync_changes(
        dir,
        &state,
        &found,
        git.as_ref(),
        options.from_commit.is_some(),
    )?;
    if let Some(git) = &git {
        let unverified = state.legacy.len();
        trust_recorded_commit(git, &mut state, &changes);
        if state.legacy.len() != unverified {
            store.save(&state)?;
        }
    }
    if changes.is_empty() {
        return Ok(settled.unwrap_or(PushOutcome::Nothing));
    }
    let unknown = uncertain_changes(&state, &changes);
    if !unknown.is_empty() {
        return Ok(if unknown.iter().all(|path| state.legacy.contains(path)) {
            PushOutcome::Uncompared { paths: unknown }
        } else {
            PushOutcome::Refused { paths: unknown }
        });
    }
    validate_sync_metadata(options)?;
    if !changes.added.is_empty() && found.files.len() > rules.max_files {
        return Err(too_many(&rules, found.files.len()));
    }
    let slug = state.link.slug.clone();

    // A patch names the text it replaces, so the text the edits were made
    // against is read from the project, and must still be what was recorded.
    let (bases, moved) = read_bases(client, &slug, &state, &found, &changes).await?;
    if !moved.is_empty() {
        return Ok(PushOutcome::Refused { paths: moved });
    }

    let recorded = state.files.clone();
    let source = PushSource {
        recorded: &recorded,
        found: &found,
        changes: &changes,
        bases: &bases,
        commit: source_commit,
        agreed: None,
    };
    let context = PushContext {
        client,
        dir,
        store,
        options,
    };
    match context
        .send(&mut state, source, reviewed, || Ok(()))
        .await?
    {
        PushOutcome::Nothing => Ok(settled.unwrap_or(PushOutcome::Nothing)),
        outcome => Ok(outcome),
    }
}

struct PushSource<'a> {
    recorded: &'a BTreeMap<String, FileRecord>,
    found: &'a Scan,
    changes: &'a LocalChanges,
    bases: &'a BTreeMap<String, String>,
    commit: Option<String>,
    /// The records the baseline takes for the paths sent, where they are not
    /// what was sent.
    agreed: Option<&'a BTreeMap<String, FileRecord>>,
}

/// The reviewed paths a transfer into the project sends.
pub(crate) struct Transfer<'a> {
    pub found: &'a Scan,
    pub web: &'a Snapshot,
    pub paths: &'a [String],
    /// The project revision the review read.
    pub revision: &'a str,
    /// What the other side holds at each path, when the text sent is a merge
    /// it has not seen. The baseline must then name what it holds: a record of
    /// the merge would make the next comparison take that side for the newer.
    pub agreed: Option<&'a BTreeMap<String, FileRecord>>,
}

/// What a person approved: the project revision to send against and the
/// files they agreed to remove.
#[derive(Clone, Copy)]
struct Reviewed<'a> {
    revision: &'a str,
    deletions: &'a [String],
}

pub(crate) struct PushContext<'a> {
    pub client: &'a Client,
    pub dir: &'a Path,
    pub store: &'a dyn StateStore,
    pub options: &'a PushOptions,
}

impl PushContext<'_> {
    /// Sends the reviewed folder paths using their reviewed project records
    /// as the checked bases, including paths settled in favor of the folder.
    pub(crate) async fn send_folder(
        &self,
        state: &mut State,
        transfer: &Transfer<'_>,
        recheck: impl Fn() -> Result<(), Error>,
    ) -> Result<PushOutcome, Error> {
        let Transfer { found, web, .. } = *transfer;
        validate_sync_metadata(self.options)?;
        let mut changes = LocalChanges::default();
        for path in transfer.paths {
            match (found.files.get(path), web.files.get(path)) {
                (Some(local), Some(project))
                    if local.kind == project.kind
                        && (project.kind != Kind::Text || web.texts.contains_key(path)) =>
                {
                    changes.changed.push(path.clone());
                }
                (Some(_), None) => changes.added.push(path.clone()),
                (None, Some(_)) => changes.deleted.push(path.clone()),
                _ => return Err(Error::ReviewStale),
            }
        }
        let source = PushSource {
            recorded: &web.files,
            found,
            changes: &changes,
            bases: &web.texts,
            commit: None,
            agreed: transfer.agreed,
        };
        let reviewed = Reviewed {
            revision: transfer.revision,
            deletions: &changes.deleted,
        };
        self.send(state, source, Some(reviewed), recheck).await
    }

    async fn send(
        &self,
        state: &mut State,
        source: PushSource<'_>,
        reviewed: Option<Reviewed<'_>>,
        recheck: impl Fn() -> Result<(), Error>,
    ) -> Result<PushOutcome, Error> {
        let slug = state.link.slug.clone();
        // An older server cannot parse the `rename_checked` key and answers the body as
        // malformed. That push is sent once more as the delete and the create it
        // was before, with a new request key, since the refused one was never
        // recorded.
        let mut pair_renames = true;
        loop {
            let plan = plan_change(
                source.recorded,
                source.found,
                source.changes,
                source.bases,
                pair_renames,
            );
            if plan.is_empty() {
                return Ok(PushOutcome::Nothing);
            }
            if let Some(Reviewed { deletions, .. }) = reviewed {
                let unexpected: Vec<String> = plan
                    .delete
                    .iter()
                    .filter_map(|delete| delete["path"].as_str())
                    .filter(|path| !deletions.iter().any(|approved| approved == path))
                    .map(str::to_owned)
                    .collect();
                if !unexpected.is_empty() {
                    return Err(Error::UnreviewedDeletions(unexpected));
                }
            }
            for (path, file) in &plan.uploads {
                upload(self.client, &slug, path, file).await?;
            }
            if self.store.binds_directory() {
                state.bind_directory(self.dir)?;
            }
            let mut sync = json!({"provider": "cli", "message": self.options.message});
            if let Some(author) = self
                .options
                .author
                .as_deref()
                .map(str::trim)
                .filter(|author| !author.is_empty())
            {
                sync["author"] = json!(author);
            }
            let actor = self.client.actor().await?;
            if let Some(Reviewed { revision, .. }) = reviewed {
                if crate::preview::project_revision(self.client, &state.link).await? != revision {
                    return Err(Error::ReviewStale);
                }
            }
            let request_key = librepaper_base::util::new_request_key();
            let request = plan.body(&request_key, sync);
            let upsert_files = source
                .changes
                .added
                .iter()
                .chain(&source.changes.changed)
                .map(|path| {
                    let agreed = source.agreed.and_then(|agreed| agreed.get(path)).cloned();
                    let record = agreed.unwrap_or_else(|| source.found.files[path].record());
                    (path.clone(), record)
                })
                .collect();
            let pending = PendingPush {
                request_key,
                actor,
                request,
                upsert_files,
                deleted_paths: source.changes.deleted.clone(),
                commit: source.commit.clone().or_else(|| {
                    self.store
                        .repository()
                        .and_then(|root| Git::at(root).rev("HEAD"))
                }),
            };
            // Saved before the post, so an answer that never arrives can be settled
            // by the next push. When the save fails nothing has been sent.
            recheck()?;
            state.pin_branch(self.store.repository(), None)?;
            state.pending = Some(pending.clone());
            self.store.save(state)?;
            let renamed = plan.rename.len();
            match settle_pending(self.client, self.store, state, &pending, renamed, false).await {
                Err(error) if pair_renames && !plan.rename.is_empty() && refuses_rename(&error) => {
                    state.pending = None;
                    self.store.save(state)?;
                    pair_renames = false;
                }
                outcome => return outcome,
            }
        }
    }
}

/// Settles a saved push without reading or sending any newer local work.
/// Desktop recovery uses this so pressing Retry cannot publish a second
/// version from a checkout that changed after the interrupted request.
pub async fn retry_pending(
    client: &Client,
    store: &dyn StateStore,
) -> Result<Option<PushOutcome>, Error> {
    let mut state = store.load()?.ok_or(Error::NotLinked)?;
    state.pin_branch(store.repository(), None)?;
    let Some(pending) = state.pending.clone() else {
        return Ok(None);
    };
    let actor = client.actor().await?;
    if pending.actor != actor && pending.actor != client.legacy_actor() {
        return Err(Error::PendingActor);
    }
    let resumed = renames_in(&pending);
    settle_pending(client, store, &mut state, &pending, resumed, true)
        .await
        .map(Some)
}

/// Reads the files a push or its plan looks at: the working tree, or the
/// commit `options.from_commit` names. Returns the scan and that commit.
fn scan_source(
    dir: &Path,
    rules: &Rules,
    git: Option<&Git>,
    options: &PushOptions,
) -> Result<(Scan, Option<String>), Error> {
    match &options.from_commit {
        Some(commit) => {
            let git = git.ok_or_else(|| {
                Error::Invalid(
                    "a push from a commit needs a git repository, and this directory is a plain folder"
                        .into(),
                )
            })?;
            let commit = git.rev(commit).ok_or_else(|| {
                Error::Invalid(format!("{commit} is not a commit in this repository"))
            })?;
            let found = scan_commit(git, &commit, rules, &options.exclude)?;
            Ok((found, Some(commit)))
        }
        None => Ok((scan(dir, rules, git, &options.exclude)?, None)),
    }
}

/// The text each edited file was last agreed on, read from the project, and
/// the edited files whose project text is no longer what was recorded.
async fn read_bases(
    client: &Client,
    slug: &str,
    state: &State,
    found: &Scan,
    changes: &LocalChanges,
) -> Result<(BTreeMap<String, String>, Vec<String>), Error> {
    let mut bases: BTreeMap<String, String> = BTreeMap::new();
    let mut moved = Vec::new();
    let edited: Vec<&String> = changes
        .changed
        .iter()
        .filter(|path| found.files[*path].kind == Kind::Text)
        .collect();
    if !edited.is_empty() {
        let head = client.head(slug).await?;
        for path in edited {
            let recorded = &state.files[path];
            match (head.files.get(path), head.texts.get(path)) {
                (Some(now), Some(text)) if now.sha == recorded.sha => {
                    bases.insert(path.clone(), text.clone());
                }
                _ => moved.push(path.clone()),
            }
        }
    }
    Ok((bases, moved))
}

/// One file a push would send.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlannedChange {
    pub path: String,
    /// `"added"`, `"modified"`, `"deleted"` or `"renamed"` (the path is the new one).
    pub change: String,
}

/// The files `push` would send now, from the same inputs. Sends nothing and
/// saves nothing: a push left pending is not settled, and the branch is
/// checked but not bound.
pub async fn plan(
    client: &Client,
    dir: &Path,
    store: &dyn StateStore,
    options: &PushOptions,
) -> Result<Vec<PlannedChange>, Error> {
    let mut state = store.load()?.ok_or(Error::NotLinked)?;
    if store.repository().is_none() {
        state.bind_directory(dir)?;
        if state.folder_step.is_some() {
            return Err(Error::Invalid(
                "run pull to recover the interrupted folder transfer".into(),
            ));
        }
    }
    let git = store.repository().map(Git::at);
    if let Some(git) = &git {
        if git.succeeds(&["rev-parse", "-q", "--verify", "MERGE_HEAD"])
            || !git.unmerged()?.is_empty()
        {
            return Err(Error::Merging);
        }
    }
    state.pin_branch(store.repository(), options.branch.as_deref())?;
    let rules = client.rules().await?;
    state.pin_branch(store.repository(), None)?;
    if let Some(git) = &git {
        settle(git, &mut state);
    }
    let (found, _) = scan_source(dir, &rules, git.as_ref(), options)?;
    state.trust_legacy(|path, record| found.holds(path, record));
    let changes = sync_changes(
        dir,
        &state,
        &found,
        git.as_ref(),
        options.from_commit.is_some(),
    )?;
    if let Some(git) = &git {
        trust_recorded_commit(git, &mut state, &changes);
    }
    let unknown = uncertain_changes(&state, &changes);
    if !unknown.is_empty() {
        return Err(Error::Invalid(format!(
            "pull to compare these paths again: {}",
            unknown.join(", ")
        )));
    }
    if changes.is_empty() {
        return Ok(Vec::new());
    }
    validate_sync_metadata(options)?;
    if !changes.added.is_empty() && found.files.len() > rules.max_files {
        return Err(too_many(&rules, found.files.len()));
    }
    let slug = state.link.slug.clone();
    let (bases, _) = read_bases(client, &slug, &state, &found, &changes).await?;
    let renames = find_renames(&state.files, &found, &changes);
    let mut planned = Vec::new();
    let mut add = |path: &String, change: &str| {
        planned.push(PlannedChange {
            path: path.clone(),
            change: change.to_string(),
        });
    };
    for (_, to) in &renames {
        add(to, "renamed");
    }
    for path in changes
        .added
        .iter()
        .filter(|path| !renames.iter().any(|(_, to)| to == *path))
    {
        add(path, "added");
    }
    for path in &changes.changed {
        let file = &found.files[path];
        if !state.files.contains_key(path) {
            continue;
        }
        if file.kind == Kind::Text {
            // A text file with no patch to send is not part of the push. One
            // the project moved is refused by the push, and listed here.
            if let Some(base) = bases.get(path) {
                if diff::patches(path, base, file.text.as_deref().unwrap_or_default()).is_empty() {
                    continue;
                }
            }
        }
        add(path, "modified");
    }
    for path in changes
        .deleted
        .iter()
        .filter(|path| !renames.iter().any(|(from, _)| from == *path))
    {
        if state.files.contains_key(path) {
            add(path, "deleted");
        }
    }
    planned.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(planned)
}

/// Whether a refusal is an older server's answer to a body it could not
/// parse. An older server parses the body into a struct without the `rename`
/// key, and any parse error is answered as "the change is malformed". A
/// current server never calls a well-formed body malformed, and the caller
/// retries only a plan that carried renames.
fn refuses_rename(error: &Error) -> bool {
    matches!(error, Error::Http { status: 400, detail }
        if detail.contains("the change is malformed"))
}

/// Sends an asset the project does not hold yet.
async fn upload(client: &Client, slug: &str, path: &str, file: &Local) -> Result<(), Error> {
    if client.has_asset(slug, &file.sha).await? {
        return Ok(());
    }
    let bytes = file.asset_bytes(path)?;
    client.upload_asset(slug, bytes, &file.sha).await
}

fn strings(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn too_many(rules: &Rules, found: usize) -> Error {
    Error::Rules(format!(
        "a project may hold {} files and this directory has {found}",
        rules.max_files
    ))
}

/// The files a new project is created with: everything the scan found, with
/// its bytes.
fn upload_list(found: &Scan, rules: &Rules) -> Result<Vec<(String, Vec<u8>)>, Error> {
    if found.files.len() > rules.max_files {
        return Err(too_many(rules, found.files.len()));
    }
    let mut sent = Vec::with_capacity(found.files.len());
    for (path, file) in &found.files {
        let bytes = match &file.text {
            Some(text) => text.clone().into_bytes(),
            None => file.asset_bytes(path)?,
        };
        sent.push((path.clone(), bytes));
    }
    Ok(sent)
}

/// Creates a web project from the directory and links the directory to it.
/// Paths in `exclude` (see `PushOptions`) are not sent.
pub async fn publish(
    client: &Client,
    dir: &Path,
    store: &dyn StateStore,
    title: &str,
    exclude: &[String],
) -> Result<Link, Error> {
    if store.load()?.is_some() {
        return Err(Error::Invalid(
            "this directory is already linked to a project".into(),
        ));
    }
    let rules = client.rules().await?;
    let git = store.repository().map(Git::at);
    let found = scan(dir, &rules, git.as_ref(), exclude)?;
    let sent = upload_list(&found, &rules)?;
    let slug = client.publish(title, &sent).await?;
    let link = Link::at(client.site(), slug.clone());

    let mut state = State::new(link.clone());
    // The version the project was created with is the one this directory
    // already holds. Not knowing it only means the first pull reads more.
    state.pulled = client
        .labels(&slug, false, 1, None)
        .await
        .ok()
        .and_then(|page| page.labels.first().map(|label| label.sequence));
    state.files = found.records();
    state.synced = state.files.keys().cloned().collect();
    state.head = git.as_ref().and_then(|git| git.rev("HEAD"));
    if git.is_none() {
        state.bind_directory(dir)?;
    }
    store.save(&state)?;
    Ok(link)
}

/// A file that has changed or gone since an earlier client recorded it cannot
/// vouch for its record. The commit the state recorded can, when its tree
/// holds exactly the recorded contents.
fn trust_recorded_commit(git: &Git, state: &mut State, changes: &LocalChanges) {
    let Some(head) = state.head.clone().filter(|head| git.has_commit(head)) else {
        return;
    };
    state.trust_legacy(|path, record| {
        let sent = changes
            .changed
            .iter()
            .chain(&changes.deleted)
            .any(|changed| changed == path);
        if !sent {
            return false;
        }
        let Ok(bytes) = git.read(&["cat-file", "blob", &format!("{head}:{path}")]) else {
            return false;
        };
        let sha = match record.kind {
            Kind::Text => match std::str::from_utf8(&bytes) {
                Ok(text) => Digest::of(LineEnding::normalise(text).as_bytes()),
                Err(_) => return false,
            },
            Kind::Asset => Digest::of(&bytes),
        };
        sha.to_hex() == record.sha
    });
}

fn uncertain_changes(state: &State, changes: &LocalChanges) -> Vec<String> {
    changes
        .added
        .iter()
        .chain(&changes.changed)
        .chain(&changes.deleted)
        .filter(|path| state.uncertain.contains(*path))
        .cloned()
        .collect()
}

fn sync_changes(
    dir: &Path,
    state: &State,
    found: &Scan,
    git: Option<&Git>,
    from_commit: bool,
) -> Result<LocalChanges, Error> {
    let mut changes = compare(dir, &state.files, found);
    // Legacy Git state can contain paths it never imported or sent.
    if state.head.is_some() {
        changes.deleted.retain(|path| state.synced.contains(path));
    }
    // A scan can name a previously synced path as deleted even when the
    // current checkout leaves that path out of sync. Check exclusions against
    // deletion candidates directly: ignored and -librepaper paths need not
    // be present in the selected commit or on disk to carry those rules.
    if let Some(git) = git {
        let ignored = git.ignored(&changes.deleted)?;
        let unset = git.unset_librepaper(&changes.deleted)?;
        changes
            .deleted
            .retain(|path| !ignored.contains(path) && !unset.contains(path));
    }
    if !from_commit {
        if let Some(git) = git {
            let sparse = git.skip_worktree(&changes.deleted)?;
            changes.deleted.retain(|path| !sparse.contains(path));
        }
    }
    if git.is_none() && !changes.deleted.is_empty() && found.files.is_empty() {
        return Err(Error::Invalid(
            "none of the previously synced files remain in this folder; review the folder before deleting project files".into(),
        ));
    }
    Ok(changes)
}

/// How many synced files differ from what the project last agreed on. Reads
/// the directory and nothing else. Paths in `exclude` (see `PushOptions`) are
/// not counted.
pub fn changes_here(
    dir: &Path,
    state: &State,
    rules: &Rules,
    exclude: &[String],
) -> Result<usize, Error> {
    let git = Git::toplevel(dir);
    let found = scan(dir, rules, git.as_ref(), exclude)?;
    let changes = sync_changes(dir, state, &found, git.as_ref(), false)?;
    Ok(changes.count())
}

/// Whether the project has something this directory has not taken in: a named
/// version past `pulled`, or accepted files that differ from the ones the
/// state represents. The project's files are read only when its head identity
/// differs from the recorded one. A read that finds nothing new records the
/// identity in `store`, so the next check is cheap.
pub async fn web_changed(
    client: &Client,
    store: &dyn StateStore,
    state: &State,
) -> Result<bool, Error> {
    let page = client.labels(&state.link.slug, true, 1, None).await?;
    let named = page.labels.first().is_some_and(|label| match state.pulled {
        Some(pulled) => label.sequence > pulled,
        None => true,
    });
    if named {
        return Ok(true);
    }
    if page.head.is_some() && page.head == state.web_head {
        return Ok(false);
    }
    let rules = client.rules().await?;
    let mut current = client.head(&state.link.slug).await?;
    current.retain_synced(&rules);
    // A fetch not yet merged is what the directory is about to agree with.
    let recorded = match &state.fetched {
        Some(fetched) => &fetched.files,
        None => &state.files,
    };
    if current.files != *recorded {
        return Ok(true);
    }
    if page.head.is_some() {
        let mut seen = state.clone();
        seen.web_head = page.head;
        store.save(&seen)?;
    }
    Ok(false)
}

/// The latest commit of a repository, as a push's default message and author.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CommitSummary {
    /// The subject of `HEAD`, with "and N more" when several commits have
    /// been made since the last push.
    pub message: String,
    pub author: String,
}

fn take_chars(value: &str, max: usize) -> String {
    value.chars().take(max).collect()
}

pub fn commit_summary(dir: &Path, state: &State) -> Option<CommitSummary> {
    let git = Git::toplevel(dir)?;
    let subject = git.line(&["log", "-1", "--format=%s"]).ok()?;
    if subject.is_empty() {
        return None;
    }
    let author = git.line(&["log", "-1", "--format=%an"]).ok()?;
    let since = state.head.as_deref().and_then(|head| {
        let range = format!("{head}..HEAD");
        git.line(&["rev-list", "--count", range.as_str()])
            .ok()?
            .parse::<usize>()
            .ok()
    });
    let message = match since {
        Some(count) if count > 1 => format!("{subject} and {} more", count - 1),
        _ => subject,
    };
    Some(CommitSummary {
        message: take_chars(&message, 200),
        author: take_chars(&author, 100),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fake::{self, accepted, Answer, Fake};
    use crate::git::testing::{commit_all, identify, repository};
    use crate::link::Link;
    use crate::pull::{pull, PullOptions, PullOutcome};
    use crate::state::{FileStore, GitRefStore};

    fn write(dir: &Path, path: &str, bytes: &[u8]) {
        let target = dir.join(path);
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::write(target, bytes).unwrap();
    }

    fn record(kind: Kind, bytes: &[u8]) -> FileRecord {
        FileRecord {
            kind,
            sha: Digest::of(bytes).to_hex(),
        }
    }

    #[test]
    fn pending_rename_count_reads_checked_and_legacy_payloads() {
        let pending = |change| PendingPush {
            request_key: "op".into(),
            actor: "actor".into(),
            request: json!({"change": change}),
            upsert_files: BTreeMap::new(),
            deleted_paths: Vec::new(),
            commit: None,
        };
        assert_eq!(
            renames_in(&pending(
                json!({"rename_checked": [{"from": "a", "to": "b"}]})
            )),
            1
        );
        assert_eq!(
            renames_in(&pending(json!({"rename": [{"from": "a", "to": "b"}]}))),
            1
        );
    }

    #[test]
    fn a_push_is_patches_creates_deletes_and_assets_with_the_hashes_they_expect() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "edited.tex", b"alpha\nBETA\ngamma\n");
        write(dir.path(), "new.tex", b"fresh\n");
        write(dir.path(), "fig/new.png", b"new-figure");
        write(dir.path(), "fig/changed.png", b"after");
        write(dir.path(), "same.tex", b"same\n");
        let found = scan(dir.path(), &Rules::default(), None, &[]).unwrap();
        let recorded = BTreeMap::from([
            (
                "edited.tex".to_string(),
                record(Kind::Text, b"alpha\nbeta\ngamma\n"),
            ),
            ("same.tex".to_string(), record(Kind::Text, b"same\n")),
            ("gone.tex".to_string(), record(Kind::Text, b"gone\n")),
            (
                "fig/changed.png".to_string(),
                record(Kind::Asset, b"before"),
            ),
            (
                "fig/gone.png".to_string(),
                record(Kind::Asset, b"old-figure"),
            ),
        ]);
        let changes = compare(dir.path(), &recorded, &found);
        let bases =
            BTreeMap::from([("edited.tex".to_string(), "alpha\nbeta\ngamma\n".to_string())]);

        let plan = plan_change(&recorded, &found, &changes, &bases, true);
        assert_eq!(plan.patches.len(), 1);
        assert_eq!(plan.patches[0].exact, "beta");
        assert_eq!(plan.patches[0].replacement, "BETA");
        assert_eq!(plan.patches[0].start, 6);
        assert_eq!(plan.create, [json!({"path": "new.tex", "text": "fresh\n"})]);

        let edited = Digest::of(b"alpha\nbeta\ngamma\n").to_hex();
        let gone = Digest::of(b"gone\n").to_hex();
        assert_eq!(
            plan.dependencies,
            [
                dependency("edited.tex", &edited),
                dependency("gone.tex", &gone)
            ]
        );
        assert_eq!(
            plan.delete,
            [
                json!({"path": "fig/gone.png", "expect": Digest::of(b"old-figure").to_hex()}),
                json!({"path": "gone.tex", "expect": gone}),
            ]
        );
        assert_eq!(
            plan.put_binary,
            [
                json!({"path": "fig/new.png", "hash": Digest::of(b"new-figure").to_hex(), "expect": null}),
                json!({"path": "fig/changed.png", "hash": Digest::of(b"after").to_hex(), "expect": Digest::of(b"before").to_hex()}),
            ]
        );
        assert_eq!(plan.uploads.len(), 2);

        let body = plan.body("v2.1.0", json!({"provider": "cli", "message": "Edit"}));
        assert_eq!(body["operation"], "v2.1.0");
        assert_eq!(body["sync"]["provider"], "cli");
        assert_eq!(body["change"]["patches"][0]["path"], "edited.tex");
        assert_eq!(body["change"]["dependencies"][0]["start"], 0);
        assert_eq!(body["change"]["dependencies"][0]["exact"], "");
        let mut keys: Vec<&str> = body["change"]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort();
        assert_eq!(
            keys,
            ["create", "delete", "dependencies", "patches", "put_binary"],
            "exactly the fields the route reads"
        );
    }

    #[test]
    fn a_line_ending_only_edit_sends_nothing() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "a.tex", b"one\r\ntwo\r\n");
        let found = scan(dir.path(), &Rules::default(), None, &[]).unwrap();
        let recorded = BTreeMap::from([("a.tex".to_string(), record(Kind::Text, b"one\ntwo\n"))]);
        let changes = compare(dir.path(), &recorded, &found);
        assert!(changes.is_empty(), "the hashes are of the LF text");
        let plan = plan_change(&recorded, &found, &changes, &BTreeMap::new(), true);
        assert!(plan.is_empty());
    }

    #[test]
    fn a_deleted_asset_needs_no_dependency() {
        let dir = tempfile::tempdir().unwrap();
        let found = scan(dir.path(), &Rules::default(), None, &[]).unwrap();
        let recorded = BTreeMap::from([("fig/a.png".to_string(), record(Kind::Asset, b"x"))]);
        let changes = compare(dir.path(), &recorded, &found);
        let plan = plan_change(&recorded, &found, &changes, &BTreeMap::new(), true);
        assert!(plan.dependencies.is_empty());
        assert_eq!(plan.delete.len(), 1);
    }

    #[test]
    fn a_text_file_renamed_with_the_same_text_is_one_rename() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "new.tex", b"same\n");
        write(dir.path(), "kept.tex", b"kept\n");
        let found = scan(dir.path(), &Rules::default(), None, &[]).unwrap();
        let recorded = BTreeMap::from([
            ("old.tex".to_string(), record(Kind::Text, b"same\n")),
            ("kept.tex".to_string(), record(Kind::Text, b"kept\n")),
        ]);
        let changes = compare(dir.path(), &recorded, &found);
        let plan = plan_change(&recorded, &found, &changes, &BTreeMap::new(), true);
        let old_hash = record(Kind::Text, b"same\n").sha;
        assert_eq!(
            plan.rename,
            [json!({"from": "old.tex", "to": "new.tex", "expect": old_hash})]
        );
        assert!(plan.create.is_empty());
        assert!(plan.delete.is_empty());
        assert!(plan.dependencies.is_empty());
        let body = plan.body("v2.1.0", json!({}));
        assert_eq!(
            body["change"]["rename_checked"],
            json!([{"from": "old.tex", "to": "new.tex", "expect": record(Kind::Text, b"same\n").sha}])
        );

        // Without pairing the same change is the delete and the create.
        let plain = plan_change(&recorded, &found, &changes, &BTreeMap::new(), false);
        assert!(plain.rename.is_empty());
        assert_eq!(plain.create, [json!({"path": "new.tex", "text": "same\n"})]);
        assert_eq!(
            plain.delete,
            [json!({"path": "old.tex", "expect": record(Kind::Text, b"same\n").sha})]
        );
    }

    #[test]
    fn a_renamed_and_edited_file_is_still_a_delete_and_a_create() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "new.tex", b"alpha\nbeta\n");
        let found = scan(dir.path(), &Rules::default(), None, &[]).unwrap();
        let recorded = BTreeMap::from([("old.tex".to_string(), record(Kind::Text, b"alpha\n"))]);
        let changes = compare(dir.path(), &recorded, &found);
        let plan = plan_change(&recorded, &found, &changes, &BTreeMap::new(), true);
        assert!(plan.rename.is_empty());
        assert_eq!(
            plan.create,
            [json!({"path": "new.tex", "text": "alpha\nbeta\n"})]
        );
        assert_eq!(
            plan.dependencies,
            [dependency("old.tex", &record(Kind::Text, b"alpha\n").sha)]
        );
        assert_eq!(plan.delete.len(), 1);
    }

    #[test]
    fn a_rename_takes_the_first_unpaired_match_in_order() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "a.tex", b"same\n");
        write(dir.path(), "b.tex", b"same\n");
        let found = scan(dir.path(), &Rules::default(), None, &[]).unwrap();
        let recorded = BTreeMap::from([
            ("x.tex".to_string(), record(Kind::Text, b"same\n")),
            ("y.tex".to_string(), record(Kind::Text, b"same\n")),
        ]);
        let changes = compare(dir.path(), &recorded, &found);
        let plan = plan_change(&recorded, &found, &changes, &BTreeMap::new(), true);
        assert_eq!(
            plan.rename,
            [
                json!({"from": "x.tex", "to": "a.tex", "expect": record(Kind::Text, b"same\n").sha}),
                json!({"from": "y.tex", "to": "b.tex", "expect": record(Kind::Text, b"same\n").sha}),
            ]
        );
        assert!(plan.create.is_empty() && plan.delete.is_empty());
    }

    #[test]
    fn a_push_without_a_rename_sends_no_rename_key() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "new.tex", b"fresh\n");
        let found = scan(dir.path(), &Rules::default(), None, &[]).unwrap();
        let recorded = BTreeMap::new();
        let changes = compare(dir.path(), &recorded, &found);
        let plan = plan_change(&recorded, &found, &changes, &BTreeMap::new(), true);
        let body = plan.body("v2.1.0", json!({}));
        assert!(body["change"].get("rename_checked").is_none());
    }

    #[test]
    fn a_recorded_file_that_became_ignored_is_not_deleted_but_one_that_is_gone_is() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), ".gitignore", b"refs.bib\n");
        write(dir.path(), "main.tex", b"main\n");
        write(dir.path(), "refs.bib", b"@book{}\n");
        let found = scan(dir.path(), &Rules::default(), None, &[]).unwrap();
        let mut recorded = BTreeMap::from([
            ("main.tex".to_string(), record(Kind::Text, b"main\n")),
            ("refs.bib".to_string(), record(Kind::Text, b"@book{}\n")),
        ]);
        let changes = compare(dir.path(), &recorded, &found);
        assert!(
            changes.is_empty(),
            "the file left the sync, it was not deleted"
        );
        assert!(plan_change(&recorded, &found, &changes, &BTreeMap::new(), true).is_empty());

        recorded.insert("gone.tex".to_string(), record(Kind::Text, b"gone\n"));
        let changes = compare(dir.path(), &recorded, &found);
        let plan = plan_change(&recorded, &found, &changes, &BTreeMap::new(), true);
        let gone = Digest::of(b"gone\n").to_hex();
        assert_eq!(plan.delete, [json!({"path": "gone.tex", "expect": gone})]);
        assert_eq!(plan.dependencies, [dependency("gone.tex", &gone)]);
    }

    #[test]
    fn a_push_does_not_send_a_file_a_render_wrote() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "main.tex", b"main\n");
        write(dir.path(), "main.pdf", b"%PDF rendered");
        write(dir.path(), "main_files/libs/x.css", b"body {}\n");
        write(dir.path(), "fig/new.png", b"new-figure");
        let recorded = BTreeMap::from([("main.tex".to_string(), record(Kind::Text, b"main\n"))]);

        let listed = scan(dir.path(), &Rules::default(), None, &[]).unwrap();
        let changes = compare(dir.path(), &recorded, &listed);
        assert_eq!(
            changes.added,
            ["fig/new.png", "main.pdf", "main_files/libs/x.css"],
            "without the exclusion the render's files are a push"
        );

        let exclude = ["main.pdf".to_string(), "main_files".to_string()];
        let found = scan(dir.path(), &Rules::default(), None, &exclude).unwrap();
        let changes = compare(dir.path(), &recorded, &found);
        assert_eq!(changes.added, ["fig/new.png"]);
        let plan = plan_change(&recorded, &found, &changes, &BTreeMap::new(), true);
        assert!(plan.create.is_empty());
        assert_eq!(
            plan.put_binary,
            [
                json!({"path": "fig/new.png", "hash": Digest::of(b"new-figure").to_hex(), "expect": null})
            ]
        );
        assert_eq!(plan.uploads.len(), 1);
    }

    #[test]
    fn a_new_project_is_not_created_with_a_file_a_render_wrote() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "main.tex", b"main\n");
        write(dir.path(), "chapters/one.tex", b"one\n");
        write(dir.path(), "main.pdf", b"%PDF rendered");
        write(dir.path(), "main_files/libs/x.css", b"body {}\n");
        let rules = Rules::default();
        let paths = |exclude: &[String]| -> Vec<String> {
            let found = scan(dir.path(), &rules, None, exclude).unwrap();
            upload_list(&found, &rules)
                .unwrap()
                .into_iter()
                .map(|(path, _)| path)
                .collect()
        };
        assert_eq!(
            paths(&[]),
            [
                "chapters/one.tex",
                "main.pdf",
                "main.tex",
                "main_files/libs/x.css"
            ]
        );
        let exclude = ["main.pdf".to_string(), "main_files".to_string()];
        assert_eq!(paths(&exclude), ["chapters/one.tex", "main.tex"]);

        // The bytes sent are the files' own.
        let found = scan(dir.path(), &rules, None, &exclude).unwrap();
        let sent = upload_list(&found, &rules).unwrap();
        assert_eq!(sent[1], ("main.tex".to_string(), b"main\n".to_vec()));
    }

    #[test]
    fn librepaperignore_suppresses_additions_and_baseline_deletions() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), ".librepaperignore", b"private/\n");
        write(dir.path(), "private/new.tex", b"new");
        let mut state = State::new(Link::parse("https://app.librepaper.org/docs/paper").unwrap());
        state
            .files
            .insert("private/gone.tex".into(), record(Kind::Text, b"old"));
        let changes = changes_here(dir.path(), &state, &Rules::default(), &[]).unwrap();
        assert_eq!(changes, 0);
    }

    #[test]
    fn the_changes_here_leave_out_what_the_caller_excludes() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "main.tex", b"main\n");
        write(dir.path(), "main.pdf", b"%PDF rendered");
        write(dir.path(), "main_files/libs/x.css", b"body {}\n");
        let mut state = State::new(Link::parse("https://app.librepaper.org/docs/paper").unwrap());
        state.files = BTreeMap::from([("main.tex".to_string(), record(Kind::Text, b"main\n"))]);
        let rules = Rules::default();

        assert_eq!(changes_here(dir.path(), &state, &rules, &[]).unwrap(), 2);
        let exclude = ["main.pdf".to_string(), "main_files".to_string()];
        assert_eq!(
            changes_here(dir.path(), &state, &rules, &exclude).unwrap(),
            0
        );

        // A real edit is still counted beside them.
        write(dir.path(), "main.tex", b"edited\n");
        assert_eq!(
            changes_here(dir.path(), &state, &rules, &exclude).unwrap(),
            1
        );
    }

    #[test]
    fn conflict_paths_are_read_from_either_field() {
        let listed = json!(["a.tex", "b.tex"]);
        assert_eq!(strings(Some(&listed)), ["a.tex", "b.tex"]);
        assert!(strings(None).is_empty());
        assert!(strings(Some(&json!("a.tex"))).is_empty());
    }

    #[test]
    fn the_default_message_is_the_latest_commit_and_how_many_came_with_it() {
        let Some((dir, git)) = repository() else {
            return;
        };
        write(dir.path(), "a.tex", b"1\n");
        let first = commit_all(&git, "First");
        write(dir.path(), "a.tex", b"2\n");
        commit_all(&git, "Second");
        write(dir.path(), "a.tex", b"3\n");
        commit_all(&git, "Third");

        let mut state = State::new(Link::parse("https://app.librepaper.org/docs/paper").unwrap());
        let summary = commit_summary(git.dir(), &state).unwrap();
        assert_eq!(summary.message, "Third");
        assert_eq!(summary.author, "Test");

        state.head = Some(first);
        let summary = commit_summary(git.dir(), &state).unwrap();
        assert_eq!(summary.message, "Third and 1 more");

        write(dir.path(), "a.tex", b"4\n");
        commit_all(&git, &"é".repeat(201));
        assert_eq!(
            commit_summary(git.dir(), &state).unwrap().message,
            "é".repeat(200)
        );
    }

    #[test]
    fn the_default_message_needs_a_repository() {
        let dir = tempfile::tempdir().unwrap();
        let state = State::new(Link::parse("https://app.librepaper.org/docs/paper").unwrap());
        assert_eq!(commit_summary(dir.path(), &state), None);
    }

    #[tokio::test]
    async fn a_push_is_refused_while_a_merge_is_in_progress() {
        let Some((dir, git)) = repository() else {
            return;
        };
        identify(&git);
        write(dir.path(), "a.tex", b"base\n");
        commit_all(&git, "Base");
        git.run(&["branch", "theirs"], None, &[]).unwrap();
        write(dir.path(), "a.tex", b"mine\n");
        commit_all(&git, "Mine");
        git.run(&["checkout", "-q", "theirs"], None, &[]).unwrap();
        write(dir.path(), "a.tex", b"theirs\n");
        commit_all(&git, "Theirs");
        git.run(&["checkout", "-q", "-"], None, &[]).unwrap();
        // The merge stops with a conflict in a.tex, and MERGE_HEAD is left.
        assert!(!git
            .output(&["merge", "--no-edit", "theirs"], None, &[])
            .unwrap()
            .status
            .success());
        assert!(git.succeeds(&["rev-parse", "-q", "--verify", "MERGE_HEAD"]));

        let store = GitRefStore::open(dir.path()).unwrap();
        let state = State::new(Link::parse("https://app.librepaper.org/docs/paper").unwrap());
        store.save(&state).unwrap();
        // Nothing listens on this port, so a request would fail as a network
        // error rather than as a merge.
        let site = url::Url::parse("http://127.0.0.1:9").unwrap();
        let client = Client::new(site, librepaper_base::http::Credentials::token("lp_token"));
        let options = PushOptions {
            message: "Edits".into(),
            author: None,
            exclude: Vec::new(),
            branch: None,
            from_commit: None,
        };
        let outcome = push(&client, dir.path(), &store, &options).await;
        assert!(matches!(outcome, Err(Error::Merging)), "{outcome:?}");
    }

    // ----------------------------------------------------- branch and pending

    fn options(branch: Option<&str>) -> PushOptions {
        PushOptions {
            message: "Edits".into(),
            author: None,
            exclude: Vec::new(),
            branch: branch.map(str::to_string),
            from_commit: None,
        }
    }

    /// A repository on `main` holding a.tex, with its state saved and bound to
    /// `bound`.
    fn on_main(link: Link, bound: Option<&str>) -> Option<(tempfile::TempDir, Git, GitRefStore)> {
        let (dir, git) = repository()?;
        identify(&git);
        git.run(&["symbolic-ref", "HEAD", "refs/heads/main"], None, &[])
            .unwrap();
        write(dir.path(), "a.tex", b"one\n");
        commit_all(&git, "First");
        let store = GitRefStore::open(dir.path()).unwrap();
        let mut state = State::new(link);
        state.branch = bound.map(str::to_string);
        store.save(&state).unwrap();
        Some((dir, git, store))
    }

    #[tokio::test]
    async fn an_unbound_repository_needs_a_branch_and_the_push_binds_it() {
        let server = Fake::start().await;
        server.script(vec![accepted("l1", 1)]);
        let Some((dir, _git, store)) = on_main(server.link(), None) else {
            return;
        };
        let client = server.client();
        let refused = push(&client, dir.path(), &store, &options(None)).await;
        assert!(
            matches!(&refused, Err(Error::BranchUnbound { checked_out }) if checked_out == "main"),
            "{refused:?}"
        );
        assert!(server.posted().is_empty());
        assert_eq!(store.load().unwrap().unwrap().branch, None);

        let sent = push(&client, dir.path(), &store, &options(Some("main"))).await;
        assert!(matches!(sent, Ok(PushOutcome::Pushed { .. })), "{sent:?}");
        assert_eq!(
            store.load().unwrap().unwrap().branch.as_deref(),
            Some("main")
        );
    }

    #[tokio::test]
    async fn a_push_with_nothing_to_send_still_keeps_the_branch_it_was_given() {
        let server = Fake::start().await;
        let Some((dir, _git, store)) = on_main(server.link(), None) else {
            return;
        };
        let mut state = store.load().unwrap().unwrap();
        state.files = BTreeMap::from([("a.tex".to_string(), record(Kind::Text, b"one\n"))]);
        store.save(&state).unwrap();
        let client = server.client();

        let quiet = push(&client, dir.path(), &store, &options(Some("main"))).await;
        assert!(matches!(quiet, Ok(PushOutcome::Nothing)), "{quiet:?}");
        assert_eq!(
            store.load().unwrap().unwrap().branch.as_deref(),
            Some("main")
        );

        let again = push(&client, dir.path(), &store, &options(None)).await;
        assert!(matches!(again, Ok(PushOutcome::Nothing)), "{again:?}");
        assert!(server.posted().is_empty());
    }

    #[tokio::test]
    async fn a_detached_head_is_refused() {
        let server = Fake::start().await;
        let Some((dir, git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        git.run(&["checkout", "-q", "--detach"], None, &[]).unwrap();
        let client = server.client();
        let outcome = push(&client, dir.path(), &store, &options(None)).await;
        assert!(matches!(outcome, Err(Error::DetachedHead)), "{outcome:?}");
        assert!(server.posted().is_empty());
    }

    #[tokio::test]
    async fn another_branch_is_refused_and_named() {
        let server = Fake::start().await;
        let Some((dir, git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        git.run(&["checkout", "-q", "-b", "other"], None, &[])
            .unwrap();
        let client = server.client();
        let outcome = push(&client, dir.path(), &store, &options(None)).await;
        let Err(error) = outcome else {
            panic!("a push from the wrong branch went through");
        };
        assert!(
            matches!(&error, Error::BranchMismatch { expected, checked_out }
                if expected == "main" && checked_out == "other"),
            "{error:?}"
        );
        assert!(error.to_string().contains("git switch main"), "{error}");

        // Asking for the checked-out branch does not rebind a bound state.
        let outcome = push(&client, dir.path(), &store, &options(Some("other"))).await;
        assert!(
            matches!(outcome, Err(Error::BranchRebind { .. })),
            "{outcome:?}"
        );
        assert!(server.posted().is_empty());
    }

    #[tokio::test]
    async fn a_plan_lists_what_a_push_would_send_and_sends_nothing() {
        let server = Fake::start().await;
        server.set_current(fake::files(&[("a.tex", "one\n"), ("gone.tex", "bye\n")]));
        let Some((dir, _git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        let mut state = store.load().unwrap().unwrap();
        state.files = BTreeMap::from([
            ("a.tex".to_string(), record(Kind::Text, b"one\n")),
            ("gone.tex".to_string(), record(Kind::Text, b"bye\n")),
        ]);
        store.save(&state).unwrap();
        write(dir.path(), "a.tex", b"two\n");
        write(dir.path(), "new.tex", b"fresh\n");
        let client = server.client();

        let planned = plan(&client, dir.path(), &store, &options(None))
            .await
            .unwrap();
        let listed: Vec<(&str, &str)> = planned
            .iter()
            .map(|item| (item.path.as_str(), item.change.as_str()))
            .collect();
        assert_eq!(
            listed,
            [
                ("a.tex", "modified"),
                ("gone.tex", "deleted"),
                ("new.tex", "added")
            ]
        );
        assert!(server.posted().is_empty());
        assert_eq!(store.load().unwrap().unwrap(), state);
    }

    #[tokio::test]
    async fn a_plan_from_an_older_commit_leaves_excluded_missing_paths_out_but_lists_deletions() {
        let server = Fake::start().await;
        server.set_current(fake::files(&[("a.tex", "one\n"), ("gone.tex", "bye\n")]));
        let Some((dir, git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        let older = git.rev("HEAD").unwrap();
        write(dir.path(), "private.tex", b"secret\n");
        write(dir.path(), "ignored.tex", b"local\n");
        write(dir.path(), "gone.tex", b"bye\n");
        commit_all(&git, "Add synced paths");

        let mut state = store.load().unwrap().unwrap();
        state.files = BTreeMap::from([
            ("a.tex".to_string(), record(Kind::Text, b"one\n")),
            ("private.tex".to_string(), record(Kind::Text, b"secret\n")),
            ("ignored.tex".to_string(), record(Kind::Text, b"local\n")),
            ("gone.tex".to_string(), record(Kind::Text, b"bye\n")),
        ]);
        state.synced.extend(state.files.keys().cloned());
        store.save(&state).unwrap();

        // The selected older commit predates both files. Current attributes
        // still leave private.tex out of sync, while gone.tex is an intended
        // deletion. The working tree has the same intended deletions.
        write(dir.path(), ".gitattributes", b"private.tex -librepaper\n");
        write(dir.path(), ".gitignore", b"ignored.tex\n");
        std::fs::remove_file(dir.path().join("private.tex")).unwrap();
        std::fs::remove_file(dir.path().join("ignored.tex")).unwrap();
        std::fs::remove_file(dir.path().join("gone.tex")).unwrap();
        let commit_options = PushOptions {
            from_commit: Some(older),
            ..options(Some("main"))
        };
        let planned = plan(&server.client(), dir.path(), &store, &commit_options)
            .await
            .unwrap();
        let listed: Vec<(&str, &str)> = planned
            .iter()
            .map(|item| (item.path.as_str(), item.change.as_str()))
            .collect();
        assert_eq!(listed, [("gone.tex", "deleted")]);

        let working_tree = plan(&server.client(), dir.path(), &store, &options(None))
            .await
            .unwrap();
        let working_listed: Vec<(&str, &str)> = working_tree
            .iter()
            .map(|item| (item.path.as_str(), item.change.as_str()))
            .collect();
        assert_eq!(working_listed, [("gone.tex", "deleted")]);
        assert!(server.posted().is_empty());
    }

    #[tokio::test]
    async fn a_lost_answer_is_settled_by_the_next_push_under_the_same_key() {
        let server = Fake::start().await;
        server.script(vec![
            Answer::Drop,
            Answer::Drop,
            Answer::Drop,
            accepted("l1", 1),
            accepted("l2", 2),
        ]);
        let Some((dir, _git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        let client = server.client();
        let lost = push(&client, dir.path(), &store, &options(None)).await;
        assert!(matches!(lost, Err(Error::Network(_))), "{lost:?}");
        let key = store.load().unwrap().unwrap().pending.unwrap().request_key;

        // An edit made after the request was saved is not part of its replay.
        write(dir.path(), "b.tex", b"two\n");
        let outcome = push(&client, dir.path(), &store, &options(None)).await;
        assert!(
            matches!(&outcome, Ok(PushOutcome::Pushed { label_sha, .. }) if label_sha == "l2"),
            "{outcome:?}"
        );

        let posted = server.posted();
        assert_eq!(posted.len(), 5);
        assert!(posted[..4]
            .iter()
            .all(|body| body["operation"] == key.as_str()));
        assert_eq!(posted[3], posted[0]);
        assert_eq!(posted[3]["change"]["create"].as_array().unwrap().len(), 1);
        assert_eq!(posted[3]["change"]["create"][0]["path"], "a.tex");
        assert_ne!(posted[4]["operation"], key.as_str());
        assert_eq!(posted[4]["change"]["create"].as_array().unwrap().len(), 1);
        assert_eq!(posted[4]["change"]["create"][0]["path"], "b.tex");

        let state = store.load().unwrap().unwrap();
        assert!(state.pending.is_none());
        let labels: Vec<&str> = state.pushed.iter().map(|p| p.label.as_str()).collect();
        assert_eq!(labels, ["l1", "l2"]);
        assert!(state.files.contains_key("a.tex") && state.files.contains_key("b.tex"));
    }

    #[tokio::test]
    async fn a_payload_limit_on_replay_keeps_the_key_after_a_lost_acceptance() {
        let server = Fake::start().await;
        server.script(vec![
            Answer::Drop,
            // Both an automatic retry and a later explicit retry hit the limit.
            Answer::Reply(413, json!({"error": "too large"})),
            Answer::Reply(413, json!({"error": "too large"})),
            accepted("l1", 1),
        ]);
        let Some((dir, _git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        let client = server.client();
        let lost = push(&client, dir.path(), &store, &options(Some("main"))).await;
        assert!(matches!(lost, Err(Error::Network(_))), "{lost:?}");
        let key = store.load().unwrap().unwrap().pending.unwrap().request_key;

        let limited = retry_pending(&client, &store).await;
        assert!(
            matches!(limited, Err(Error::Http { status: 413, .. })),
            "{limited:?}"
        );
        assert_eq!(
            store.load().unwrap().unwrap().pending.unwrap().request_key,
            key
        );

        let replayed = retry_pending(&client, &store).await;
        assert!(
            matches!(&replayed, Ok(Some(PushOutcome::Pushed { label_sha, .. })) if label_sha == "l1"),
            "{replayed:?}"
        );
        let posted = server.posted();
        assert_eq!(posted.len(), 4);
        assert!(posted.iter().all(|body| body["operation"] == key.as_str()));
        assert!(store.load().unwrap().unwrap().pending.is_none());
    }

    #[tokio::test]
    async fn an_expired_key_requires_refresh_before_resending_affected_paths() {
        assert_expired_key_requires_refresh(
            json!({"reason": "sync-expired", "error": "request is outside the replay window"}),
        )
        .await;
    }

    #[tokio::test]
    async fn an_old_servers_expired_key_conflict_requires_refresh() {
        assert_expired_key_requires_refresh(
            json!({"reason": "conflict", "error": LEGACY_EXPIRED_SYNC_KEY}),
        )
        .await;
    }

    async fn assert_expired_key_requires_refresh(expired: Value) {
        let server = Fake::start().await;
        server.script(vec![
            Answer::Drop,
            Answer::Drop,
            Answer::Drop,
            Answer::Reply(
                409,
                json!({"reason": "conflict", "error": "stored sync receipt is incomplete"}),
            ),
            Answer::Reply(409, expired),
        ]);
        let Some((dir, _git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        let client = server.client();
        assert!(matches!(
            push(&client, dir.path(), &store, &options(None)).await,
            Err(Error::Network(_))
        ));
        let before = store.load().unwrap().unwrap();
        let request = before.pending.as_ref().unwrap().request.clone();

        assert!(matches!(
            retry_pending(&client, &store).await,
            Err(Error::Http { status: 409, .. })
        ));
        assert_eq!(
            store.load().unwrap().unwrap().pending.unwrap().request,
            request
        );

        write(dir.path(), "a.tex", b"newer local edit\n");
        write(dir.path(), "b.tex", b"new file\n");
        assert!(matches!(
            push(&client, dir.path(), &store, &options(None)).await,
            Err(Error::Http { status: 409, detail }) if detail.contains("Refresh the project")
        ));
        let after = store.load().unwrap().unwrap();
        assert!(after.pending.is_none());
        assert_eq!(after.head, before.head);
        assert_eq!(after.web_head, before.web_head);
        assert!(after.files.is_empty() && after.pushed.is_empty());
        assert_eq!(after.uncertain, ["a.tex".to_string()].into_iter().collect());
        assert_eq!(
            std::fs::read(dir.path().join("a.tex")).unwrap(),
            b"newer local edit\n"
        );
        assert_eq!(
            std::fs::read(dir.path().join("b.tex")).unwrap(),
            b"new file\n"
        );

        assert_eq!(
            push(&client, dir.path(), &store, &options(None))
                .await
                .unwrap(),
            PushOutcome::Refused {
                paths: vec!["a.tex".into()]
            }
        );
        let posted = server.posted();
        assert_eq!(posted.len(), 5);
        assert!(posted.iter().all(|body| *body == request));
    }

    #[tokio::test]
    async fn retry_without_pending_work_leaves_local_edits_unsent() {
        let server = Fake::start().await;
        let Some((dir, _git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        write(dir.path(), "a.tex", b"unsent\n");

        assert!(retry_pending(&server.client(), &store)
            .await
            .unwrap()
            .is_none());
        assert!(server.posted().is_empty());
        assert!(store.load().unwrap().unwrap().files.is_empty());
        assert_eq!(
            std::fs::read(dir.path().join("a.tex")).unwrap(),
            b"unsent\n"
        );
    }

    #[tokio::test]
    async fn retry_by_another_account_preserves_the_saved_request() {
        let server = Fake::start().await;
        server.script(vec![Answer::Reply(500, json!({"error": "boom"}))]);
        let Some((dir, _git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        let client = server.client_as("acct:person:old");
        assert!(matches!(
            push(&client, dir.path(), &store, &options(None)).await,
            Err(Error::Http { status: 500, .. })
        ));
        let pending = store.load().unwrap().unwrap().pending.unwrap();

        assert!(matches!(
            retry_pending(&server.client_as("acct:other:token"), &store).await,
            Err(Error::PendingActor)
        ));
        assert_eq!(server.posted().len(), 1);
        let held = store.load().unwrap().unwrap().pending.unwrap();
        assert_eq!(held.request_key, pending.request_key);
        assert_eq!(held.request, pending.request);
    }

    #[tokio::test]
    async fn a_push_with_a_stale_text_base_leaves_both_sides_unchanged() {
        let server = Fake::start().await;
        let Some((dir, _git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        let mut state = store.load().unwrap().unwrap();
        state
            .files
            .insert("a.tex".into(), record(Kind::Text, b"one\n"));
        store.save(&state).unwrap();
        write(dir.path(), "a.tex", b"local edit\n");
        server.set_current(fake::files(&[("a.tex", "web edit\n")]));

        let outcome = push(&server.client(), dir.path(), &store, &options(None))
            .await
            .unwrap();
        assert!(matches!(outcome, PushOutcome::Refused { paths } if paths == ["a.tex"]));
        assert!(server.posted().is_empty());
        let held = store.load().unwrap().unwrap();
        assert!(held.pending.is_none());
        assert_eq!(held.files, state.files);
        assert_eq!(
            std::fs::read(dir.path().join("a.tex")).unwrap(),
            b"local edit\n"
        );
    }

    #[tokio::test]
    async fn retry_pending_settles_only_the_saved_request() {
        let server = Fake::start().await;
        server.script(vec![
            Answer::Drop,
            Answer::Drop,
            Answer::Drop,
            accepted("l1", 1),
        ]);
        let Some((dir, _git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        let client = server.client();
        assert!(matches!(
            push(&client, dir.path(), &store, &options(None)).await,
            Err(Error::Network(_))
        ));
        write(dir.path(), "b.tex", b"newer work\n");

        assert!(matches!(
            retry_pending(&client, &store).await,
            Ok(Some(PushOutcome::Pushed { .. }))
        ));
        let posted = server.posted();
        assert_eq!(posted.len(), 4);
        assert!(posted
            .iter()
            .all(|body| body["change"]["create"][0]["path"] == "a.tex"));
        let state = store.load().unwrap().unwrap();
        assert!(state.pending.is_none());
        assert!(!state.files.contains_key("b.tex"));
        assert!(dir.path().join("b.tex").exists());
    }

    #[tokio::test]
    async fn a_receipt_checked_hashless_rename_refusal_clears_only_that_pending_key() {
        let server = Fake::start().await;
        server.script(vec![
            Answer::Reply(
                400,
                json!({"error": "the change is malformed: a legacy sync rename requires a source hash"}),
            ),
            Answer::Reply(400, json!({"error": "the change is malformed"})),
        ]);
        let Some((_dir, _git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        let client = server.client();
        let pending = PendingPush {
            request_key: "legacy-rename".into(),
            actor: client.actor().await.unwrap(),
            request: json!({
                "operation": "legacy-rename",
                "change": {"rename": [{"from": "a.tex", "to": "b.tex"}]},
                "sync": {"provider": "cli", "message": "Rename"}
            }),
            upsert_files: BTreeMap::new(),
            deleted_paths: Vec::new(),
            commit: None,
        };
        let mut state = store.load().unwrap().unwrap();
        state.pending = Some(pending.clone());
        store.save(&state).unwrap();

        assert!(matches!(
            retry_pending(&client, &store).await,
            Err(Error::Http { status: 400, .. })
        ));
        assert!(store.load().unwrap().unwrap().pending.is_none());

        let mut state = store.load().unwrap().unwrap();
        state.pending = Some(pending);
        store.save(&state).unwrap();
        assert!(matches!(
            retry_pending(&client, &store).await,
            Err(Error::Http { status: 400, .. })
        ));
        assert!(store.load().unwrap().unwrap().pending.is_some());
    }

    #[tokio::test]
    async fn a_refusal_clears_the_attempt_without_moving_the_baseline() {
        let server = Fake::start().await;
        server.script(vec![Answer::Reply(
            409,
            json!({"reason": "changed", "paths": ["a.tex"]}),
        )]);
        let Some((dir, _git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        let client = server.client();
        let outcome = push(&client, dir.path(), &store, &options(None)).await;
        assert_eq!(
            outcome.unwrap(),
            PushOutcome::Refused {
                paths: vec!["a.tex".into()]
            }
        );
        let state = store.load().unwrap().unwrap();
        assert!(state.pending.is_none());
        assert!(state.files.is_empty() && state.pushed.is_empty());
    }

    #[tokio::test]
    async fn a_failed_attempt_keeps_its_key_and_only_the_same_sign_in_may_retry() {
        let server = Fake::start().await;
        server.script(vec![
            Answer::Reply(500, json!({"error": "boom"})),
            accepted("l1", 1),
        ]);
        let Some((dir, _git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        let client = server.client_as("acct:person:old");
        let failed = push(&client, dir.path(), &store, &options(None)).await;
        assert!(
            matches!(failed, Err(Error::Http { status: 500, .. })),
            "{failed:?}"
        );
        let pending = store.load().unwrap().unwrap().pending.unwrap();
        assert!(!pending.actor.contains("lp_token"));

        let other = server.client_as("acct:other:token");
        let outcome = push(&other, dir.path(), &store, &options(None)).await;
        assert!(matches!(outcome, Err(Error::PendingActor)), "{outcome:?}");
        assert_eq!(server.posted().len(), 1);

        let rotated = server.client_as("acct:person:rotated");
        let outcome = push(&rotated, dir.path(), &store, &options(None)).await;
        assert!(
            matches!(outcome, Ok(PushOutcome::Pushed { .. })),
            "{outcome:?}"
        );
        let posted = server.posted();
        assert_eq!(posted[0]["operation"], pending.request_key.as_str());
        assert_eq!(posted[1], posted[0]);
        assert!(store.load().unwrap().unwrap().pending.is_none());
    }

    #[tokio::test]
    async fn project_token_pending_work_is_token_scoped_but_accounts_survive_rotation() {
        let server = Fake::start().await;
        let first_token = server.client_as("lpt_project_token_one");
        let same_token = server.client_as("lpt_project_token_one");
        let other_token = server.client_as("lpt_project_token_two");
        assert_eq!(
            first_token.actor().await.unwrap(),
            same_token.actor().await.unwrap()
        );
        assert_ne!(
            first_token.actor().await.unwrap(),
            other_token.actor().await.unwrap()
        );

        // The fake /api/me reports the same owner for both project tokens.
        let first_account = server.client_as("acct:person:old");
        let rotated_account = server.client_as("acct:person:rotated");
        assert_eq!(
            first_account.actor().await.unwrap(),
            rotated_account.actor().await.unwrap()
        );
    }

    #[tokio::test]
    async fn a_server_that_refuses_the_rename_key_gets_the_push_once_more_without_it() {
        let server = Fake::start().await;
        server.script(vec![
            Answer::Reply(400, json!({"error": "the change is malformed"})),
            accepted("l1", 1),
        ]);
        let Some((dir, _git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        let mut state = store.load().unwrap().unwrap();
        state.files = BTreeMap::from([("a.tex".to_string(), record(Kind::Text, b"one\n"))]);
        store.save(&state).unwrap();
        std::fs::rename(dir.path().join("a.tex"), dir.path().join("b.tex")).unwrap();

        let client = server.client();
        let outcome = push(&client, dir.path(), &store, &options(None)).await;
        // The retry sent a delete and a create, so both count.
        assert!(
            matches!(&outcome, Ok(PushOutcome::Pushed { files: 2, .. })),
            "{outcome:?}"
        );
        let posted = server.posted();
        assert_eq!(posted.len(), 2);
        assert_eq!(
            posted[0]["change"]["rename_checked"],
            json!([{
                "from": "a.tex",
                "to": "b.tex",
                "expect": record(Kind::Text, b"one\n").sha,
            }])
        );
        assert!(posted[1]["change"].get("rename_checked").is_none());
        assert_eq!(posted[1]["change"]["create"][0]["path"], "b.tex");
        assert_eq!(posted[1]["change"]["delete"][0]["path"], "a.tex");
        assert_ne!(posted[1]["operation"], posted[0]["operation"]);

        let state = store.load().unwrap().unwrap();
        assert!(state.pending.is_none());
        assert!(state.files.contains_key("b.tex") && !state.files.contains_key("a.tex"));
    }

    #[tokio::test]
    async fn an_accepted_rename_is_one_file_in_the_summary() {
        let server = Fake::start().await;
        server.script(vec![accepted("l1", 1)]);
        let Some((dir, _git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        let mut state = store.load().unwrap().unwrap();
        state.files = BTreeMap::from([("a.tex".to_string(), record(Kind::Text, b"one\n"))]);
        store.save(&state).unwrap();
        std::fs::rename(dir.path().join("a.tex"), dir.path().join("b.tex")).unwrap();

        let outcome = push(&server.client(), dir.path(), &store, &options(None)).await;
        assert!(
            matches!(&outcome, Ok(PushOutcome::Pushed { files: 1, .. })),
            "{outcome:?}"
        );
        assert_eq!(server.posted().len(), 1);
    }

    /// A store that reads one state and cannot write.
    struct Unwritable(State);

    impl StateStore for Unwritable {
        fn load(&self) -> Result<Option<State>, Error> {
            Ok(Some(self.0.clone()))
        }
        fn save(&self, _: &State) -> Result<(), Error> {
            Err(Error::State("the disk is full".into()))
        }
        fn clear(&self) -> Result<(), Error> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn nothing_is_sent_when_the_pending_record_cannot_be_saved() {
        let server = Fake::start().await;
        server.script(vec![accepted("l1", 1)]);
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "a.tex", b"one\n");
        let store = Unwritable(State::new(server.link()));
        let client = server.client();
        let outcome = push(&client, dir.path(), &store, &options(None)).await;
        assert!(matches!(outcome, Err(Error::State(_))), "{outcome:?}");
        assert!(server.posted().is_empty());
    }

    #[tokio::test]
    async fn a_pull_waits_for_the_pending_push() {
        let home = tempfile::tempdir().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let store = crate::state::FileStore::for_dir(home.path(), dir.path());
        let mut state = State::new(Link::parse("https://app.librepaper.org/docs/paper").unwrap());
        state.pending = Some(PendingPush {
            request_key: "v2.1.0".into(),
            actor: "sha256:0".into(),
            request: json!({}),
            upsert_files: BTreeMap::new(),
            deleted_paths: Vec::new(),
            commit: None,
        });
        store.save(&state).unwrap();
        // Nothing listens here, so a request would be a network error.
        let site = url::Url::parse("http://127.0.0.1:9").unwrap();
        let client = Client::new(site, librepaper_base::http::Credentials::token("lp_token"));
        let outcome = crate::pull::pull(
            &client,
            dir.path(),
            &store,
            &crate::pull::PullOptions::default(),
        )
        .await;
        assert!(matches!(outcome, Err(Error::PendingPush)), "{outcome:?}");
        assert_eq!(store.load().unwrap(), Some(state));
    }
    // ------------------------------------------------------- web_changed

    fn records(entries: &[(&str, &str)]) -> BTreeMap<String, FileRecord> {
        entries
            .iter()
            .map(|(path, text)| (path.to_string(), record(Kind::Text, text.as_bytes())))
            .collect()
    }

    #[tokio::test]
    async fn an_unchanged_head_answers_without_reading_the_project() {
        let home = tempfile::tempdir().unwrap();
        let store = FileStore::for_dir(home.path(), home.path());
        let fake = Fake::start().await;
        fake.name(1, fake::files(&[("a.tex", "one\n")]));
        fake.set_current(fake::files(&[("a.tex", "unnamed\n")]));
        fake.set_head(Some("h1"));
        let mut state = State::new(fake.link());
        state.pulled = Some(1);
        state.files = records(&[("a.tex", "one\n")]);
        state.web_head = Some("h1".into());

        assert!(!web_changed(&fake.client(), &store, &state).await.unwrap());
        assert_eq!(fake.count("/project"), 0);
    }

    #[tokio::test]
    async fn an_unnamed_accepted_edit_is_a_web_change() {
        let home = tempfile::tempdir().unwrap();
        let store = FileStore::for_dir(home.path(), home.path());
        let fake = Fake::start().await;
        fake.name(1, fake::files(&[("a.tex", "one\n")]));
        fake.set_current(fake::files(&[("a.tex", "unnamed\n")]));
        fake.set_head(Some("h2"));
        let mut state = State::new(fake.link());
        state.pulled = Some(1);
        state.files = records(&[("a.tex", "one\n")]);
        state.web_head = Some("h1".into());

        assert!(web_changed(&fake.client(), &store, &state).await.unwrap());
        assert_eq!(store.load().unwrap(), None, "nothing is recorded as seen");
    }

    #[tokio::test]
    async fn a_moved_head_over_the_same_files_is_recorded_and_not_read_again() {
        let home = tempfile::tempdir().unwrap();
        let store = FileStore::for_dir(home.path(), home.path());
        let fake = Fake::start().await;
        fake.name(1, fake::files(&[("a.tex", "one\r\n")]));
        fake.set_current(fake::files(&[("a.tex", "one\r\n")]));
        fake.set_head(Some("h2"));
        let mut state = State::new(fake.link());
        state.pulled = Some(1);
        state.files = records(&[("a.tex", "one\n")]);
        state.web_head = None;
        store.save(&state).unwrap();

        assert!(!web_changed(&fake.client(), &store, &state).await.unwrap());
        assert_eq!(fake.count("/project"), 1);
        let state = store.load().unwrap().unwrap();
        assert_eq!(state.web_head.as_deref(), Some("h2"));

        assert!(!web_changed(&fake.client(), &store, &state).await.unwrap());
        assert_eq!(fake.count("/project"), 1);
    }

    #[tokio::test]
    async fn a_pending_fetch_is_what_the_current_files_are_compared_with() {
        let home = tempfile::tempdir().unwrap();
        let store = FileStore::for_dir(home.path(), home.path());
        let fake = Fake::start().await;
        fake.name(1, fake::files(&[("a.tex", "two\n")]));
        fake.set_current(fake::files(&[("a.tex", "two\n")]));
        fake.set_head(Some("h2"));
        let mut state = State::new(fake.link());
        state.pulled = Some(1);
        state.files = records(&[("a.tex", "one\n")]);
        state.fetched = Some(crate::state::Fetched {
            commit: "c".into(),
            files: records(&[("a.tex", "two\n")]),
        });

        assert!(!web_changed(&fake.client(), &store, &state).await.unwrap());
    }

    #[tokio::test]
    async fn an_emptied_folder_does_not_delete_the_project() {
        let dir = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let store = FileStore::for_dir(home.path(), dir.path());
        let fake = Fake::start().await;
        let mut state = State::new(fake.link());
        state.bind_directory(dir.path()).unwrap();
        state.files = records(&[("old.tex", "old\n")]);
        store.save(&state).unwrap();

        let result = push(&fake.client(), dir.path(), &store, &options(None)).await;
        assert!(
            matches!(&result, Err(Error::Invalid(message)) if message.contains("none of the previously synced files")),
            "{result:?}"
        );
        assert!(fake.posted().is_empty());
    }

    #[tokio::test]
    async fn a_push_clears_the_head_and_the_pull_after_it_finds_nothing_to_write() {
        let dir = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let store = FileStore::for_dir(home.path(), dir.path());
        let fake = Fake::start().await;
        let mut state = State::new(fake.link());
        state.web_head = Some("h1".into());
        store.save(&state).unwrap();
        fake.set_head(Some("h1"));
        write(dir.path(), "new.tex", b"mine\n");
        fake.set_after_push(fake::files(&[("new.tex", "mine\n")]));

        let options = PushOptions {
            message: "Edits".into(),
            author: None,
            exclude: Vec::new(),
            branch: None,
            from_commit: None,
        };
        let outcome = push(&fake.client(), dir.path(), &store, &options)
            .await
            .unwrap();
        assert!(matches!(outcome, PushOutcome::Pushed { .. }), "{outcome:?}");
        assert_eq!(store.load().unwrap().unwrap().web_head, None);

        let outcome = pull(&fake.client(), dir.path(), &store, &PullOptions::default())
            .await
            .unwrap();
        match outcome {
            PullOutcome::Folder {
                written,
                trashed,
                conflicts,
                ..
            } => {
                assert!(written.is_empty() && trashed.is_empty() && conflicts.is_empty());
            }
            other => panic!("{other:?}"),
        }
        let state = store.load().unwrap().unwrap();
        assert_eq!(state.web_head.as_deref(), Some("h1+"));
        assert_eq!(fake.count("/project"), 1);
    }

    // ------------------------------------------------------- push from a commit

    fn from_head() -> PushOptions {
        PushOptions {
            from_commit: Some("HEAD".into()),
            ..options(Some("main"))
        }
    }

    fn created(server: &Fake) -> Vec<(String, String)> {
        let posted = server.posted();
        let create = posted[0]["change"]["create"].as_array().unwrap();
        create
            .iter()
            .map(|item| {
                (
                    item["path"].as_str().unwrap().to_string(),
                    item["text"].as_str().unwrap().to_string(),
                )
            })
            .collect()
    }

    #[tokio::test]
    async fn a_push_from_a_commit_sends_what_was_committed() {
        let server = Fake::start().await;
        server.script(vec![accepted("l1", 1)]);
        let Some((dir, git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        write(dir.path(), ".gitattributes", b"secret.tex -librepaper\n");
        write(dir.path(), "secret.tex", b"private\n");
        #[cfg(unix)]
        std::os::unix::fs::symlink("a.tex", dir.path().join("link.tex")).unwrap();
        commit_all(&git, "More");
        // Saved after the commit: an edit and a file git does not track.
        write(dir.path(), "a.tex", b"edited since\n");
        write(dir.path(), "untracked.tex", b"never committed\n");

        let sent = push(&server.client(), dir.path(), &store, &from_head()).await;
        assert!(matches!(sent, Ok(PushOutcome::Pushed { .. })), "{sent:?}");
        assert_eq!(
            created(&server),
            [("a.tex".to_string(), "one\n".to_string())]
        );
    }

    #[tokio::test]
    async fn a_push_from_a_commit_deletes_a_file_whose_deletion_was_committed() {
        let server = Fake::start().await;
        server.script(vec![accepted("l1", 1)]);
        let Some((dir, git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        write(dir.path(), "b.tex", b"two\n");
        commit_all(&git, "Add b");
        let mut state = store.load().unwrap().unwrap();
        state.files = BTreeMap::from([
            ("a.tex".to_string(), record(Kind::Text, b"one\n")),
            ("b.tex".to_string(), record(Kind::Text, b"two\n")),
        ]);
        store.save(&state).unwrap();
        std::fs::remove_file(dir.path().join("b.tex")).unwrap();
        commit_all(&git, "Drop b");
        // The copy stays in the folder, now untracked.
        write(dir.path(), "b.tex", b"two\n");
        assert!(dir.path().join("b.tex").exists());

        let sent = push(&server.client(), dir.path(), &store, &from_head()).await;
        assert!(matches!(sent, Ok(PushOutcome::Pushed { .. })), "{sent:?}");
        let posted = server.posted();
        let delete = posted[0]["change"]["delete"].as_array().unwrap();
        assert_eq!(delete.len(), 1, "{posted:?}");
        assert_eq!(delete[0]["path"], "b.tex");
    }

    #[tokio::test]
    async fn a_push_from_an_older_commit_records_that_commit() {
        let server = Fake::start().await;
        server.script(vec![accepted("l1", 1)]);
        let Some((dir, git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        let mut state = store.load().unwrap().unwrap();
        state.files = BTreeMap::from([("a.tex".to_string(), record(Kind::Text, b"one\n"))]);
        store.save(&state).unwrap();
        write(dir.path(), "b.tex", b"two\n");
        let older = commit_all(&git, "Older");
        write(dir.path(), "c.tex", b"three\n");
        let newer = commit_all(&git, "Newer");

        let options = PushOptions {
            from_commit: Some("HEAD~1".into()),
            ..options(Some("main"))
        };
        let sent = push(&server.client(), dir.path(), &store, &options).await;
        assert!(matches!(sent, Ok(PushOutcome::Pushed { .. })), "{sent:?}");
        let head = store.load().unwrap().unwrap().head;
        assert_eq!(head.as_deref(), Some(older.as_str()));
        assert_ne!(head.as_deref(), Some(newer.as_str()));
        let paths: Vec<String> = created(&server).into_iter().map(|item| item.0).collect();
        assert_eq!(paths, ["b.tex"]);
    }

    #[tokio::test]
    async fn a_push_from_a_commit_leaves_out_a_committed_file_git_now_ignores() {
        let server = Fake::start().await;
        server.script(vec![accepted("l1", 1)]);
        let Some((dir, git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        write(dir.path(), "private.tex", b"secret\n");
        write(dir.path(), "shared.tex", b"open\n");
        commit_all(&git, "Both");
        write(dir.path(), ".gitignore", b"private.tex\n");
        commit_all(&git, "Ignore private");

        let sent = push(&server.client(), dir.path(), &store, &from_head()).await;
        assert!(matches!(sent, Ok(PushOutcome::Pushed { .. })), "{sent:?}");
        let paths: Vec<String> = created(&server).into_iter().map(|item| item.0).collect();
        assert!(paths.contains(&"shared.tex".to_string()), "{paths:?}");
        assert!(!paths.contains(&"private.tex".to_string()), "{paths:?}");
    }

    #[tokio::test]
    async fn a_push_without_a_commit_still_sends_the_working_tree() {
        let server = Fake::start().await;
        server.script(vec![accepted("l1", 1)]);
        let Some((dir, _git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        write(dir.path(), "untracked.tex", b"never committed\n");
        let sent = push(&server.client(), dir.path(), &store, &options(None)).await;
        assert!(matches!(sent, Ok(PushOutcome::Pushed { .. })), "{sent:?}");
        let mut paths: Vec<String> = created(&server).into_iter().map(|item| item.0).collect();
        paths.sort();
        assert_eq!(paths, ["a.tex", "untracked.tex"]);
    }

    #[tokio::test]
    async fn sparse_paths_are_not_deleted_by_working_tree_push() {
        let server = Fake::start().await;
        server.script(vec![accepted("l1", 1)]);
        let Some((dir, git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        write(dir.path(), "dir/chapter.tex", b"chapter\n");
        commit_all(&git, "Add chapter");
        let mut state = store.load().unwrap().unwrap();
        state.files = BTreeMap::from([
            ("a.tex".into(), record(Kind::Text, b"one\n")),
            ("dir/chapter.tex".into(), record(Kind::Text, b"chapter\n")),
        ]);
        store.save(&state).unwrap();

        git.run(&["sparse-checkout", "init", "--cone"], None, &[])
            .unwrap();
        git.run(&["sparse-checkout", "set", "--cone", "other"], None, &[])
            .unwrap();
        assert!(!dir.path().join("dir/chapter.tex").exists());

        let sent = push(&server.client(), dir.path(), &store, &options(Some("main"))).await;
        let posted = server.posted();
        assert!(
            matches!(sent, Ok(PushOutcome::Nothing)) && posted.is_empty(),
            "sparse checkout should not post a deletion; actual requests: {posted:?}"
        );
    }

    #[tokio::test]
    async fn invalid_message_is_rejected_before_saving_a_push() {
        let server = Fake::start().await;
        server.script(vec![accepted("l1", 1)]);
        let Some((dir, _git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        let too_long = PushOptions {
            message: "x".repeat(201),
            ..options(Some("main"))
        };
        let rejected = push(&server.client(), dir.path(), &store, &too_long).await;
        assert!(rejected.is_err(), "{rejected:?}");
        let long_author = PushOptions {
            author: Some("é".repeat(101)),
            ..options(Some("main"))
        };
        assert!(matches!(
            push(&server.client(), dir.path(), &store, &long_author).await,
            Err(Error::Invalid(_))
        ));
        assert!(store.load().unwrap().unwrap().pending.is_none());

        let corrected = PushOptions {
            message: "Edits".into(),
            ..too_long
        };
        let retried = push(&server.client(), dir.path(), &store, &corrected).await;
        assert!(
            matches!(retried, Ok(PushOutcome::Pushed { .. })),
            "{retried:?}"
        );
        let posted = server.posted();
        assert_eq!(posted.len(), 1, "actual requests: {posted:?}");
        assert_eq!(
            posted[0]["sync"]["message"], "Edits",
            "actual request: {posted:?}"
        );
    }

    #[tokio::test]
    async fn an_unmerged_index_blocks_push_without_merge_head() {
        let server = Fake::start().await;
        server.set_current(fake::files(&[("a.tex", "one\n")]));
        let Some((dir, git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        let mut state = store.load().unwrap().unwrap();
        state.files = BTreeMap::from([("a.tex".into(), record(Kind::Text, b"one\n"))]);
        store.save(&state).unwrap();

        git.run(&["branch", "side"], None, &[]).unwrap();
        write(dir.path(), "a.tex", b"main change\n");
        commit_all(&git, "Main change");
        git.run(&["checkout", "-q", "side"], None, &[]).unwrap();
        write(dir.path(), "a.tex", b"side change\n");
        commit_all(&git, "Side change");
        git.run(&["checkout", "-q", "main"], None, &[]).unwrap();
        assert!(!git
            .output(&["cherry-pick", "side"], None, &[])
            .unwrap()
            .status
            .success());
        assert!(!git.succeeds(&["rev-parse", "-q", "--verify", "MERGE_HEAD"]));
        assert!(!git.unmerged().unwrap().is_empty());

        let sent = push(&server.client(), dir.path(), &store, &options(Some("main"))).await;
        let posted = server.posted();
        assert!(
            matches!(sent, Err(Error::Merging)) && posted.is_empty(),
            "push should refuse an unmerged index; outcome: {sent:?}; actual posted payloads: {posted:?}"
        );
    }

    #[tokio::test]
    async fn a_legacy_validation_refusal_clears_pending_so_the_request_can_be_rebuilt() {
        let server = Fake::start().await;
        server.script(vec![
            Answer::Reply(500, json!({"error": "ambiguous"})),
            Answer::Reply(
                400,
                json!({"error": "sync.message must be 1 to 200 characters"}),
            ),
            accepted("l2", 2),
        ]);
        let Some((dir, _git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        let client = server.client();
        let failed = push(&client, dir.path(), &store, &options(Some("main"))).await;
        assert!(
            matches!(failed, Err(Error::Http { status: 500, .. })),
            "{failed:?}"
        );

        let mut state = store.load().unwrap().unwrap();
        let pending = state.pending.as_mut().unwrap();
        pending.request["sync"]["message"] = json!("x".repeat(201));
        store.save(&state).unwrap();

        let refused = push(&client, dir.path(), &store, &options(Some("main"))).await;
        assert!(
            matches!(refused, Err(Error::Http { status: 400, .. })),
            "{refused:?}"
        );
        assert!(store.load().unwrap().unwrap().pending.is_none());

        let retried = push(&client, dir.path(), &store, &options(Some("main"))).await;
        assert!(
            matches!(retried, Ok(PushOutcome::Pushed { .. })),
            "{retried:?}"
        );
        assert_eq!(server.posted().len(), 3);
    }

    #[tokio::test]
    async fn a_payload_too_large_refusal_clears_the_pending_request() {
        let server = Fake::start().await;
        server.script(vec![Answer::Reply(413, json!({"error": "too large"}))]);
        let Some((dir, _git, store)) = on_main(server.link(), Some("main")) else {
            return;
        };
        let outcome = push(&server.client(), dir.path(), &store, &options(None)).await;
        assert!(
            matches!(outcome, Err(Error::Http { status: 413, .. })),
            "{outcome:?}"
        );
        assert!(store.load().unwrap().unwrap().pending.is_none());
    }

    #[tokio::test]
    async fn a_push_from_a_commit_needs_a_repository() {
        let dir = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let store = FileStore::for_dir(home.path(), dir.path());
        let fake = Fake::start().await;
        store.save(&State::new(fake.link())).unwrap();
        write(dir.path(), "new.tex", b"mine\n");
        let options = PushOptions {
            from_commit: Some("HEAD".into()),
            ..options(None)
        };
        let outcome = push(&fake.client(), dir.path(), &store, &options).await;
        assert!(matches!(outcome, Err(Error::Invalid(_))), "{outcome:?}");
        assert!(fake.posted().is_empty());
    }

    // ------------------------------------------------- a record from v0.0.105

    #[tokio::test]
    async fn a_v0_0_105_folder_record_stops_only_the_file_that_differs_from_it() {
        let dir = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let store = FileStore::for_dir(home.path(), dir.path());
        let fake = Fake::start().await;
        let recorded = [("a.tex", "one\n"), ("b.tex", "two\n")];
        fake.set_current(fake::files(&recorded));
        let mut state = State::new(fake.link());
        state.files = records(&recorded);
        store.save(&crate::state::as_v0_0_105(&state)).unwrap();
        write(dir.path(), "a.tex", b"one\n");
        write(dir.path(), "b.tex", b"mine\n");

        let outcome = push(&fake.client(), dir.path(), &store, &options(None))
            .await
            .unwrap();
        assert_eq!(
            outcome,
            PushOutcome::Uncompared {
                paths: vec!["b.tex".into()]
            }
        );
        assert!(fake.posted().is_empty());
        let after = store.load().unwrap().unwrap();
        assert_eq!(after.uncertain, ["b.tex".to_string()].into_iter().collect());
        assert_eq!(after.files, state.files);
    }

    #[tokio::test]
    async fn a_v0_0_105_repository_record_is_vouched_for_by_its_commit() {
        for has_commit in [true, false] {
            let Some((dir, git)) = repository() else {
                return;
            };
            identify(&git);
            let recorded = [("a.tex", "one\n"), ("b.tex", "two\n")];
            for (path, text) in recorded {
                write(dir.path(), path, text.as_bytes());
            }
            let commit = commit_all(&git, "Base");
            let fake = Fake::start().await;
            fake.set_current(fake::files(&recorded));
            fake.set_after_push(fake::files(&[("a.tex", "one\n"), ("b.tex", "mine\n")]));
            let store = GitRefStore::open(git.dir()).unwrap();
            let mut state = State::new(fake.link());
            state.branch = Some(git.branch().unwrap());
            state.files = records(&recorded);
            state.synced = state.files.keys().cloned().collect();
            state.head = has_commit.then_some(commit);
            store.save(&crate::state::as_v0_0_105(&state)).unwrap();
            write(dir.path(), "b.tex", b"mine\n");
            commit_all(&git, "Edit");

            let outcome = push(&fake.client(), git.dir(), &store, &options(None))
                .await
                .unwrap();
            if has_commit {
                assert!(matches!(outcome, PushOutcome::Pushed { .. }), "{outcome:?}");
                assert!(store.load().unwrap().unwrap().uncertain.is_empty());
            } else {
                assert!(
                    matches!(&outcome, PushOutcome::Uncompared { paths } if paths == &["b.tex"]),
                    "{outcome:?}"
                );
                assert!(fake.posted().is_empty());
            }
        }
    }
}
