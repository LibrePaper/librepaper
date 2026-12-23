use super::super::connection::tests::{bare_remote, git_ready, plain_git, text, Site};
use super::super::{settings_tests::body_json, test_support};
use super::*;

use crate::local::credentials;

/// Refuses every remote it is asked about.
struct Refuse;

#[async_trait::async_trait]
impl Approver for Refuse {
    async fn approve(&self, _question: &str) -> Result<bool, String> {
        Ok(false)
    }
}

/// A project on a fake site, and a bare repository for a remote. `seed` is
/// the clone a coauthor works in.
struct Fixture {
    inner: Arc<Inner>,
    scratch: tempfile::TempDir,
    site: Site,
    bare: PathBuf,
    project: String,
}

impl Fixture {
    async fn new(files: &[(&str, &str)]) -> Self {
        Self::with(files, Arc::new(super::super::test_support::Allow)).await
    }

    async fn with(files: &[(&str, &str)], approver: Arc<dyn Approver>) -> Self {
        let scratch = tempfile::tempdir().unwrap();
        let state = scratch.path().join("state");
        let inner =
            test_support::inner_asking(&state, &scratch.path().join("cache"), approver).await;
        let site = Site::start(files).await;
        credentials::store_token_at(&inner.state_home, &site.url, "lp_token").unwrap();
        let bare = bare_remote(scratch.path());
        let project = site.project();
        Self {
            inner,
            scratch,
            site,
            bare,
            project,
        }
    }

    fn target(&self) -> Target {
        Target::new(&self.inner.state_home, Link::parse(&self.project).unwrap())
    }

    /// Connects to `url`, as the route would after validating it.
    async fn connect_to(&self, url: &str, branch: Option<&str>) -> Result<Value, Failure> {
        let shell = ShellAsk::default();
        let place = Place::Remote(url.to_owned());
        self.target()
            .connect(&self.inner, &place, branch, &shell)
            .await
    }

    async fn connect(&self, branch: Option<&str>) -> Result<Value, Failure> {
        self.connect_to(text(&self.bare), branch).await
    }

    /// Connects the folder at `path`, as the chooser would after a pick.
    async fn connect_folder(&self, path: &Path, branch: Option<&str>) -> Result<Value, Failure> {
        self.target()
            .connect_folder(&self.inner, path, branch)
            .await
    }

    /// A clone of the remote in a folder whose name has a space, an apostrophe,
    /// `=` and an accent.
    fn local_clone(&self) -> PathBuf {
        let name = "my paper=l'été";
        plain_git(
            self.scratch.path(),
            &["clone", "-q", text(&self.bare), name],
        );
        self.scratch.path().join(name)
    }

    fn seed(&self) -> PathBuf {
        self.scratch.path().join("seed")
    }

    /// Another person's commit on `main`.
    fn coauthor(&self, path: &str, contents: &str) {
        let seed = self.seed();
        plain_git(&seed, &["checkout", "main"]);
        plain_git(&seed, &["pull", "--ff-only", "origin", "main"]);
        fs::write(seed.join(path), contents).unwrap();
        plain_git(&seed, &["add", "-A"]);
        plain_git(&seed, &["commit", "-m", "Theirs"]);
        plain_git(&seed, &["push", "origin", "main"]);
    }

    async fn send(&self, route: &str, mut body: Value) -> (u16, Value) {
        body["project"] = json!(self.project);
        let request = Request::post(format!("{BASE_PATH}/branch/{route}"))
            .header("host", format!("127.0.0.1:{}", test_support::PORT))
            .header("x-librepaper-origin", &self.site.url)
            .header("content-type", "application/json")
            .header(
                "authorization",
                format!("Bearer {}", test_support::credential(&self.inner)),
            )
            .body(Body::from(body.to_string()))
            .unwrap();
        let peer = "127.0.0.1:12345".parse().unwrap();
        let response =
            super::super::handle(State(Arc::clone(&self.inner)), ConnectInfo(peer), request).await;
        (response.status().as_u16(), body_json(response).await)
    }

    async fn check(&self) -> Value {
        let (status, review) = self.send("check", json!({})).await;
        assert_eq!(status, 200, "{review}");
        review
    }

    async fn apply(&self, review: &Value, paths: &[&str], direction: &str) -> (u16, Value) {
        let body = json!({
            "review_token": review["review_token"], "paths": paths, "direction": direction,
            "reviewed_deletions": [], "leave": [],
        });
        self.send("apply", body).await
    }

    fn remote(&self, args: &[&str]) -> String {
        plain_git(&self.bare, args)
    }
}

fn kind(review: &Value, path: &str) -> Option<String> {
    review["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["path"] == path)
        .map(|row| row["kind"].as_str().unwrap().to_owned())
}

const BASE: &str = "one\ntwo\nthree\nfour\nfive\n";
const PROJECT_EDIT: &str = "PROJECT-EDIT\ntwo\nthree\nfour\nfive\n";
const REMOTE_EDIT: &str = "one\ntwo\nthree\nfour\nREMOTE-EDIT\n";

/// Both sides changed `main.tex` in different places since they agreed.
async fn combined() -> (Fixture, Value) {
    let fixture = Fixture::new(&[("main.tex", BASE)]).await;
    fixture.coauthor("main.tex", BASE);
    fixture.connect(None).await.unwrap();
    assert_eq!(kind(&fixture.check().await, "main.tex"), None);
    fixture.site.publish(&[("main.tex", PROJECT_EDIT)]);
    fixture.coauthor("main.tex", REMOTE_EDIT);
    let review = fixture.check().await;
    assert_eq!(kind(&review, "main.tex").as_deref(), Some("combined"));
    (fixture, review)
}

#[tokio::test]
async fn a_refused_remote_stores_nothing() {
    let fixture = Fixture::with(&[], Arc::new(Refuse)).await;
    // Nothing exists here, so reaching it would fail as something else.
    let (status, body) = fixture
        .connect_to("/nowhere/never.git", None)
        .await
        .unwrap_err();
    assert_eq!(
        (status, &body["reason"]),
        (403, &json!("remote-not-allowed")),
        "{body}"
    );
    let target = fixture.target();
    assert!(!target.path.exists() && !target.dir.exists());
    let (_, status) = fixture.send("status", json!({})).await;
    assert_eq!(status["connected"], false);
}

#[tokio::test]
async fn connecting_reads_the_default_branch_and_the_branch_list() {
    if !git_ready().await {
        return;
    }
    let fixture = Fixture::new(&[]).await;
    let seed = fixture.seed();
    plain_git(&seed, &["checkout", "-b", "dev"]);
    plain_git(&seed, &["push", "origin", "dev"]);

    let status = fixture.connect(None).await.unwrap();
    assert_eq!(status["connected"], true);
    assert_eq!(status["branch"], "main");
    assert_eq!(status["url"], text(&fixture.bare));
    let (code, branches) = fixture.send("branches", json!({})).await;
    assert_eq!(code, 200, "{branches}");
    assert_eq!(
        branches,
        json!({"branches": ["dev", "main"], "default": "main"})
    );

    let (code, refused) = fixture.connect(Some("nope")).await.unwrap_err();
    assert_eq!((code, &refused["reason"]), (409, &json!("branch-missing")));
    let (code, refused) = fixture.connect(Some("-x")).await.unwrap_err();
    assert_eq!((code, &refused["reason"]), (400, &json!("branch")));
    let status = fixture.connect(Some("dev")).await.unwrap();
    assert_eq!(status["branch"], "dev");
}

#[tokio::test]
async fn files_go_both_ways_around_a_coauthors_commit() {
    if !git_ready().await {
        return;
    }
    let fixture = Fixture::new(&[("main.tex", "hello\n"), ("paper.tex", "project\n")]).await;
    fixture.connect(None).await.unwrap();
    let review = fixture.check().await;
    assert_eq!(kind(&review, "paper.tex").as_deref(), Some("export"));
    assert_eq!(kind(&review, "main.tex"), None);
    let (code, file) = fixture
        .send(
            "file",
            json!({"path": "paper.tex", "review_token": review["review_token"]}),
        )
        .await;
    assert_eq!(code, 200, "{file}");
    assert_eq!(file["oldText"], "project\n");

    let (code, status) = fixture.apply(&review, &["paper.tex"], "toTarget").await;
    assert_eq!(code, 200, "{status}");
    assert_eq!(status["pending"], false);
    assert_eq!(fixture.remote(&["show", "main:paper.tex"]), "project");
    assert_eq!(fixture.site.posted(), 0);

    fixture.coauthor("other.tex", "theirs\n");
    let review = fixture.check().await;
    assert_eq!(kind(&review, "other.tex").as_deref(), Some("import"));
    assert_eq!(kind(&review, "paper.tex"), None);
    let (code, status) = fixture.apply(&review, &["other.tex"], "toProject").await;
    assert_eq!(code, 200, "{status}");
    assert_eq!(fixture.site.posted(), 1);
    assert!(fixture.site.last_post().contains("other.tex"));
}

#[tokio::test]
async fn a_combined_file_takes_both_edits_into_the_project() {
    if !git_ready().await {
        return;
    }
    let (fixture, review) = combined().await;
    let (code, file) = fixture
        .send(
            "file",
            json!({"path": "main.tex", "review_token": review["review_token"]}),
        )
        .await;
    assert_eq!(code, 200, "{file}");
    assert_eq!(file["conflicts"], 0);
    let merged = file["mergedText"].as_str().unwrap();
    assert!(
        merged.contains("PROJECT-EDIT") && merged.contains("REMOTE-EDIT"),
        "{merged}"
    );

    let (code, status) = fixture.apply(&review, &["main.tex"], "toProject").await;
    assert_eq!(code, 200, "{status}");
    // The project already has its own edit, so only the coauthor's is sent.
    let posted = fixture.site.last_post();
    assert!(
        posted.contains("REMOTE-EDIT") && !posted.contains("PROJECT-EDIT"),
        "{posted}"
    );
}

#[tokio::test]
async fn a_combined_file_takes_both_edits_into_the_branch() {
    if !git_ready().await {
        return;
    }
    let (fixture, review) = combined().await;
    let (code, status) = fixture.apply(&review, &["main.tex"], "toTarget").await;
    assert_eq!(code, 200, "{status}");
    let pushed = fixture.remote(&["show", "main:main.tex"]);
    assert!(
        pushed.contains("PROJECT-EDIT") && pushed.contains("REMOTE-EDIT"),
        "{pushed}"
    );
    assert_eq!(fixture.site.posted(), 0);
}

#[tokio::test]
async fn a_push_after_someone_else_pushed_changes_nothing_until_checked_again() {
    if !git_ready().await {
        return;
    }
    let fixture = Fixture::new(&[("main.tex", "hello\n"), ("paper.tex", "project\n")]).await;
    fixture.connect(None).await.unwrap();
    let review = fixture.check().await;
    fixture.coauthor("other.tex", "theirs\n");
    let theirs = fixture.remote(&["rev-parse", "main"]);

    let (code, refused) = fixture.apply(&review, &["paper.tex"], "toTarget").await;
    assert_eq!(
        (code, &refused["reason"]),
        (409, &json!("changed")),
        "{refused}"
    );
    assert_eq!(fixture.remote(&["rev-parse", "main"]), theirs);
    assert_eq!(fixture.site.posted(), 0);

    let fresh = fixture.check().await;
    assert_eq!(kind(&fresh, "paper.tex").as_deref(), Some("export"));
    assert_eq!(kind(&fresh, "other.tex").as_deref(), Some("import"));
    let (code, status) = fixture.apply(&fresh, &["paper.tex"], "toTarget").await;
    assert_eq!(code, 200, "{status}");
    assert_eq!(
        fixture.remote(&["ls-tree", "--name-only", "main"]),
        "main.tex\nother.tex\npaper.tex"
    );
}

#[tokio::test]
async fn a_pull_after_someone_else_pushed_changes_nothing_until_checked_again() {
    if !git_ready().await {
        return;
    }
    let fixture = Fixture::new(&[("main.tex", "hello\n"), ("paper.tex", "project\n")]).await;
    fixture.connect(None).await.unwrap();
    fixture.coauthor("other.tex", "first\n");
    let review = fixture.check().await;
    fixture.coauthor("other.tex", "second\n");

    let (code, refused) = fixture.apply(&review, &["other.tex"], "toProject").await;
    assert_eq!(
        (code, &refused["reason"]),
        (409, &json!("review-stale")),
        "{refused}"
    );
    assert_eq!(fixture.site.posted(), 0);
}

#[cfg(unix)]
#[tokio::test]
async fn a_hook_refusal_is_reported_with_the_remotes_words() {
    use std::os::unix::fs::PermissionsExt;

    if !git_ready().await {
        return;
    }
    let fixture = Fixture::new(&[("main.tex", "hello\n"), ("paper.tex", "project\n")]).await;
    let hook = fixture.bare.join("hooks").join("pre-receive");
    fs::write(&hook, "#!/bin/sh\necho 'no pushes today' >&2\nexit 1\n").unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    fixture.connect(None).await.unwrap();
    let before = fixture.remote(&["rev-parse", "main"]);
    let review = fixture.check().await;

    let (code, refused) = fixture.apply(&review, &["paper.tex"], "toTarget").await;
    assert_eq!(
        (code, &refused["reason"]),
        (409, &json!("push-refused")),
        "{refused}"
    );
    let why = refused["error"].as_str().unwrap();
    assert!(why.contains("no pushes today"), "{why}");
    assert_eq!(fixture.remote(&["rev-parse", "main"]), before);
    let again = fixture.check().await;
    assert_eq!(kind(&again, "paper.tex").as_deref(), Some("export"));
}

#[tokio::test]
async fn switching_branches_keeps_each_agreement() {
    if !git_ready().await {
        return;
    }
    let fixture = Fixture::new(&[("main.tex", "hello\n"), ("paper.tex", "project\n")]).await;
    let seed = fixture.seed();
    plain_git(&seed, &["checkout", "-b", "dev"]);
    fs::write(seed.join("dev.tex"), "dev\n").unwrap();
    plain_git(&seed, &["add", "-A"]);
    plain_git(&seed, &["commit", "-m", "Dev"]);
    plain_git(&seed, &["push", "origin", "dev"]);

    fixture.connect(None).await.unwrap();
    let review = fixture.check().await;
    let (code, status) = fixture.apply(&review, &["paper.tex"], "toTarget").await;
    assert_eq!(code, 200, "{status}");

    let status = fixture.connect(Some("dev")).await.unwrap();
    assert_eq!(status["branch"], "dev");
    let review = fixture.check().await;
    assert_eq!(kind(&review, "dev.tex").as_deref(), Some("import"));
    assert_eq!(kind(&review, "paper.tex").as_deref(), Some("export"));

    let status = fixture.connect(Some("main")).await.unwrap();
    assert_eq!(status["branch"], "main");
    let review = fixture.check().await;
    assert!(review["rows"].as_array().unwrap().is_empty(), "{review}");
    let copies = fs::read_dir(fixture.target().dir).unwrap().count();
    assert_eq!(copies, 2);
}

#[tokio::test]
async fn an_empty_repository_gets_its_first_commit() {
    if !git_ready().await {
        return;
    }
    let fixture = Fixture::new(&[("main.tex", "hello\n"), ("paper.tex", "project\n")]).await;
    let empty = fixture.scratch.path().join("empty.git");
    plain_git(
        fixture.scratch.path(),
        &["init", "--bare", "-b", "main", "empty.git"],
    );
    let status = fixture.connect_to(text(&empty), None).await.unwrap();
    assert_eq!(status["branch"], "main");
    let (_, branches) = fixture.send("branches", json!({})).await;
    assert_eq!(branches, json!({"branches": [], "default": null}));

    let review = fixture.check().await;
    // Nothing was agreed yet, so nothing can have been emptied.
    assert_eq!(review["empty_target"], false);
    let (code, status) = fixture
        .apply(&review, &["main.tex", "paper.tex"], "toTarget")
        .await;
    assert_eq!(code, 200, "{status}");
    assert_eq!(
        plain_git(&empty, &["ls-tree", "--name-only", "main"]),
        "main.tex\npaper.tex"
    );
}

fn head_of(folder: &Path) -> String {
    plain_git(folder, &["rev-parse", "HEAD"])
}

#[tokio::test]
async fn a_folder_commits_reach_the_project_and_a_push_updates_its_checkout() {
    if !git_ready().await {
        return;
    }
    let fixture = Fixture::new(&[("main.tex", "hello\n"), ("paper.tex", "project\n")]).await;
    let folder = fixture.local_clone();
    let canonical = folder.canonicalize().unwrap();
    let status = fixture.connect_folder(&folder, None).await.unwrap();
    assert_eq!(status["local"], true);
    assert_eq!(status["url"], text(&canonical));
    assert_eq!(status["branch"], "main");

    fs::write(folder.join("folder.tex"), "from the folder\n").unwrap();
    plain_git(&folder, &["add", "-A"]);
    plain_git(&folder, &["commit", "-m", "Folder"]);
    let review = fixture.check().await;
    assert_eq!(kind(&review, "folder.tex").as_deref(), Some("import"));
    let (code, status) = fixture.apply(&review, &["folder.tex"], "toProject").await;
    assert_eq!(code, 200, "{status}");
    assert!(fixture.site.last_post().contains("folder.tex"));

    let review = fixture.check().await;
    let (code, status) = fixture.apply(&review, &["paper.tex"], "toTarget").await;
    assert_eq!(code, 200, "{status}");
    assert_eq!(
        fs::read_to_string(folder.join("paper.tex")).unwrap(),
        "project\n"
    );
    assert_eq!(plain_git(&folder, &["status", "--porcelain"]), "");
    let config = std::process::Command::new("git")
        .current_dir(&folder)
        .args(["config", "--local", "--get-regexp", "receive"])
        .output()
        .unwrap();
    assert!(config.stdout.is_empty());
    let (_, status) = fixture.send("status", json!({})).await;
    assert_eq!(status["local"], true);
    assert_eq!(status["url"], text(&canonical));
}

#[tokio::test]
async fn uncommitted_edits_block_a_push_but_not_a_pull() {
    if !git_ready().await {
        return;
    }
    let fixture = Fixture::new(&[("main.tex", "hello\n"), ("paper.tex", "project\n")]).await;
    let folder = fixture.local_clone();
    fixture.connect_folder(&folder, None).await.unwrap();
    fs::write(folder.join("main.tex"), "edited here\n").unwrap();

    let review = fixture.check().await;
    assert_eq!(review["uncommitted"], json!(["main.tex"]));
    assert_eq!(kind(&review, "main.tex"), None);
    let before = head_of(&folder);
    let (code, refused) = fixture.apply(&review, &["paper.tex"], "toTarget").await;
    assert_eq!(
        (code, &refused["reason"]),
        (409, &json!("dirty")),
        "{refused}"
    );
    assert_eq!(refused["paths"], json!(["main.tex"]));
    assert_eq!(head_of(&folder), before);
    assert_eq!(
        fs::read_to_string(folder.join("main.tex")).unwrap(),
        "edited here\n"
    );

    // Another file, committed on its own, still comes into the project.
    fs::write(folder.join("other.tex"), "folder\n").unwrap();
    plain_git(&folder, &["add", "other.tex"]);
    plain_git(&folder, &["commit", "-m", "Other"]);
    let review = fixture.check().await;
    assert_eq!(review["uncommitted"], json!(["main.tex"]));
    let (code, status) = fixture.apply(&review, &["other.tex"], "toProject").await;
    assert_eq!(code, 200, "{status}");
    assert!(fixture.site.last_post().contains("other.tex"));

    plain_git(&folder, &["add", "main.tex"]);
    plain_git(&folder, &["commit", "-m", "Edit"]);
    let review = fixture.check().await;
    assert!(review.get("uncommitted").is_none(), "{review}");
}

#[tokio::test]
async fn a_push_lands_on_the_connected_branch_while_another_is_checked_out() {
    if !git_ready().await {
        return;
    }
    let fixture = Fixture::new(&[("main.tex", "hello\n"), ("paper.tex", "project\n")]).await;
    let folder = fixture.local_clone();
    fixture.connect_folder(&folder, None).await.unwrap();
    plain_git(&folder, &["checkout", "-b", "dev"]);
    fs::write(folder.join("main.tex"), "edited\n").unwrap();

    let review = fixture.check().await;
    assert!(review.get("uncommitted").is_none(), "{review}");
    let (code, status) = fixture.apply(&review, &["paper.tex"], "toTarget").await;
    assert_eq!(code, 200, "{status}");
    assert_eq!(plain_git(&folder, &["show", "main:paper.tex"]), "project");
    assert_eq!(
        plain_git(&folder, &["rev-parse", "--abbrev-ref", "HEAD"]),
        "dev"
    );
    assert_eq!(
        fs::read_to_string(folder.join("main.tex")).unwrap(),
        "edited\n"
    );
}

#[tokio::test]
async fn an_untracked_file_in_the_way_refuses_the_push() {
    if !git_ready().await {
        return;
    }
    let fixture = Fixture::new(&[("main.tex", "hello\n"), ("paper.tex", "project\n")]).await;
    let folder = fixture.local_clone();
    fixture.connect_folder(&folder, None).await.unwrap();
    fs::write(folder.join("paper.tex"), "mine\n").unwrap();
    let before = head_of(&folder);
    let review = fixture.check().await;

    let (code, refused) = fixture.apply(&review, &["paper.tex"], "toTarget").await;
    assert_eq!(
        (code, &refused["reason"]),
        (409, &json!("worktree-refused")),
        "{refused}"
    );
    assert!(!refused["error"].as_str().unwrap().is_empty());
    assert_eq!(head_of(&folder), before);
    assert_eq!(
        fs::read_to_string(folder.join("paper.tex")).unwrap(),
        "mine\n"
    );
}

#[tokio::test]
async fn a_commit_made_after_the_check_is_reported_as_changed() {
    if !git_ready().await {
        return;
    }
    let fixture = Fixture::new(&[("main.tex", "hello\n"), ("paper.tex", "project\n")]).await;
    let folder = fixture.local_clone();
    fixture.connect_folder(&folder, None).await.unwrap();
    let review = fixture.check().await;

    fs::write(folder.join("later.tex"), "later\n").unwrap();
    plain_git(&folder, &["add", "-A"]);
    plain_git(&folder, &["commit", "-m", "Later"]);
    let later = head_of(&folder);
    let (code, refused) = fixture.apply(&review, &["paper.tex"], "toTarget").await;
    assert_eq!(
        (code, &refused["reason"]),
        (409, &json!("changed")),
        "{refused}"
    );
    assert_eq!(head_of(&folder), later);
}

#[tokio::test]
async fn a_detached_folder_is_refused_until_it_has_a_branch() {
    if !git_ready().await {
        return;
    }
    let fixture = Fixture::new(&[("main.tex", "hello\n"), ("paper.tex", "project\n")]).await;
    let folder = fixture.local_clone();
    plain_git(&folder, &["checkout", "--detach"]);
    let (code, refused) = fixture.connect_folder(&folder, None).await.unwrap_err();
    assert_eq!((code, &refused["reason"]), (409, &json!("detached")));
    assert!(!fixture.target().path.exists());

    plain_git(&folder, &["checkout", "main"]);
    fixture.connect_folder(&folder, None).await.unwrap();
    plain_git(&folder, &["checkout", "--detach"]);
    let review = fixture.check().await;
    let (code, refused) = fixture.apply(&review, &["paper.tex"], "toTarget").await;
    assert_eq!(
        (code, &refused["reason"]),
        (409, &json!("detached")),
        "{refused}"
    );
}

#[tokio::test]
async fn a_plain_folder_or_a_subfolder_is_not_a_repository_top() {
    if !git_ready().await {
        return;
    }
    let fixture = Fixture::new(&[("main.tex", "hello\n")]).await;
    let plain = fixture.scratch.path().join("plain");
    fs::create_dir_all(&plain).unwrap();
    let folder = fixture.local_clone();
    let sub = folder.join("sub");
    fs::create_dir_all(&sub).unwrap();
    let sub = sub.canonicalize().unwrap();
    let link = project_url(&fixture.target().link);

    for path in [&plain, &sub] {
        let (code, refused) = fixture.connect_folder(path, None).await.unwrap_err();
        assert_eq!(
            (code, &refused["reason"]),
            (400, &json!("not-repository")),
            "{refused}"
        );
        assert!(!RemoteGrants::new(&fixture.inner.state_home).allows(&link, text(path)));
    }
    assert!(!fixture.target().path.exists());
}

#[tokio::test]
async fn a_new_repository_gets_its_first_commit_on_its_branch() {
    if !git_ready().await {
        return;
    }
    let fixture = Fixture::new(&[("main.tex", "hello\n"), ("paper.tex", "project\n")]).await;
    let folder = fixture.scratch.path().join("new paper");
    fs::create_dir_all(&folder).unwrap();
    plain_git(&folder, &["init", "-b", "trunk"]);
    let status = fixture.connect_folder(&folder, None).await.unwrap();
    assert_eq!(status["branch"], "trunk");

    let review = fixture.check().await;
    let (code, status) = fixture
        .apply(&review, &["main.tex", "paper.tex"], "toTarget")
        .await;
    assert_eq!(code, 200, "{status}");
    assert_eq!(
        plain_git(&folder, &["ls-tree", "--name-only", "HEAD"]),
        "main.tex\npaper.tex"
    );
    assert_eq!(
        fs::read_to_string(folder.join("paper.tex")).unwrap(),
        "project\n"
    );
}

#[tokio::test]
async fn the_connect_route_names_the_folder_or_the_connected_one() {
    if !git_ready().await {
        return;
    }
    let fixture = Fixture::new(&[("main.tex", "hello\n")]).await;
    let (code, body) = fixture.send("connect", json!({})).await;
    assert_eq!(
        (code, &body["reason"]),
        (409, &json!("not-connected")),
        "{body}"
    );
    let (code, body) = fixture
        .send(
            "connect",
            json!({"url": text(&fixture.bare), "folder": true}),
        )
        .await;
    assert_eq!(code, 400, "{body}");

    let folder = fixture.local_clone();
    let canonical = folder.canonicalize().unwrap();
    plain_git(&folder, &["branch", "dev"]);
    fixture.connect_folder(&folder, None).await.unwrap();
    let (code, status) = fixture.send("connect", json!({"branch": "dev"})).await;
    assert_eq!(code, 200, "{status}");
    assert_eq!(status["branch"], "dev");
    assert_eq!(status["local"], true);

    fs::remove_dir_all(&folder).unwrap();
    let (_, status) = fixture.send("status", json!({})).await;
    assert_eq!(status["missing"], true);
    assert_eq!(status["url"], text(&canonical));
}

#[tokio::test]
async fn a_push_that_landed_unconfirmed_is_recognised_by_the_next_check() {
    if !git_ready().await {
        return;
    }
    let fixture = Fixture::new(&[("main.tex", "hello\n"), ("paper.tex", "project\n")]).await;
    fixture.connect(None).await.unwrap();
    let review = fixture.check().await;

    // Push the commit the way `send` does, and stop before it is confirmed.
    let target = fixture.target();
    let record = target.read().unwrap().unwrap();
    let copy = target.copy(&record);
    let client = client_for(&fixture.inner, &target.link.site).unwrap();
    let tip = tip_of(&copy, "main").await.unwrap();
    let options = BranchOptions {
        review_token: review["review_token"].as_str().unwrap().to_owned(),
        paths: vec!["paper.tex".to_owned()],
        message: "Landed".to_owned(),
        ..BranchOptions::default()
    };
    let built = branch::commit(&client, &copy, tip.as_deref(), &options, true)
        .await
        .unwrap();
    let spec = format!("{}:refs/heads/main", built.oid);
    plain_git(&copy.git_dir(), &["push", text(&fixture.bare), &spec]);

    let next = fixture.check().await;
    assert_eq!(kind(&next, "paper.tex"), None, "{next}");
    let (_, status) = fixture.send("status", json!({})).await;
    assert_eq!(status["pending"], false);
}

/// A lock as a killed Git leaves it, `minutes` old.
fn leave_lock(path: &Path, minutes: u64) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let file = fs::File::create(path).unwrap();
    let age = std::time::Duration::from_secs(minutes * 60);
    file.set_modified(std::time::SystemTime::now() - age)
        .unwrap();
}

#[tokio::test]
async fn an_old_git_lock_in_the_private_copy_is_removed_and_a_young_one_is_not() {
    let fixture = Fixture::new(&[("main.tex", BASE)]).await;
    fixture.coauthor("main.tex", BASE);
    fixture.connect(None).await.unwrap();
    fixture.check().await;
    let target = fixture.target();
    let git_dir = target.copy(&target.read().unwrap().unwrap()).git_dir();
    let tracking = git_dir.join("refs/remotes/origin/main.lock");

    // The fetch has to move the ref, so the lock is in its way.
    fixture.coauthor("main.tex", REMOTE_EDIT);
    leave_lock(&tracking, 1);
    let (status, body) = fixture.send("check", json!({})).await;
    assert_ne!(status, 200, "{body}");
    assert!(tracking.exists());

    let names = [
        "HEAD.lock",
        "config.lock",
        "packed-refs.lock",
        "shallow.lock",
    ];
    for name in names {
        leave_lock(&git_dir.join(name), 11);
    }
    leave_lock(&tracking, 11);
    fixture.check().await;
    assert!(!tracking.exists());
    for name in names {
        assert!(!git_dir.join(name).exists(), "{name}");
    }

    // Connecting again is not stopped by one either.
    leave_lock(&git_dir.join("config.lock"), 11);
    fixture.connect(None).await.unwrap();
    assert!(!git_dir.join("config.lock").exists());
}

#[tokio::test]
async fn a_lock_in_the_persons_folder_is_left_alone() {
    let fixture = Fixture::new(&[("main.tex", BASE)]).await;
    fixture.coauthor("main.tex", BASE);
    let folder = fixture.local_clone();
    fixture.connect_folder(&folder, None).await.unwrap();
    let theirs = folder.join(".git/packed-refs.lock");
    leave_lock(&theirs, 60);
    fixture.check().await;
    assert!(theirs.exists());
}
