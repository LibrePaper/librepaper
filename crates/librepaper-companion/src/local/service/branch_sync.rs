//! Experiment: a project can sync with one branch of a remote Git repository
//! as a set of files, the way it syncs with a folder. The engine is
//! `librepaper_sync::branch`. This file owns the network: it fetches and
//! pushes through the approved url, and asks the person before a remote is
//! used the first time.
//!
//! Nothing here belongs to the person. The record and the copies can be made
//! again from the remote, except a send that is still pending.

use super::connection::{allow_remote, pushed_refusal, remote_refused, ShellAsk};
use super::folder_sync::lock;
use super::git::{
    declined, effective_url, live_branch_tip, refuse_because, remote_failure, run as git_run,
    run_pinned, words,
};
use super::sync::{
    answer, client_for, failed, parse_link, pending_failure, project_url, refuse,
    require_pending_id, Failure,
};
use super::*;

use crate::local::git::{remote, validate, Limit, Output};
use crate::local::remote_grants::RemoteGrants;
use librepaper_base::digest::Digest;
use librepaper_sync::branch::{self, BranchCopy, BranchOptions};
use librepaper_sync::{Client, FolderDirection, Link, StateStore};
use std::fs;
use std::io::ErrorKind;

#[cfg(test)]
mod tests;

#[derive(Clone, Copy)]
pub(super) enum Route {
    Status,
    Connect,
    Branches,
    Disconnect,
    Check,
    File,
    Apply,
    Retry,
}

enum Action {
    Status,
    Connect {
        url: String,
        branch: Option<String>,
        shell: ShellAsk,
    },
    Branches,
    Disconnect,
    Check,
    File {
        path: String,
        review_token: String,
    },
    Apply {
        direction: FolderDirection,
        options: BranchOptions,
    },
    Retry {
        pending_id: String,
    },
}

#[derive(serde::Deserialize)]
struct ProjectBody {
    project: String,
}

#[derive(serde::Deserialize)]
struct ConnectBody {
    project: String,
    url: String,
    #[serde(default)]
    branch: Option<String>,
}

#[derive(serde::Deserialize)]
struct RetryBody {
    project: String,
    pending_id: String,
}

#[derive(serde::Deserialize)]
struct FileBody {
    project: String,
    path: String,
    review_token: String,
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

fn decode<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Result<T, Failure> {
    serde_json::from_slice(bytes).map_err(|error| refuse(400, &format!("bad JSON body: {error}")))
}

fn parse_action(
    route: Route,
    bytes: &[u8],
    headers: &HeaderMap,
) -> Result<(String, Action), Failure> {
    Ok(match route {
        Route::Connect => {
            let body = decode::<ConnectBody>(bytes)?;
            let url = validate::validate_url(&body.url).map_err(|why| refuse(400, &why))?;
            let branch = body.branch.filter(|name| !name.trim().is_empty());
            let shell = ShellAsk::from_headers(headers);
            (body.project, Action::Connect { url, branch, shell })
        }
        Route::Retry => {
            let body = decode::<RetryBody>(bytes)?;
            (
                body.project,
                Action::Retry {
                    pending_id: body.pending_id,
                },
            )
        }
        Route::File => {
            let body = decode::<FileBody>(bytes)?;
            let action = Action::File {
                path: body.path,
                review_token: body.review_token,
            };
            (body.project, action)
        }
        Route::Apply => {
            let body = decode::<ApplyBody>(bytes)?;
            let message = body
                .message
                .filter(|message| !message.trim().is_empty())
                .unwrap_or_else(|| super::git::SYNC_MESSAGE.to_owned());
            let options = BranchOptions {
                review_token: body.review_token,
                paths: body.paths,
                leave: body.leave,
                deletions: body.reviewed_deletions,
                message,
                ..BranchOptions::default()
            };
            let direction = body.direction;
            (body.project, Action::Apply { direction, options })
        }
        route => {
            let body = decode::<ProjectBody>(bytes)?;
            let action = match route {
                Route::Status => Action::Status,
                Route::Branches => Action::Branches,
                Route::Disconnect => Action::Disconnect,
                Route::Check => Action::Check,
                _ => unreachable!(),
            };
            (body.project, action)
        }
    })
}

pub(super) async fn handle(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
    route: Route,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    let bytes = match read_json_bytes(request, MAX_JSON_BYTES).await {
        Ok(bytes) => bytes,
        Err(response) => return response,
    };
    let result = async {
        let (project, action) = parse_action(route, &bytes, headers)?;
        let link = parse_link(&project, origin)?;
        let target = Target::new(&inner.state_home, link);
        if matches!(action, Action::Status) {
            return target.status(inner);
        }
        let _hold = inner.connections.claim_with(
            &target.key,
            "another branch operation is running for this project",
        )?;
        let runtime = tokio::runtime::Handle::current();
        let service = Arc::clone(inner);
        tokio::task::spawn_blocking(move || target.run(&service, &runtime, action))
            .await
            .map_err(|_| refuse(500, "the branch operation stopped"))?
    };
    answer(result.await)
}

/// The remote and branch a project follows. The copy of that branch lives
/// apart, so going to another branch and back keeps each agreement.
#[derive(serde::Deserialize, serde::Serialize)]
struct Record {
    project: String,
    url: String,
    branch: String,
}

struct Target {
    key: String,
    path: PathBuf,
    dir: PathBuf,
    link: Link,
}

impl Target {
    fn new(state_home: &Path, link: Link) -> Self {
        let name = Digest::of(link.project_url().as_bytes()).prefix(32);
        let dir = state_home.join("librepaper").join("local").join("branches");
        Self {
            key: format!("branch:{name}"),
            path: dir.join(format!("{name}.json")),
            dir: dir.join(name),
            link,
        }
    }

    fn read(&self) -> Result<Option<Record>, Failure> {
        let bytes = match fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(local_error("read the branch connection", &error)),
        };
        let record: Record = serde_json::from_slice(&bytes)
            .map_err(|error| local_error("decode the branch connection", &error))?;
        if record.project != self.link.project_url() || record.branch.is_empty() {
            return Err(refuse(500, "The stored branch connection is invalid."));
        }
        Ok(Some(record))
    }

    fn copy_dir(&self, record: &Record) -> PathBuf {
        let name = Digest::of(format!("{}\0{}", record.url, record.branch).as_bytes()).prefix(32);
        self.dir.join(name)
    }

    fn copy(&self, record: &Record) -> BranchCopy {
        BranchCopy::open(&self.copy_dir(record))
    }

    /// The id of the send that is still pending in the copy for `record`.
    fn pending_id(&self, record: &Record) -> Result<Option<String>, Failure> {
        let state = self
            .copy(record)
            .store()
            .load()
            .map_err(|error| failed(&error))?;
        Ok(state
            .filter(|state| state.link == self.link)
            .and_then(|state| state.pending.map(|pending| pending.request_key)))
    }

    fn refuse_pending(&self, record: Option<&Record>) -> Result<(), Failure> {
        let Some(pending_id) = record
            .map(|record| self.pending_id(record))
            .transpose()?
            .flatten()
        else {
            return Ok(());
        };
        let (status, mut body) = refuse_because(
            409,
            "pending",
            "A send to the project is still pending. Retry it before changing branches.",
        );
        body["pending_id"] = json!(pending_id);
        Err((status, body))
    }

    fn status(&self, inner: &Inner) -> Result<Value, Failure> {
        let token =
            crate::local::credentials::stored_token_at(&inner.state_home, self.link.site.as_str());
        let Some(record) = self.read()? else {
            return Ok(
                json!({"connected": false, "pending": false, "signed_in": !token.is_empty()}),
            );
        };
        let copy = self.copy(&record);
        let state = copy
            .store()
            .load()
            .map_err(|error| failed(&error))?
            .filter(|state| state.link == self.link);
        let pending_id = state
            .as_ref()
            .and_then(|state| state.pending.as_ref())
            .map(|pending| pending.request_key.clone());
        let mut status = json!({
            "connected": true,
            "pending": pending_id.is_some(),
            "signed_in": !token.is_empty(),
            "url": validate::display_url(&record.url),
            "branch": record.branch,
        });
        if let Some(pending_id) = pending_id {
            status["pending_id"] = json!(pending_id);
        }
        if state.is_none() || !copy.git_dir().is_dir() {
            status["missing"] = json!(true);
        }
        Ok(status)
    }

    /// Refuses a network call to a remote the person did not allow. It never
    /// asks: only `connect` does.
    fn require_allowed(&self, inner: &Inner, record: &Record) -> Result<(), Failure> {
        if RemoteGrants::new(&inner.state_home).allows(&project_url(&self.link), &record.url) {
            return Ok(());
        }
        Err(remote_refused(
            "This Git remote was not allowed on this computer. Disconnect, then connect again.",
        ))
    }

    async fn connect(
        &self,
        inner: &Inner,
        url: &str,
        branch: Option<&str>,
        shell: &ShellAsk,
    ) -> Result<Value, Failure> {
        let previous = self.read()?;
        fs::create_dir_all(&inner.state_home)
            .map_err(|error| local_error("prepare the branch connection", &error))?;
        if let Some(name) = branch {
            valid_branch(inner, name).await?;
        }
        let url = effective_url(&inner.state_home, url).await?;
        allow_remote(inner, &self.link, &url, shell).await?;
        let (default, branches) = remote_heads(inner, &url).await?;
        let branch = match branch {
            Some(name) if !branches.is_empty() && !branches.iter().any(|seen| seen == name) => {
                return Err(refuse_because(
                    409,
                    "branch-missing",
                    &format!("The remote has no branch named {name}."),
                ));
            }
            Some(name) => name.to_owned(),
            None => default
                .or_else(|| branches.first().cloned())
                .unwrap_or_else(|| "main".to_owned()),
        };
        let record = Record {
            project: self.link.project_url(),
            url,
            branch,
        };
        if previous
            .as_ref()
            .is_some_and(|old| old.url != record.url || old.branch != record.branch)
        {
            self.refuse_pending(previous.as_ref())?;
        }
        let dir = self.copy_dir(&record);
        fs::create_dir_all(&dir).map_err(|error| local_error("make the branch copy", &error))?;
        let _lock = lock(&dir, &inner.state_home)?;
        self.copy(&record)
            .create(self.link.clone())
            .map_err(|error| failed(&error))?;
        let bytes = serde_json::to_vec(&record)
            .map_err(|error| local_error("encode the branch connection", &error))?;
        librepaper_base::private_files::publish(&self.path, &bytes, "branch connection")
            .map_err(|error| refuse(500, &error))?;
        self.status(inner)
    }

    fn disconnect(&self, inner: &Inner) -> Result<Value, Failure> {
        self.refuse_pending(self.read()?.as_ref())?;
        match fs::remove_file(&self.path) {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(local_error("forget the branch", &error)),
        }
        self.status(inner)
    }

    fn run(
        &self,
        inner: &Inner,
        runtime: &tokio::runtime::Handle,
        action: Action,
    ) -> Result<Value, Failure> {
        if let Action::Connect { url, branch, shell } = &action {
            return runtime.block_on(self.connect(inner, url, branch.as_deref(), shell));
        }
        if matches!(action, Action::Disconnect) {
            return self.disconnect(inner);
        }
        let record = self.read()?.ok_or_else(not_connected)?;
        let copy = self.copy(&record);
        let dir = self.copy_dir(&record);
        if !dir.is_dir() {
            return Err(missing());
        }
        let _lock = lock(&dir, &inner.state_home)?;
        let store = copy.store();
        let state = store
            .load()
            .map_err(|error| failed(&error))?
            .filter(|state| state.link == self.link)
            .filter(|_| copy.git_dir().is_dir())
            .ok_or_else(missing)?;
        let waiting = || {
            state
                .refuse_while_pending()
                .map_err(|error| pending_failure(&store, &error))
        };
        match action {
            Action::Branches => {
                self.require_allowed(inner, &record)?;
                let (default, branches) = runtime.block_on(remote_heads(inner, &record.url))?;
                Ok(json!({"branches": branches, "default": default}))
            }
            Action::Check => {
                waiting()?;
                let client = client_for(inner, &self.link.site)?;
                self.require_allowed(inner, &record)?;
                let tip = runtime.block_on(fetch(inner, &copy, &record))?;
                let comparison = runtime
                    .block_on(branch::review(&client, &copy, tip.as_deref()))
                    .map_err(|error| failed(&error))?;
                serde_json::to_value(comparison)
                    .map_err(|error| local_error("encode the comparison", &error))
            }
            Action::File { path, review_token } => {
                waiting()?;
                let client = client_for(inner, &self.link.site)?;
                let tip = runtime.block_on(tip_of(&copy, &record.branch))?;
                let file = runtime
                    .block_on(branch::file(
                        &client,
                        &copy,
                        tip.as_deref(),
                        &path,
                        &review_token,
                    ))
                    .map_err(|error| failed(&error))?;
                serde_json::to_value(file).map_err(|error| local_error("encode the file", &error))
            }
            Action::Apply { direction, options } => {
                waiting()?;
                let client = client_for(inner, &self.link.site)?;
                let tip = runtime.block_on(tip_of(&copy, &record.branch))?;
                match direction {
                    FolderDirection::ToProject => {
                        runtime
                            .block_on(branch::pull(&client, &copy, tip.as_deref(), &options))
                            .map_err(|error| pending_failure(&store, &error))?;
                    }
                    FolderDirection::ToTarget => {
                        self.require_allowed(inner, &record)?;
                        runtime.block_on(send(
                            &client,
                            &copy,
                            &record,
                            tip.as_deref(),
                            &options,
                        ))?;
                    }
                }
                self.status(inner)
            }
            Action::Retry { pending_id } => {
                require_pending_id(Some(&state), &pending_id)?;
                let client = client_for(inner, &self.link.site)?;
                let outcome = runtime
                    .block_on(branch::retry(&client, &copy))
                    .map_err(|error| pending_failure(&store, &error))?;
                if let Some(refusal) = outcome.as_ref().and_then(pushed_refusal) {
                    return Err(refusal);
                }
                self.status(inner)
            }
            Action::Status | Action::Connect { .. } | Action::Disconnect => unreachable!(),
        }
    }
}

fn local_error(action: &str, error: &dyn std::fmt::Display) -> Failure {
    refuse(500, &format!("Could not {action}: {error}"))
}

fn not_connected() -> Failure {
    refuse_because(
        409,
        "not-connected",
        "Connect this project to a branch first.",
    )
}

fn missing() -> Failure {
    refuse_because(
        409,
        "missing",
        "The local copy of the branch is gone. Connect again.",
    )
}

/// Git runs in the bare repository and is told so outright: a repository it
/// only happens to stand in is refused under `safe.bareRepository=explicit`.
async fn bare(copy: &BranchCopy, args: &[&str]) -> Result<Output, Failure> {
    let mut all = vec!["--git-dir=."];
    all.extend(args);
    git_run(&copy.git_dir(), Limit::Local, &all).await
}

/// A network command in the bare repository, against the approved url. `safe`
/// is what the steps log shows.
async fn pinned(
    copy: &BranchCopy,
    url: &str,
    args: &[&str],
    safe: &[&str],
) -> Result<Output, Failure> {
    let mut all = vec!["--git-dir=."];
    all.extend(args);
    run_pinned(&copy.git_dir(), Limit::Transport, url, &all, safe).await
}

async fn valid_branch(inner: &Inner, name: &str) -> Result<(), Failure> {
    let invalid = || refuse_because(400, "branch", "That is not a usable branch name.");
    if name.starts_with('-') {
        return Err(invalid());
    }
    let output = git_run(
        &inner.state_home,
        Limit::Local,
        &["check-ref-format", "--branch", name],
    )
    .await?;
    // `@{-1}` and the like are answered with another name.
    if !output.success() || output.text() != name {
        return Err(invalid());
    }
    Ok(())
}

/// The remote's default branch, when it has one, and its branches.
async fn remote_heads(inner: &Inner, url: &str) -> Result<(Option<String>, Vec<String>), Failure> {
    let output = run_pinned(
        &inner.state_home,
        Limit::Transport,
        url,
        &[
            "ls-remote",
            "--symref",
            "--",
            "@APPROVED_ORIGIN@",
            "HEAD",
            "refs/heads/*",
        ],
        &["ls-remote", "--symref", "origin"],
    )
    .await?;
    if !output.success() {
        return Err(remote_failure(&output));
    }
    let (mut default, mut branches) = (None, Vec::new());
    for line in output.text().lines() {
        if let Some(rest) = line.strip_prefix("ref: ") {
            if let Some((target, "HEAD")) = rest.split_once('\t') {
                default = target.strip_prefix("refs/heads/").map(str::to_owned);
            }
        } else if let Some(name) = line
            .split_once('\t')
            .and_then(|(_, name)| name.strip_prefix("refs/heads/"))
        {
            branches.push(name.to_owned());
        }
    }
    branches.sort();
    branches.dedup();
    let default = default.filter(|name| branches.contains(name));
    Ok((default, branches))
}

/// The commit the last fetch left for the branch.
async fn tip_of(copy: &BranchCopy, branch: &str) -> Result<Option<String>, Failure> {
    let spec = format!("refs/remotes/origin/{branch}^{{commit}}");
    let output = bare(copy, &["rev-parse", "-q", "--verify", &spec]).await?;
    match output.code {
        0 => Ok(Some(output.text())),
        1 => Ok(None),
        _ => Err(declined(&output)),
    }
}

/// Brings the branch's commit into the copy, or drops it when the branch is
/// gone, and answers the tip to compare with.
async fn fetch(
    inner: &Inner,
    copy: &BranchCopy,
    record: &Record,
) -> Result<Option<String>, Failure> {
    let head = format!("refs/heads/{}", record.branch);
    let tracking = format!("refs/remotes/origin/{}", record.branch);
    if live_branch_tip(&inner.state_home, &record.url, &head)
        .await?
        .is_none()
    {
        let output = bare(copy, &["update-ref", "-d", &tracking]).await?;
        if !output.success() {
            return Err(declined(&output));
        }
        return Ok(None);
    }
    let refspec = format!("+{head}:{tracking}");
    let output = pinned(
        copy,
        &record.url,
        &[
            "fetch",
            "--no-tags",
            "--no-write-fetch-head",
            "--",
            "@APPROVED_ORIGIN@",
            &refspec,
        ],
        &["fetch", "origin", &refspec],
    )
    .await?;
    if !output.success() {
        return Err(remote_failure(&output));
    }
    tip_of(copy, &record.branch).await
}

/// Builds the commit for the chosen files and pushes it. The lease names the
/// tip the commit was built on, so a branch someone moved in between is not
/// overwritten.
async fn send(
    client: &Client,
    copy: &BranchCopy,
    record: &Record,
    tip: Option<&str>,
    options: &BranchOptions,
) -> Result<(), Failure> {
    let built = branch::commit(client, copy, tip, options, true)
        .await
        .map_err(|error| pending_failure(&copy.store(), &error))?;
    let head = format!("refs/heads/{}", record.branch);
    let refspec = format!("{}:{head}", built.oid);
    let lease = format!(
        "--force-with-lease={head}:{}",
        built.parent.as_deref().unwrap_or_default()
    );
    let output = pinned(
        copy,
        &record.url,
        &["push", &lease, "--", "@APPROVED_ORIGIN@", &refspec],
        &["push", "origin", &lease, &refspec],
    )
    .await?;
    if !output.success() {
        return Err(push_failure(&output));
    }
    let tracking = format!("refs/remotes/origin/{}", record.branch);
    let moved = bare(copy, &["update-ref", &tracking, &built.oid]).await?;
    if !moved.success() {
        return Err(declined(&moved));
    }
    branch::confirm(copy, &built).map_err(|error| failed(&error))
}

/// Why the remote did not take the push. Someone else pushing first is for
/// the person to check again; a hook or a protected branch has its own words.
fn push_failure(output: &Output) -> Failure {
    let said = output.said();
    if remote::behind(&said) {
        return refuse_because(
            409,
            "changed",
            "The branch changed since it was checked. Check again.",
        );
    }
    if remote::classify(&said).is_some() {
        return remote_failure(output);
    }
    let text = words(output);
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.starts_with("To ") && !line.starts_with("hint:"))
        .filter(|line| !line.starts_with("error: failed to push"))
        .map(|line| line.strip_prefix("remote:").unwrap_or(line).trim())
        .filter(|line| !line.is_empty())
        .collect();
    let why: String = lines.join(" ").chars().take(400).collect();
    refuse_because(
        409,
        "push-refused",
        &format!("The remote refused the push: {why}"),
    )
}
