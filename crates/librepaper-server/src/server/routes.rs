//! The route table: which handler answers which path on which origin,
//! and the shell pages the reader's origin serves.

use super::*;
use axum::extract::{Extension, Path, State};
use axum::middleware::Next;
use axum::routing::{any, get, patch, post, put};
use librepaper_base::pages::ListingCursor;

/// Typed API routes. Routes migrate here without changing their domain
/// handlers; the remaining fallback serves origin-specific pages and static
/// assets.
pub(super) fn api_router(server: Arc<Server>) -> Router {
    Router::new()
        .route("/api/account/storage", get(quota_storage))
        .route("/api/account/upload-check", post(quota_upload_check))
        .route("/api/account/erase", any(account_erase))
        .route("/api/list", any(list))
        .route("/api/backup/projects", get(backup_projects))
        .route("/api/documents", post(upload))
        .route("/api/documents/{slug}", any(document_detail))
        .route("/api/documents/{slug}/tools", any(tools_list))
        .route("/api/documents/{slug}/agent-token", post(agent_auth::issue))
        .route("/api/documents/{slug}/tools/{name}", any(tool_call))
        .route("/api/documents/{slug}/delete", post(delete_document))
        .route("/api/documents/{slug}/state", get(document_state))
        .route("/api/documents/{slug}/project", get(document_project))
        .route("/api/documents/{slug}/history", get(history))
        .route("/api/documents/{slug}/history/head", get(history_head))
        .route(
            "/api/documents/{slug}/history/{sha}",
            get(label_read).patch(label_patch),
        )
        .route(
            "/api/documents/{slug}/history/{sha}/archive",
            get(label_archive),
        )
        .route("/api/documents/{slug}/restore", post(restore))
        .route("/api/documents/{slug}/history/trim", post(history_trim))
        .route("/api/documents/{slug}/results", any(results))
        .route(
            "/api/documents/{slug}/render-cache",
            any(render_cache_reply),
        )
        .route("/api/documents/{slug}/compile/{id}", post(compile_reply))
        .route("/api/documents/{slug}/authors", get(document_authors))
        .route("/api/documents/{slug}/rename", post(rename))
        .route("/api/documents/{slug}/fork", post(fork))
        .route("/api/documents/{slug}/template", post(template))
        .route("/api/templates", get(templates))
        .route("/api/trash", get(trash))
        .route("/api/documents/{slug}/untrash", post(untrash))
        .route("/api/documents/{slug}/purge", post(purge))
        .route("/api/tags", get(tags).post(create_tag))
        .route("/api/tags/{id}", patch(update_tag).delete(delete_tag))
        .route(
            "/api/documents/{slug}/tags/{id}",
            put(tag_document).delete(tag_document),
        )
        .route(
            "/api/documents/{slug}/shared",
            post(shared_hidden).delete(shared_hidden),
        )
        .route("/api/documents/{slug}/leave", post(leave_project))
        .route("/api/documents/{slug}/opened", post(opened))
        .route("/api/documents/{slug}/chat", any(chat_root))
        .route("/api/documents/{slug}/chat/{*tail}", any(chat))
        .route(
            "/api/documents/{slug}/assistant/capabilities",
            get(assistant_capabilities),
        )
        .route("/api/documents/{slug}/assets", any(document_assets))
        .route(
            "/api/documents/{slug}/assets/check",
            post(quota_asset_check),
        )
        .route("/api/documents/{slug}/assets/{sha}", get(document_asset))
        .route(
            "/api/documents/{slug}/assets/{sha}/link",
            get(document_asset_link),
        )
        .route("/api/documents/{slug}/source-change", post(source_change))
        .route("/api/documents/{slug}/share", any(share))
        .route("/api/documents/{slug}/source", get(source))
        .route("/api/documents/{slug}/snapshot", get(snapshot))
        .route("/api/documents/{slug}/comments", any(comments))
        .route("/api/documents/{slug}/chat-history", get(chat_history))
        .route(
            "/api/documents/{slug}/comments/{comment}/replies",
            get(replies),
        )
        .route(
            "/api/documents/{slug}/agent/candidates/{candidate}",
            any(candidate),
        )
        .route(
            "/api/documents/{slug}/agent/candidates/{candidate}/source",
            any(candidate_source),
        )
        .layer(axum::middleware::from_fn_with_state(
            server.clone(),
            api_guard,
        ))
        .with_state(server)
}

/// The 401 or 503 a request whose credential did not validate gets, or
/// `None` when it validated or none was presented. A 401 also clears the
/// dead session cookie.
async fn authentication_refusal(
    server: &Server,
    context: &RequestContext,
    headers: &HeaderMap,
) -> Option<Reply> {
    let failure = context.authentication.as_ref().err()?;
    let (status, message) = match failure {
        AuthenticationFailure::Invalid => (401, "authentication expired or was revoked"),
        AuthenticationFailure::Unavailable => {
            (503, "authentication service temporarily unavailable")
        }
    };
    let mut response = write_json(status, &json!({"error": message}));
    if status == 401 {
        server
            .clear_dead_session(&mut response, headers, &context.arrival)
            .await;
    }
    Some(response)
}

async fn api_guard(
    State(server): State<Arc<Server>>,
    Extension(context): Extension<RequestContext>,
    request: Request<Body>,
    next: Next,
) -> Reply {
    if context.arrival.is_docs_host() {
        return plain(404, "not found");
    }
    if let Some(response) = authentication_refusal(&server, &context, request.headers()).await {
        return response;
    }
    next.run(request).await
}

async fn quota_storage(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    request: Request<Body>,
) -> Reply {
    server.handle_quota_storage(request, &ctx.arrival).await
}

async fn quota_upload_check(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    request: Request<Body>,
) -> Reply {
    server.handle_upload_check(request, &ctx.arrival).await
}

async fn quota_asset_check(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server.handle_asset_check(request, &ctx, &slug).await
}

async fn upload(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    request: Request<Body>,
) -> Reply {
    server.handle_upload(request, &ctx.arrival).await
}

// The three below arrive through `any` rather than a method filter because
// each answers a method it does not handle the way `dispatch` did when they
// lived inline there: with the ordinary not-found, rather than a 405 that
// would say this path shape exists.

async fn account_erase(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    request: Request<Body>,
) -> Reply {
    if request.method() != Method::POST {
        return server.not_found(request.headers());
    }
    server.handle_account_erase(request.headers(), &ctx).await
}

async fn list(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    request: Request<Body>,
) -> Reply {
    if !matches!(*request.method(), Method::GET | Method::POST) {
        return server.not_found(request.headers());
    }
    server
        .handle_list(request.headers(), &ctx, request.uri().query())
        .await
}

async fn backup_projects(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    request: Request<Body>,
) -> Reply {
    server
        .handle_backup_projects(request.headers(), &ctx, request.uri().query())
        .await
}

async fn document_detail(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    if request.method() != Method::GET {
        return server.not_found(request.headers());
    }
    server
        .handle_document_detail(request.headers(), &ctx, &slug, request.uri().query())
        .await
}

async fn tools_list(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    if !server.agents {
        return plain(404, "not found");
    }
    let mut reply = server.handle_tools_list(request, &ctx, &slug).await;
    mcp::announce_min_skill_version(&mut reply);
    reply
}

async fn tool_call(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path((slug, name)): Path<(String, String)>,
    request: Request<Body>,
) -> Reply {
    if !server.agents {
        return plain(404, "not found");
    }
    let mut reply = server.handle_tool_call(request, &ctx, &slug, &name).await;
    mcp::announce_min_skill_version(&mut reply);
    reply
}

async fn delete_document(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server
        .handle_delete(request.headers(), &ctx.arrival, &slug)
        .await
}

async fn document_state(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server
        .handle_state(request.headers(), &ctx, &slug, request.uri().query())
        .await
}

async fn document_project(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server
        .handle_project(request.headers(), &ctx, &slug, request.uri().query())
        .await
}

async fn history(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server
        .handle_history(request.headers(), &ctx, &slug, request.uri().query())
        .await
}

async fn history_head(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server
        .handle_history_head(request.headers(), &ctx, &slug, request.uri().query())
        .await
}

async fn label_read(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path((slug, sha)): Path<(String, String)>,
    request: Request<Body>,
) -> Reply {
    server
        .handle_label_read(request.headers(), &ctx, &slug, &sha, request.uri().query())
        .await
}

async fn label_archive(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path((slug, sha)): Path<(String, String)>,
    request: Request<Body>,
) -> Reply {
    server
        .handle_label_archive(request.headers(), &ctx, &slug, &sha)
        .await
}

async fn label_patch(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path((slug, sha)): Path<(String, String)>,
    request: Request<Body>,
) -> Reply {
    server.handle_label(request, &ctx, &slug, &sha).await
}

async fn restore(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server.handle_restore(request, &ctx, &slug).await
}

async fn history_trim(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server.handle_history_trim(request, &ctx, &slug).await
}

async fn render_cache_reply(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    let mut reply = server.handle_render_cache(request, &ctx, &slug).await;
    set(&mut reply, "cache-control", "private, no-store");
    reply
}

async fn results(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server.handle_results(request, &ctx, &slug).await
}

async fn compile_reply(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path((slug, id)): Path<(String, String)>,
    request: Request<Body>,
) -> Reply {
    server.handle_compile_reply(request, &ctx, &slug, &id).await
}

async fn document_authors(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server.handle_authors(request.headers(), &ctx, &slug).await
}

async fn rename(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server.handle_rename(request, &ctx.arrival, &slug).await
}

async fn fork(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server.handle_fork(request, &ctx.arrival, &slug).await
}

async fn template(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server.handle_template(request, &ctx.arrival, &slug).await
}

async fn templates(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    request: Request<Body>,
) -> Reply {
    let query = request.uri().query().map(str::to_string);
    server
        .handle_templates(request.headers(), &ctx.arrival, query.as_deref())
        .await
}

/// The deleted projects still inside their recovery window. Not
/// `/api/documents/...`: the trash is a place in the account, and the
/// documents in it are deliberately invisible to every route that lists them.
async fn trash(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    request: Request<Body>,
) -> Reply {
    server.handle_trash(request.headers(), &ctx.arrival).await
}

async fn untrash(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server
        .handle_untrash(request.headers(), &ctx.arrival, &slug, false)
        .await
}

async fn purge(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server
        .handle_untrash(request.headers(), &ctx.arrival, &slug, true)
        .await
}

async fn tags(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    request: Request<Body>,
) -> Reply {
    server.handle_tags(request.headers(), &ctx.arrival).await
}

async fn create_tag(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    request: Request<Body>,
) -> Reply {
    server.handle_create_tag(request, &ctx.arrival).await
}

async fn update_tag(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(tag): Path<String>,
    request: Request<Body>,
) -> Reply {
    server.handle_update_tag(request, &ctx.arrival, &tag).await
}

async fn delete_tag(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(tag): Path<String>,
    request: Request<Body>,
) -> Reply {
    server
        .handle_delete_tag(request.headers(), &ctx.arrival, &tag)
        .await
}

/// Putting a tag on a document and taking it off are the same route and
/// differ by method, because they are one fact being set and unset.
async fn tag_document(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path((slug, tag)): Path<(String, String)>,
    request: Request<Body>,
) -> Reply {
    let on = request.method() == Method::PUT;
    server
        .handle_document_tag(request.headers(), &ctx.arrival, &slug, &tag, on)
        .await
}

async fn shared_hidden(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    let hidden = request.method() != Method::POST;
    server
        .handle_shared_hidden(request.headers(), &ctx.arrival, &slug, hidden)
        .await
}

async fn leave_project(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server
        .handle_leave_project(request.headers(), &ctx.arrival, &slug)
        .await
}

async fn opened(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server
        .handle_opened(request.headers(), &ctx.arrival, &slug)
        .await
}

async fn chat(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path((slug, tail)): Path<(String, String)>,
    request: Request<Body>,
) -> Reply {
    if !server.agents {
        return plain(404, "not found");
    }
    let tail = tail.split('/').collect::<Vec<_>>();
    server.handle_chat(request, &ctx, &slug, &tail).await
}

async fn chat_root(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    if !server.agents {
        return plain(404, "not found");
    }
    server.handle_chat(request, &ctx, &slug, &[]).await
}

async fn assistant_capabilities(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    if !server.agents {
        return plain(404, "not found");
    }
    server
        .handle_assistant_capabilities(request.headers(), &ctx.arrival, &slug)
        .await
}

async fn document_assets(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    if !matches!(*request.method(), Method::PUT | Method::POST) {
        return plain(405, "method not allowed");
    }
    server.handle_asset_upload(request, &ctx, &slug).await
}

async fn document_asset(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path((slug, sha)): Path<(String, String)>,
    request: Request<Body>,
) -> Reply {
    server
        .handle_asset_read(request.headers(), &ctx, &slug, &sha)
        .await
}

async fn document_asset_link(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path((slug, sha)): Path<(String, String)>,
    request: Request<Body>,
) -> Reply {
    server
        .handle_asset_link(request.headers(), &ctx, &slug, &sha)
        .await
}

async fn source_change(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server
        .handle_source_change(request, &ctx.arrival, &slug)
        .await
}

async fn share(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server.handle_share(request, &ctx.arrival, &slug).await
}

async fn source(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server.handle_source(request.headers(), &ctx, &slug).await
}

async fn snapshot(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server.handle_snapshot(request.headers(), &ctx, &slug).await
}

async fn comments(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server.handle_comments(request, ctx.peer, &ctx, &slug).await
}

/// Older chat messages, for a client paging back past what its hello carried.
async fn chat_history(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path(slug): Path<String>,
    request: Request<Body>,
) -> Reply {
    server.handle_chat_history(request, &ctx, &slug).await
}

/// One thread's replies, paged on their own so a comment with very many
/// of them cannot defeat the comment page limit.
async fn replies(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path((slug, comment)): Path<(String, String)>,
    request: Request<Body>,
) -> Reply {
    server.handle_replies(request, &ctx, &slug, &comment).await
}

async fn candidate(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path((slug, candidate)): Path<(String, String)>,
    request: Request<Body>,
) -> Reply {
    server
        .handle_candidate(request, ctx.peer, &ctx.arrival, &slug, &candidate, false)
        .await
}

async fn candidate_source(
    State(server): State<Arc<Server>>,
    Extension(ctx): Extension<RequestContext>,
    Path((slug, candidate)): Path<(String, String)>,
    request: Request<Body>,
) -> Reply {
    server
        .handle_candidate(request, ctx.peer, &ctx.arrival, &slug, &candidate, true)
        .await
}

/// A parsed request path, in the shapes the routes below look for.
pub(super) fn segments(path: &str) -> Vec<&str> {
    path.trim_start_matches('/').split('/').collect()
}

/// A link key carried in the path: 1 to 128 ASCII letters, digits, `-` or `_`.
fn valid_path_link_key(key: &str) -> bool {
    (1..=128).contains(&key.len())
        && key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

pub(super) fn bundled_documentation(path: &str) -> Option<&'static str> {
    match path {
        "/docs/protocol/room.md" => Some(include_str!(concat!(
            env!("LIBREPAPER_DOCS"),
            "/dev/protocol/room.md"
        ))),
        "/docs/protocol/chat.md" => Some(include_str!(concat!(
            env!("LIBREPAPER_DOCS"),
            "/dev/protocol/chat.md"
        ))),
        _ => None,
    }
}

pub(super) fn is_sha(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

pub(super) async fn dispatch(
    axum::extract::State(server): axum::extract::State<Arc<Server>>,
    axum::extract::Extension(context): axum::extract::Extension<RequestContext>,
    request: Request<Body>,
) -> Reply {
    let arrival = context.arrival.clone();
    let peer = context.peer;
    let path = request.uri().path().to_string();
    let method = request.method().clone();
    let parts = segments(&path);

    // --- the document origin -------------------------------------------
    // Requests arriving on docs.<host> get documents and the in-frame agent,
    // and nothing else: no shell, no API, no session. That is the whole point
    // of the separate hostname.
    if arrival.is_docs_host() {
        // Editors paint local previews into this source-free isolated shell.
        if let ["raw", slug] | ["raw", slug, ""] = parts[..] {
            return server
                .serve_shell(&arrival, slug, request.uri().query())
                .await;
        }
        // The PDF frame, for a document whose format is a paged source such as
        // LaTeX or Typst. It is the
        // same shell as above in every way that confines a document -- same
        // CSP, same `frame-ancestors`, same agent, same `no-store` -- and
        // differs only in what it can be sent: a `preview` message carrying
        // PDF bytes rather than HTML.
        if let ["pdf", slug] | ["pdf", slug, ""] = parts[..] {
            return server.serve_viewer(&arrival, slug).await;
        }
        // The viewer page's own bundle, and pdf.js's worker beside it. Keep
        // these same-origin assets reachable here as well as on the reader's
        // host. They are the same digest-named, immutable
        // shell files either way, they carry no identity, and nothing else in
        // the shell is served from this origin.
        if path.starts_with("/assets/") {
            if let Some(asset) = server.shell.get(&path) {
                let mut response = write_asset(asset, request.headers());
                privacy_headers(&mut response);
                return response;
            }
            return plain(404, "not found");
        }
        if path == "/frame.js" {
            if let Some(asset) = server.shell.get("/frame.js") {
                let mut response = Response::new(Body::from(asset.body.clone()));
                set(&mut response, "content-type", asset.kind);
                privacy_headers(&mut response);
                // Unhashed, so it must be revalidated to match this deployment.
                set(&mut response, "cache-control", "no-cache");
                return response;
            }
        }
        return plain(404, "not found");
    }

    // --- signing in ------------------------------------------------------
    if path.starts_with("/auth/")
        || path == "/api/me"
        || path == "/api/auth/config"
        || path.starts_with("/api/auth/device")
        || path == "/api/auth/desktop/attempt"
        || path == "/api/config"
    {
        // The terminal flow's POSTs are split off here: they are the only
        // sign-in routes with a body, and reading one consumes the request
        // that every other route below still needs whole.
        // The desktop app's attempt is split off here too: it carries a
        // challenge in its body, which handle_auth never sees.
        let desktop_attempt = path == "/api/auth/desktop/attempt";
        if method == Method::POST && (path.starts_with("/api/auth/device") || desktop_attempt) {
            let headers = request.headers().clone();
            let Ok(body) = to_bytes(request.into_body(), 1 << 14).await else {
                return write_json(413, &json!({"error": "that is too much body for a code"}));
            };
            if desktop_attempt {
                return server.desktop_attempt(&headers, &arrival, &body);
            }
            let source = librepaper_room::room::rate_key(&client_address(
                peer,
                &headers,
                &server.config.cost.trusted_proxies,
            ));
            return server
                .handle_device(&path, &headers, &arrival, &body, &source)
                .await;
        }
        if let Some(response) = server
            .handle_auth(
                &method,
                &path,
                request.headers(),
                request.uri().query(),
                &arrival,
            )
            .await
        {
            return response;
        }
    }

    // A caller that deliberately supplied authentication is never silently
    // treated as anonymous on document APIs. In particular, a temporarily
    // busy catalogue is retryable rather than indistinguishable from a
    // private/missing document.
    if (path.starts_with("/api/") || path.starts_with("/ws/")) && !path.starts_with("/api/auth/") {
        if let Some(response) = authentication_refusal(&server, &context, request.headers()).await {
            return response;
        }
    }

    // --- live comment channel --------------------------------------------
    if let ["ws", slug] = parts[..] {
        if !server.valid_slug(slug) {
            return plain(400, "bad slug");
        }
        return server
            .clone()
            .handle_socket(request, peer, &arrival, slug)
            .await;
    }

    // Stable, shareable URL: the document's own shell, on the origin that
    // serves documents. There is one version, so there is no digest in it.
    if let ["raw", slug] = parts[..] {
        if !server.valid_slug(slug) {
            return plain(404, "not found");
        }
        return redirect(&format!("{}/raw/{slug}/", arrival.docs_origin()));
    }

    // The demo project behind /try. The browser reads it for the documents
    // origin that its preview frames load from. Nothing is stored.
    if path == "/api/try" && matches!(method, Method::GET | Method::HEAD) {
        let mut response = write_json(
            200,
            &json!({
                "slug": "try-librepaper",
                "title": "Try LibrePaper",
                "role": "editor",
                "can_edit": true,
                "can_moderate": false,
                "can_share": false,
                "can_see_sharing": false,
                "demo": true,
                "docs_origin": arrival.docs_origin(),
                "renderers": server.renderers(),
                "source_format": "typst",
            }),
        );
        set(&mut response, "cache-control", "no-store");
        return response;
    }

    // Public, fixed documentation assets linked by the README. Keep this
    // allowlist compile-time embedded; no request may turn it into an arbitrary
    // filesystem read.
    if matches!(method, Method::GET | Method::HEAD) {
        if let Some(body) = bundled_documentation(&path) {
            let mut response = Response::new(if method == Method::HEAD {
                Body::empty()
            } else {
                Body::from(body)
            });
            set(&mut response, "content-type", "text/plain; charset=utf-8");
            set(&mut response, "cache-control", "no-store");
            privacy_headers(&mut response);
            return response;
        }
    }

    // The manual moved to the static site at librepaper.org: it is no longer
    // embedded here, and a deployment does not carry a copy of it. Links to
    // the old address are years old in some cases, so they still work -- they
    // just leave for the site that now holds the text.
    if path == "/documentation" {
        return redirect(DOCUMENTATION);
    }

    // --- the shell -------------------------------------------------------
    let mut page = path.clone();
    let mut keyed = false;
    if !server.shell.contains_key(&page) {
        keyed = matches!(parts[..], ["docs", _, _]);
        let docs_slug = match parts[..] {
            ["docs", slug] => Some(slug),
            ["docs", slug, key] if valid_path_link_key(key) => Some(slug),
            _ => None,
        };
        if let Some(slug) = docs_slug {
            // A link cannot be checked on this navigation, whether its key is in
            // the path or the fragment. Serve the same shell for every valid slug;
            // the API resolves access.
            if !server.valid_slug(slug) {
                return server.not_found(request.headers());
            }
            page = "/reader.html".to_string();
        } else if path == "/try" {
            // The demo reader. Its project comes from /api/try, not the URL.
            page = "/reader.html".to_string();
        } else if path == "/" {
            page = "/index.html".to_string();
        }
    }
    if let Some(asset) = server.shell.get(&page) {
        let mut response = write_asset(asset, request.headers());
        // The URL carries a link key, and a browser's HTTP cache outlives sign-out.
        if keyed {
            set(&mut response, "cache-control", "private, no-store");
        }
        server.issue_visitor(request.headers(), &arrival, asset, &mut response);
        return response;
    }
    server.not_found(request.headers())
}

/// Appends the in-frame half of the reader to a document. The stored bytes are
/// never modified; the script is added on the way out, and told which origin
/// to talk back to. Before </body> if there is one, so the document has parsed
/// by the time the frame script runs; appended otherwise.
pub fn with_frame(document: &[u8], reader: &str) -> Vec<u8> {
    let tag = format!(
        "<script src=\"/frame.js?reader={}\"></script>",
        url_escape(reader)
    )
    .into_bytes();
    let lower = document.to_ascii_lowercase();
    let mut out = Vec::with_capacity(document.len() + tag.len());
    match rfind(&lower, b"</body>") {
        Some(at) => {
            out.extend_from_slice(&document[..at]);
            out.extend_from_slice(&tag);
            out.extend_from_slice(&document[at..]);
        }
        None => {
            out.extend_from_slice(document);
            out.extend_from_slice(&tag);
        }
    }
    out
}

pub(super) fn rfind(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .rposition(|window| window == needle)
}

/// The page size and keyset cursor a listing request asks for. A missing or
/// malformed limit is 200, which is also the most a page holds.
fn listing_page(query: Option<&str>) -> (u32, Option<ListingCursor>) {
    let query: HashMap<String, String> = query
        .map(|raw| {
            url::form_urlencoded::parse(raw.as_bytes())
                .into_owned()
                .collect()
        })
        .unwrap_or_default();
    let limit = pages::clamp_limit(query.get("limit").map(String::as_str), 200, 200);
    let cursor = ListingCursor::from_query(|name| query.get(name).map(String::as_str));
    (limit, cursor)
}

impl Server {
    /// Which formats this deployment can render again in a reader, and so
    /// offer an editor for. The compiled-in ones come from the build; `latex`
    /// is the one that depends on the deployment rather than on the binary,
    /// because the compiler is not in the binary at all -- it is under `assets.mirror`,
    /// and a deployment without a mirror has nowhere to send a browser for it.
    pub fn renderers(&self) -> Vec<String> {
        let mut list = renderers();
        if self.latex.is_some() {
            list.push("latex".to_string());
        }
        list
    }

    /// The shared slug syntax first, then the deployment's own pattern on top.
    pub(super) fn valid_slug(&self, slug: &str) -> bool {
        slug.parse::<librepaper_base::ids::Slug>().is_ok()
            && slug_pattern(&self.config).is_match(slug)
    }

    /// Answers a browser asking for a page with the 404 page, and anything
    /// else -- a fetch, a script, an image -- with the plain line it can
    /// actually use. Both carry the 404 status; only the shape differs.
    pub(super) fn not_found(&self, headers: &HeaderMap) -> Reply {
        let accepts_html = header_of(headers, "accept").is_some_and(|a| a.contains("text/html"));
        match self.shell.get("/404.html") {
            Some(asset) if accepts_html => {
                let mut response = Response::new(Body::from(asset.body.clone()));
                *response.status_mut() = StatusCode::NOT_FOUND;
                set(&mut response, "content-type", asset.kind);
                // A link that is dead now may resolve after the next publish,
                // so this answer is never the one a cache should keep.
                set(&mut response, "cache-control", "no-store");
                response
            }
            _ => plain(404, "not found"),
        }
    }

    /// An empty page with the agent in it, on the documents origin. The reader
    /// joins the session, renders the text with the engine, and sends the page
    /// in with the `preview` message the editor already uses on every
    /// keystroke; this is the frame that receives it.
    ///
    /// The frame and its origin stay what they were: it is what confines a
    /// document that turns out to be hostile, and the agent is still the only
    /// thing on either side that touches the DOM. What changed is where the
    /// HTML comes from.
    pub(super) async fn serve_shell(
        &self,
        arrival: &Arrival,
        slug: &str,
        _query: Option<&str>,
    ) -> Reply {
        if !self.valid_slug(slug) {
            return plain(404, "not found");
        }
        match self.store.catalog.project_is_hidden_by_slug(slug).await {
            Ok(false) => {}
            Ok(true) => return plain(404, "not found"),
            Err(error) => {
                tracing::warn!("could not check moderation state for {slug}: {error}");
                return plain(503, "catalogue temporarily unavailable");
            }
        }
        let reader = arrival.reader_origin();
        // A document whose format is `html` is sent as it is. It has to be:
        // its renderer is the identity, and a notebook or a Quarto page
        // carries scripts of its own -- a chart, a map -- which the `preview`
        // channel cannot run, because that path sets innerHTML. So this one
        // format is served as the page it is, with the agent added, and a
        // reader sees an edit to it on their next load rather than as it is
        // typed. Every other format is rendered by the browser into the empty
        // shell below.
        //
        // The shell contains no project bytes. It is intentionally available
        // before a document exists so editors keep their local preview;
        // reader display bytes come from the projection instead (§2.2).
        let empty =
            b"<!doctype html><html><head><meta charset=\"utf-8\"></head><body></body></html>"
                .to_vec();
        // The document origin has no project access. It may serve the isolated
        // shell, but never turns a slug into the live source tree. Published
        // bytes have their own capability and current-manifest checks.
        let page = empty;
        let mut response = Response::new(Body::from(with_frame(&page, &reader)));
        set(&mut response, "content-type", "text/html; charset=utf-8");
        set(
            &mut response,
            "content-security-policy",
            &format!(
                "default-src 'self' data: blob: https:; \
                 script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: https:; \
                 style-src 'self' 'unsafe-inline' data: blob: https:; \
                 frame-ancestors {reader}; form-action 'none'; base-uri 'none'"
            ),
        );
        set(&mut response, "x-content-type-options", "nosniff");
        privacy_headers(&mut response);
        // The shell is the same bytes for every document and every version of
        // it, but it is served under the document's own path and a stale copy
        // would outlive a change to the agent.
        set(&mut response, "cache-control", "no-store");
        response
    }

    /// The same frame, for a document that is a PDF.
    ///
    /// A paged document has no HTML to paint, so the empty shell above is the
    /// wrong page for it: what arrives over the channel is PDF bytes, and
    /// something on this origin has to draw them. That something is
    /// `web/viewer.html`, a pdf.js viewer served from the shell, and this
    /// route is `serve_shell` with that page in place of the empty one --
    /// same CSP, same `frame-ancestors`, same privacy headers, same agent,
    /// same `no-store`.
    ///
    /// It serves no document bytes, so it has nothing to withhold and asks
    /// for no token: the pages come from the reader, over the channel that
    /// does carry an identity.
    pub(super) async fn serve_viewer(&self, arrival: &Arrival, slug: &str) -> Reply {
        if !self.valid_slug(slug) {
            return plain(404, "not found");
        }
        let Some(asset) = self.shell.get("/viewer.html") else {
            return plain(404, "not found");
        };
        let reader = arrival.reader_origin();
        let mut response = Response::new(Body::from(with_frame(&asset.body, &reader)));
        set(&mut response, "content-type", "text/html; charset=utf-8");
        set(
            &mut response,
            "content-security-policy",
            &format!(
                "default-src 'self' data: blob: https:; \
                 script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: https:; \
                 style-src 'self' 'unsafe-inline' data: https:; \
                 frame-ancestors {reader}; form-action 'none'; base-uri 'none'"
            ),
        );
        set(&mut response, "x-content-type-options", "nosniff");
        privacy_headers(&mut response);
        // As for the shell: the same bytes for every document, but served
        // under the document's own path, and a stale copy would outlive a
        // change to the agent or to the viewer.
        set(&mut response, "cache-control", "no-store");
        response
    }
}

/// The policy every rendered document uses. One policy, the same for
/// every document and every reader, because a policy a reader can switch is a
/// policy nobody can reason about and a response nobody can cache.
///
/// The current rule allows document code, same-origin assets and HTTPS
/// resources. A stricter external-script policy requires separate renderer
/// compatibility work.
///
/// `'unsafe-inline'` and `'unsafe-eval'` stay, and they cost nothing here. They
/// are dangerous on a page that mixes trusted markup with untrusted input,
/// because they let injected script run with the page's authority. A rendered
/// document has no such mixture. It is untrusted in its entirety and sealed in
/// its own origin, so its inline script *is* the document; refusing it would
/// break most Quarto and pandoc output to protect nothing.
///
/// HTTPS script sources are currently allowed for renderer and CDN
/// compatibility. This lets a document load code controlled by a second party
/// at read time, which may change after publication or be compromised. `data:`
/// and `blob:` remain for document-generated resources.
///
/// Images, fonts, styles and network connections deliberately still reach the
/// open web. A document can therefore still tell its author who opened it and
/// when. That is a known and accepted leak, written down in `docs/privacy.md`
/// rather than engineered away, and it is why an author who needs a reader to
/// stay anonymous cannot get that from this policy.
/// The policy the two document routes above actually send, read back off
/// their own responses.
///
/// There used to be a `document_policy` helper here that no route called,
/// tested on its own. It had drifted: it refused `https:` in `script-src`
/// while both routes allow it, so the test described a deployment that does
/// not exist. A policy is a property of a response, so these read the header off
/// one.
///
/// Nothing here changes what is served. Where the served policy and the
/// prose above it disagree, these assert the served one and say so: moving
/// the production policy is a separate decision that has to be taken against
/// the renderer's actual loading requirements, not smuggled in under a test.
#[cfg(test)]
mod served_policy_tests {
    use super::*;

    async fn deployment() -> Option<(Server, Arrival)> {
        let url = std::env::var("LIBREPAPER_TEST_POSTGRES_URL")
            .expect("set LIBREPAPER_TEST_POSTGRES_URL to a disposable PostgreSQL database; run with --test-threads=1");
        let catalog = Arc::new(
            librepaper_engine::storage::postgres::PostgresCatalog::connect(
                librepaper_engine::storage::postgres::PostgresOptions::new(url),
            )
            .await
            .unwrap(),
        );
        catalog.migrate().await.unwrap();
        let objects = Box::leak(Box::new(tempfile::tempdir().unwrap()));
        let blobs: Arc<dyn librepaper_engine::storage::blob::BlobStore> = Arc::new(
            librepaper_engine::storage::blob::FsStore::new(objects.path(), false),
        );
        let config = Arc::new(Configuration::default());
        let registry = librepaper_engine::log::Registry::new(
            catalog.clone(),
            blobs.clone(),
            config.clone(),
            "policy".into(),
        );
        let rooms = librepaper_room::room::Rooms::new(
            catalog.clone(),
            blobs.clone(),
            config.clone(),
            registry.clone(),
        );
        let (_worker, background) = librepaper_engine::storage::worker::Worker::new(
            catalog.clone(),
            blobs.clone(),
            registry.clone(),
            config.clone(),
        );
        let store = librepaper_engine::storage::store::Store::open_with_catalog(
            blobs.clone(),
            config.clone(),
            catalog.clone(),
            registry.clone(),
        );
        // The viewer route serves a real shell file, so the map has to hold
        // one or the route answers 404 before it ever sets a header.
        let mut shell = HashMap::new();
        shell.insert(
            "/viewer.html".to_string(),
            ShellFile {
                kind: "text/html; charset=utf-8",
                body: axum::body::Bytes::from_static(b"<!doctype html><body>viewer</body>"),
                brotli: None,
                immutable: false,
            },
        );
        let server = Server::new(
            store,
            rooms,
            background,
            shell,
            GithubApp::default(),
            vec![0u8; 32],
            config,
            Policy::allowing("github", &["owner"]),
            Policy::allowing("github", &["owner"]),
            Policy::allowing("github", &["owner"]),
            Policy::default(),
        );
        let origins =
            crate::server::origins::Origins::configure("https://paper.example", None).unwrap();
        let arrival = origins
            .resolve("docs.paper.example")
            .expect("the document origin answers on its own name");
        Some((server, arrival))
    }

    fn policy(response: &Reply) -> String {
        response
            .headers()
            .get("content-security-policy")
            .expect("every document response carries a policy")
            .to_str()
            .expect("the policy is ASCII")
            .to_string()
    }

    fn directive<'a>(policy: &'a str, name: &str) -> &'a str {
        policy
            .split("; ")
            .find(|part| part.starts_with(&format!("{name} ")))
            .unwrap_or_else(|| panic!("the policy names {name}: {policy}"))
    }

    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL; run with --test-threads=1"]
    async fn both_document_routes_send_the_policy_they_are_supposed_to() {
        let Some((server, arrival)) = deployment().await else {
            return;
        };
        let responses = [
            ("shell", server.serve_shell(&arrival, "a-paper", None).await),
            ("viewer", server.serve_viewer(&arrival, "a-paper").await),
        ];
        for (route, response) in &responses {
            assert_eq!(response.status(), 200, "{route} must answer");
            let policy = policy(response);

            // The frame is named by the reader origin, and the classic
            // paths stay shut. This is the part the frame's isolation rests
            // on: only the reader may embed a document.
            assert!(
                policy.contains("frame-ancestors https://paper.example"),
                "{route}: {policy}"
            );
            assert!(policy.contains("form-action 'none'"), "{route}: {policy}");
            assert!(policy.contains("base-uri 'none'"), "{route}: {policy}");

            // A document runs its own code, in every form it can write it.
            let script = directive(&policy, "script-src");
            for own in [
                "'self'",
                "'unsafe-inline'",
                "'unsafe-eval'",
                "data:",
                "blob:",
            ] {
                assert!(script.contains(own), "{route}: {script}");
            }
            // And, as actually deployed, from another host as well. The
            // prose on these routes argues for refusing that; the routes do
            // not. Asserted as it stands so the gap is visible and closing
            // it is a deliberate change with a failing test to update,
            // rather than something a reader of the comment assumes is
            // already true.
            assert!(
                script.contains("https:"),
                "{route}: script-src no longer admits another host. That is very likely an \
                 improvement, but it is a production policy change: check the renderer's own \
                 loading requirements, then update this assertion: {script}"
            );

            // The accepted leak: images, fonts, styles and connections
            // still reach the open web, so a document can tell its author
            // who opened it. Written down in docs/privacy.md rather than
            // engineered away.
            assert!(
                policy.contains("default-src 'self' data: blob: https:"),
                "{route}: {policy}"
            );
            assert!(!policy.contains("connect-src"), "{route}: {policy}");
            assert!(!policy.contains("img-src"), "{route}: {policy}");

            // The other headers the frame depends on, from the same
            // response rather than from a helper beside it.
            assert_eq!(
                response.headers().get("x-content-type-options").unwrap(),
                "nosniff",
                "{route}",
            );
            assert_eq!(
                response.headers().get("cache-control").unwrap(),
                "no-store",
                "{route}",
            );
            assert_eq!(
                response.headers().get("referrer-policy").unwrap(),
                "no-referrer",
                "{route}",
            );
        }

        // The one place the two policies really do differ, asserted rather
        // than left to be discovered: the viewer's style-src has no `blob:`.
        assert!(directive(&policy(&responses[0].1), "style-src").contains("blob:"));
        assert!(!directive(&policy(&responses[1].1), "style-src").contains("blob:"));
    }
}

#[cfg(test)]
mod frame_agent_tests {
    use super::with_frame;

    #[test]
    fn injected_frame_runs_as_a_classic_bundle() {
        let page = with_frame(
            b"<!doctype html><body>preview</body>",
            "http://localhost:8081",
        );
        let page = String::from_utf8(page).unwrap();
        assert!(page.contains(
            "<script src=\"/frame.js?reader=http%3A%2F%2Flocalhost%3A8081\"></script></body>"
        ));
    }
}

impl Server {
    /// `POST /api/account/erase`.
    ///
    /// Moved out of `dispatch` with the listing and the document detail
    /// below: `api_router` is where ordinary API dispatch lives, and a
    /// second place for it meant a second copy of the docs-host restriction
    /// and the authentication gate, which `api_guard` already applies to
    /// everything the router carries.
    pub(super) async fn handle_account_erase(
        &self,
        headers: &HeaderMap,
        context: &RequestContext,
    ) -> Reply {
        let arrival = &context.arrival;
        if cross_site_refused(headers, arrival) {
            return write_json(403, &cross_site_refusal());
        }
        if Server::is_automation(headers) {
            return write_json(
                403,
                &json!({"error": "account erasure is unavailable in automation mode"}),
            );
        }
        let identity = context.identity();
        if !identity.is_signed_in() {
            return write_json(401, &json!({"error": "sign in to erase this account"}));
        }
        if !self.provider_configured(&identity) {
            return write_json(
                401,
                &json!({"error": "authentication provider is not configured"}),
            );
        }
        let Ok(account_id) = uuid::Uuid::parse_str(&identity.id) else {
            return write_json(409, &json!({"error":"invalid account identity"}));
        };
        if let Err(error) = self.erase_account(account_id).await {
            return write_json(409, &json!({"error": error.to_string()}));
        }
        write_json(202, &json!({"status": "erasing"}))
    }

    /// Starts erasing one account, for the Settings button and for the inactivity sweep alike.
    pub(crate) async fn erase_account(
        &self,
        account_id: uuid::Uuid,
    ) -> Result<(), librepaper_engine::storage::postgres::Error> {
        self.store
            .catalog
            .begin_account_erasure(account_id, time::Duration::days(7))
            .await?;
        // The account row now says `erasing` and its documents say
        // `deleting`, which is durable and enough on its own: the worker's
        // startup scan reads both. This only saves the person waiting for a
        // restart. A refused wake-up is folded into the rescan bit, so
        // nothing here can lose the work either.
        self.background
            .ask(librepaper_engine::storage::worker::Task::EraseAccount {
                account: account_id,
                after: uuid::Uuid::nil(),
            });
        self.reauthorize_all().await;
        self.rooms
            .erase_author_from_caches(&account_id.to_string())
            .await;
        Ok(())
    }

    /// Erases the accounts that have not signed in for `after` seconds. Returns how many it started.
    pub(crate) async fn erase_inactive_accounts(&self, now: i64, after: i64) -> usize {
        let Ok(cutoff) = time::OffsetDateTime::from_unix_timestamp(now - after) else {
            tracing::warn!("could not work out the inactivity cutoff");
            return 0;
        };
        // One page per pass is deliberate: the janitor runs hourly, so a backlog drains 500 an hour.
        let ids = match self.store.catalog.inactive_accounts(cutoff, 500).await {
            Ok(ids) => ids,
            Err(error) => {
                tracing::warn!("could not list inactive accounts: {error}");
                return 0;
            }
        };
        let mut count = 0;
        for id in ids {
            match self.erase_account(id).await {
                Ok(()) => count += 1,
                Err(error) => tracing::warn!("could not erase inactive account {id}: {error}"),
            }
        }
        if count > 0 {
            tracing::info!(
                "erased {count} accounts with no sign-in for {}",
                librepaper_document::document::retention::describe_seconds(after)
            );
        }
        count
    }

    /// `GET`/`POST /api/list`.
    pub(super) async fn handle_list(
        &self,
        headers: &HeaderMap,
        context: &RequestContext,
        query: Option<&str>,
    ) -> Reply {
        let arrival = &context.arrival;
        if cross_site_refused(headers, arrival) {
            return write_json(403, &cross_site_refusal());
        }
        let who = match self.signed_in_in(headers, context).await {
            Ok(who) => who,
            Err(response) => return response,
        };
        let (listing_limit, listing_cursor) = listing_page(query);
        let listing_cursor = listing_cursor
            .as_ref()
            .map(|cursor| (cursor.after_updated.as_str(), cursor.after_slug.as_str()));
        let (entries, has_more) = match self
            .store
            .visible_page_with_options(
                (!who.id.is_empty()).then_some(who.id.as_str()),
                listing_cursor,
                listing_limit,
                false,
            )
            .await
        {
            Ok(page) => page,
            Err(error) => {
                tracing::warn!("could not query document listing: {error}");
                return write_json(503, &json!({"error": "catalogue temporarily unavailable"}));
            }
        };
        // What this caller has done with each of these documents. Fetched
        // beside the listing rather than joined into it, so a mark can never
        // widen what the listing returns: the rows are chosen by what the
        // caller may see, and only then decorated with what they did. Tags
        // are fetched the same way, and so is the caller's whole tag list.
        let marks = if who.id.is_empty() {
            Default::default()
        } else {
            self.store
                .marks_for(&who.id, &entries)
                .await
                .unwrap_or_default()
        };
        let (tag_ids, account_tags) = if who.id.is_empty() {
            Default::default()
        } else {
            (
                self.store
                    .tags_for(&who.id, &entries)
                    .await
                    .unwrap_or_default(),
                self.store.list_tags(&who.id).await.unwrap_or_default(),
            )
        };
        // How many comments and how many files, for the whole page at once.
        // This is what the landing page used to ask for a project at a time.
        let counts = self.store.counts_for(&entries).await.unwrap_or_default();
        let documents: Vec<Value> = entries
            .iter()
            .map(|entry| {
                let mut row = self.listing_row(entry, &who);
                let (opened, shared_hidden) = marks.get(&entry.slug).cloned().unwrap_or_default();
                row["opened_at"] = json!(opened);
                row["shared_hidden"] = json!(shared_hidden);
                row["tags"] = json!(tag_ids.get(&entry.slug).cloned().unwrap_or_default());
                let (comments, open, files) =
                    counts.get(&entry.slug).copied().unwrap_or((0, 0, None));
                row["comments"] = json!(comments);
                row["open_comments"] = json!(open);
                row["files"] = json!(files);
                row
            })
            .collect();
        let mut body = json!({"documents": documents, "tags": account_tags});
        if has_more {
            if let Some(last) = entries.last() {
                body["next_cursor"] = ListingCursor {
                    after_updated: last.updated_at.clone(),
                    after_slug: last.slug.clone(),
                }
                .to_json();
            }
        }
        write_json(200, &body)
    }

    /// `GET /api/backup/projects`: every project this signed-in account can
    /// read, independent of whether its account may publish new projects.
    /// The native companion uses this listing for account-scoped backups.
    /// `sha` is the log sequence: it changes exactly when the source does,
    /// and the companion skips unchanged projects on it.
    pub(super) async fn handle_backup_projects(
        &self,
        headers: &HeaderMap,
        context: &RequestContext,
        query: Option<&str>,
    ) -> Reply {
        if Self::is_automation(headers) {
            return write_json(
                403,
                &json!({"error": "automation mode cannot list projects"}),
            );
        }
        let arrival = &context.arrival;
        if cross_site_refused(headers, arrival) {
            return write_json(403, &cross_site_refusal());
        }
        let identity = context.identity();
        let account_id = match uuid::Uuid::parse_str(&identity.id) {
            Ok(account_id) => account_id.to_string(),
            Err(_) => {
                return write_json(401, &json!({"error": "sign in to list backup projects"}));
            }
        };
        let (listing_limit, listing_cursor) = listing_page(query);
        let listing_cursor = listing_cursor
            .as_ref()
            .map(|cursor| (cursor.after_updated.as_str(), cursor.after_slug.as_str()));
        let (entries, has_more) = match self
            .store
            .visible_page_with_options(Some(&account_id), listing_cursor, listing_limit, true)
            .await
        {
            Ok(page) => page,
            Err(error) => {
                tracing::warn!("could not query backup project listing: {error}");
                return write_json(503, &json!({"error": "catalogue temporarily unavailable"}));
            }
        };
        let documents: Vec<Value> = entries
            .iter()
            .map(|entry| {
                json!({
                    "slug": entry.slug,
                    "title": entry.title,
                    "updated_at": entry.updated_at,
                    "sha": entry.sha,
                })
            })
            .collect();
        let mut body = json!({"documents": documents});
        if has_more {
            if let Some(last) = entries.last() {
                body["next_cursor"] = ListingCursor {
                    after_updated: last.updated_at.clone(),
                    after_slug: last.slug.clone(),
                }
                .to_json();
            }
        }
        write_json(200, &body)
    }

    /// `GET /api/documents/{slug}`: everything the reader needs to draw a
    /// document it has just been pointed at.
    pub(super) async fn handle_document_detail(
        &self,
        headers: &HeaderMap,
        context: &RequestContext,
        slug: &str,
        query: Option<&str>,
    ) -> Reply {
        let wants_files = query.is_some_and(|q| {
            url::form_urlencoded::parse(q.as_bytes())
                .any(|(key, value)| key == "files" && value == "1")
        });
        let arrival = &context.arrival;
        let entry = match self.checked_entry(slug).await {
            Ok(Some(entry)) => entry,
            Ok(None) => return write_json(404, &json!({"error": "not found"})),
            Err(response) => return response,
        };
        let who = self.viewer_as(&entry, context.identity(), headers, arrival, None);
        if self.needs_sign_in(&entry, &who) {
            return sign_in_to_read();
        }
        // A private document is not somebody else's to know exists, so a
        // stranger gets what a missing document gets. The reader page
        // turns that into "sign in, if this was shared with you".
        if !self.may_read(&entry, &who) {
            return write_json(404, &json!({"error": "not found"}));
        }
        let room = match self.rooms.get(slug).await {
            Ok(room) => room,
            Err(error) => {
                return write_json(503, &json!({"error": error.to_string(), "retryable": true}))
            }
        };
        let (total, open) = match room.counts().await {
            Ok(counts) => counts,
            Err(error) => {
                return write_json(
                    503,
                    &json!({"error": error.to_string(), "retryable": error.is_temporary()}),
                )
            }
        };
        let role = who.role;
        let caps = Capabilities::from(role);
        // Every path in the directory, for the landing page's search: a
        // project is found by the files in it as well as by its title.
        // Paths only -- the digests are the timeline's business. An
        // unreadable document still lists by title; it just has no
        // paths to search on until it is recovered (§9.3). The list is
        // built only on request, because building it decodes the whole
        // document, and every editor open used to pay that for a list
        // the editor never reads. The editor's own tree comes from the
        // CRDT session; only the landing page's search asks with
        // `files=1`.
        let files: Option<Vec<String>> = if caps.edit && wants_files {
            Some(
                room.projection()
                    .await
                    .map(|projected| projected.projection.files.keys().cloned().collect())
                    .unwrap_or_default(),
            )
        } else {
            None
        };
        let metadata = librepaper_document::results::document_metadata(&entry.source_format);
        // What the comment form would sign this caller's name as, if they
        // said something right now: the account name when there is one,
        // otherwise the pseudonym their visitor cookie earns them, or ""
        // when there is not even a cookie yet to key one on.
        let author_key = self.comment_author(headers, arrival, &who.id);
        let commenting_as = if who.id.is_signed_in() {
            who.id.name.clone()
        } else if author_key.is_empty() {
            String::new()
        } else {
            pseudonym_for(&author_key, slug)
        };
        // A signed-in caller who is not the owner and reached this
        // document on a live link is a guest of it: worth recording once,
        // so the owner's listing shows the document is pinned to them and
        // the role the link they came in on actually carries. Checked
        // against the copy already in hand first, so an open that is not
        // this caller's first never asks the store to write anything.
        let now = librepaper_base::util::now_unix();
        if who.id.is_signed_in()
            && !who.automation
            && !entry.owned_by(&who.id.id)
            && !entry.account_grants.contains_key(&who.id.id)
            && !entry
                .guests
                .iter()
                .any(|guest| guest.id == who.id.id && guest.link == who.link)
        {
            // Not a reason to refuse the document: the pin is bookkeeping
            // about the visit, and the visit itself is what matters.
            if let Some(source_link) = entry.live_link(&who.link, now) {
                let _ = self
                    .store
                    .pin_link_guest(slug, &who.id.id, &who.link, source_link.granted())
                    .await;
            }
        }
        // And what Recent is made of. Written here rather than asked for
        // by the reader, because this request *is* the open: a separate
        // call from the client would be a second round trip that says
        // something the server already watched happen, and one the reader
        // could forget to make on the paths that do not go through it.
        // Never a reason to refuse the document, like the pin above.
        if who.id.is_signed_in() {
            let _ = self.store.mark_opened(slug, &who.id.id).await;
        }
        let mut body = json!({
            "slug": entry.slug, "document_id": entry.storage_id, "title": entry.title,
            "created_at": entry.created_at, "updated_at": entry.updated_at,
            "comment_count": total, "open_count": open,
            // The highest role this caller holds, which is what the
            // reader derives every affordance from: the editor at
            // `editor` and above, the comment tools at `commenter` and
            // above. `can_edit` and `can_moderate` are the same answer
            // in the older shape, kept so a cached page still works.
            "role": role.as_str(),
            // What the comment form should sign this caller's remarks
            // as, computed the same way `apply_from` computes it, so
            // the name shown while typing is the name the comment
            // actually lands under.
            "commenting_as": commenting_as,
            // Whether the Share dialog is offered, and whether it is
            // the owner's to change. Somebody named on the document
            // sees who else is in the room; a reader who arrived by
            // link sees no Share button at all.
            // Only the owner ever sees the share route now, so this is
            // the same question `can_share` is: a named editor used
            // to see a read-only dialog, but the route that drew it is
            // 404 to anyone who is not the owner, and offering a
            // button to a route that refuses would be worse than not
            // offering one.
            "can_share": caps.share,
            "can_see_sharing": caps.share,
            // Whether this caller may replace the document, which is what
            // an editor does on save.
            "can_edit": caps.edit,
            // Where the reader should frame this document from, and the
            // only origin it will accept messages from.
            "docs_origin": arrival.docs_origin(),
            // Whether this caller may delete anyone's comment here, per
            // rule G.
            "can_moderate": caps.moderate,
        });
        // What this caller's grant or link would give without the
        // deployment's limits, when that is more than they actually get, so
        // the page can say why an editor link opens as a suggester. A link
        // never raises past `Editor`, and an owner is not a granted rung.
        if !who.automation && who.token.is_none() {
            let unlimited = librepaper_base::role::Ceiling {
                comment: true,
                suggest: true,
                edit: true,
            };
            let granted = entry.role_of(&who.id.id, &who.link, unlimited, now);
            if granted > role && granted != Role::Owner {
                body["granted_role"] = json!(granted.as_str());
            }
        }
        // Paths and source format are project metadata. They are useful to
        // editors and local source rendering, but have no place in a
        // reader's response, which sees only the projection (§2.2).
        if caps.edit {
            body["sha"] = json!(entry.sha);
            body["execution_engine"] = json!(metadata.execution_engine);
            body["draft_format"] = json!(metadata.draft_format);
            body["renderers"] = json!(self.renderers());
            if let Some(files) = &files {
                body["files"] = json!(files);
            }
            body["source_format"] = json!(entry.source_format);
        }
        write_json(200, &body)
    }
}
