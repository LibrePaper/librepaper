//! A project can sync with a plain folder chosen in the native dialog. The
//! desktop owns the selection. The CLI and desktop share the link, baseline
//! and pending request for the folder.

use super::connection::{
    display_path, pick_folder, pushed_refusal, read_ignore_file, replace_worktree_file,
    validate_ignore_text, IGNORE_FILE, MAX_IGNORE_BYTES,
};
use super::git::refuse_because;
use super::sync::{
    answer, client_for, failed, parse_link, pending_failure, refuse, require_pending_id, Failure,
};
use super::*;

use librepaper_base::digest::Digest;
use librepaper_sync::{
    apply_folder, directory_identity, folder_diff, lock_folder, rebind_folder, retry_pending,
    review_folder, same_directory, Error, FileStore, FolderApplyOptions, FolderDirection, Link,
    State as SyncState, StateStore, SyncLock,
};
use std::fs;
use std::io::ErrorKind;

#[cfg(test)]
mod tests;

#[derive(Clone, Copy)]
pub(super) enum Route {
    Status,
    Choose,
    Disconnect,
    Check,
    Apply,
    File,
    IgnoreRead,
    IgnoreSave,
    Retry,
}

enum Action {
    Status,
    Choose,
    Disconnect { unlink_token: Option<String> },
    Check,
    Apply(FolderApplyOptions),
    File { path: String, review_token: String },
    IgnoreRead,
    IgnoreSave { text: String, revision: String },
    Retry { pending_id: String },
}

#[derive(serde::Deserialize)]
struct ProjectBody {
    project: String,
}

#[derive(serde::Deserialize)]
struct DisconnectBody {
    project: String,
    unlink_token: Option<String>,
}

#[derive(serde::Deserialize)]
struct RetryBody {
    project: String,
    pending_id: String,
}

#[derive(serde::Deserialize)]
struct ApplyBody {
    project: String,
    review_token: String,
    paths: Vec<String>,
    direction: FolderDirection,
    #[serde(default)]
    message: Option<String>,
    #[serde(default)]
    reviewed_deletions: Vec<String>,
    #[serde(default)]
    leave: Vec<String>,
}

#[derive(serde::Deserialize)]
struct FileBody {
    project: String,
    path: String,
    review_token: String,
}

#[derive(serde::Deserialize)]
struct IgnoreSaveBody {
    project: String,
    text: String,
    revision: String,
}

fn decode<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Result<T, Failure> {
    serde_json::from_slice(bytes).map_err(|error| refuse(400, &format!("bad JSON body: {error}")))
}

fn parse_action(route: Route, bytes: &[u8]) -> Result<(String, Action), Failure> {
    match route {
        Route::Disconnect => {
            let body = decode::<DisconnectBody>(bytes)?;
            Ok((
                body.project,
                Action::Disconnect {
                    unlink_token: body.unlink_token,
                },
            ))
        }
        Route::Retry => {
            let body = decode::<RetryBody>(bytes)?;
            Ok((
                body.project,
                Action::Retry {
                    pending_id: body.pending_id,
                },
            ))
        }
        Route::Apply => {
            let body = decode::<ApplyBody>(bytes)?;
            let message = body
                .message
                .filter(|message| !message.trim().is_empty())
                .unwrap_or_else(|| super::git::SYNC_MESSAGE.to_owned());
            let options = FolderApplyOptions {
                review_token: body.review_token,
                direction: body.direction,
                paths: body.paths,
                deletions: body.reviewed_deletions,
                leave: body.leave,
                message,
            };
            Ok((body.project, Action::Apply(options)))
        }
        Route::File => {
            let body = decode::<FileBody>(bytes)?;
            let action = Action::File {
                path: body.path,
                review_token: body.review_token,
            };
            Ok((body.project, action))
        }
        Route::IgnoreSave => {
            let body = decode::<IgnoreSaveBody>(bytes)?;
            let action = Action::IgnoreSave {
                text: body.text,
                revision: body.revision,
            };
            Ok((body.project, action))
        }
        route => {
            let body = decode::<ProjectBody>(bytes)?;
            let action = match route {
                Route::Status => Action::Status,
                Route::Choose => Action::Choose,
                Route::Check => Action::Check,
                Route::IgnoreRead => Action::IgnoreRead,
                _ => unreachable!(),
            };
            Ok((body.project, action))
        }
    }
}

pub(super) fn handle<'a>(
    inner: &'a Arc<Inner>,
    headers: &'a HeaderMap,
    origin: Option<&'a str>,
    request: Request<Body>,
    route: Route,
) -> futures_util::future::BoxFuture<'a, Reply> {
    // The native picker makes this future large. Keep it out of the shared
    // dispatcher's stack so other routes do not carry the picker state.
    Box::pin(handle_request(inner, headers, origin, request, route))
}

async fn handle_request(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
    route: Route,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    let limit = match route {
        Route::IgnoreSave => 2 * MAX_IGNORE_BYTES + 4096,
        _ => MAX_JSON_BYTES,
    };
    let bytes = match read_json_bytes(request, limit).await {
        Ok(bytes) => bytes,
        Err(response) => return response,
    };
    let result = async {
        let (project, action) = parse_action(route, &bytes)?;
        let link = parse_link(&project, origin)?;
        let folder = Selection::new(&inner.state_home, link);
        if matches!(action, Action::Status) {
            return folder.status(inner);
        }
        let _hold = inner.connections.claim_with(
            &folder.key,
            "another folder operation is running for this project",
        )?;
        if matches!(action, Action::Choose) {
            folder.refuse_pending(&inner.state_home, folder.read()?.as_ref())?;
            let title = format!("Choose a folder to sync with {}", folder.link.project_url());
            let Some(path) = pick_folder(inner, &title, None).await? else {
                return folder.status(inner);
            };
            return folder.connect(inner, &path);
        }
        let runtime = tokio::runtime::Handle::current();
        let service = Arc::clone(inner);
        tokio::task::spawn_blocking(move || folder.run(&service, &runtime, action))
            .await
            .map_err(|_| refuse(500, "the folder operation stopped"))?
    };
    answer(result.await)
}

#[derive(serde::Deserialize, serde::Serialize)]
struct Record {
    project: String,
    root: PathBuf,
    identity: String,
}

impl Record {
    fn unlink_token(&self) -> Result<String, Failure> {
        let bytes = serde_json::to_vec(self)
            .map_err(|error| local_error("encode the folder connection", &error))?;
        Ok(Digest::of(&bytes).prefix(32))
    }
}

struct Selection {
    key: String,
    path: PathBuf,
    link: Link,
}

impl Selection {
    fn new(state_home: &Path, link: Link) -> Self {
        let name = Digest::of(link.project_url().as_bytes()).prefix(32);
        let key = format!("folder:{name}");
        let path = state_home
            .join("librepaper")
            .join("local")
            .join("folders")
            .join(format!("{name}.json"));
        Self { key, path, link }
    }

    fn read(&self) -> Result<Option<Record>, Failure> {
        let bytes = match fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(local_error("read the folder connection", &error)),
        };
        let record: Record = serde_json::from_slice(&bytes)
            .map_err(|error| local_error("decode the folder connection", &error))?;
        if record.project != self.link.project_url() || !record.root.is_absolute() {
            return Err(refuse(500, "The stored folder connection is invalid."));
        }
        Ok(Some(record))
    }

    fn checked_state(&self, root: &Path, mut state: SyncState) -> Result<SyncState, Failure> {
        if state.link != self.link {
            return Err(refuse_because(
                409,
                "linked",
                "This folder is linked to another project. Choose another folder.",
            ));
        }
        state.bind_directory(root).map_err(|_| missing())?;
        Ok(state)
    }

    fn pending_id(&self, state_home: &Path, record: &Record) -> Result<Option<String>, Failure> {
        let store = FileStore::for_canonical_dir(state_home, &record.root);
        Ok(store
            .load()
            .map_err(|error| failed(&error))?
            .filter(|state| state.link == self.link)
            .and_then(|state| state.pending.map(|pending| pending.request_key)))
    }

    fn refuse_pending(&self, state_home: &Path, record: Option<&Record>) -> Result<(), Failure> {
        if let Some(record) = record {
            if let Some(pending_id) = self.pending_id(state_home, record)? {
                let (status, mut body) = refuse_because(
                    409,
                    "pending",
                    "A send to the project is still pending. Retry it before changing folders.",
                );
                body["pending_id"] = json!(pending_id);
                return Err((status, body));
            }
        }
        Ok(())
    }

    fn status(&self, inner: &Inner) -> Result<Value, Failure> {
        let token =
            crate::local::credentials::stored_token_at(&inner.state_home, self.link.site.as_str());
        let Some(record) = self.read()? else {
            return Ok(json!({
                "connected": false, "root": null, "pending": false, "signed_in": !token.is_empty(),
            }));
        };
        let store = FileStore::for_canonical_dir(&inner.state_home, &record.root);
        let state = store.load().map_err(|error| failed(&error))?;
        let pending_id = state
            .as_ref()
            .filter(|state| state.link == self.link)
            .and_then(|state| state.pending.as_ref())
            .map(|pending| pending.request_key.clone());
        let checked = checked_root(&record)
            .and_then(|()| self.checked_state(&record.root, state.ok_or_else(missing)?));
        let mut status = json!({
            "connected": true,
            "root": display_path(&record.root),
            "pending": pending_id.is_some(),
            "signed_in": !token.is_empty(),
        });
        if let Some(pending_id) = pending_id {
            status["pending_id"] = json!(pending_id);
        }
        match checked {
            Ok(state) if state.pending.is_none() && !state.has_unfinished_folder_write() => {
                status["unlink_token"] = json!(record.unlink_token()?);
            }
            Ok(_) => {}
            Err((_, body)) => {
                status["missing"] = json!(true);
                status["reason"] = body["reason"].clone();
            }
        }
        Ok(status)
    }

    fn connect(&self, inner: &Inner, chosen: &Path) -> Result<Value, Failure> {
        let previous = self.read()?;
        let previous_lock = lock_previous(&inner.state_home, previous.as_ref())?;
        self.refuse_pending(&inner.state_home, previous.as_ref())?;
        let root = chosen.canonicalize().map_err(|_| missing())?;
        eligible_root(inner, &root)?;
        let _lock = if previous.as_ref().is_some_and(|record| record.root == root)
            && previous_lock.is_some()
        {
            None
        } else {
            Some(lock(&root, &inner.state_home)?)
        };
        let identity = directory_identity(&root).map_err(|error| failed(&error))?;
        let record = Record {
            project: self.link.project_url(),
            root,
            identity,
        };
        checked_root(&record)?;
        let store = FileStore::for_canonical_dir(&inner.state_home, &record.root);
        let existing = store.load().map_err(|error| failed(&error))?;
        let init = existing.is_none();
        // The person chose this folder, so one that replaced the folder synced
        // before is linked again, with every file to be compared anew.
        let replaced_with_send_pending =
            match existing.as_ref().filter(|state| state.link == self.link) {
                Some(_) => match rebind_folder(&record.root, &store) {
                    Ok(_) => false,
                    // Only the connection is kept, so that Retry can settle
                    // the send. Choosing the folder again then links it.
                    Err(Error::PendingPush) => true,
                    Err(error) => return Err(failed(&error)),
                },
                None => false,
            };
        if !replaced_with_send_pending {
            let state = store
                .load()
                .map_err(|error| failed(&error))?
                .unwrap_or_else(|| SyncState::new(self.link.clone()));
            let state = self.checked_state(&record.root, state)?;
            store.save(&state).map_err(|error| failed(&error))?;
        }
        let bytes = serde_json::to_vec(&record)
            .map_err(|error| local_error("encode the folder connection", &error))?;
        if let Err(error) =
            librepaper_base::private_files::publish(&self.path, &bytes, "folder connection")
        {
            // If publication stopped before the rename, release a newly
            // initialized CLI link. An existing link always belongs to the CLI.
            if init
                && self.read().is_ok_and(|saved| {
                    saved.is_none_or(|saved| {
                        saved.root != record.root || saved.identity != record.identity
                    })
                })
            {
                store.clear().map_err(|error| failed(&error))?;
            }
            return Err(refuse(500, &error));
        }
        self.status(inner)
    }

    fn disconnect(&self, inner: &Inner, unlink_token: Option<&str>) -> Result<Value, Failure> {
        let record = self.read()?;
        let _lock = if let Some(expected) = unlink_token {
            let record = record.as_ref().ok_or_else(missing)?;
            if record.unlink_token()? != expected {
                return Err(refuse_because(
                    409,
                    "changed",
                    "The selected folder changed. Review the connection before unlinking.",
                ));
            }
            checked_root(record)?;
            let hold = lock(&record.root, &inner.state_home)?;
            checked_root(record)?;
            let store = FileStore::for_canonical_dir(&inner.state_home, &record.root);
            let state = store
                .load()
                .map_err(|error| failed(&error))?
                .ok_or_else(missing)?;
            let state = self.checked_state(&record.root, state)?;
            state
                .refuse_while_pending()
                .map_err(|error| pending_failure(&store, &error))?;
            if state.has_unfinished_folder_write() {
                return Err(refuse_because(
                    409,
                    "folder-recovery",
                    "Finish the interrupted folder sync before unlinking.",
                ));
            }
            store.clear().map_err(|error| failed(&error))?;
            Some(hold)
        } else {
            let hold = lock_previous(&inner.state_home, record.as_ref())?;
            self.refuse_pending(&inner.state_home, record.as_ref())?;
            hold
        };
        match fs::remove_file(&self.path) {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(local_error("forget the folder", &error)),
        }
        self.status(inner)
    }

    fn run(
        &self,
        inner: &Inner,
        runtime: &tokio::runtime::Handle,
        action: Action,
    ) -> Result<Value, Failure> {
        if let Action::Disconnect { ref unlink_token } = action {
            return self.disconnect(inner, unlink_token.as_deref());
        }
        let record = self.read()?.ok_or_else(|| {
            refuse_because(
                409,
                "not-connected",
                "Choose a folder for this project first.",
            )
        })?;
        if let Action::Retry { ref pending_id } = action {
            return self.retry(inner, runtime, &record, pending_id);
        }
        checked_root(&record)?;
        let root = &record.root;
        let _lock = lock(root, &inner.state_home)?;
        checked_root(&record)?;
        let store = FileStore::for_canonical_dir(&inner.state_home, root);
        let state = store
            .load()
            .map_err(|error| failed(&error))?
            .ok_or_else(missing)?;
        let state = self.checked_state(root, state)?;
        match action {
            Action::IgnoreRead => ignore(&record, None),
            Action::IgnoreSave { text, revision } => {
                state
                    .refuse_while_pending()
                    .map_err(|error| pending_failure(&store, &error))?;
                ignore(&record, Some((&text, &revision)))
            }
            Action::Check => {
                state
                    .refuse_while_pending()
                    .map_err(|error| pending_failure(&store, &error))?;
                let client = client_for(inner, &self.link.site)?;
                let comparison = runtime
                    .block_on(review_folder(&client, root, &store))
                    .map_err(|error| failed(&error))?;
                serde_json::to_value(comparison)
                    .map_err(|error| local_error("encode the comparison", &error))
            }
            Action::File { path, review_token } => {
                state
                    .refuse_while_pending()
                    .map_err(|error| pending_failure(&store, &error))?;
                let client = client_for(inner, &self.link.site)?;
                let diff = runtime
                    .block_on(folder_diff(&client, root, &store, &path, &review_token))
                    .map_err(|error| failed(&error))?;
                Ok(if diff.too_large {
                    json!({"tooLarge": true})
                } else if diff.binary {
                    json!({"binary": true})
                } else {
                    json!({"oldText": diff.old_text, "newText": diff.new_text})
                })
            }
            Action::Apply(options) => {
                state
                    .refuse_while_pending()
                    .map_err(|error| pending_failure(&store, &error))?;
                let client = client_for(inner, &self.link.site)?;
                runtime
                    .block_on(apply_folder(&client, root, &store, &options))
                    .map_err(|error| pending_failure(&store, &error))?;
                self.status(inner)
            }
            Action::Status | Action::Choose | Action::Disconnect { .. } | Action::Retry { .. } => {
                unreachable!()
            }
        }
    }

    /// Settles a saved send. It reads nothing in the folder, so it also works
    /// when the folder is missing or was replaced.
    fn retry(
        &self,
        inner: &Inner,
        runtime: &tokio::runtime::Handle,
        record: &Record,
        pending_id: &str,
    ) -> Result<Value, Failure> {
        let _lock = lock_previous(&inner.state_home, Some(record))?;
        let store = FileStore::for_canonical_dir(&inner.state_home, &record.root);
        let state = store
            .load()
            .map_err(|error| failed(&error))?
            .filter(|state| state.link == self.link);
        require_pending_id(state.as_ref(), pending_id)?;
        let client = client_for(inner, &self.link.site)?;
        let outcome = runtime
            .block_on(retry_pending(&client, &store))
            .map_err(|error| pending_failure(&store, &error))?;
        if let Some(refusal) = outcome.as_ref().and_then(pushed_refusal) {
            return Err(refusal);
        }
        self.status(inner)
    }
}

fn local_error(action: &str, error: &dyn std::fmt::Display) -> Failure {
    refuse(500, &format!("Could not {action}: {error}"))
}

fn missing() -> Failure {
    refuse_because(
        409,
        "missing",
        "The connected folder is missing, replaced, or unlinked. Choose a folder again.",
    )
}

pub(super) fn lock(root: &Path, state_home: &Path) -> Result<SyncLock, Failure> {
    lock_folder(root, state_home).map_err(|error| match error {
        Error::SyncBusy => refuse_because(
            409,
            "busy",
            "Another LibrePaper sync is running for this folder.",
        ),
        _ => failed(&error),
    })
}

fn lock_previous(
    state_home: &Path,
    previous: Option<&Record>,
) -> Result<Option<SyncLock>, Failure> {
    let Some(previous) = previous else {
        return Ok(None);
    };
    // A vanished path, or one now resolving elsewhere, cannot have an active
    // CLI operation at its old key. The saved state at that key may be pending.
    if previous
        .root
        .canonicalize()
        .is_ok_and(|root| root == previous.root)
    {
        lock(&previous.root, state_home).map(Some)
    } else {
        Ok(None)
    }
}

fn checked_root(record: &Record) -> Result<(), Failure> {
    let root = record.root.canonicalize().map_err(|_| missing())?;
    if root != record.root
        || !root.is_dir()
        || !same_directory(&record.identity, &root).map_err(|_| missing())?
    {
        return Err(missing());
    }
    avoid_repository(&root)
}

fn eligible_root(inner: &Inner, root: &Path) -> Result<(), Failure> {
    use etcetera::base_strategy::{BaseStrategy, Xdg};

    let home = Xdg::new()
        .ok()
        .and_then(|xdg| xdg.home_dir().canonicalize().ok());
    let protected = [&inner.state_home, &inner.jobs_root]
        .into_iter()
        .filter_map(|path| path.canonicalize().ok())
        .any(|path| root.starts_with(&path) || path.starts_with(root));
    if !root.is_dir()
        || root.parent().is_none()
        || protected
        || home.is_some_and(|home| home.starts_with(root))
    {
        return Err(refuse_because(
            400,
            "folder",
            "Choose a project folder on this computer.",
        ));
    }
    avoid_repository(root)?;
    let accessible = || {
        refuse_because(
            400,
            "folder",
            "Choose a folder that LibrePaper can read and write.",
        )
    };
    fs::read_dir(root).map_err(|_| accessible())?;
    tempfile::NamedTempFile::new_in(root)
        .and_then(tempfile::NamedTempFile::close)
        .map_err(|_| accessible())?;
    Ok(())
}

fn avoid_repository(root: &Path) -> Result<(), Failure> {
    fn exists(path: &Path) -> Result<bool, Failure> {
        match fs::symlink_metadata(path) {
            Ok(_) => Ok(true),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
            Err(error) => Err(local_error("inspect the folder", &error)),
        }
    }
    fn git_marker(path: &Path, at_root: bool) -> Result<bool, Failure> {
        match fs::symlink_metadata(path) {
            // Empty ancestor markers can be left by the host, outside the selected folder.
            Ok(metadata) if metadata.is_dir() && !at_root => fs::read_dir(path)
                .and_then(|mut entries| entries.next().transpose())
                .map(|entry| entry.is_some())
                .map_err(|error| local_error("inspect the folder", &error)),
            Ok(_) => Ok(true),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
            Err(error) => Err(local_error("inspect the folder", &error)),
        }
    }
    for dir in root.ancestors() {
        if git_marker(&dir.join(".git"), dir == root)?
            || (exists(&dir.join("HEAD"))?
                && exists(&dir.join("objects"))?
                && exists(&dir.join("refs"))?)
        {
            return Err(refuse_because(
                409,
                "repository",
                "Choose a folder outside a Git repository, or connect it through Git.",
            ));
        }
    }
    Ok(())
}

fn read_ignore(record: &Record) -> Result<(String, String), Failure> {
    let (present, text) = read_ignore_file(&record.root)?;
    let identity = format!("{}\0{}\0{present}\0{text}", record.project, record.identity);
    Ok((text, Digest::of(identity.as_bytes()).to_hex()))
}

fn ignore(record: &Record, edit: Option<(&str, &str)>) -> Result<Value, Failure> {
    let (mut text, mut revision) = read_ignore(record)?;
    if let Some((new_text, expected)) = edit {
        if expected != revision {
            return Err(refuse_because(
                409,
                "stale-ignore",
                "The ignore file changed. Reopen it and apply your edits again.",
            ));
        }
        validate_ignore_text(new_text)?;
        if new_text != text {
            replace_worktree_file(&record.root, IGNORE_FILE, new_text.as_bytes())?;
            (text, revision) = read_ignore(record)?;
        }
    }
    Ok(json!({"text": text, "revision": revision}))
}
