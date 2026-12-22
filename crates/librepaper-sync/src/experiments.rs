//! Scratch experiments for the review. Not to be merged.
use crate::fake::{self, Fake};
use crate::git::testing::{commit_all, identify, repository};
use crate::git::Git;
use crate::pull::{pull, PullOptions};
use crate::push::{push, PushOptions};
use crate::state::{GitRefStore, State, StateStore};

fn write(dir: &std::path::Path, path: &str, bytes: &[u8]) {
    let file = dir.join(path);
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(file, bytes).unwrap();
}

fn popts() -> PushOptions {
    PushOptions {
        message: "Edits".into(),
        author: None,
        exclude: Vec::new(),
        branch: Some("main".into()),
        from_commit: None,
    }
}

fn sh(git: &Git, args: &[&str]) -> String {
    match git.run(args, None, &[]) {
        Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
        Err(error) => format!("ERR {error:?}"),
    }
}

async fn crlf_repo() -> Option<(Fake, tempfile::TempDir, Git, GitRefStore)> {
    let (dir, git) = repository()?;
    identify(&git);
    git.run(&["symbolic-ref", "HEAD", "refs/heads/main"], None, &[]).unwrap();
    git.run(&["config", "core.autocrlf", "false"], None, &[]).unwrap();
    write(dir.path(), "a.tex", b"one\r\ntwo\r\nthree\r\nfour\r\nfive\r\n");
    write(dir.path(), "b.tex", b"b1\r\nb2\r\n");
    commit_all(&git, "First");
    let fake = Fake::start().await;
    fake.set_head(Some("h0"));
    let store = GitRefStore::open(git.dir()).unwrap();
    let mut state = State::new(fake.link());
    state.branch = Some("main".into());
    store.save(&state).unwrap();
    Some((fake, dir, git, store))
}

#[tokio::test]
async fn e1_crlf_blobs_through_a_push_then_a_web_edit() {
    let Some((fake, dir, git, store)) = crlf_repo().await else { return };
    let pull_opts = PullOptions { branch: Some("main".into()), ..PullOptions::default() };
    let first = pull(&fake.client(), git.dir(), &store, &pull_opts).await;
    eprintln!("first pull: {first:?}");
    eprintln!("log after first pull:\n{}", sh(&git, &["log", "--oneline", "--all", "--graph"]));
    let lf = fake::files(&[("a.tex", "one\ntwo\nthree\nfour\nfive\n"), ("b.tex", "b1\nb2\n")]);
    fake.set_after_push(lf.clone());
    let pushed = push(&fake.client(), dir.path(), &store, &popts()).await;
    eprintln!("push: {pushed:?}");
    eprintln!("posted: {}", serde_json::to_string_pretty(&fake.posted()).unwrap());
    // The web edits one line of a.tex and names a version.
    let edited = fake::files(&[("a.tex", "one\nTWO\nthree\nfour\nfive\n"), ("b.tex", "b1\nb2\n")]);
    fake.name(5, edited.clone());
    fake.set_current(edited);
    fake.set_head(Some("h9"));
    let before = git.rev("HEAD").unwrap();
    let second = pull(&fake.client(), git.dir(), &store, &pull_opts).await;
    eprintln!("second pull: {second:?}");
    eprintln!("log:\n{}", sh(&git, &["log", "--oneline", "--all", "--graph"]));
    eprintln!("numstat {before}..HEAD:\n{}", sh(&git, &["diff", "--numstat", &before, "HEAD"]));
    eprintln!("a.tex bytes: {:?}", String::from_utf8_lossy(&std::fs::read(dir.path().join("a.tex")).unwrap()));
    eprintln!("b.tex bytes: {:?}", String::from_utf8_lossy(&std::fs::read(dir.path().join("b.tex")).unwrap()));
    eprintln!("status:\n{}", sh(&git, &["status", "--short"]));
}

#[tokio::test]
async fn e1b_crlf_blobs_with_a_local_edit_too() {
    let Some((fake, dir, git, store)) = crlf_repo().await else { return };
    let pull_opts = PullOptions { branch: Some("main".into()), ..PullOptions::default() };
    let _ = pull(&fake.client(), git.dir(), &store, &pull_opts).await;
    let lf = fake::files(&[("a.tex", "one\ntwo\nthree\nfour\nfive\n"), ("b.tex", "b1\nb2\n")]);
    fake.set_after_push(lf.clone());
    let pushed = push(&fake.client(), dir.path(), &store, &popts()).await;
    eprintln!("push: {pushed:?}");
    let edited = fake::files(&[("a.tex", "one\nTWO\nthree\nfour\nfive\n"), ("b.tex", "b1\nb2\n")]);
    fake.name(5, edited.clone());
    fake.set_current(edited);
    fake.set_head(Some("h9"));
    // Meanwhile the branch changes the last line of a.tex, far from the web's edit.
    write(dir.path(), "a.tex", b"one\r\ntwo\r\nthree\r\nfour\r\nFIVE\r\n");
    commit_all(&git, "Local edit");
    let second = pull(&fake.client(), git.dir(), &store, &pull_opts).await;
    eprintln!("second pull: {second:?}");
    eprintln!("status:\n{}", sh(&git, &["status", "--short"]));
    eprintln!("a.tex: {:?}", String::from_utf8_lossy(&std::fs::read(dir.path().join("a.tex")).unwrap()));
}

/// E2: after a sync, the branch is moved back to an older commit. What does a push send?
#[tokio::test]
async fn e2_a_branch_moved_back_then_pushed() {
    let Some((dir, git)) = repository() else { return };
    identify(&git);
    git.run(&["symbolic-ref", "HEAD", "refs/heads/main"], None, &[]).unwrap();
    write(dir.path(), "a.tex", b"one\n");
    let first = commit_all(&git, "First");
    let fake = Fake::start().await;
    fake.set_head(Some("h0"));
    let store = GitRefStore::open(git.dir()).unwrap();
    let mut state = State::new(fake.link());
    state.branch = Some("main".into());
    store.save(&state).unwrap();
    let pull_opts = PullOptions { branch: Some("main".into()), ..PullOptions::default() };
    let _ = pull(&fake.client(), git.dir(), &store, &pull_opts).await;
    // Work that is committed and synced to the project.
    write(dir.path(), "a.tex", b"one\ntwo weeks of work\n");
    write(dir.path(), "chapter.tex", b"a new chapter\n");
    commit_all(&git, "Work");
    let synced = fake::files(&[("a.tex", "one\ntwo weeks of work\n"), ("chapter.tex", "a new chapter\n")]);
    fake.set_after_push(synced.clone());
    let pushed = push(&fake.client(), dir.path(), &store, &popts()).await;
    eprintln!("push 1: {pushed:?}");
    let pulled = pull(&fake.client(), git.dir(), &store, &pull_opts).await;
    eprintln!("pull after push: {pulled:?}");
    // The branch is moved back (a reset, or a force-pull of an older origin).
    git.run(&["reset", "-q", "--hard", &first], None, &[]).unwrap();
    fake.set_after_push(fake::files(&[("a.tex", "one\n")]));
    let before = fake.posted().len();
    let pushed = push(&fake.client(), dir.path(), &store, &popts()).await;
    eprintln!("push 2 after reset: {pushed:?}");
    for body in fake.posted().iter().skip(before) {
        eprintln!("posted after reset: {}", serde_json::to_string_pretty(&body["change"]).unwrap());
    }
}

/// E3: the web holds a file the repository ignores and holds untracked.
async fn e3(from_commit: Option<&str>, remove_local_before_push: bool) {
    let Some((dir, git)) = repository() else { return };
    identify(&git);
    git.run(&["symbolic-ref", "HEAD", "refs/heads/main"], None, &[]).unwrap();
    write(dir.path(), ".gitignore", b"notes.md\n");
    write(dir.path(), "a.tex", b"one\n");
    commit_all(&git, "First");
    // Untracked and ignored here; the web has its own copy.
    write(dir.path(), "notes.md", b"my local build output\n");
    let fake = Fake::start().await;
    let web = fake::files(&[("a.tex", "one\n"), ("notes.md", "the coauthor's file on the web\n")]);
    fake.name(1, web.clone());
    fake.set_current(web.clone());
    fake.set_after_push(web.clone());
    fake.set_head(Some("h1"));
    let store = GitRefStore::open(git.dir()).unwrap();
    let mut state = State::new(fake.link());
    state.branch = Some("main".into());
    store.save(&state).unwrap();
    let pull_opts = PullOptions { branch: Some("main".into()), ..PullOptions::default() };
    let pulled = pull(&fake.client(), git.dir(), &store, &pull_opts).await;
    eprintln!("[{from_commit:?} remove={remove_local_before_push}] pull: {pulled:?}");
    eprintln!("HEAD tree: {}", sh(&git, &["ls-tree", "-r", "--name-only", "HEAD"]).replace('\n', " "));
    eprintln!("local notes.md: {:?}", std::fs::read_to_string(dir.path().join("notes.md")).ok());
    let recorded = store.load().unwrap().unwrap();
    eprintln!("state.files keys: {:?}", recorded.files.keys().collect::<Vec<_>>());
    if remove_local_before_push {
        std::fs::remove_file(dir.path().join("notes.md")).unwrap();
    }
    let mut options = popts();
    options.from_commit = from_commit.map(str::to_string);
    let pushed = push(&fake.client(), dir.path(), &store, &options).await;
    eprintln!("push: {pushed:?}");
    for body in fake.posted() {
        eprintln!("POSTED delete={} create={} patches={}", body["change"]["delete"], body["change"]["create"], body["change"]["patches"]);
    }
}

#[tokio::test]
async fn e3a_desktop_local_folder_pushes_from_head() {
    e3(Some("HEAD"), false).await;
}

#[tokio::test]
async fn e3b_cli_working_tree_file_still_there() {
    e3(None, false).await;
}

#[tokio::test]
async fn e3c_cli_working_tree_after_a_clean() {
    e3(None, true).await;
}

/// E4: the server refuses a push for good (400). What does the next push send?
#[tokio::test]
async fn e4_a_push_refused_for_good_is_replayed_forever() {
    use crate::fake::Answer;
    use serde_json::json;
    let Some((dir, git)) = repository() else { return };
    identify(&git);
    git.run(&["symbolic-ref", "HEAD", "refs/heads/main"], None, &[]).unwrap();
    write(dir.path(), "a.tex", b"one\n");
    commit_all(&git, "First");
    let fake = Fake::start().await;
    fake.set_head(Some("h0"));
    let store = GitRefStore::open(git.dir()).unwrap();
    let mut state = State::new(fake.link());
    state.branch = Some("main".into());
    store.save(&state).unwrap();
    let pull_opts = PullOptions { branch: Some("main".into()), ..PullOptions::default() };
    let _ = pull(&fake.client(), git.dir(), &store, &pull_opts).await;
    let refuse = || Answer::Reply(400, json!({"error": "sync.message must be 1 to 200 characters"}));
    fake.script(vec![refuse(), refuse(), refuse()]);
    let mut long = popts();
    long.message = "x".repeat(201);
    let first = push(&fake.client(), dir.path(), &store, &long).await;
    eprintln!("push with a long name: {first:?}");
    eprintln!("pending kept: {}", store.load().unwrap().unwrap().pending.is_some());
    let second = push(&fake.client(), dir.path(), &store, &popts()).await;
    eprintln!("push again with a short name: {second:?}");
    let posted = fake.posted();
    eprintln!("bodies posted: {}; second carries a message of {} characters", posted.len(), posted[1]["sync"]["message"].as_str().unwrap().len());
    let again = pull(&fake.client(), git.dir(), &store, &pull_opts).await;
    eprintln!("pull while pending: {again:?}");
}

fn listing(dir: &std::path::Path) -> Vec<String> {
    let mut found = Vec::new();
    fn walk(at: &std::path::Path, root: &std::path::Path, found: &mut Vec<String>) {
        for entry in std::fs::read_dir(at).unwrap() {
            let entry = entry.unwrap();
            if entry.file_name() == ".git" { continue; }
            let path = entry.path();
            if path.is_dir() { walk(&path, root, found); } else {
                found.push(path.strip_prefix(root).unwrap().to_string_lossy().into_owned());
            }
        }
    }
    walk(dir, dir, &mut found);
    found.sort();
    found
}

/// E5: a tracked file cannot be read while a pull runs (a lock on Windows); the web changed it.
#[tokio::test]
async fn e5_a_file_unreadable_during_the_pull() {
    use std::os::unix::fs::PermissionsExt;
    let Some((dir, git)) = repository() else { return };
    identify(&git);
    git.run(&["symbolic-ref", "HEAD", "refs/heads/main"], None, &[]).unwrap();
    write(dir.path(), "a.tex", b"one\n");
    write(dir.path(), "data.tex", b"old numbers\n");
    commit_all(&git, "First");
    let fake = Fake::start().await;
    let v1 = fake::files(&[("a.tex", "one\n"), ("data.tex", "old numbers\n")]);
    fake.name(1, v1.clone());
    fake.set_current(v1);
    fake.set_head(Some("h1"));
    let store = GitRefStore::open(git.dir()).unwrap();
    let mut state = State::new(fake.link());
    state.branch = Some("main".into());
    store.save(&state).unwrap();
    let pull_opts = PullOptions { branch: Some("main".into()), ..PullOptions::default() };
    eprintln!("pull 1: {:?}", pull(&fake.client(), git.dir(), &store, &pull_opts).await);
    // A coauthor corrects the numbers on the web.
    let v2 = fake::files(&[("a.tex", "one\n"), ("data.tex", "corrected numbers\n")]);
    fake.name(2, v2.clone());
    fake.set_current(v2.clone());
    fake.set_after_push(v2);
    fake.set_head(Some("h2"));
    let file = dir.path().join("data.tex");
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o000)).unwrap();
    eprintln!("pull 2 (file locked): {:?}", pull(&fake.client(), git.dir(), &store, &pull_opts).await);
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
    eprintln!("local data.tex after the pull: {:?}", std::fs::read_to_string(&file).unwrap());
    eprintln!("pull 3 (file readable again): {:?}", pull(&fake.client(), git.dir(), &store, &pull_opts).await);
    eprintln!("local data.tex after pull 3: {:?}", std::fs::read_to_string(&file).unwrap());
    for from in [None, Some("HEAD")] {
        let mut options = popts();
        options.from_commit = from.map(str::to_string);
        let planned = crate::push::plan(&fake.client(), dir.path(), &store, &options).await;
        eprintln!("a push from {from:?} would send: {planned:?}");
    }
    let pushed = push(&fake.client(), dir.path(), &store, &popts()).await;
    eprintln!("push: {pushed:?}");
    for body in fake.posted() {
        eprintln!("POSTED patches={}", body["change"]["patches"]);
    }
}

/// E6: the web renames a file by case only; the disk does not tell cases apart.
#[tokio::test]
async fn e6_a_case_only_rename_on_the_web() {
    let Some((dir, git)) = repository() else { return };
    identify(&git);
    git.run(&["symbolic-ref", "HEAD", "refs/heads/main"], None, &[]).unwrap();
    write(dir.path(), "fig/a.tex", b"the figure\n");
    write(dir.path(), "main.tex", b"main\n");
    commit_all(&git, "First");
    let insensitive = dir.path().join("FIG/A.TEX").exists();
    eprintln!("disk ignores case: {insensitive}");
    let fake = Fake::start().await;
    let v1 = fake::files(&[("fig/a.tex", "the figure\n"), ("main.tex", "main\n")]);
    fake.name(1, v1.clone());
    fake.set_current(v1);
    fake.set_head(Some("h1"));
    let store = GitRefStore::open(git.dir()).unwrap();
    let mut state = State::new(fake.link());
    state.branch = Some("main".into());
    store.save(&state).unwrap();
    let pull_opts = PullOptions { branch: Some("main".into()), ..PullOptions::default() };
    eprintln!("pull 1: {:?}", pull(&fake.client(), git.dir(), &store, &pull_opts).await);
    let v2 = fake::files(&[("Fig/a.tex", "the figure\n"), ("main.tex", "main\n")]);
    fake.name(2, v2.clone());
    fake.set_current(v2.clone());
    fake.set_after_push(v2);
    fake.set_head(Some("h2"));
    eprintln!("pull 2 (after the rename): {:?}", pull(&fake.client(), git.dir(), &store, &pull_opts).await);
    eprintln!("files on disk: {:?}", listing(dir.path()));
    eprintln!("HEAD tree: {}", sh(&git, &["ls-tree", "-r", "--name-only", "HEAD"]).replace('\n', " "));
    eprintln!("recorded: {:?}", store.load().unwrap().unwrap().files.keys().collect::<Vec<_>>());
    let pushed = push(&fake.client(), dir.path(), &store, &popts()).await;
    eprintln!("push: {pushed:?}");
    for body in fake.posted() {
        eprintln!("POSTED delete={} create={}", body["change"]["delete"], body["change"]["create"]);
    }
}

/// E5b: the same in a plain folder (no git).
#[tokio::test]
async fn e5b_a_file_unreadable_during_a_folder_pull() {
    use crate::state::FileStore;
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let store = FileStore::for_dir(home.path(), dir.path());
    let fake = Fake::start().await;
    let v1 = fake::files(&[("a.tex", "one\n"), ("data.tex", "old numbers\n")]);
    fake.name(1, v1.clone());
    fake.set_current(v1);
    fake.set_head(Some("h1"));
    store.save(&State::new(fake.link())).unwrap();
    let opts = PullOptions::default();
    eprintln!("pull 1: {:?}", pull(&fake.client(), dir.path(), &store, &opts).await);
    let v2 = fake::files(&[("a.tex", "one\n"), ("data.tex", "corrected numbers\n")]);
    fake.name(2, v2.clone());
    fake.set_current(v2.clone());
    fake.set_after_push(fake::files(&[("a.tex", "one\n"), ("data.tex", "old numbers\n")]));
    fake.set_head(Some("h2"));
    let file = dir.path().join("data.tex");
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o000)).unwrap();
    eprintln!("pull 2 (file locked): {:?}", pull(&fake.client(), dir.path(), &store, &opts).await);
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
    eprintln!("local data.tex after pull 2: {:?}", std::fs::read_to_string(&file).unwrap());
    eprintln!("pull 3 (readable again): {:?}", pull(&fake.client(), dir.path(), &store, &opts).await);
    eprintln!("local data.tex after pull 3: {:?}", std::fs::read_to_string(&file).unwrap());
    let mut options = popts();
    options.branch = None;
    let pushed = push(&fake.client(), dir.path(), &store, &options).await;
    eprintln!("push: {pushed:?}");
    for body in fake.posted() {
        eprintln!("POSTED patches={}", body["change"]["patches"]);
    }
}
