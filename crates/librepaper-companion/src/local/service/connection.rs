//! What Git, Local folder and Dropbox sync share in the desktop app: the
//! claim on one operation at a time, the question before a Git remote is used,
//! the folder chooser, the ignore file and the sign-in. Also the answer to the
//! routes of the older Git, which a page from an older server still calls.

use super::*;

use super::git::{declined, refuse_because, run};
use super::sync::{answer, begin_login, finish_login, parse_link, project_url, refuse, Failure};

use crate::local::git::{validate, Limit, Output};
use crate::local::remote_grants::RemoteGrants;

use librepaper_base::digest::Digest;
use librepaper_sync::{Link, PushOutcome};

/// The projects with a sync operation running. One operation at a time per
/// key: a second one is refused with `busy` until the first finishes.
#[derive(Default)]
pub(super) struct Busy {
    keys: std::sync::Mutex<HashSet<String>>,
}

impl Busy {
    fn keys(&self) -> std::sync::MutexGuard<'_, HashSet<String>> {
        self.keys
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Claims `key` for one operation until the returned guard is dropped.
    pub(super) fn claim_with(&self, key: &str, message: &str) -> Result<Hold<'_>, Failure> {
        if self.keys().insert(key.to_owned()) {
            Ok(Hold {
                busy: self,
                key: key.to_owned(),
            })
        } else {
            Err(refuse_because(409, "busy", message))
        }
    }
}

/// A claimed key, released when dropped.
pub(super) struct Hold<'a> {
    busy: &'a Busy,
    key: String,
}

impl Drop for Hold<'_> {
    fn drop(&mut self) {
        self.busy.keys().remove(&self.key);
    }
}

/// Whether `root` is the top folder of a Git working tree. A bare repository,
/// a subfolder of a working tree and a folder that is gone are not.
pub(super) async fn is_repository_top(root: &Path) -> Result<bool, Failure> {
    if !root.is_dir() {
        return Ok(false);
    }
    let top = run(root, Limit::Local, &["rev-parse", "--show-toplevel"]).await?;
    if !top.success() {
        return Ok(false);
    }
    let (root, top) = (root.canonicalize(), Path::new(&top.text()).canonicalize());
    Ok(matches!((root, top), (Ok(root), Ok(top)) if root == top))
}

/// Runs Git in `root`, and answers Git's refusal as one.
pub(super) async fn must(root: &Path, limit: Limit, args: &[&str]) -> Result<Output, Failure> {
    let output = run(root, limit, args).await?;
    if output.success() {
        Ok(output)
    } else {
        Err(declined(&output))
    }
}

/// A folder as the page shows it.
pub(super) fn display_path(path: &Path) -> String {
    plain_path(path).display().to_string()
}

/// `path` without the extended-length prefix Windows puts on a canonical path,
/// `\\?\C:\...` or `\\?\UNC\server\...`. Git and the sync crate are handed
/// the plain form, which they read as a repository.
pub(super) fn plain_path(path: &Path) -> PathBuf {
    let text = path.display().to_string();
    if let Some(share) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{share}"))
    } else if let Some(plain) = text.strip_prefix(r"\\?\") {
        PathBuf::from(plain)
    } else {
        path.to_path_buf()
    }
}

enum ConflictLeaf {
    File,
    Symlink,
    Missing,
}

/// The leaf may itself be a symlink, but an ancestor may never be one: every
/// read and later write must remain inside the folder.
fn conflict_leaf(repo: &Path, path: &str) -> Result<ConflictLeaf, Failure> {
    let parts: Vec<_> = Path::new(path).components().collect();
    if parts.is_empty()
        || !parts
            .iter()
            .all(|part| matches!(part, std::path::Component::Normal(_)))
    {
        return Err(not_text());
    }
    let mut at = repo.to_path_buf();
    for (index, part) in parts.iter().enumerate() {
        at.push(part);
        let metadata = match std::fs::symlink_metadata(&at) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(ConflictLeaf::Missing);
            }
            Err(error) => return Err(refuse(500, &format!("could not inspect the file: {error}"))),
        };
        if index + 1 == parts.len() {
            if metadata.file_type().is_symlink() {
                return Ok(ConflictLeaf::Symlink);
            }
            if metadata.file_type().is_file() {
                return Ok(ConflictLeaf::File);
            }
            return Err(not_text());
        }
        if metadata.file_type().is_symlink() || !metadata.file_type().is_dir() {
            return Err(not_text());
        }
    }
    Ok(ConflictLeaf::Missing)
}

/// The refusal for an ignore file the page cannot edit, such as a symlink.
fn not_text() -> Failure {
    refuse_because(
        409,
        "not-text",
        "The ignore file cannot be edited here. It must be a plain text file, not a link or a folder.",
    )
}

/// What the shell said about a request. It sends `X-LibrePaper-Shell-Ask: 1`
/// when it can show an Allow and Cancel dialog, and
/// `X-LibrePaper-Shell-Answer: <id>` when the person allowed an earlier ask.
#[derive(Default)]
pub(super) struct ShellAsk {
    can_ask: bool,
    answer: Option<String>,
}

impl ShellAsk {
    /// Only the exact values count.
    pub(super) fn from_headers(headers: &HeaderMap) -> ShellAsk {
        let header = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
        ShellAsk {
            can_ask: header("x-librepaper-shell-ask") == Some("1"),
            answer: header("x-librepaper-shell-answer")
                .filter(|id| {
                    id.len() == 32
                        && id
                            .bytes()
                            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
                })
                .map(str::to_owned),
        }
    }
}

/// How long an ask the shell has been shown stays answerable.
const ASK_TTL: Duration = Duration::from_secs(5 * 60);

/// The most asks kept at once. The oldest is dropped past this.
const MAX_ASKS: usize = 32;

/// Appended to the remote question only where the dialog is the folder
/// chooser, where choosing a folder means allow. Windows shows Allow and Cancel
/// buttons instead.
#[cfg(not(windows))]
const CHOOSE_FOLDER_SUFFIX: &str = " Choose any folder to allow, or cancel to refuse.";
#[cfg(windows)]
const CHOOSE_FOLDER_SUFFIX: &str = "";

/// The refusal for a remote the person has not allowed.
pub(super) fn remote_refused(error: &str) -> Failure {
    refuse_because(403, "remote-not-allowed", error)
}

/// Asks the person to allow the project `link` names to use the remote `url`,
/// naming both, and keeps the answer. Nothing runs against the remote before
/// this returns, and a refusal stores nothing. A remote the project already
/// holds a grant for is not asked about again.
///
/// A shell that can ask gets a 403 "ask" instead of the approver: it shows the
/// dialog and retries with the id. The page cannot answer for the person,
/// because only the shell can add the answer header.
pub(super) async fn allow_remote(
    inner: &Inner,
    link: &Link,
    url: &str,
    shell: &ShellAsk,
) -> Result<(), Failure> {
    let project = project_url(link);
    let grants = RemoteGrants::new(&inner.state_home);
    if grants.allows(&project, url) {
        return Ok(());
    }
    let question = format!(
        "Allow {project} to fetch from and push to the Git remote {} with your own credentials?",
        validate::display_url(url)
    );
    // Expired asks are dropped whenever the map is touched.
    let answered = {
        let mut asks = inner.asks.lock().unwrap();
        asks.retain(|_, ask| ask.expires > Instant::now());
        match shell.answer.as_deref() {
            Some(id)
                if asks
                    .get(id)
                    .is_some_and(|ask| ask.project == project && ask.url == url) =>
            {
                asks.remove(id);
                true
            }
            _ => false,
        }
    };
    if answered {
        return grants
            .allow(&project, url)
            .map_err(|error| refuse(500, &format!("could not keep the permission: {error}")));
    }
    if shell.can_ask {
        let id = hex::encode(rand::random::<[u8; 16]>());
        {
            let mut asks = inner.asks.lock().unwrap();
            if asks.len() >= MAX_ASKS {
                let oldest = asks
                    .iter()
                    .min_by_key(|(_, ask)| ask.expires)
                    .map(|(id, _)| id.clone());
                if let Some(oldest) = oldest {
                    asks.remove(&oldest);
                }
            }
            asks.insert(
                id.clone(),
                PendingAsk {
                    project: project.clone(),
                    url: url.to_owned(),
                    expires: Instant::now() + ASK_TTL,
                },
            );
        }
        return Err((
            403,
            json!({
                "reason": "ask",
                "ask": id,
                "question": question,
                "error": "The Git remote needs your permission.",
            }),
        ));
    }
    let allowed = {
        let Ok(_dialog) = inner.folder_dialog.try_lock() else {
            return Err((
                409,
                json!({"error": "A dialog is already open on this computer."}),
            ));
        };
        inner
            .approver
            .approve(&format!("{question}{CHOOSE_FOLDER_SUFFIX}"))
            .await
            .map_err(|why| refuse(400, &why))?
    };
    if !allowed {
        return Err(remote_refused(
            "The Git remote was not allowed on this computer.",
        ));
    }
    grants
        .allow(&project, url)
        .map_err(|error| refuse(500, &format!("could not keep the permission: {error}")))
}

/// What the folder chooser says on a local connection.
pub(super) const LOCAL_TITLE: &str = "Choose the git repository for this project";

/// Opens the native folder chooser with `title`, at `start` when given, and
/// answers the folder chosen, or None when the person cancels. Only one chooser
/// is open at a time.
pub(super) async fn pick_folder(
    inner: &Inner,
    title: &str,
    start: Option<&Path>,
) -> Result<Option<PathBuf>, Failure> {
    let Ok(_dialog) = inner.folder_dialog.try_lock() else {
        return Err((
            409,
            json!({"error": "A folder chooser is already open on this computer."}),
        ));
    };
    match crate::local::folder::choose_directory_at(title, start).await {
        Ok(chosen) => Ok(Some(chosen)),
        Err(why) if why == crate::local::folder::CANCELLED => Ok(None),
        Err(why) => Err(refuse(400, &why)),
    }
}

/// The tracked files of `repo` with uncommitted changes.
pub(super) async fn uncommitted_paths(repo: &Path) -> Result<Vec<String>, Failure> {
    let output = must(
        repo,
        Limit::Local,
        &["status", "--porcelain=v1", "-z", "--untracked-files=no"],
    )
    .await?;
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    let mut paths = Vec::new();
    let mut entries = text.split('\0');
    while let Some(entry) = entries.next() {
        if entry.len() < 4 {
            continue;
        }
        paths.push(entry[3..].to_owned());
        // A rename or copy carries its source as a second entry.
        if matches!(entry.as_bytes()[0], b'R' | b'C') {
            entries.next();
        }
    }
    Ok(paths)
}

/// The answer for a web push that did not send a version.
pub(super) fn pushed_refusal(outcome: &PushOutcome) -> Option<Failure> {
    match outcome {
        // The panel's answer to changed files, bringing the project's side
        // in first, is also what compares these.
        PushOutcome::Refused { paths } | PushOutcome::Uncompared { paths } => Some(
            ConflictReply::Changed {
                paths: paths.clone(),
            }
            .reply(),
        ),
        PushOutcome::Suggestion { path } => {
            Some(ConflictReply::Suggestion { path: path.clone() }.reply())
        }
        PushOutcome::Nothing | PushOutcome::Pushed { .. } => None,
    }
}

/// What a route of the older Git is told.
const RETIRED_GIT: &str = "This LibrePaper server uses an older way to connect Git repositories, which this version of the desktop app no longer has. Ask whoever runs the server to update it.";

/// Every `connections` route but the sign-in ones. A page from an older server
/// still calls them, and a route leaves the wire only with a new major.
pub(super) async fn handle_retired(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    answer(Err(refuse_because(409, "review-required", RETIRED_GIT)))
}

#[derive(serde::Deserialize)]
struct ProjectOnly {
    project: String,
}

/// Authenticates the request and reads its body.
#[allow(clippy::result_large_err)] // as `read_json_body`: the error is a response
async fn read_route<T: for<'de> serde::Deserialize<'de>>(
    inner: &Inner,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Result<T, Reply> {
    authenticate(inner, headers, origin)?;
    read_json_body::<T>(request).await
}

/// Replaces a worktree file atomically and preserves its mode when present.
pub(super) fn replace_worktree_file(
    repo: &Path,
    relative: &str,
    bytes: &[u8],
) -> Result<(), Failure> {
    let path = repo.join(relative);
    let permissions = match std::fs::metadata(&path) {
        Ok(metadata) => Some(metadata.permissions()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(refuse(500, &format!("could not inspect the file: {error}"))),
    };
    let mut replacement = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(repo))
        .map_err(|error| refuse(500, &format!("could not prepare the file: {error}")))?;
    if let Some(permissions) = permissions {
        replacement
            .as_file()
            .set_permissions(permissions)
            .map_err(|error| {
                refuse(
                    500,
                    &format!("could not preserve file permissions: {error}"),
                )
            })?;
    }
    std::io::Write::write_all(replacement.as_file_mut(), bytes)
        .map_err(|error| refuse(500, &format!("could not write the file: {error}")))?;
    replacement
        .persist(&path)
        .map_err(|error| refuse(500, &format!("could not replace the file: {error}")))?;
    Ok(())
}

pub(super) const IGNORE_FILE: &str = ".librepaperignore";
pub(super) const MAX_IGNORE_BYTES: usize = 4 * 1024 * 1024;

fn oversized_ignore() -> Failure {
    refuse(413, "The ignore file is too large.")
}

pub(super) fn validate_ignore_text(text: &str) -> Result<(), Failure> {
    if text.len() > MAX_IGNORE_BYTES {
        return Err(oversized_ignore());
    }
    if text.contains('\0') {
        return Err(not_text());
    }
    Ok(())
}

pub(super) fn read_ignore_file(root: &Path) -> Result<(bool, String), Failure> {
    match conflict_leaf(root, IGNORE_FILE)? {
        ConflictLeaf::Missing => Ok((false, String::new())),
        ConflictLeaf::Symlink => Err(not_text()),
        ConflictLeaf::File => {
            let bytes = read_rules_file(root, IGNORE_FILE)?.unwrap_or_default();
            let text = String::from_utf8(bytes).map_err(|_| not_text())?;
            validate_ignore_text(&text)?;
            Ok((true, text))
        }
    }
}

/// The bytes of the rules file `name` at the top of `root`, or `None` when
/// there is no regular file there. A link is not followed, as the sync scanner
/// does not follow one to `.librepaperignore` and Git does not to its own.
fn read_rules_file(root: &Path, name: &str) -> Result<Option<Vec<u8>>, Failure> {
    let path = root.join(name);
    let failed = |error: std::io::Error| refuse(500, &format!("could not read {name}: {error}"));
    match std::fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => return Ok(None),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(failed(error)),
    }
    let mut bytes = Vec::new();
    std::fs::File::open(&path)
        .and_then(|file| {
            file.take(MAX_IGNORE_BYTES as u64 + 1)
                .read_to_end(&mut bytes)
        })
        .map_err(failed)?;
    if bytes.len() > MAX_IGNORE_BYTES {
        return Err(oversized_ignore());
    }
    Ok(Some(bytes))
}

/* ----------------------------------------------------------- sign in */

/// The owner a project's sign-in is recorded under.
fn login_owner(link: &Link) -> String {
    let key = Digest::of(project_url(link).as_bytes()).prefix(32);
    format!("connection:{key}")
}

/// Asks the project's site for a code to sign the desktop app in.
pub(super) async fn handle_login(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    let body = match read_route::<ProjectOnly>(inner, headers, origin, request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let begun = async {
        let link = parse_link(&body.project, origin)?;
        let owner = login_owner(&link);
        begin_login(inner, origin, link.site, &owner).await
    };
    answer(begun.await)
}

#[derive(serde::Deserialize)]
struct LoginCompleteBody {
    project: String,
    authorization_id: String,
}

/// Claims the token once the code is approved.
pub(super) async fn handle_login_complete(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    let body = match read_route::<LoginCompleteBody>(inner, headers, origin, request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let finished = async {
        let link = parse_link(&body.project, origin)?;
        let owner = login_owner(&link);
        finish_login(inner, origin, &owner, &body.authorization_id).await?;
        // A page from before reads this as the status of the older Git.
        Ok(json!({"connected": false, "signed_in": true}))
    };
    answer(finished.await)
}

#[cfg(test)]
pub(in crate::local::service) mod tests {
    use super::*;
    use crate::local::git;

    const PAGE: &str = "https://paper.example";
    const PROJECT: &str = "https://paper.example/docs/abc123";

    /// Whether this machine has a Git the routes accept. The tests that run
    /// Git return at once without one.
    pub(in crate::local::service) async fn git_ready() -> bool {
        matches!(git::locate().await, git::Found::Ready { .. })
    }

    /// Plain Git for test setup, away from the configuration of whoever runs
    /// the tests, with an identity that is not the project's. Answers the
    /// whole output, whatever the exit status.
    fn plain_git_output(dir: &Path, args: &[&str]) -> std::process::Output {
        let mut command = std::process::Command::new(git::find().expect("git"));
        command
            .arg("-C")
            .arg(dir)
            .args([
                "-c",
                "user.name=Other",
                "-c",
                "user.email=other@example.org",
            ])
            .args(args);
        for name in librepaper_base::git_env::ambient(false) {
            command.env_remove(name);
        }
        command
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env(
                "GIT_CONFIG_GLOBAL",
                if cfg!(windows) { "NUL" } else { "/dev/null" },
            )
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("LC_ALL", "C");
        command.output().expect("git runs")
    }

    /// Plain Git for test setup, which must succeed. Answers stdout.
    pub(in crate::local::service) fn plain_git(dir: &Path, args: &[&str]) -> String {
        let output = plain_git_output(dir, args);
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    }

    pub(in crate::local::service) fn text(path: &Path) -> &str {
        path.to_str().expect("a path that is text")
    }

    /// A bare repository whose `main` holds `main.tex`: the remote a
    /// project connects to.
    pub(in crate::local::service) fn bare_remote(scratch: &Path) -> PathBuf {
        let bare = scratch.join("paper.git");
        plain_git(scratch, &["init", "--bare", "-b", "main", "paper.git"]);
        let seed = scratch.join("seed");
        plain_git(scratch, &["clone", text(&bare), "seed"]);
        std::fs::write(seed.join("main.tex"), "hello\n").unwrap();
        plain_git(&seed, &["add", "-A"]);
        plain_git(&seed, &["commit", "-m", "First"]);
        plain_git(&seed, &["push", "origin", "main"]);
        bare
    }

    struct Fixture {
        inner: Arc<Inner>,
        _state: tempfile::TempDir,
    }

    impl Fixture {
        async fn new() -> Fixture {
            let state = tempfile::tempdir().unwrap();
            let inner = test_support::inner(state.path(), state.path()).await;
            Fixture {
                inner,
                _state: state,
            }
        }

        /// One request through the router, as the desktop shell sends it.
        async fn send(&self, method: Method, tail: &str, body: Option<Value>) -> (u16, Value) {
            let builder = Request::builder()
                .method(method)
                .uri(format!("{BASE_PATH}/{tail}"))
                .header("host", format!("127.0.0.1:{}", test_support::PORT))
                .header("x-librepaper-origin", PAGE)
                .header(
                    "authorization",
                    format!("Bearer {}", test_support::credential(&self.inner)),
                );
            let request = match body {
                Some(body) => builder
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string())),
                None => builder.body(Body::empty()),
            }
            .unwrap();
            let peer: SocketAddr = "127.0.0.1:12345".parse().unwrap();
            let reply = handle(
                axum::extract::State(self.inner.clone()),
                ConnectInfo(peer),
                request,
            )
            .await;
            read(reply).await
        }
    }

    async fn read(reply: Reply) -> (u16, Value) {
        let status = reply.status().as_u16();
        let bytes = axum::body::to_bytes(reply.into_body(), 1 << 20)
            .await
            .unwrap();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    /// Answers every question the same way and keeps what it was asked.
    struct Answer {
        allow: bool,
        asked: std::sync::Mutex<Vec<String>>,
    }

    #[async_trait::async_trait]
    impl Approver for Answer {
        async fn approve(&self, question: &str) -> Result<bool, String> {
            self.asked.lock().unwrap().push(question.to_owned());
            Ok(self.allow)
        }
    }

    async fn asking(allow: bool) -> (Fixture, Arc<Answer>) {
        let approver = Arc::new(Answer {
            allow,
            asked: std::sync::Mutex::new(Vec::new()),
        });
        let state = tempfile::tempdir().unwrap();
        let inner = test_support::inner_asking(state.path(), state.path(), approver.clone()).await;
        let fixture = Fixture {
            inner,
            _state: state,
        };
        (fixture, approver)
    }

    fn link() -> Link {
        Link::parse(PROJECT).unwrap()
    }

    #[tokio::test]
    async fn an_allowed_remote_is_asked_about_once() {
        let (fixture, approver) = asking(true).await;
        let url = "https://127.0.0.1:1/never.git";
        for _ in 0..2 {
            allow_remote(&fixture.inner, &link(), url, &ShellAsk::default())
                .await
                .unwrap();
        }
        let asked = approver.asked.lock().unwrap().clone();
        assert_eq!(asked.len(), 1, "{asked:?}");
        assert!(
            asked[0].contains(PROJECT) && asked[0].contains(url),
            "{asked:?}"
        );
        assert!(RemoteGrants::new(&fixture.inner.state_home).allows(PROJECT, url));
    }

    #[tokio::test]
    async fn a_declined_remote_stores_nothing() {
        let (fixture, approver) = asking(false).await;
        let url = "https://127.0.0.1:1/never.git";
        let (status, body) = allow_remote(&fixture.inner, &link(), url, &ShellAsk::default())
            .await
            .unwrap_err();
        assert_eq!(
            (status, &body["reason"]),
            (403, &json!("remote-not-allowed")),
            "{body}"
        );
        let asked = approver.asked.lock().unwrap().clone();
        assert_eq!(asked.len(), 1, "{asked:?}");
        assert!(asked[0].ends_with(CHOOSE_FOLDER_SUFFIX), "{asked:?}");
        assert!(!RemoteGrants::new(&fixture.inner.state_home).allows(PROJECT, url));
    }

    fn shell_asking(answer: Option<&str>) -> ShellAsk {
        ShellAsk {
            can_ask: true,
            answer: answer.map(str::to_owned),
        }
    }

    /// The id of the ask a refused shell request was given.
    fn ask_id(body: &Value) -> String {
        assert_eq!(body["reason"], json!("ask"), "{body}");
        body["ask"].as_str().unwrap().to_owned()
    }

    #[tokio::test]
    async fn a_shell_that_can_ask_is_asked_before_the_approver() {
        let (fixture, approver) = asking(true).await;
        let url = "https://127.0.0.1:1/never.git";
        let (status, body) = allow_remote(&fixture.inner, &link(), url, &shell_asking(None))
            .await
            .unwrap_err();
        assert_eq!(status, 403, "{body}");
        let id = ask_id(&body);
        assert_eq!(id.len(), 32, "{id}");
        let question = body["question"].as_str().unwrap();
        assert!(question.contains(PROJECT), "{question}");
        assert!(!question.contains("Choose any folder"), "{question}");
        assert!(approver.asked.lock().unwrap().is_empty());
        assert!(!RemoteGrants::new(&fixture.inner.state_home).allows(PROJECT, url));
    }

    #[tokio::test]
    async fn an_answered_ask_keeps_the_grant() {
        // The approver refuses, so only the answer can allow this.
        let (fixture, approver) = asking(false).await;
        let url = "https://127.0.0.1:1/never.git";
        let (_, body) = allow_remote(&fixture.inner, &link(), url, &shell_asking(None))
            .await
            .unwrap_err();
        let id = ask_id(&body);
        allow_remote(&fixture.inner, &link(), url, &shell_asking(Some(&id)))
            .await
            .unwrap();
        assert!(approver.asked.lock().unwrap().is_empty());
        assert!(RemoteGrants::new(&fixture.inner.state_home).allows(PROJECT, url));
    }

    #[tokio::test]
    async fn an_ask_answers_only_its_own_remote() {
        let (fixture, _approver) = asking(true).await;
        let first = "https://127.0.0.1:1/one.git";
        let other = "https://127.0.0.1:1/two.git";
        let (_, body) = allow_remote(&fixture.inner, &link(), first, &shell_asking(None))
            .await
            .unwrap_err();
        let id = ask_id(&body);
        let (status, body) = allow_remote(&fixture.inner, &link(), other, &shell_asking(Some(&id)))
            .await
            .unwrap_err();
        assert_eq!(status, 403, "{body}");
        ask_id(&body);
        let grants = RemoteGrants::new(&fixture.inner.state_home);
        assert!(!grants.allows(PROJECT, first) && !grants.allows(PROJECT, other));
    }

    #[tokio::test]
    async fn an_expired_ask_is_refused_again() {
        let (fixture, _approver) = asking(true).await;
        let url = "https://127.0.0.1:1/never.git";
        let (_, body) = allow_remote(&fixture.inner, &link(), url, &shell_asking(None))
            .await
            .unwrap_err();
        let id = ask_id(&body);
        fixture.inner.asks.lock().unwrap().insert(
            id.clone(),
            PendingAsk {
                project: PROJECT.to_owned(),
                url: url.to_owned(),
                expires: Instant::now() - Duration::from_secs(1),
            },
        );
        let (status, body) = allow_remote(&fixture.inner, &link(), url, &shell_asking(Some(&id)))
            .await
            .unwrap_err();
        assert_eq!(status, 403, "{body}");
        ask_id(&body);
        assert!(!RemoteGrants::new(&fixture.inner.state_home).allows(PROJECT, url));
    }

    #[tokio::test]
    async fn a_grant_covers_one_site_one_project_and_one_remote() {
        let (fixture, _approver) = asking(true).await;
        let grants = RemoteGrants::new(&fixture.inner.state_home);
        let url = "https://github.com/o/r.git";
        grants.allow(PROJECT, url).unwrap();
        assert!(grants.allows(PROJECT, url));
        assert!(!grants.allows("https://other.example/docs/abc123", url));
        assert!(!grants.allows("https://paper.example/docs/other", url));
        assert!(!grants.allows(PROJECT, "https://github.com/o/other.git"));
    }

    #[tokio::test]
    async fn a_route_of_the_older_git_asks_for_a_newer_server() {
        let fixture = Fixture::new().await;
        for (method, path) in RETIRED_ROUTES {
            let (status, reply) = fixture
                .send(method.clone(), path, Some(json!({"project": PROJECT})))
                .await;
            assert_eq!(
                (status, &reply["reason"], &reply["error"]),
                (409, &json!("review-required"), &json!(RETIRED_GIT)),
                "{method} {path}: {reply}"
            );
        }
        let (status, _) = fixture.send(Method::POST, "connections/other", None).await;
        assert_eq!(status, 404);
        for path in ["connections/login", "connections/login/complete"] {
            let (status, reply) = fixture.send(Method::POST, path, Some(json!({}))).await;
            assert_eq!(status, 400, "{path}: {reply}");
        }
    }

    #[test]
    fn a_windows_canonical_path_loses_its_prefix() {
        assert_eq!(
            plain_path(Path::new(r"\\?\C:\Users\me\paper")),
            PathBuf::from(r"C:\Users\me\paper")
        );
        assert_eq!(
            plain_path(Path::new(r"\\?\UNC\server\share\paper")),
            PathBuf::from(r"\\server\share\paper")
        );
        assert_eq!(
            plain_path(Path::new("/home/me/paper")),
            PathBuf::from("/home/me/paper")
        );
    }

    #[cfg(unix)]
    #[test]
    fn ignore_file_cannot_be_a_symlink() {
        let folder = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink("main.tex", folder.path().join(IGNORE_FILE)).unwrap();
        let failure = read_ignore_file(folder.path()).unwrap_err();
        assert_eq!(failure.1["reason"], "not-text");
    }

    use librepaper_document::document::projection::{
        Entry, HeadSnapshot, Projection, VersionSnapshot,
    };

    type Tree = std::collections::BTreeMap<String, String>;

    #[derive(Default)]
    struct SiteData {
        versions: Vec<(i64, Tree)>,
        current: Tree,
        posted: usize,
        last_post: String,
    }

    /// A project server that holds one named version and answers the reads
    /// and the source change that pull and push make.
    pub(in crate::local::service) struct Site {
        pub(in crate::local::service) url: String,
        data: Arc<std::sync::Mutex<SiteData>>,
        task: tokio::task::JoinHandle<()>,
    }

    impl Site {
        pub(in crate::local::service) async fn start(files: &[(&str, &str)]) -> Site {
            let tree: Tree = files
                .iter()
                .map(|(path, text)| (path.to_string(), text.to_string()))
                .collect();
            let data = Arc::new(std::sync::Mutex::new(SiteData {
                versions: vec![(1, tree.clone())],
                current: tree,
                posted: 0,
                last_post: String::new(),
            }));
            let app = axum::Router::new()
                .fallback(site_reply)
                .with_state(data.clone());
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            let task = tokio::spawn(async move {
                axum::serve(listener, app).await.unwrap();
            });
            Site { url, data, task }
        }

        pub(in crate::local::service) fn project(&self) -> String {
            format!("{}/docs/paper", self.url)
        }

        pub(in crate::local::service) fn posted(&self) -> usize {
            self.data.lock().unwrap().posted
        }

        /// The body of the last version the project received.
        pub(in crate::local::service) fn last_post(&self) -> String {
            self.data.lock().unwrap().last_post.clone()
        }

        /// Makes `files` the project's newest named version, as an edit made in
        /// the project would.
        pub(in crate::local::service) fn publish(&self, files: &[(&str, &str)]) {
            let tree: Tree = files
                .iter()
                .map(|(path, text)| (path.to_string(), text.to_string()))
                .collect();
            let mut data = self.data.lock().unwrap();
            let sequence = data.versions.len() as i64 + 1;
            data.versions.push((sequence, tree.clone()));
            data.current = tree;
        }
    }

    impl Drop for Site {
        fn drop(&mut self) {
            self.task.abort();
        }
    }

    async fn site_reply(
        axum::extract::State(data): axum::extract::State<Arc<std::sync::Mutex<SiteData>>>,
        method: Method,
        uri: axum::http::Uri,
        body: axum::body::Bytes,
    ) -> (StatusCode, axum::Json<Value>) {
        let mut data = data.lock().unwrap();
        let path = uri.path().to_owned();
        if method == Method::POST && path.ends_with("/source-change") {
            data.last_post = String::from_utf8_lossy(&body).into_owned();
        }
        let projection = |tree: &Tree| Projection {
            files: tree
                .iter()
                .map(|(path, text)| {
                    let entry = Entry {
                        kind: "text".into(),
                        id: String::new(),
                        digest: Digest::of(text.as_bytes()).to_hex(),
                        bytes: text.len() as u64,
                    };
                    (path.clone(), entry)
                })
                .collect(),
            diagnostics: Vec::new(),
        };
        let found = |body: Value| (StatusCode::OK, axum::Json(body));
        if method == Method::POST && path.ends_with("/source-change") {
            data.posted += 1;
            return found(json!({"label": {"sha": "sha-2", "sequence": 2}}));
        }
        if path == "/api/config" {
            return found(json!({}));
        }
        if path.ends_with("/history") {
            let after = uri
                .query()
                .unwrap_or("")
                .split('&')
                .find_map(|pair| pair.strip_prefix("after=")?.parse::<i64>().ok());
            let labels: Vec<Value> = data
                .versions
                .iter()
                .rev()
                .filter(|(sequence, _)| after.is_none_or(|after| *sequence < after))
                .map(|(sequence, _)| {
                    json!({
                        "sha": format!("sha-{sequence}"),
                        "sequence": sequence,
                        "by": "Bob",
                        "label": format!("Version {sequence}"),
                    })
                })
                .collect();
            return found(json!({"labels": labels, "next_cursor": null, "head": "h1"}));
        }
        if let Some((_, sha)) = path.split_once("/history/") {
            let version = data
                .versions
                .iter()
                .find(|(sequence, _)| format!("sha-{sequence}") == sha);
            return match version {
                Some((_, files)) => {
                    let tree = projection(files);
                    let version = VersionSnapshot {
                        sha: sha.to_string(),
                        tree_sha: tree.digest().to_hex(),
                        storage_id: String::new(),
                        at: String::new(),
                        by: String::new(),
                        label: None,
                        reason: String::new(),
                        source_format: String::new(),
                        files: tree.files,
                        texts: files.clone(),
                        retained: Default::default(),
                    };
                    found(serde_json::to_value(version).unwrap())
                }
                None => (
                    StatusCode::NOT_FOUND,
                    axum::Json(json!({"error": "no such version"})),
                ),
            };
        }
        if path.ends_with("/project") {
            let tree = projection(&data.current);
            let head = HeadSnapshot {
                project_digest: tree.digest().to_hex(),
                tree,
                texts: data.current.clone(),
                retained: Default::default(),
            };
            return found(serde_json::to_value(head).unwrap());
        }
        (
            StatusCode::NOT_FOUND,
            axum::Json(json!({"error": "no such route"})),
        )
    }
}
