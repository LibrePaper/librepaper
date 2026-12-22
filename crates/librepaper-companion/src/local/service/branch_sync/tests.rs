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
        self.target()
            .connect(&self.inner, url, branch, &shell)
            .await
    }

    async fn connect(&self, branch: Option<&str>) -> Result<Value, Failure> {
        self.connect_to(text(&self.bare), branch).await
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
