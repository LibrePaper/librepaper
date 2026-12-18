//! HTTP/socket-layer coverage for a comment landing and surviving.
//!
//! `room::comment_anchor_tests` already proves the semantic-command layer
//! (`room.command(&authority, &mut cmd)`, §7) is correct on its own. What was
//! never exercised is the layer above it that an HTTP POST and a websocket
//! frame both go through: `Server::apply_from`, which turns a tagged wire
//! message (`{"type":"comment",...}`) into a `room::Command` and enforces
//! the rung a document requires before it reaches `room.command` at all
//! (§7.1's preconditions are checked further down; this is the gate in
//! front of them).
//!
//! These PostgreSQL tests are ignored during ordinary runs. Explicitly
//! selecting one requires `LIBREPAPER_TEST_POSTGRES_URL` to point to a
//! disposable database and a serial run (`--test-threads=1`).

use std::sync::Arc;

use serde_json::json;
use uuid::Uuid;

use librepaper_base::auth::{GithubApp, Identity, Policy, PROVIDER_GITHUB};
use librepaper_base::config::Configuration;
use librepaper_base::role::Role;
use librepaper_engine::log::Registry;
use librepaper_engine::storage::blob::FsStore;
use librepaper_engine::storage::postgres::PostgresCatalog;
use librepaper_engine::storage::postgres::{Authority, NewAccount};
use librepaper_engine::storage::store::{DocumentInput, Store};
use librepaper_room::room::{Message as RoomMessage, Rooms};

use super::{Server, Viewer};

const PAPER: &str = "# Interval estimates\n\nThe *interval* covers the mean of the posterior.\n\nA second paragraph, for company.\n";

struct Deployment {
    server: Server,
    catalog: Arc<PostgresCatalog>,
    slug: String,
    owner_id: Uuid,
    owner_session_generation: String,
    commenter_id: Uuid,
    commenter_session_generation: String,
    _writer: librepaper_engine::storage::postgres::WriterLease,
    _objects: tempfile::TempDir,
}

async fn close_deployment(deployment: Deployment) {
    let Deployment {
        catalog, _writer, ..
    } = deployment;
    drop(_writer);
    catalog.close().await;
}

/// One document, one owner (editor rung) and one account granted only
/// `commenter`, wired the way `admin serve` wires a real deployment
/// (`server::serve::run`) rather than a hand-picked subset -- the point of
/// this file is to catch a mismatch between that wiring and the comment
/// path, which a smaller fixture could hide.
async fn deployment(slug: &str) -> Option<Deployment> {
    let catalog = librepaper_engine::testing::catalog().await?;
    let writer = catalog.claim_writer().await.unwrap();
    let owner = catalog
        .create_account(NewAccount {
            kind: "registered".into(),
            provider: Some("test".into()),
            provider_subject: Some("owner".into()),
            handle: "owner".into(),
            display_name: "Owner".into(),
            email: None,
        })
        .await
        .unwrap();
    let commenter = catalog
        .create_account(NewAccount {
            kind: "registered".into(),
            provider: Some("test".into()),
            provider_subject: Some("commenter".into()),
            handle: "commenter".into(),
            display_name: "Commenter".into(),
            email: None,
        })
        .await
        .unwrap();
    let objects = tempfile::tempdir().unwrap();
    let blobs: Arc<dyn librepaper_engine::storage::blob::BlobStore> =
        Arc::new(FsStore::new(objects.path(), false));
    let config = Arc::new(Configuration::default());
    let registry = Registry::new(
        catalog.clone(),
        blobs.clone(),
        config.clone(),
        "deployment".into(),
    );
    let rooms = Rooms::new(
        catalog.clone(),
        blobs.clone(),
        config.clone(),
        registry.clone(),
    );
    let (worker, background) = librepaper_engine::storage::worker::Worker::new(
        catalog.clone(),
        blobs.clone(),
        registry.clone(),
        config.clone(),
    );
    tokio::spawn(worker.run());
    let store = Store::open_with_catalog(
        blobs.clone(),
        config.clone(),
        catalog.clone(),
        registry.clone(),
    );
    let actor = Authority {
        agent_label: String::new(),
        account_id: Some(owner.id),
        principal_key: "owner".into(),
        session_generation: Some(owner.session_generation),
        link_hash: None,
        policy_edit: true,
        policy_suggest: true,
        policy_comment: true,
        automation: false,
    };
    store
        .put_directory_as_actor(
            DocumentInput {
                slug: slug.into(),
                title: "A Paper".into(),
                source_format: "markdown".into(),
            },
            vec![("paper.md".into(), PAPER.as_bytes().to_vec())],
            actor,
        )
        .await
        .unwrap();
    let entry = store.get_result(slug).await.unwrap().unwrap();
    catalog
        .set_grant(
            uuid::Uuid::parse_str(&entry.storage_id).unwrap(),
            commenter.id,
            Role::Commenter,
        )
        .await
        .unwrap();
    let server = Server::new(
        store,
        rooms,
        background,
        std::collections::HashMap::new(),
        GithubApp {
            client_id: "test-client".into(),
            ..GithubApp::default()
        },
        vec![0u8; 32],
        config.clone(),
        Policy::allowing("github", &["owner"]),
        Policy::allowing("github", &["owner"]),
        Policy::allowing("github", &["owner"]),
        Policy::allowing("github", &["*"]),
    );
    Some(Deployment {
        server,
        catalog,
        slug: slug.into(),
        owner_id: owner.id,
        owner_session_generation: owner.session_generation.to_string(),
        commenter_id: commenter.id,
        commenter_session_generation: commenter.session_generation.to_string(),
        _writer: writer,
        _objects: objects,
    })
}

fn viewer(account_id: Uuid, handle: &str, session_generation: &str, role: Role) -> Viewer {
    Viewer {
        id: Identity {
            provider: PROVIDER_GITHUB.into(),
            id: account_id.to_string(),
            handle: handle.into(),
            name: handle.into(),
            picture: String::new(),
            session_generation: session_generation.into(),
        },
        key: handle.into(),
        link: String::new(),
        comment_budget: None,
        role,
        automation: false,
        bearer: false,
        auth_failed: false,
        token: None,
        anonymous_ok: false,
    }
}

fn comment_body() -> serde_json::Value {
    json!({
        "type": "comment",
        "body": "A remark, from the wire.",
        "exact": "interval covers the mean",
        "prefix": "Interval estimates The ",
        "suffix": " of the posterior.",
        "request_id": Uuid::new_v4().to_string(),
    })
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn an_empty_attribution_key_is_the_previous_agents_rejection_reproduced() {
    let Some(deployment) = deployment("http-empty-author").await else {
        return;
    };
    let room = deployment
        .server
        .documents
        .rooms
        .get(&deployment.slug)
        .await
        .unwrap();
    // Same shape of body a hand-built curl request would send, parsed the
    // same way the HTTP and socket handlers both parse it.
    let incoming: RoomMessage = serde_json::from_value(comment_body()).unwrap();
    let who = viewer(
        deployment.commenter_id,
        "commenter",
        &deployment.commenter_session_generation,
        Role::Commenter,
    );
    // The one thing a hand-built request is missing that a real browser
    // never is: an attribution key. `comment_author` never returns "" for a
    // signed-in caller or one with a valid visitor cookie -- only for a
    // caller with neither, which a hand-built request that skipped both the
    // session cookie and the visitor cookie reproduces exactly.
    let (result, ok) = deployment
        .server
        .apply_from(&room, incoming, "203.0.113.9", &who, "")
        .await;
    assert!(!ok, "an empty attribution key must be refused: {result}");
    assert_eq!(
        result["message"], "invalid annotation",
        "this is storage::postgres::annotations::validate's author_key check, \
         the only call site that produces this exact message: {result}",
    );
    close_deployment(deployment).await;
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn a_commenter_who_cannot_edit_still_lands_a_comment_that_survives_and_reanchors() {
    let Some(deployment) = deployment("http-commenter-lands").await else {
        return;
    };
    let room = deployment
        .server
        .documents
        .rooms
        .get(&deployment.slug)
        .await
        .unwrap();
    let incoming: RoomMessage = serde_json::from_value(comment_body()).unwrap();
    // The account holds only a `commenter` grant (never `editor`, never
    // owner) -- checked directly against the database in `deployment()`
    // above via `set_grant`. `apply_from`'s own role gate only consults
    // `who.role`, which a real request gets from `Server::viewer` resolving
    // exactly this grant; setting it here by hand is standing in for that
    // resolution, not bypassing the check under test (the rung check inside
    // `authorize_annotation_mutation`, which does hit the database).
    let who = viewer(
        deployment.commenter_id,
        "commenter",
        &deployment.commenter_session_generation,
        Role::Commenter,
    );
    let (result, ok) = deployment
        .server
        .apply_from(
            &room,
            incoming,
            "203.0.113.9",
            &who,
            &format!("account:{}", deployment.commenter_id),
        )
        .await;
    assert!(ok, "a commenter must be able to leave a comment: {result}");
    assert_eq!(result["type"], "comment");
    let comment_id = result["comment"]["id"].as_str().unwrap().to_string();
    let anchor_before = result["comment"]["original_anchor"].clone();
    assert!(
        !anchor_before.is_null(),
        "a comment on source text has an anchor"
    );

    // A read derives the attachment from the stored anchor. An editor's page
    // is the one that derives it: a page below editor is stripped of anchors
    // and attachments, so it does not derive them.
    let (reloaded, _) = room
        .comment_page(None, 50, "account:not-the-author", true, true)
        .await
        .unwrap();
    let found = reloaded
        .iter()
        .find(|c| c.comment.id == comment_id)
        .expect("the comment survived a reload");
    assert_eq!(found.comment.body, "A remark, from the wire.");

    // A mutation after loading leaves the comment's anchor where it was.
    let resolve = serde_json::from_value(json!({
        "type": "resolve", "comment_id": comment_id, "resolved": true,
    }))
    .unwrap();
    let (resolved, ok) = deployment
        .server
        .apply_from(
            &room,
            resolve,
            "203.0.113.9",
            &who,
            &format!("account:{}", deployment.commenter_id),
        )
        .await;
    assert!(ok, "{resolved}");
    let event = room.comment_event_for(&resolved, "", false, false).await;
    assert_eq!(event["state"]["total"], 1);
    assert_eq!(event["state"]["open"], 0);

    // Still points at its passage after the text around it moves: an editor
    // (the owner, since the grant above never made the commenter one)
    // inserts a paragraph above the quoted sentence.
    let (vector, edited) = room
        .log()
        .with_head(|doc| {
            (
                librepaper_document::document::session::encode_vector(doc),
                doc.fork(),
            )
        })
        .await
        .unwrap();
    librepaper_document::document::session::put_text(
        &edited,
        "paper.md",
        &format!(
            "# Interval estimates\n\nA new opening paragraph.\n{}",
            &PAPER[21..]
        ),
    );
    let update = librepaper_document::document::session::encode_diff(&edited, &vector).unwrap();
    let ingested = room
        .ingest(999, "editor-999", "editor-999", 1, update)
        .await;
    assert!(
        matches!(ingested, librepaper_engine::log::Ingested::Accepted),
        "{ingested:?}"
    );
    let comments = room.all_comments().await.unwrap();
    let after = comments
        .iter()
        .find(|c| c.id == comment_id)
        .expect("still present after the edit");
    let attachment = after.attachment.as_ref().expect("a resolved attachment");
    assert_eq!(
        attachment.status,
        librepaper_engine::storage::annotation::AnchorStatus::Exact,
        "the quoted passage is still found, just further down the file",
    );
    close_deployment(deployment).await;
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn a_whole_document_remark_from_a_commenter_lands_too() {
    let Some(deployment) = deployment("http-commenter-document").await else {
        return;
    };
    let room = deployment
        .server
        .documents
        .rooms
        .get(&deployment.slug)
        .await
        .unwrap();
    // The other shape the previous agent tried: `"document": true`, no
    // `exact`/`prefix`/`suffix` at all.
    let incoming: RoomMessage = serde_json::from_value(json!({
        "type": "comment",
        "body": "A remark about the whole document.",
        "document": true,
        "request_id": Uuid::new_v4().to_string(),
    }))
    .unwrap();
    let who = viewer(
        deployment.commenter_id,
        "commenter",
        &deployment.commenter_session_generation,
        Role::Commenter,
    );
    let (result, ok) = deployment
        .server
        .apply_from(
            &room,
            incoming,
            "203.0.113.9",
            &who,
            &format!("account:{}", deployment.commenter_id),
        )
        .await;
    assert!(
        ok,
        "a whole-document remark from a commenter must land: {result}"
    );
    assert_eq!(result["type"], "comment");
    close_deployment(deployment).await;
}

/// The wire layer, past the page size.
///
/// `room::comment_paging_tests` covers the load and the commands directly;
/// this is the consumer on top of them -- `apply_from`, which is what both an
/// HTTP POST and a websocket frame become, and `snapshot_for`, which is what
/// a socket `hello` and a document GET both serialize. A paged loader that
/// only the storage tests saw would be no fix at all.
#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn the_wire_sees_every_comment_past_the_first_page_and_can_resolve_one() {
    let Some(deployment) = deployment("http-paging").await else {
        return;
    };
    let room = deployment
        .server
        .documents
        .rooms
        .get(&deployment.slug)
        .await
        .unwrap();
    let who = viewer(
        deployment.commenter_id,
        "commenter",
        &deployment.commenter_session_generation,
        Role::Commenter,
    );
    let author = format!("account:{}", deployment.commenter_id);

    // One real comment through the wire, so the document's contents are not
    // purely seeded, then the rest in bulk: a sequencer command per comment
    // for five hundred of them is not what this test is measuring.
    let (first, ok) = deployment
        .server
        .apply_from(&room, comment_body_typed(), "203.0.113.9", &who, &author)
        .await;
    assert!(ok, "{first}");
    let through_the_wire = first["comment"]["id"].as_str().unwrap().to_string();

    let page = librepaper_engine::storage::postgres::annotations::ANNOTATION_PAGE_MAX as usize;
    let actor = librepaper_engine::storage::postgres::Authority {
        agent_label: String::new(),
        principal_key: deployment.commenter_id.to_string(),
        account_id: Some(deployment.commenter_id),
        session_generation: Some(
            deployment
                .commenter_session_generation
                .parse()
                .expect("seeded account generation is numeric"),
        ),
        link_hash: None,
        policy_edit: false,
        policy_suggest: false,
        policy_comment: true,
        automation: false,
    };
    let mut seeded = Vec::new();
    {
        let mut tx = deployment.catalog.pool().begin().await.unwrap();
        for index in 0..page {
            let id = Uuid::new_v4();
            deployment
                .catalog
                .put_annotation_authorized(
                    &mut tx,
                    id,
                    librepaper_engine::storage::postgres::NewAnnotation {
                        document_id: room.document_id,
                        kind: "comment".into(),
                        body: format!("Seeded remark {index}"),
                        author_account_id: Some(deployment.commenter_id),
                        author_key: author.clone(),
                        author_label: "Commenter".into(),
                        color: None,
                        original_anchor: librepaper_room::room::OriginalAnchor {
                            source_sequence: 1,
                            frontier: vec![1, 2, 3],
                            target: librepaper_engine::storage::annotation::CommentTarget::Document,
                        },
                        presentation: Default::default(),
                        render_digest: None,
                        attachment: None,
                    },
                    &actor,
                    false,
                )
                .await
                .unwrap();
            seeded.push(id);
        }
        tx.commit().await.unwrap();
    }

    // The authoritative count comes from the catalogue, not from a list: a
    // reader of the first page is told how many there are behind it.
    let state = room.comment_state().await.unwrap();
    assert_eq!(state.total as usize, page + 1);

    // A real HTTP traversal, page by page, exactly as a browser and the
    // export client walk it. Neither side ever holds the collection.
    let mut seen: Vec<String> = Vec::new();
    let mut query = String::new();
    let mut requests = 0;
    loop {
        let response = get_comment_page(&deployment, &query).await;
        assert_eq!(response.status(), 200);
        let bytes = axum::body::to_bytes(response.into_body(), 8 * 1024 * 1024)
            .await
            .unwrap();
        let payload: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["protocol"], "librepaper.comments.v1");
        assert_eq!(payload["state"]["total"], json!(page as i64 + 1));
        let rows = payload["comments"].as_array().unwrap();
        assert!(
            rows.len() <= librepaper_room::room::comments::COMMENT_PAGE_MAX,
            "a page is a page",
        );
        for row in rows {
            seen.push(row["id"].as_str().unwrap().to_string());
        }
        requests += 1;
        assert!(requests < 100, "the traversal must terminate");
        if payload["complete"] == json!(true) {
            assert!(payload["next_cursor"].is_null());
            break;
        }
        let cursor = payload["next_cursor"].as_str().expect("a continuation");
        query = format!("?cursor={}", urlencode(cursor));
    }
    assert!(requests > 1, "{} comments cannot be one page", page + 1);
    let visible: std::collections::HashSet<&String> = seen.iter().collect();
    assert_eq!(visible.len(), seen.len(), "no row was returned twice");
    assert_eq!(visible.len(), page + 1, "and none was skipped");
    assert!(visible.contains(&through_the_wire));
    for id in &seeded {
        assert!(visible.contains(&id.to_string()), "comment {id} is missing");
    }

    // A malformed cursor is a refusal, not an empty success.
    let response = get_comment_page(&deployment, "?cursor=not-a-cursor").await;
    assert_eq!(response.status(), 400);
    let bytes = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .unwrap();
    let payload: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert!(payload.get("comments").is_none());

    // And a comment that sorts past the first page can still be acted on
    // through the same wire message a browser sends.
    let last = seen.last().unwrap().clone();
    let (result, ok) = deployment
        .server
        .apply_from(
            &room,
            serde_json::from_value(json!({
                "type": "resolve",
                "comment_id": last,
                "resolved": true,
                "request_id": Uuid::new_v4().to_string(),
            }))
            .unwrap(),
            "203.0.113.9",
            &who,
            &author,
        )
        .await;
    assert!(
        ok,
        "resolving a comment past the first page must not answer \
         'unknown comment': {result}",
    );
    assert_eq!(result["resolved"], json!(true));

    assert!(
        room.comment_by_id(&last)
            .await
            .expect("the catalogue answers")
            .expect("still there")
            .resolved,
        "and the row is resolved on reload",
    );

    // A stored comment wider than a whole page's byte budget used to make
    // the document unreadable: the snapshot loader refused it and every
    // comment behind it went with it. It is now one page of one row.
    sqlx::query("UPDATE annotations SET body=repeat('x', $2) WHERE id=$1")
        .bind(Uuid::parse_str(&last).unwrap())
        .bind((librepaper_room::room::comments::PAGE_BYTES_MAX * 2) as i32)
        .execute(deployment.catalog.pool())
        .await
        .unwrap();
    let response = get_comments(&deployment).await;
    assert_eq!(response.status(), 200, "an oversized row is not a refusal");
    let bytes = axum::body::to_bytes(response.into_body(), 8 * 1024 * 1024)
        .await
        .unwrap();
    let payload: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(payload["state"]["total"], json!(page as i64 + 1));
    assert!(!payload["comments"].as_array().unwrap().is_empty());
    close_deployment(deployment).await;
}

/// A frame through `apply_from`, as the given viewer and attribution key.
async fn send(
    deployment: &Deployment,
    room: &librepaper_room::room::Room,
    frame: serde_json::Value,
    who: &Viewer,
    author: &str,
) -> (serde_json::Value, bool) {
    let incoming: RoomMessage = serde_json::from_value(frame).unwrap();
    deployment
        .server
        .apply_from(room, incoming, "203.0.113.9", who, author)
        .await
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn only_the_author_edits_a_comment_or_a_reply() {
    let Some(deployment) = deployment("http-edit-own").await else {
        return;
    };
    let room = deployment
        .server
        .documents
        .rooms
        .get(&deployment.slug)
        .await
        .unwrap();
    let commenter = viewer(
        deployment.commenter_id,
        "commenter",
        &deployment.commenter_session_generation,
        Role::Commenter,
    );
    let owner = viewer(
        deployment.owner_id,
        "owner",
        &deployment.owner_session_generation,
        Role::Editor,
    );
    let author = format!("account:{}", deployment.commenter_id);
    let owner_key = format!("account:{}", deployment.owner_id);

    let (made, ok) = send(&deployment, &room, comment_body(), &commenter, &author).await;
    assert!(ok, "{made}");
    let comment_id = made["comment"]["id"].as_str().unwrap().to_string();
    let (replied, ok) = send(
        &deployment,
        &room,
        json!({"type": "reply", "comment_id": comment_id, "body": "first words"}),
        &commenter,
        &author,
    )
    .await;
    assert!(ok, "{replied}");
    let reply_id = replied["reply"]["id"].as_str().unwrap().to_string();

    // The author changes the comment, and then the reply.
    let (edited, ok) = send(
        &deployment,
        &room,
        json!({"type": "edit", "comment_id": comment_id, "body": "  better words  "}),
        &commenter,
        &author,
    )
    .await;
    assert!(ok, "{edited}");
    assert_eq!(edited["type"], "edit");
    assert_eq!(edited["comment_id"], comment_id.as_str());
    assert!(edited["reply_id"].is_null());
    assert_eq!(edited["body"], "better words");
    assert!(edited["edited"].as_str().is_some_and(|t| !t.is_empty()));

    let (edited_reply, ok) = send(
        &deployment,
        &room,
        json!({"type": "edit", "comment_id": comment_id, "reply_id": reply_id,
               "body": "better reply"}),
        &commenter,
        &author,
    )
    .await;
    assert!(ok, "{edited_reply}");
    assert_eq!(edited_reply["reply_id"], reply_id.as_str());
    assert_eq!(edited_reply["body"], "better reply");

    // A later page shows both, with the stamp, and the reply is the viewer's.
    let (page, _) = room
        .comment_page(None, 50, &author, false, false)
        .await
        .unwrap();
    let found = page
        .iter()
        .find(|c| c.comment.id == comment_id)
        .expect("the comment is on the page");
    assert_eq!(found.comment.body, "better words");
    assert!(found.comment.edited.is_some());
    assert_eq!(found.comment.replies[0].body, "better reply");
    assert!(found.comment.replies[0].edited.is_some());
    assert!(found.comment.replies[0].mine);

    // Nobody else may: not another commenter, and not the owner.
    let (refused, ok) = send(
        &deployment,
        &room,
        json!({"type": "edit", "comment_id": comment_id, "body": "forged"}),
        &commenter,
        "account:someone-else",
    )
    .await;
    assert!(!ok, "{refused}");
    assert!(refused["message"]
        .as_str()
        .is_some_and(|m| m.contains("your own")));
    let (refused, ok) = send(
        &deployment,
        &room,
        json!({"type": "edit", "comment_id": comment_id, "body": "forged"}),
        &owner,
        &owner_key,
    )
    .await;
    assert!(!ok, "the owner may delete but not edit: {refused}");
    let (refused, ok) = send(
        &deployment,
        &room,
        json!({"type": "edit", "comment_id": comment_id, "reply_id": reply_id,
               "body": "forged"}),
        &owner,
        &owner_key,
    )
    .await;
    assert!(!ok, "{refused}");

    // An id that names nothing is refused too, and the body is unchanged.
    let (refused, ok) = send(
        &deployment,
        &room,
        json!({"type": "edit", "comment_id": Uuid::new_v4().to_string(), "body": "x"}),
        &commenter,
        &author,
    )
    .await;
    assert!(!ok, "{refused}");
    let (refused, ok) = send(
        &deployment,
        &room,
        json!({"type": "edit", "comment_id": comment_id,
               "reply_id": Uuid::new_v4().to_string(), "body": "x"}),
        &commenter,
        &author,
    )
    .await;
    assert!(!ok, "{refused}");
    let (page, _) = room
        .comment_page(None, 50, &author, false, false)
        .await
        .unwrap();
    let found = page.iter().find(|c| c.comment.id == comment_id).unwrap();
    assert_eq!(found.comment.body, "better words");
    // The fixture holds the writer lease on a pooled connection, and
    // closing the pool waits for it, so drop the fixture first.
    let catalog = deployment.catalog.clone();
    drop(room);
    drop(deployment);
    catalog.close().await;
}

fn urlencode(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

fn comment_body_typed() -> RoomMessage {
    serde_json::from_value(comment_body()).unwrap()
}

async fn get_comments(deployment: &Deployment) -> super::Reply {
    get_comment_page(deployment, "").await
}

/// A real request through the HTTP handler, with whatever query string a
/// traversal has reached.
async fn get_comment_page(deployment: &Deployment, query: &str) -> super::Reply {
    let mut identity = viewer(
        deployment.commenter_id,
        "commenter",
        &deployment.commenter_session_generation,
        Role::Commenter,
    )
    .id;
    identity.provider = "github".into();
    let cookie = librepaper_base::auth::sign_session(
        &[0u8; 32],
        &identity,
        librepaper_base::util::now_unix() + 3600,
    );
    let request = axum::http::Request::builder()
        .uri(format!(
            "/api/documents/{}/comments{query}",
            deployment.slug
        ))
        .header("cookie", format!("librepaper_session={cookie}"))
        .body(axum::body::Body::empty())
        .unwrap();
    let arrival = super::origins::Origins::loopback_only()
        .resolve("127.0.0.1:8080")
        .unwrap();
    let peer = "127.0.0.1:4321".parse().unwrap();
    // The context the cost middleware attaches in production. The handler
    // reads its caller out of it rather than authenticating a second time,
    // so a test that passed only an `Arrival` would be exercising an
    // anonymous caller while believing it had signed one in.
    let context = crate::server::RequestContext::resolved(
        &deployment.server,
        request.headers(),
        arrival,
        peer,
    )
    .await;
    deployment
        .server
        .handle_comments(request, peer, &context, &deployment.slug)
        .await
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn snapshot_comment_storage_errors_hide_database_context() {
    let Some(mut deployment) = deployment("http-snapshot-storage-error").await else {
        return;
    };
    // Make the comment-state query fail with a recognizable PostgreSQL
    // message. The response must keep its temporary-storage contract without
    // disclosing that internal relation name to the caller.
    sqlx::query("ALTER TABLE annotations RENAME TO annotations_hidden_for_snapshot_test")
        .execute(deployment.catalog.pool())
        .await
        .unwrap();
    deployment.server.app.client_id = "test-client".into();
    let identity = Identity {
        provider: "github".into(),
        id: deployment.owner_id.to_string(),
        handle: "owner".into(),
        name: "Owner".into(),
        picture: String::new(),
        session_generation: deployment.owner_session_generation.clone(),
    };
    let request = axum::http::Request::builder()
        .uri(format!("/api/documents/{}/snapshot", deployment.slug))
        .header("x-librepaper-client", "test")
        .body(axum::body::Body::empty())
        .unwrap();
    let arrival = super::origins::Origins::loopback_only()
        .resolve("127.0.0.1:8080")
        .unwrap();
    let peer = "127.0.0.1:4321".parse().unwrap();
    let context = crate::server::RequestContext {
        arrival,
        peer,
        authentication: Ok(identity),
    };
    let response = deployment
        .server
        .handle_snapshot(request.headers(), &context, &deployment.slug)
        .await;
    sqlx::query("ALTER TABLE annotations_hidden_for_snapshot_test RENAME TO annotations")
        .execute(deployment.catalog.pool())
        .await
        .unwrap();
    assert_eq!(response.status(), 503);
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap();
    let body = String::from_utf8(bytes.to_vec()).unwrap();
    let payload: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(payload["retryable"], json!(true));
    assert!(
        !body.contains("annotations"),
        "leaked storage context: {body}"
    );
    assert!(
        !body.contains("does not exist"),
        "leaked storage context: {body}"
    );
    close_deployment(deployment).await;
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn listing_publisher_uses_cached_authentication_and_keeps_its_gates() {
    let Some(mut deployment) = deployment("http-list-publisher-context").await else {
        return;
    };
    deployment.server.app.client_id = "test-client".into();
    let arrival = super::origins::Origins::loopback_only()
        .resolve("127.0.0.1:8080")
        .unwrap();
    let peer = "127.0.0.1:4321".parse().unwrap();
    let owner = Identity {
        provider: "github".into(),
        id: deployment.owner_id.to_string(),
        handle: "owner".into(),
        name: "Owner".into(),
        picture: String::new(),
        session_generation: deployment.owner_session_generation.clone(),
    };
    let context = |authentication| crate::server::RequestContext {
        arrival: arrival.clone(),
        peer,
        authentication,
    };
    let headers = axum::http::HeaderMap::new();

    let caller = deployment
        .server
        .signed_in_in(&headers, &context(Ok(owner.clone())))
        .await
        .expect("the configured owner may publish");
    assert_eq!(caller.id, deployment.owner_id.to_string());

    let disallowed = Identity {
        id: "other-account".into(),
        handle: "stranger".into(),
        ..owner.clone()
    };
    // Listing is open to any signed-in account, owner or not, because a guest
    // lists the projects a link pinned to them.
    let caller = deployment
        .server
        .signed_in_in(&headers, &context(Ok(disallowed)))
        .await
        .expect("a signed-in account that owns nothing may list");
    assert_eq!(caller.id, "other-account");

    let response = deployment
        .server
        .signed_in_in(
            &headers,
            &context(Err(super::AuthenticationFailure::Invalid)),
        )
        .await
        .unwrap_err();
    assert_eq!(response.status(), 401);

    let response = deployment
        .server
        .signed_in_in(
            &headers,
            &context(Err(super::AuthenticationFailure::Unavailable)),
        )
        .await
        .unwrap_err();
    assert_eq!(response.status(), 503);

    let mut automation = axum::http::HeaderMap::new();
    automation.insert(
        super::AUTOMATION_HEADER,
        axum::http::HeaderValue::from_static("1"),
    );
    let response = deployment
        .server
        .signed_in_in(&automation, &context(Ok(owner)))
        .await
        .unwrap_err();
    assert_eq!(response.status(), 403);
    close_deployment(deployment).await;
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn snapshot_exposes_the_shared_cli_project_snapshot_wire_fields() {
    let Some(mut deployment) = deployment("http-snapshot-project-contract").await else {
        return;
    };
    deployment.server.app.client_id = "test-client".into();
    let identity = Identity {
        provider: "github".into(),
        id: deployment.owner_id.to_string(),
        handle: "owner".into(),
        name: "Owner".into(),
        picture: String::new(),
        session_generation: deployment.owner_session_generation.clone(),
    };
    let request = axum::http::Request::builder()
        .uri(format!("/api/documents/{}/snapshot", deployment.slug))
        .header("x-librepaper-client", "test")
        .body(axum::body::Body::empty())
        .unwrap();
    let arrival = super::origins::Origins::loopback_only()
        .resolve("127.0.0.1:8080")
        .unwrap();
    let context = crate::server::RequestContext {
        arrival,
        peer: "127.0.0.1:4321".parse().unwrap(),
        authentication: Ok(identity),
    };

    let response = deployment
        .server
        .handle_snapshot(request.headers(), &context, &deployment.slug)
        .await;
    assert_eq!(response.status(), axum::http::StatusCode::OK);
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap();
    let payload: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(payload["protocol"], "librepaper.snapshot.v1");
    assert!(payload.get("digest").is_none());
    assert!(payload.get("projection").is_none());
    let snapshot: librepaper_document::document::projection::ProjectSnapshot =
        serde_json::from_value(payload.clone()).unwrap();
    assert_eq!(snapshot.sha, snapshot.tree.digest().to_hex());
    assert_eq!(snapshot.texts["paper.md"], PAPER);
    assert_eq!(payload["files"], payload["tree"]["files"]);
    close_deployment(deployment).await;
}

fn multipart_upload(
    parts: &[(&str, Option<&str>, &[u8])],
) -> axum::http::Request<axum::body::Body> {
    let boundary = "librepaper-upload-test-boundary";
    let mut body = Vec::new();
    for (name, filename, bytes) in parts {
        body.extend_from_slice(
            format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"").as_bytes(),
        );
        if let Some(filename) = filename {
            body.extend_from_slice(format!("; filename=\"{filename}\"").as_bytes());
        }
        body.extend_from_slice(b"\r\n\r\n");
        body.extend_from_slice(bytes);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    axum::http::Request::builder()
        .header(
            "content-type",
            format!("multipart/form-data; boundary={boundary}"),
        )
        .header("content-length", body.len().to_string())
        .body(axum::body::Body::from(body))
        .unwrap()
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn upload_parser_rejects_invalid_utf8_in_single_and_directory_files() {
    let Some(deployment) = deployment("http-upload-invalid-main-utf8").await else {
        return;
    };
    let single = [
        ("title", None, b"Paper".as_slice()),
        ("file", Some("paper.md"), b"# Bad \xff".as_slice()),
    ];
    let directory = [
        ("title", None, b"Paper".as_slice()),
        ("file", Some("paper.md"), b"# Bad \xff".as_slice()),
        ("file", Some("notes.md"), b"Valid UTF-8".as_slice()),
    ];

    for parts in [&single[..], &directory[..]] {
        let response = match deployment.server.read_upload(multipart_upload(parts)).await {
            Ok(_) => panic!("invalid UTF-8 main source was accepted"),
            Err(response) => response,
        };
        assert_eq!(response.status(), axum::http::StatusCode::BAD_REQUEST);
        let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let payload: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(payload["error"], "paper.md is not valid UTF-8");
    }
    close_deployment(deployment).await;
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn a_titled_upload_with_no_files_creates_an_empty_project() {
    let Some(deployment) = deployment("http-upload-empty-project").await else {
        return;
    };
    let parsed = match deployment
        .server
        .read_upload(multipart_upload(&[("title", None, b"Blank".as_slice())]))
        .await
    {
        Ok(parsed) => parsed,
        Err(_) => panic!("a titled upload with no files was refused"),
    };
    assert!(parsed.empty);
    assert_eq!(parsed.title, "Blank");
    assert_eq!(parsed.source_format, "markdown");
    assert!(parsed.files.is_empty());

    // The other shapes keep their refusals.
    let untitled = deployment
        .server
        .read_upload(multipart_upload(&[("title", None, b"".as_slice())]))
        .await;
    assert!(untitled.is_err());
    let one_empty_file = deployment
        .server
        .read_upload(multipart_upload(&[
            ("title", None, b"Blank".as_slice()),
            ("file", Some("paper.md"), b"".as_slice()),
        ]))
        .await;
    assert!(one_empty_file.is_err());

    let actor = Authority {
        agent_label: String::new(),
        account_id: Some(deployment.owner_id),
        principal_key: "owner".into(),
        session_generation: Some(deployment.owner_session_generation.parse().unwrap()),
        link_hash: None,
        policy_edit: true,
        policy_suggest: true,
        policy_comment: true,
        automation: false,
    };
    deployment
        .server
        .store
        .put_directory_as_actor(
            DocumentInput {
                slug: "blank-project".into(),
                title: parsed.title.clone(),
                source_format: parsed.source_format.clone(),
            },
            parsed.files.clone(),
            actor,
        )
        .await
        .unwrap();
    let entry = deployment
        .server
        .store
        .get_result("blank-project")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(entry.source_format, "markdown");
    let files = deployment
        .server
        .store
        .project_files("blank-project")
        .await
        .unwrap()
        .unwrap();
    assert!(files.is_empty());
    close_deployment(deployment).await;
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn backup_listing_includes_shared_reader_without_granting_publishing_access() {
    let Some(mut deployment) = deployment("http-backup-shared-reader").await else {
        return;
    };
    deployment.server.app.client_id = "test-client".into();
    let arrival = super::origins::Origins::loopback_only()
        .resolve("127.0.0.1:8080")
        .unwrap();
    let context = crate::server::RequestContext {
        arrival,
        peer: "127.0.0.1:4321".parse().unwrap(),
        authentication: Ok(Identity {
            provider: "github".into(),
            id: deployment.commenter_id.to_string(),
            handle: "commenter".into(),
            name: "Commenter".into(),
            picture: String::new(),
            session_generation: deployment.commenter_session_generation.clone(),
        }),
    };
    let mut headers = axum::http::HeaderMap::new();
    headers.insert(
        "x-librepaper-client",
        axum::http::HeaderValue::from_static("test"),
    );

    let ordinary_listing = deployment
        .server
        .handle_list(&headers, &context, None)
        .await;
    // A signed-in account that may not own projects still lists what was
    // shared with it (#128); owning stays refused elsewhere.
    assert_eq!(ordinary_listing.status(), 200);

    let backup_listing = deployment
        .server
        .handle_backup_projects(&headers, &context, None)
        .await;
    assert_eq!(backup_listing.status(), 200);
    let bytes = axum::body::to_bytes(backup_listing.into_body(), 1024 * 1024)
        .await
        .unwrap();
    let payload: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(payload["documents"].as_array().unwrap().len(), 1);
    assert_eq!(payload["documents"][0]["slug"], deployment.slug);
    assert_eq!(payload["documents"][0]["title"], "A Paper");
    assert!(payload["documents"][0]["sha"]
        .as_str()
        .is_some_and(|sha| !sha.is_empty()));
    assert!(payload.get("next_cursor").is_none());

    let anonymous_context = crate::server::RequestContext {
        arrival: context.arrival.clone(),
        peer: context.peer,
        authentication: Ok(Identity::default()),
    };
    let anonymous = deployment
        .server
        .handle_backup_projects(&headers, &anonymous_context, None)
        .await;
    assert_eq!(anonymous.status(), 401);
    close_deployment(deployment).await;
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn a_link_with_a_comment_budget_is_refused_once_it_is_spent() {
    let Some(deployment) = deployment("http-link-budget").await else {
        return;
    };
    let room = deployment
        .server
        .documents
        .rooms
        .get(&deployment.slug)
        .await
        .unwrap();
    let mut who = viewer(
        deployment.commenter_id,
        "commenter",
        &deployment.commenter_session_generation,
        Role::Commenter,
    );
    who.link = hex::encode([0x5au8; 32]);
    who.comment_budget = Some(1);
    let author = format!("account:{}", deployment.commenter_id);
    let (first, ok) = send(&deployment, &room, comment_body(), &who, &author).await;
    assert!(ok, "the first comment is inside the budget: {first}");
    let (second, ok) = send(&deployment, &room, comment_body(), &who, &author).await;
    assert!(!ok, "{second}");
    assert_eq!(second["status"], 429);
    assert_eq!(
        second["message"],
        "this link has used its comment budget for this hour"
    );
    // A caller with no budget on the same document is not limited.
    who.comment_budget = None;
    let (third, ok) = send(&deployment, &room, comment_body(), &who, &author).await;
    assert!(ok, "{third}");
    close_deployment(deployment).await;
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn a_retried_comment_is_answered_as_a_replay_after_the_budget_is_spent() {
    let Some(deployment) = deployment("http-link-budget-replay").await else {
        return;
    };
    let room = deployment
        .server
        .documents
        .rooms
        .get(&deployment.slug)
        .await
        .unwrap();
    let mut who = viewer(
        deployment.commenter_id,
        "commenter",
        &deployment.commenter_session_generation,
        Role::Commenter,
    );
    who.link = hex::encode([0x6bu8; 32]);
    who.comment_budget = Some(1);
    let author = format!("account:{}", deployment.commenter_id);
    let body = comment_body();
    let (first, ok) = send(&deployment, &room, body.clone(), &who, &author).await;
    assert!(ok, "the first comment is inside the budget: {first}");
    let (retry, ok) = send(&deployment, &room, body, &who, &author).await;
    assert!(ok, "the retry is a replay and spends nothing: {retry}");
    assert_eq!(retry["comment"]["id"], first["comment"]["id"]);
    let (other, ok) = send(&deployment, &room, comment_body(), &who, &author).await;
    assert!(!ok, "{other}");
    assert_eq!(other["status"], 429);
    close_deployment(deployment).await;
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn a_replayed_comment_leaves_the_remaining_allowance_alone() {
    let Some(deployment) = deployment("http-link-budget-replay-spare").await else {
        return;
    };
    let room = deployment
        .server
        .documents
        .rooms
        .get(&deployment.slug)
        .await
        .unwrap();
    let mut who = viewer(
        deployment.commenter_id,
        "commenter",
        &deployment.commenter_session_generation,
        Role::Commenter,
    );
    who.link = hex::encode([0x6cu8; 32]);
    who.comment_budget = Some(2);
    let author = format!("account:{}", deployment.commenter_id);
    let body = comment_body();
    let (first, ok) = send(&deployment, &room, body.clone(), &who, &author).await;
    assert!(ok, "{first}");
    let (retry, ok) = send(&deployment, &room, body, &who, &author).await;
    assert!(ok, "{retry}");
    let (second, ok) = send(&deployment, &room, comment_body(), &who, &author).await;
    assert!(
        ok,
        "the replay cost nothing, so a second comment fits: {second}"
    );
    let (third, ok) = send(&deployment, &room, comment_body(), &who, &author).await;
    assert!(!ok, "{third}");
    assert_eq!(third["status"], 429);
    close_deployment(deployment).await;
}
