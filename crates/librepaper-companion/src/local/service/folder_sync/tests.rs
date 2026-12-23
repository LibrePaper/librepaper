use super::super::connection::tests::Site;
use super::super::{settings_tests::body_json, test_support};
use super::*;

const ORIGIN: &str = "https://paper.example";
const PROJECT: &str = "https://paper.example/docs/abc123";

struct Fixture {
    inner: Arc<Inner>,
    folder: PathBuf,
    _scratch: tempfile::TempDir,
}

impl Fixture {
    async fn new() -> Self {
        let scratch = tempfile::tempdir().unwrap();
        let state_home = scratch.path().join("state");
        let folder = scratch.path().join("working-folder");
        fs::create_dir_all(&folder).unwrap();
        let inner = test_support::inner(&state_home, &scratch.path().join("cache")).await;
        Self {
            inner,
            folder,
            _scratch: scratch,
        }
    }

    fn selection(&self) -> Selection {
        Selection::new(&self.inner.state_home, Link::parse(PROJECT).unwrap())
    }

    fn connect(&self) -> Value {
        self.selection().connect(&self.inner, &self.folder).unwrap()
    }

    fn cli_store(&self) -> FileStore {
        FileStore::for_dir(&self.inner.state_home, &self.folder)
    }

    async fn send(&self, route: &str, body: Value) -> (u16, Value) {
        self.request(route, body, ORIGIN, true).await
    }

    async fn request(
        &self,
        route: &str,
        body: Value,
        origin: &str,
        authorized: bool,
    ) -> (u16, Value) {
        let mut request = Request::post(format!("{BASE_PATH}/folders/{route}"))
            .header("host", format!("127.0.0.1:{}", test_support::PORT))
            .header("x-librepaper-origin", origin)
            .header("content-type", "application/json");
        if authorized {
            request = request.header(
                "authorization",
                format!("Bearer {}", test_support::credential(&self.inner)),
            );
        }
        let request = request.body(Body::from(body.to_string())).unwrap();
        let peer = "127.0.0.1:12345".parse().unwrap();
        let response =
            super::super::handle(State(Arc::clone(&self.inner)), ConnectInfo(peer), request).await;
        (response.status().as_u16(), body_json(response).await)
    }
}

#[tokio::test]
async fn picker_and_status_require_authenticated_matching_origin() {
    let fixture = Fixture::new().await;
    for route in [
        "choose",
        "status",
        "disconnect",
        "check",
        "retry",
        "ignore/read",
    ] {
        let body = json!({"project": PROJECT, "pending_id": "operation"});
        assert_eq!(
            fixture.request(route, body.clone(), ORIGIN, false).await.0,
            401
        );
        assert_eq!(
            fixture
                .request(route, body, "https://other.example", true)
                .await
                .0,
            400
        );
    }
    fixture.connect();
    let (status, other) = fixture
        .request(
            "status",
            json!({"project": "https://other.example/docs/abc123"}),
            "https://other.example",
            true,
        )
        .await;
    assert_eq!(status, 200);
    assert_eq!(other["connected"], false);
    assert_eq!(other["root"], Value::Null);
}

#[tokio::test]
async fn a_selection_is_available_offline_and_disconnect_preserves_the_cli_link() {
    let fixture = Fixture::new().await;
    fs::write(fixture.folder.join("paper.tex"), "paper").unwrap();
    fixture.connect();
    let status = fixture.send("status", json!({"project": PROJECT})).await;
    assert_eq!(status.0, 200);
    assert_eq!(status.1["connected"], true);
    assert_eq!(
        status.1["root"],
        display_path(&fixture.folder.canonicalize().unwrap())
    );
    assert_eq!(status.1["signed_in"], false);
    assert_eq!(
        fixture
            .cli_store()
            .load()
            .unwrap()
            .unwrap()
            .link
            .project_url(),
        PROJECT
    );
    assert_eq!(
        fixture.send("check", json!({"project": PROJECT})).await.0,
        401
    );
    let git =
        super::super::connection::Connection::open(&fixture.inner, Link::parse(PROJECT).unwrap());
    assert!(!git.connected());

    let (status, disconnected) = fixture
        .send("disconnect", json!({"project": PROJECT}))
        .await;
    assert_eq!(status, 200);
    assert_eq!(disconnected["connected"], false);
    assert_eq!(
        fs::read_to_string(fixture.folder.join("paper.tex")).unwrap(),
        "paper"
    );
    assert_eq!(
        fixture
            .cli_store()
            .load()
            .unwrap()
            .unwrap()
            .link
            .project_url(),
        PROJECT
    );
}

#[tokio::test]
async fn confirmed_unlink_clears_the_cli_link_and_keeps_files() {
    let fixture = Fixture::new().await;
    let file = fixture.folder.join("paper.tex");
    fs::write(&file, "paper").unwrap();
    let connected = fixture.connect();
    assert!(connected["unlink_token"].is_string());

    let (status, disconnected) = fixture
        .send(
            "disconnect",
            json!({"project": PROJECT, "unlink_token": connected["unlink_token"]}),
        )
        .await;
    assert_eq!(status, 200);
    assert_eq!(disconnected["connected"], false);
    assert!(fixture.cli_store().load().unwrap().is_none());
    assert_eq!(fs::read_to_string(file).unwrap(), "paper");
}

#[tokio::test]
async fn unlink_refuses_a_stale_selection_or_replaced_directory() {
    let fixture = Fixture::new().await;
    let previous = fixture.connect();
    let other = fixture.folder.with_file_name("other-folder");
    fs::create_dir(&other).unwrap();
    let selected = fixture.selection().connect(&fixture.inner, &other).unwrap();

    let (status, refused) = fixture
        .send(
            "disconnect",
            json!({"project": PROJECT, "unlink_token": previous["unlink_token"]}),
        )
        .await;
    assert_eq!((status, &refused["reason"]), (409, &json!("changed")));

    fs::rename(&other, other.with_file_name("original-folder")).unwrap();
    fs::create_dir(&other).unwrap();
    let (status, refused) = fixture
        .send(
            "disconnect",
            json!({"project": PROJECT, "unlink_token": selected["unlink_token"]}),
        )
        .await;
    assert_eq!((status, &refused["reason"]), (409, &json!("missing")));
    let store = FileStore::for_dir(&fixture.inner.state_home, &other);
    assert!(store.load().unwrap().is_some());
}

#[tokio::test]
async fn signed_in_routes_preview_and_transfer_only_the_reviewed_files() {
    let fixture = Fixture::new().await;
    let site = Site::start(&[("shared.tex", "same\n"), ("receive.tex", "from project\n")]).await;
    let project = site.project();
    crate::local::credentials::store_token_at(&fixture.inner.state_home, &site.url, "lp_token")
        .unwrap();
    fs::write(fixture.folder.join("shared.tex"), "same\n").unwrap();
    fs::write(fixture.folder.join("send.tex"), "from folder\n").unwrap();
    fs::write(fixture.folder.join("skip.tex"), "skip\n").unwrap();
    let selection = Selection::new(&fixture.inner.state_home, Link::parse(&project).unwrap());
    let status = selection.connect(&fixture.inner, &fixture.folder).unwrap();
    assert_eq!(status["signed_in"], true);

    let send = |route: &'static str, body| fixture.request(route, body, &site.url, true);
    let (status, reviewed) = send("check", json!({"project": project})).await;
    assert_eq!(status, 200, "{reviewed}");
    assert_eq!(reviewed["empty_target"], false);
    assert_eq!(
        reviewed["rows"],
        json!([
            {"path": "receive.tex", "kind": "export", "local": true, "remote": false},
            {"path": "send.tex", "kind": "import", "local": false, "remote": true},
            {"path": "skip.tex", "kind": "import", "local": false, "remote": true},
        ])
    );
    let (status, file) = send(
        "file",
        json!({
            "project": project, "path": "receive.tex", "review_token": reviewed["review_token"],
        }),
    )
    .await;
    assert_eq!(status, 200, "{file}");
    assert_eq!(file, json!({"oldText": "from project\n", "newText": null}));

    let (status, exported) = send(
        "apply",
        json!({
            "project": project, "review_token": reviewed["review_token"],
            "paths": ["receive.tex"], "direction": "toTarget", "reviewed_deletions": [],
        }),
    )
    .await;
    assert_eq!(status, 200, "{exported}");
    assert_eq!(
        fs::read_to_string(fixture.folder.join("receive.tex")).unwrap(),
        "from project\n"
    );
    assert_eq!(site.posted(), 0);

    let send_file = |review: &Value| {
        json!({
            "project": project, "review_token": review["review_token"],
            "paths": ["send.tex"], "direction": "toProject", "reviewed_deletions": [],
            "message": "Reviewed folder changes",
        })
    };
    let (status, stale) = send("apply", send_file(&reviewed)).await;
    assert_eq!(
        (status, stale["reason"].as_str()),
        (409, Some("review-stale"))
    );
    assert_eq!(site.posted(), 0);
    let (status, fresh) = send("check", json!({"project": project})).await;
    assert_eq!(status, 200, "{fresh}");
    let (status, imported) = send("apply", send_file(&fresh)).await;
    assert_eq!(status, 200, "{imported}");
    assert_eq!(imported["pending"], false);
    assert_eq!(site.posted(), 1);
    let posted: Value = serde_json::from_str(&site.last_post()).unwrap();
    assert_eq!(
        posted["change"]["create"],
        json!([{"path": "send.tex", "text": "from folder\n"}])
    );
    assert_eq!(posted["sync"]["message"], "Reviewed folder changes");
    let state = fixture.cli_store().load().unwrap().unwrap();
    assert!(state.files.contains_key("shared.tex"));
    assert!(state.files.contains_key("receive.tex"));
    assert!(state.files.contains_key("send.tex"));
    assert!(!state.files.contains_key("skip.tex"));
}

#[tokio::test]
async fn another_project_and_git_worktrees_cannot_replace_the_selection() {
    let fixture = Fixture::new().await;
    let original = fixture.connect();
    let repo = fixture.folder.with_file_name("repository");
    let subfolder = repo.join("child");
    fs::create_dir_all(&subfolder).unwrap();
    fs::write(repo.join(".git"), "gitdir: elsewhere").unwrap();
    let error = fixture
        .selection()
        .connect(&fixture.inner, &subfolder)
        .unwrap_err();
    assert_eq!((error.0, &error.1["reason"]), (409, &json!("repository")));

    let linked = fixture.folder.with_file_name("other-project");
    fs::create_dir_all(&linked).unwrap();
    let store = FileStore::for_dir(&fixture.inner.state_home, &linked);
    store
        .save(&SyncState::new(
            Link::parse("https://paper.example/docs/other").unwrap(),
        ))
        .unwrap();
    let error = fixture
        .selection()
        .connect(&fixture.inner, &linked)
        .unwrap_err();
    assert_eq!((error.0, &error.1["reason"]), (409, &json!("linked")));
    assert_eq!(
        fixture.send("status", json!({"project": PROJECT})).await,
        (200, original)
    );
}

#[tokio::test]
async fn empty_git_marker_in_an_ancestor_does_not_block_folder_selection() {
    let fixture = Fixture::new().await;
    let parent = fixture.folder.parent().unwrap();
    let marker = parent.join(".git");
    fs::create_dir(&marker).unwrap();
    fixture.connect();

    fs::write(
        marker.join("HEAD"),
        "ref: refs/heads/main
",
    )
    .unwrap();
    let error = fixture
        .selection()
        .connect(&fixture.inner, &fixture.folder)
        .unwrap_err();
    assert_eq!((error.0, &error.1["reason"]), (409, &json!("repository")));
}

#[tokio::test]
async fn pending_push_survives_a_recheck_and_prevents_disconnecting() {
    let fixture = Fixture::new().await;
    let connected = fixture.connect();
    let store = fixture.cli_store();
    let mut state = store.load().unwrap().unwrap();
    state.pending = Some(librepaper_sync::PendingPush {
        request_key: "saved-request".into(),
        actor: "actor".into(),
        request: json!({}),
        upsert_files: Default::default(),
        deleted_paths: Vec::new(),
        commit: None,
    });
    store.save(&state).unwrap();
    for route in ["check", "choose", "disconnect", "apply"] {
        let body = json!({
            "project": PROJECT, "review_token": "old", "paths": ["paper.tex"],
            "direction": "toProject", "reviewed_deletions": [],
        });
        let (status, refusal) = fixture.send(route, body).await;
        assert_eq!((status, &refusal["reason"]), (409, &json!("pending")));
        assert_eq!(refusal["pending_id"], "saved-request");
    }
    let (code, refusal) = fixture
        .send(
            "disconnect",
            json!({"project": PROJECT, "unlink_token": connected["unlink_token"]}),
        )
        .await;
    assert_eq!((code, &refusal["reason"]), (409, &json!("pending")));
    let (_, status) = fixture.send("status", json!({"project": PROJECT})).await;
    assert!(status["unlink_token"].is_null());
    assert_eq!(status["pending"], true);
    assert_eq!(status["pending_id"], "saved-request");

    let (status, refusal) = fixture
        .send(
            "retry",
            json!({"project": PROJECT, "pending_id": "stale-request"}),
        )
        .await;
    assert_eq!((status, &refusal["reason"]), (409, &json!("pending-stale")));
    assert_eq!(
        fixture.send("retry", json!({"project": PROJECT})).await.0,
        400
    );
    assert_eq!(
        fixture
            .send(
                "retry",
                json!({"project": PROJECT, "pending_id": "saved-request"})
            )
            .await
            .0,
        401
    );
    let pending = store.load().unwrap().unwrap().pending.unwrap();
    assert_eq!(pending.request_key, "saved-request");
}

#[tokio::test]
async fn ignore_save_requires_the_current_file_and_preserves_external_edits() {
    let fixture = Fixture::new().await;
    fixture.connect();
    let project = json!({"project": PROJECT});
    let (status, missing) = fixture.send("ignore/read", project.clone()).await;
    assert_eq!(status, 200);
    assert_eq!(missing["text"], "");
    let file = fixture.folder.join(IGNORE_FILE);
    fs::write(&file, "").unwrap();
    let save =
        |revision: &Value| json!({"project": PROJECT, "text": "build/\n", "revision": revision});
    let (status, refusal) = fixture
        .send("ignore/save", save(&missing["revision"]))
        .await;
    assert_eq!((status, &refusal["reason"]), (409, &json!("stale-ignore")));
    assert_eq!(fs::read_to_string(&file).unwrap(), "");
    let (_, current) = fixture.send("ignore/read", project).await;
    let (status, saved) = fixture
        .send("ignore/save", save(&current["revision"]))
        .await;
    assert_eq!(status, 200);
    assert_ne!(saved["revision"], current["revision"]);
    assert_eq!(saved["text"], "build/\n");
    assert_eq!(fs::read_to_string(file).unwrap(), "build/\n");
}

#[cfg(unix)]
#[tokio::test]
async fn a_replacement_directory_and_a_symlinked_ignore_file_are_refused() {
    let fixture = Fixture::new().await;
    fixture.connect();
    let outside = fixture.folder.with_file_name("outside.txt");
    fs::write(&outside, "private").unwrap();
    std::os::unix::fs::symlink(&outside, fixture.folder.join(IGNORE_FILE)).unwrap();
    let project = json!({"project": PROJECT});
    let (status, refusal) = fixture.send("ignore/read", project.clone()).await;
    assert_eq!((status, &refusal["reason"]), (409, &json!("not-text")));
    assert_eq!(fs::read_to_string(&outside).unwrap(), "private");

    fs::rename(&fixture.folder, fixture.folder.with_file_name("moved")).unwrap();
    fs::create_dir(&fixture.folder).unwrap();
    let (status, visible) = fixture.send("status", project.clone()).await;
    assert_eq!(status, 200);
    assert_eq!(visible["missing"], true);
    let (status, refusal) = fixture.send("ignore/read", project).await;
    assert_eq!((status, &refusal["reason"]), (409, &json!("missing")));
}

#[cfg(unix)]
#[tokio::test]
async fn only_choosing_a_replaced_folder_again_links_it() {
    let fixture = Fixture::new().await;
    fixture.connect();
    let store = fixture.cli_store();
    let mut state = store.load().unwrap().unwrap();
    state.files.insert(
        "paper.tex".into(),
        librepaper_sync::FileRecord {
            kind: librepaper_sync::Kind::Text,
            sha: "1".repeat(64),
        },
    );
    store.save(&state).unwrap();
    fs::rename(&fixture.folder, fixture.folder.with_file_name("moved")).unwrap();
    fs::create_dir(&fixture.folder).unwrap();

    let project = json!({"project": PROJECT});
    let (_, status) = fixture.send("status", project.clone()).await;
    assert_eq!(status["missing"], true);
    assert_eq!(fixture.send("check", project).await.0, 409);
    assert_eq!(store.load().unwrap().unwrap(), state);

    let chosen = fixture.connect();
    assert!(chosen["missing"].is_null(), "{chosen}");
    let rebound = store.load().unwrap().unwrap();
    assert_eq!(rebound.files, state.files);
    let json: Value = serde_json::from_slice(&rebound.to_json().unwrap()).unwrap();
    assert_eq!(json["uncertain"], json!(["paper.tex"]));
}

#[cfg(unix)]
#[tokio::test]
async fn a_connection_saved_with_the_old_identity_is_not_missing() {
    use std::os::unix::fs::MetadataExt;
    let fixture = Fixture::new().await;
    fixture.connect();
    let metadata = fs::metadata(&fixture.folder).unwrap();
    let path = fixture.selection().path;
    let mut record: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    record["identity"] = json!(format!(
        "{}:{}:{:?}",
        metadata.dev() + 1,
        metadata.ino(),
        metadata.created().ok()
    ));
    fs::write(&path, record.to_string()).unwrap();

    let (_, status) = fixture.send("status", json!({"project": PROJECT})).await;
    assert!(status["missing"].is_null(), "{status}");
}

#[tokio::test]
async fn a_pending_send_can_be_retried_without_its_folder() {
    let fixture = Fixture::new().await;
    fixture.connect();
    let store = fixture.cli_store();
    let mut state = store.load().unwrap().unwrap();
    state.pending = Some(librepaper_sync::PendingPush {
        request_key: "saved-request".into(),
        actor: "actor".into(),
        request: json!({}),
        upsert_files: Default::default(),
        deleted_paths: Vec::new(),
        commit: None,
    });
    store.save(&state).unwrap();
    fs::remove_dir_all(&fixture.folder).unwrap();

    // Signing in is what stops it here, not the missing folder.
    let (status, refusal) = fixture
        .send(
            "retry",
            json!({"project": PROJECT, "pending_id": "saved-request"}),
        )
        .await;
    assert_eq!(status, 401, "{refusal}");
}
