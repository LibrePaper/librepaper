//! HTTP-level checks on `GET /api/documents/{slug}` and its `files=1` list.
//!
//! The list of paths is built only for an editor or owner who asks for it,
//! because building it decodes the whole document. Each test drops the
//! decoded copy first, then checks whether the request decoded it again.
//!
//! Needs `LIBREPAPER_TEST_POSTGRES_URL` and is skipped without it, like the
//! rest of the catalogue coverage.

use axum::http::{HeaderMap, HeaderValue};
use serde_json::Value;
use uuid::Uuid;

use crate::server::origins::Origins;
use crate::server::RequestContext;
use librepaper_base::auth::{Identity, PROVIDER_GITHUB};
use librepaper_base::role::Role;
use librepaper_engine::storage::postgres::{Authority, NewAccount};
use librepaper_engine::storage::store::DocumentInput;

use super::http_test_support::{deployment as http_deployment, Deployment};

const PAPER: &str = "# Detail\n\nA document with a main file.\n";

async fn deployment(slug: &str) -> Option<Deployment> {
    http_deployment(
        DocumentInput {
            slug: slug.into(),
            title: "Detail Test".into(),
            source_format: "markdown".into(),
        },
        vec![("paper.md".into(), PAPER.as_bytes().to_vec())],
        librepaper_base::auth::Policy::allowing("github", &["owner"]),
        librepaper_base::auth::Policy::default(),
    )
    .await
}

fn owner_identity(deployment: &Deployment) -> Identity {
    Identity {
        provider: PROVIDER_GITHUB.into(),
        id: deployment.owner_id.to_string(),
        handle: "owner".into(),
        name: "Owner".into(),
        picture: String::new(),
        session_generation: deployment.owner_session_generation.clone(),
    }
}

/// A signed-in account that holds only a reader grant on the document.
async fn reader_identity(deployment: &Deployment) -> Identity {
    let reader = deployment
        .catalog
        .create_account(NewAccount {
            kind: "registered".into(),
            provider: Some("test".into()),
            provider_subject: Some("detail-reader".into()),
            handle: "reader".into(),
            display_name: "Reader".into(),
            email: None,
        })
        .await
        .unwrap();
    let entry = deployment
        .server
        .documents
        .store
        .get_result(&deployment.slug)
        .await
        .unwrap()
        .unwrap();
    deployment
        .catalog
        .set_grant(
            Uuid::parse_str(&entry.storage_id).unwrap(),
            reader.id,
            Role::Reader,
        )
        .await
        .unwrap();
    Identity {
        provider: PROVIDER_GITHUB.into(),
        id: reader.id.to_string(),
        handle: "reader".into(),
        name: "Reader".into(),
        picture: String::new(),
        session_generation: reader.session_generation.to_string(),
    }
}

/// Force the decoded copy away, so that a later request has to decode the
/// document again if it needs to.
async fn drop_decoded_copy(deployment: &Deployment) {
    let room = deployment
        .server
        .documents
        .rooms
        .get(&deployment.slug)
        .await
        .unwrap();
    room.log().drop_cache().await;
    assert!(!room.log().is_warm().await);
}

async fn is_warm(deployment: &Deployment) -> bool {
    let room = deployment
        .server
        .documents
        .rooms
        .get(&deployment.slug)
        .await
        .unwrap();
    room.log().is_warm().await
}

async fn detail(deployment: &Deployment, identity: Identity, query: Option<&str>) -> Value {
    let arrival = Origins::loopback_only().resolve("127.0.0.1:8080").unwrap();
    let context = RequestContext {
        arrival,
        peer: "127.0.0.1:4321".parse().unwrap(),
        authentication: Ok(identity),
    };
    let mut headers = HeaderMap::new();
    headers.insert("x-librepaper-client", HeaderValue::from_static("test"));
    let response = deployment
        .server
        .handle_document_detail(&headers, &context, &deployment.slug, query)
        .await;
    assert_eq!(response.status(), 200);
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn an_owner_open_does_not_decode_the_document() {
    let Some(deployment) = deployment("detail-owner-open").await else {
        return;
    };
    drop_decoded_copy(&deployment).await;

    let body = detail(&deployment, owner_identity(&deployment), None).await;
    assert!(body.get("files").is_none(), "{body}");
    assert!(!is_warm(&deployment).await);

    let catalog = deployment.catalog.clone();
    drop(deployment);
    catalog.close().await;
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn an_owner_open_with_files_lists_paths() {
    let Some(deployment) = deployment("detail-owner-files").await else {
        return;
    };
    drop_decoded_copy(&deployment).await;

    let body = detail(&deployment, owner_identity(&deployment), Some("files=1")).await;
    let files = body["files"].as_array().expect("files is an array");
    assert!(
        files.iter().any(|path| path == "paper.md"),
        "{files:?} should contain the main file"
    );
    assert!(is_warm(&deployment).await);

    let catalog = deployment.catalog.clone();
    drop(deployment);
    catalog.close().await;
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn a_reader_open_with_files_gets_no_list() {
    let Some(deployment) = deployment("detail-reader-files").await else {
        return;
    };
    drop_decoded_copy(&deployment).await;

    let reader = reader_identity(&deployment).await;
    let body = detail(&deployment, reader, Some("files=1")).await;
    assert!(body.get("files").is_none(), "{body}");
    assert!(!is_warm(&deployment).await);

    let catalog = deployment.catalog.clone();
    drop(deployment);
    catalog.close().await;
}

/// A signed-in account that is on none of the owner lists and holds `role`
/// on the document by an account grant, which clamps the same way a link does.
async fn granted_identity(deployment: &Deployment, handle: &str, role: Role) -> Identity {
    let account = deployment
        .catalog
        .create_account(NewAccount {
            kind: "registered".into(),
            provider: Some("test".into()),
            provider_subject: Some(format!("detail-{handle}")),
            handle: handle.into(),
            display_name: handle.into(),
            email: None,
        })
        .await
        .unwrap();
    let entry = deployment
        .server
        .documents
        .store
        .get_result(&deployment.slug)
        .await
        .unwrap()
        .unwrap();
    deployment
        .catalog
        .set_grant(
            Uuid::parse_str(&entry.storage_id).unwrap(),
            account.id,
            role,
        )
        .await
        .unwrap();
    Identity {
        provider: PROVIDER_GITHUB.into(),
        id: account.id.to_string(),
        handle: handle.into(),
        name: handle.into(),
        picture: String::new(),
        session_generation: account.session_generation.to_string(),
    }
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn an_editor_who_owns_nothing_edits_lists_but_cannot_create() {
    let Some(mut deployment) = deployment("detail-editor-not-owner").await else {
        return;
    };
    deployment.server.editors = librepaper_base::auth::Policy::allowing("github", &["guest"]);
    deployment.server.suggesters = deployment.server.editors.clone();
    let guest = granted_identity(&deployment, "guest", Role::Editor).await;
    // A second project of the owner's that is not shared with the guest.
    let owner = owner_identity(&deployment);
    deployment
        .server
        .documents
        .store
        .put_directory_as_actor(
            DocumentInput {
                slug: "detail-unshared".into(),
                title: "Unshared".into(),
                source_format: "markdown".into(),
            },
            vec![("paper.md".into(), PAPER.as_bytes().to_vec())],
            Authority {
                agent_label: String::new(),
                account_id: Some(deployment.owner_id),
                principal_key: "owner".into(),
                session_generation: Some(owner.session_generation.parse().unwrap()),
                link_hash: None,
                policy_edit: true,
                policy_suggest: true,
                policy_comment: true,
                automation: false,
            },
        )
        .await
        .unwrap();

    let body = detail(&deployment, guest.clone(), None).await;
    assert_eq!(body["role"], "editor", "{body}");
    assert!(body.get("granted_role").is_none(), "{body}");

    let arrival = Origins::loopback_only().resolve("127.0.0.1:8080").unwrap();
    let headers = HeaderMap::new();
    let response = deployment
        .server
        .publisher_authenticated(&headers, &arrival, Ok(guest.clone()))
        .await
        .unwrap_err();
    assert_eq!(response.status(), 403);

    let context = RequestContext {
        arrival,
        peer: "127.0.0.1:4321".parse().unwrap(),
        authentication: Ok(guest),
    };
    let mut headers = HeaderMap::new();
    headers.insert("x-librepaper-client", HeaderValue::from_static("test"));
    let response = deployment
        .server
        .handle_list(&headers, &context, None)
        .await;
    assert_eq!(response.status(), 200);
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap();
    let listing: Value = serde_json::from_slice(&bytes).unwrap();
    let documents = listing["documents"].as_array().expect("documents array");
    let shared = documents
        .iter()
        .find(|row| row["slug"] == deployment.slug.as_str())
        .unwrap_or_else(|| panic!("the shared project is listed: {listing}"));
    assert_eq!(shared["role"], "editor", "{listing}");
    assert!(
        documents.iter().all(|row| row["slug"] != "detail-unshared"),
        "a project not shared with the guest stays out of the listing: {listing}"
    );

    let catalog = deployment.catalog.clone();
    drop(deployment);
    catalog.close().await;
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn an_owner_dropped_from_the_owners_list_opens_below_owner() {
    let Some(mut deployment) = deployment("detail-owner-demoted").await else {
        return;
    };
    deployment.server.owners = librepaper_base::auth::Policy::allowing("github", &["someone"]);
    deployment.server.editors = librepaper_base::auth::Policy::allowing("github", &["owner"]);
    deployment.server.suggesters = deployment.server.editors.clone();

    let body = detail(&deployment, owner_identity(&deployment), None).await;
    assert_ne!(body["role"], "owner", "{body}");

    let catalog = deployment.catalog.clone();
    drop(deployment);
    catalog.close().await;
}

#[tokio::test]
#[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
async fn a_suggester_with_an_editor_grant_suggests_and_is_told_what_it_was_given() {
    let Some(mut deployment) = deployment("detail-suggester-only").await else {
        return;
    };
    deployment.server.suggesters = librepaper_base::auth::Policy::allowing("github", &["guest"]);
    let guest = granted_identity(&deployment, "guest", Role::Editor).await;

    let body = detail(&deployment, guest, None).await;
    assert_eq!(body["role"], "suggester", "{body}");
    assert_eq!(body["granted_role"], "editor", "{body}");

    let catalog = deployment.catalog.clone();
    drop(deployment);
    catalog.close().await;
}
