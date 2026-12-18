//! Origin admission and concurrency control. Mirror traffic never enters here.

use super::*;
use axum::body::HttpBody;

pub struct CostMeter {
    requests: Option<governor::DefaultKeyedRateLimiter<String>>,
    pub transfers: Arc<tokio::sync::Semaphore>,
    work: Arc<tokio::sync::Semaphore>,
    control_work: Arc<tokio::sync::Semaphore>,
    /// Comment actions spent this clock hour by links and agent tokens that
    /// carry their own hourly budget.
    pub comments: CommentBudgets,
}

/// Most callers whose hourly comment count is tracked at once. Only links
/// and tokens with a budget are ever counted, so this is far above any
/// honest deployment; past it new callers are refused rather than tracked.
const COMMENT_BUDGET_KEYS: usize = 65_536;

/// Comment actions per clock hour, keyed by link digest or `token:<id>`. A
/// fixed window: a key's count restarts when the hour changes. In memory
/// only, so a restart forgives the hour, the same as the other limiters here.
#[derive(Default)]
pub struct CommentBudgets {
    spent: std::sync::Mutex<HashMap<String, (i64, i64)>>,
}

impl CommentBudgets {
    /// Spends one action from `key`'s budget for `hour`, or returns false
    /// and spends nothing when `budget` actions are already used.
    pub fn take(&self, key: &str, budget: i64, hour: i64) -> bool {
        let mut spent = self.spent.lock().unwrap_or_else(|e| e.into_inner());
        if !spent.contains_key(key) && spent.len() >= COMMENT_BUDGET_KEYS {
            spent.retain(|_, (when, _)| *when >= hour);
            if spent.len() >= COMMENT_BUDGET_KEYS {
                return false;
            }
        }
        let entry = spent.entry(key.to_string()).or_insert((hour, 0));
        if entry.0 != hour {
            *entry = (hour, 0);
        }
        if entry.1 >= budget {
            return false;
        }
        entry.1 += 1;
        true
    }

    /// Returns one action spent in `hour`, for a command that then failed.
    pub fn refund(&self, key: &str, hour: i64) {
        let mut spent = self.spent.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((when, count)) = spent.get_mut(key) {
            if *when == hour && *count > 0 {
                *count -= 1;
            }
        }
    }

    /// Forgets the hours that have passed. Called from the one-second tick.
    pub fn housekeep(&self, hour: i64) {
        let mut spent = self.spent.lock().unwrap_or_else(|e| e.into_inner());
        spent.retain(|_, (when, _)| *when >= hour);
    }
}

/// One spent comment action, kept so a failed command can give it back.
pub(super) struct CommentCharge {
    key: String,
    hour: i64,
}

impl CostMeter {
    // This meter is soft admission control, not a durable ledger: the
    // request-rate buckets and concurrency permits it tracks are rebuilt
    // from nothing on every restart, which is fine because none of it is
    // worth a query on a clock to save.
    pub fn new(config: &Arc<Configuration>) -> Self {
        Self {
            transfers: Arc::new(tokio::sync::Semaphore::new(config.cost.artifact_transfers)),
            work: Arc::new(tokio::sync::Semaphore::new(config.cost.work_concurrency)),
            control_work: Arc::new(tokio::sync::Semaphore::new(16)),
            comments: CommentBudgets::default(),
            requests: std::num::NonZeroU32::new(
                u32::try_from(config.cost.requests_per_principal_minute).unwrap_or(u32::MAX),
            )
            .map(|per_minute| {
                governor::RateLimiter::keyed(governor::Quota::per_minute(per_minute))
            }),
        }
    }

    fn admit_request(&self, network: &str, principal: &str) -> bool {
        let key = if !principal.is_empty() {
            format!("p:{principal}")
        } else {
            format!("n:{network}")
        };
        match &self.requests {
            Some(requests) => requests.check_key(&key).is_ok(),
            None => false,
        }
    }

    /// Drops the principals whose allowance has refilled. They are
    /// indistinguishable from ones never seen, so this only frees memory and
    /// never shuts anyone out. Called from the server's one-second tick.
    pub fn housekeep(&self) {
        if let Some(requests) = &self.requests {
            requests.retain_recent();
        }
        self.comments
            .housekeep(librepaper_base::util::now_unix() / 3600);
    }
}

impl Server {
    /// Spends one comment action from the budget of the link or agent token
    /// this viewer arrived on. `Ok(None)` means the viewer has no budget and
    /// nothing was spent; `Ok(Some(charge))` must be handed back to
    /// [`Server::refund_comment`] if the command then fails; `Err` carries
    /// the refusal text and spent nothing.
    pub(super) fn spend_comment(&self, who: &Viewer) -> Result<Option<CommentCharge>, String> {
        let Some(budget) = who.comment_budget else {
            return Ok(None);
        };
        let key = if who.token.is_some() {
            who.principal_key()
        } else {
            who.link.clone()
        };
        if key.is_empty() {
            return Ok(None);
        }
        let hour = librepaper_base::util::now_unix() / 3600;
        if self.cost.comments.take(&key, budget, hour) {
            Ok(Some(CommentCharge { key, hour }))
        } else {
            let what = if who.token.is_some() { "token" } else { "link" };
            Err(format!(
                "this {what} has used its comment budget for this hour"
            ))
        }
    }

    pub(super) fn refund_comment(&self, charge: Option<CommentCharge>) {
        if let Some(charge) = charge {
            self.cost.comments.refund(&charge.key, charge.hour);
        }
    }

    /// The host measurements, with the disk figures taken from the filesystem
    /// the deployment directory lives on when this server knows it.
    async fn host_snapshot(&self) -> Value {
        let deployment = self.paths.as_ref().map(|paths| paths.deployment.clone());
        tokio::task::spawn_blocking(move || super::host_metrics::snapshot(deployment.as_deref()))
            .await
            .unwrap_or(Value::Null)
    }

    /// Lightweight metrics sample. Keep this separate from `/api/status`:
    /// that operator endpoint also asks the catalogue for a storage usage
    /// total, which is not suitable for a periodic scrape task.
    pub(crate) async fn metrics_snapshot(&self) -> Value {
        let mut snapshot = json!({});
        snapshot["rooms"] = self.rooms.cost_snapshot().await;
        snapshot["sockets"] = self.socket_budget.snapshot();
        snapshot["memory_budget"] = self.rooms.registry().budget().snapshot();
        snapshot["pending_budget"] = self.rooms.registry().pending().snapshot();
        snapshot["http_work"] = json!({
            "active": self.config.cost.work_concurrency - self.cost.work.available_permits(),
            "control_active": 16 - self.cost.control_work.available_permits(),
            "active_artifact_transfers": self.config.cost.artifact_transfers - self.cost.transfers.available_permits(),
        });
        snapshot["background"] = self.background.snapshot();
        snapshot["host"] = self.host_snapshot().await;
        snapshot["database"] = self.store.catalog.pool_snapshot();
        snapshot
    }

    /// Operator-only aggregate view. No raw account, document, or network keys.
    pub async fn cost_snapshot(&self) -> Value {
        let mut snapshot = json!({});
        snapshot["rooms"] = self.rooms.cost_snapshot().await;
        snapshot["sockets"] = self.socket_budget.snapshot();
        // §9.2's budget is the one resource that can refuse a read outright,
        // and until it was reported a deployment that thrashed -- every read
        // a rebuild because entries keep evicting one another -- looked from
        // outside exactly like one that never ran short.
        snapshot["memory_budget"] = self.rooms.registry().budget().snapshot();
        // The other half of the memory story, and the one a database
        // slowdown moves: unsaved source bytes, and the scratch that writes
        // them. Kept apart from `memory_budget` because they are different
        // pools with different rules -- decoded documents can be evicted to
        // make room and pending typing cannot.
        snapshot["pending_budget"] = self.rooms.registry().pending().snapshot();
        snapshot["filesystem"] = self
            .store
            .blobs
            .capacity_snapshot()
            .await
            .unwrap_or(Value::Null);
        snapshot["http_work"] = json!({"active":self.config.cost.work_concurrency-self.cost.work.available_permits(),"control_active":16-self.cost.control_work.available_permits(),"active_artifact_transfers":self.config.cost.artifact_transfers-self.cost.transfers.available_permits()});
        // The worker refuses rather than grows when either of its bounds is
        // reached, and hands the work back to a durable rescan. That is
        // invisible from outside unless it is counted here.
        snapshot["background"] = self.background.snapshot();
        snapshot["host"] = self.host_snapshot().await;
        // The one pool, and the three waits kept apart: this is the wait for
        // a connection, `http_work` above is the wait for an admission slot,
        // and neither is the query itself. REVIEW-BIG-IDEAS.md §2.1 asked
        // whether the configured connections suffice under the configured
        // work concurrency; unmeasured, the honest answer was "nobody knows".
        snapshot["database"] = self.store.catalog.pool_snapshot();
        snapshot["storage"] = match self.store.catalog.usage_bytes(None).await {
            Ok(bytes) => json!({"retained_bytes":bytes}),
            Err(_) => Value::Null,
        };
        snapshot
    }
}

/// How long a refused client is told to wait, in seconds. A concurrency
/// refusal clears within a second or two of a burst draining; a budget or
/// memory refusal is pacing over a minute or more.
fn refusal_wait(reason: &str) -> u64 {
    match reason {
        "transfer_concurrency" | "work_concurrency" => 1,
        _ => 60,
    }
}

pub(super) fn refusal(reason: &str, scope: &str) -> Reply {
    let wait = refusal_wait(reason);
    let mut response = write_json(
        429,
        &json!({"error":"deployment resource allowance exhausted", "reason":reason, "scope":scope, "retryable":true, "retry_after":wait}),
    );
    set(&mut response, "retry-after", &wait.to_string());
    set(&mut response, "cache-control", "no-store");
    response
}

/// Whether a request's bytes are relayed by this server, and so take a
/// transfer permit. Signed links and quota checks do no byte work.
fn transfer_path(path: &str) -> bool {
    if path.starts_with("/assets/") {
        return true;
    }
    path.starts_with("/api/")
        && path.contains("/assets/")
        && !path.ends_with("/link")
        && !path.ends_with("/assets/check")
}

/// How long a page may wait for one relayed file before it is refused. A
/// policy about how long a page may wait, not a guess at anybody's capacity.
/// The wait happens after the request budget has admitted the request, with
/// the work permit given back for its duration, so a waiting request holds
/// no work slot and nothing but its own task.
const TRANSFER_WAIT: Duration = Duration::from_secs(10);

/// Waits up to `wait` for a transfer permit, first come first served. `None`
/// means the deadline passed or the semaphore was closed.
async fn acquire_transfer(
    transfers: Arc<tokio::sync::Semaphore>,
    wait: Duration,
) -> Option<tokio::sync::OwnedSemaphorePermit> {
    match tokio::time::timeout(wait, transfers.acquire_owned()).await {
        Ok(Ok(permit)) => Some(permit),
        _ => None,
    }
}

fn control(path: &str, method: &Method) -> bool {
    path == "/health"
        || path == "/api/status"
        || path == "/api/config"
        || path == "/api/try"
        || path == "/api/me"
        || path.starts_with("/auth/")
        || path.starts_with("/api/auth/")
        || *method == Method::DELETE
}

fn loopback_origin(value: &str) -> bool {
    let Ok(url) = url::Url::parse(value) else {
        return false;
    };
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return false;
    }
    match url.host() {
        Some(url::Host::Domain(host)) => host.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => normalized_ip(IpAddr::V6(ip)).is_loopback(),
        None => false,
    }
}

fn direct_operator_request(peer: SocketAddr, headers: &HeaderMap) -> bool {
    normalized_ip(peer.ip()).is_loopback()
        && !["x-forwarded-for", "forwarded", "x-forwarded-host"]
            .iter()
            .any(|name| headers.contains_key(*name))
        && headers
            .get(header::HOST)
            .and_then(|h| h.to_str().ok())
            .is_some_and(|host| loopback_origin(&format!("http://{host}")))
        && headers
            .get(header::ORIGIN)
            .is_none_or(|h| h.to_str().is_ok_and(loopback_origin))
        && headers
            .get("sec-fetch-site")
            .is_none_or(|h| h == "same-origin" || h == "none")
}

/// A bounded description of the document operation, never the document key.
fn request_operation(path: &str, method: &str) -> &'static str {
    if path == "/api/account/upload-check" {
        return "upload_check";
    }
    if path == "/api/documents" && method == "POST" {
        return "document_upload";
    }
    if path.starts_with("/ws/") {
        return "websocket_handshake";
    }
    let Some(rest) = path.strip_prefix("/api/documents/") else {
        return "other";
    };
    let Some((_, tail)) = rest.split_once('/') else {
        return "document";
    };
    match tail.split('/').next().unwrap_or_default() {
        "assets" => {
            if tail.split('/').nth(1) == Some("check") {
                "document_assets_check"
            } else if method == "GET" {
                "document_assets_fetch"
            } else if method == "POST" || method == "PUT" {
                "document_assets_upload"
            } else {
                "document_assets"
            }
        }
        "project" => "document_project",
        "state" => "document_state",
        "snapshot" => "document_snapshot",
        "source" => "document_source",
        _ => "document",
    }
}

fn should_log_slow_request(status: u16, elapsed: Duration, route: &str) -> bool {
    status < 400 && elapsed >= Duration::from_secs(1) && route != "admin" && route != "health"
}

pub(super) async fn middleware(
    axum::extract::State(server): axum::extract::State<Arc<Server>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    request: Request<Body>,
    next: axum::middleware::Next,
) -> Reply {
    let started = std::time::Instant::now();
    let request_id = uuid::Uuid::now_v7();
    // The operator's page is labelled by the host it arrived on, whatever its
    // path, so the request series and the graphs can both leave it out.
    let host = origins::header(request.headers(), "host").unwrap_or_default();
    let route = if server.origins.is_admin_authority(&host) {
        "admin"
    } else {
        super::metrics::route_class(request.uri().path())
    };
    let method = super::metrics::method_class(request.method().as_str());
    let operation = request_operation(request.uri().path(), method);
    let mut response = middleware_inner(
        axum::extract::State(server.clone()),
        ConnectInfo(peer),
        request,
        next,
    )
    .await;
    server
        .metrics
        .record_middleware_result(route, method, response.status().as_u16(), started);
    // The id lets a user's diagnostics report point at this log line. The
    // lines use bounded route and operation labels, so no slug or key reaches the log.
    let elapsed = started.elapsed();
    if let Ok(value) = axum::http::HeaderValue::from_str(&request_id.to_string()) {
        response.headers_mut().insert("x-request-id", value);
    }
    let status = response.status().as_u16();
    if status >= 400 || should_log_slow_request(status, elapsed, route) {
        let message = if status >= 400 {
            "request failed"
        } else {
            "slow request"
        };
        tracing::info!(
            request_id = %request_id,
            method = %method,
            route = route,
            operation,
            status,
            ms = elapsed.as_millis() as u64,
            "{}", message
        );
    }
    response
}

#[cfg(test)]
mod slow_request_log_tests {
    use super::{request_operation, should_log_slow_request};
    use std::time::Duration;

    #[test]
    fn logs_successes_at_one_second_but_not_failures_or_operator_traffic() {
        assert!(!should_log_slow_request(
            200,
            Duration::from_millis(999),
            "api_documents"
        ));
        assert!(should_log_slow_request(
            200,
            Duration::from_secs(1),
            "api_documents"
        ));
        assert!(should_log_slow_request(
            399,
            Duration::from_secs(1),
            "api_documents"
        ));
        assert!(!should_log_slow_request(
            400,
            Duration::from_secs(1),
            "api_documents"
        ));
        assert!(!should_log_slow_request(
            200,
            Duration::from_secs(2),
            "admin"
        ));
        assert!(!should_log_slow_request(
            200,
            Duration::from_secs(2),
            "health"
        ));
    }

    #[test]
    fn operation_labels_are_fixed_and_document_actions_are_distinguished() {
        assert_eq!(
            request_operation("/api/documents", "POST"),
            "document_upload"
        );
        assert_eq!(
            request_operation("/api/account/upload-check", "POST"),
            "upload_check"
        );
        assert_eq!(
            request_operation("/api/documents/private/assets/check", "POST"),
            "document_assets_check"
        );
        assert_eq!(
            request_operation("/api/documents/private/assets/abc", "GET"),
            "document_assets_fetch"
        );
        assert_eq!(
            request_operation("/api/documents/private/assets", "PUT"),
            "document_assets_upload"
        );
        assert_eq!(
            request_operation("/api/documents/private/project", "PUT"),
            "document_project"
        );
        assert_eq!(
            request_operation("/api/documents/private/state", "GET"),
            "document_state"
        );
        assert_eq!(
            request_operation("/api/documents/private/snapshot", "GET"),
            "document_snapshot"
        );
        assert_eq!(
            request_operation("/api/documents/private/source", "GET"),
            "document_source"
        );
        assert_eq!(
            request_operation("/ws/private", "GET"),
            "websocket_handshake"
        );
        assert_eq!(
            request_operation("/api/documents/private/private-slug", "GET"),
            "document"
        );
    }
}

// Bound only the incoming stream. A timeout around the whole handler would
// also cancel legitimate work after the upload, including database writes.
// A short idle limit catches a stalled upload. The total deadline also bounds
// a trickle, allowing a minute of slack plus one second per 64 KiB.
const BODY_IDLE: Duration = Duration::from_secs(15);

async fn with_body_deadline<F, Fut>(request: Request<Body>, handle: F) -> Reply
where
    F: FnOnce(Request<Body>) -> Fut,
    Fut: std::future::Future<Output = Reply>,
{
    use std::sync::atomic::{AtomicBool, Ordering};
    use tokio::time::{timeout_at, Instant};

    if request.body().is_end_stream() {
        return handle(request).await;
    }
    let (parts, body) = request.into_parts();
    let length = body.size_hint().exact().unwrap_or_default();
    let allowance = (60 + length / (64 * 1024)).min(3600);
    let deadline = Instant::now() + Duration::from_secs(allowance);
    let expired = Arc::new(AtomicBool::new(false));
    let signal = expired.clone();
    let stream = futures_util::stream::try_unfold(body.into_data_stream(), move |mut data| {
        let signal = signal.clone();
        async move {
            let now = Instant::now();
            let expired = || {
                signal.store(true, Ordering::Relaxed);
                axum::Error::new(std::io::Error::from(std::io::ErrorKind::TimedOut))
            };
            if now >= deadline {
                return Err(expired());
            }
            let chunk = timeout_at(deadline.min(now + BODY_IDLE), data.next())
                .await
                .map_err(|_| expired())?;
            chunk.transpose().map(|bytes| bytes.map(|b| (b, data)))
        }
    });
    let response = handle(Request::from_parts(parts, Body::from_stream(stream))).await;
    if expired.load(Ordering::Relaxed) {
        plain(408, "request body timed out")
    } else {
        response
    }
}

async fn middleware_inner(
    axum::extract::State(server): axum::extract::State<Arc<Server>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    mut request: Request<Body>,
    next: axum::middleware::Next,
) -> Reply {
    let path = request.uri().path().to_string();
    let method = request.method().clone();
    let host = origins::header(request.headers(), "host").unwrap_or_default();
    // The reverse proxy asks whether we serve a hostname before obtaining a
    // certificate for it. This must be answered before the host check, because
    // the proxy addresses it with a Host header we do not serve. It arrives
    // with the internal authority, never the admin name, so on the admin host
    // the question is an ordinary request and waits for sign-in.
    if method == Method::GET && path == "/api/tls/ask" && !server.origins.is_admin_authority(&host)
    {
        let domain = request.uri().query().and_then(|q| {
            url::form_urlencoded::parse(q.as_bytes())
                .find(|(key, _)| key == "domain")
                .map(|(_, value)| value.into_owned())
        });
        match domain {
            Some(domain) if !domain.is_empty() && server.origins.ask(&domain) => {
                return plain(200, "served");
            }
            _ => {
                return plain(404, "not served");
            }
        }
    }
    // Before anything is reserved or read: this deployment answers on the two
    // origins it was configured with and on loopback, and on nothing else. A
    // request addressed elsewhere is a proxy rewriting `Host`, a stray DNS
    // record, or a visitor naming a host we do not serve, and answering it on
    // a guess is what collapses the boundary between reader and document.
    let Some(mut arrival) = server.origins.resolve(&host) else {
        return plain(421, "this host is not served by this deployment");
    };
    // Liveness stays independent of database and writer health. Readiness is
    // a bounded probe of the dedicated lease session and is intentionally not
    // charged to the ordinary request budget. The Docker healthcheck arrives
    // over loopback, never on the admin name, so nothing there is answered
    // before sign-in.
    let admin_side = arrival.side() == origins::Side::Admin;
    if path == "/health" && !admin_side {
        return write_json(200, &json!({"ok":true}));
    }
    if path == "/ready" && !admin_side {
        if method != Method::GET {
            return plain(405, "method not allowed");
        }
        let mut response = if server.check_ready().await {
            plain(200, "ready")
        } else {
            plain(503, "not ready")
        };
        set(&mut response, "cache-control", "no-store");
        return response;
    }
    // The lease verifier consumes a failed session. Once that happens this
    // process must stop admitting work and let its supervisor start a clean
    // process with a newly claimed lease.
    if server.writer_is_lost() {
        return plain(503, "writer ownership lost");
    }
    // Mutations must declare their length, because without one the only bound
    // would be a ceiling, and there is no ceiling any more. Four times the
    // declared length is reserved from the memory budget -- the same budget
    // decoded documents live in -- and released when the request ends. The
    // admin side reads at most a small moderation request, and only after the
    // sign-in, so it reserves nothing and is not refused before sign-in is
    // checked.
    let mutation = matches!(method, Method::POST | Method::PUT | Method::PATCH);
    let _incoming = if mutation && !admin_side {
        let Some(length) = request.body().size_hint().exact() else {
            return plain(411, "a mutation must declare its content length");
        };
        let reservation = length.saturating_mul(4);
        match server
            .rooms
            .registry()
            .budget()
            .reserve(
                reservation,
                librepaper_engine::log::sequencer::RESERVE_PATIENCE,
            )
            .await
        {
            Ok(r) => Some(r),
            Err(_) => {
                server.metrics.record_refusal("request_memory");
                return refusal("request_memory", "deployment");
            }
        }
    } else {
        None
    };
    // The work permit is taken first and held until the handler answers. A
    // relayed file that has to wait for a transfer permit gives it back for
    // the wait (see below), so the wait never holds a work slot.
    let is_control = control(&path, &method);
    let take_work = || {
        server
            .cost
            .work
            .clone()
            .try_acquire_owned()
            .ok()
            .or_else(|| {
                if is_control {
                    server.cost.control_work.clone().try_acquire_owned().ok()
                } else {
                    None
                }
            })
    };
    let mut _work = match take_work() {
        Some(permit) => Some(permit),
        None => {
            server.metrics.record_refusal("work_concurrency");
            return refusal("work_concurrency", "deployment");
        }
    };
    let network = client_network(&client_address(
        peer,
        request.headers(),
        &server.config.cost.trusted_proxies,
    ));
    // The operator's graphs page has its own origin and its own gate, and it
    // does nothing with application credentials: no app bearer, app cookie or
    // app session is read, so a delegated-agent scope check or a provider
    // verification cannot answer before sign-in does. It sits here, with the
    // work permit taken, and is charged the budget of an anonymous request from
    // this network, so a client probing it is bounded like every other
    // anonymous client. Nothing below runs for it.
    if admin_side {
        if !server.cost.admit_request(&network, "") {
            server.metrics.record_refusal("request_budget");
            return refusal("request_budget", "network");
        }
        return with_body_deadline(request, |req| super::graphs::routes::admin(&server, req)).await;
    }
    // An owner-issued agent token is refused everywhere by default. The two
    // document tool routes and the connector's `/mcp/<slug>` endpoint for the
    // token's own document are open to every token, and the routes a project
    // sync uses to a token with the Edit role, so a new route or the socket
    // answers 401 without anyone having to remember to list it.
    if let Some(token) = agent_token_bearer(request.headers()) {
        // With agents off, a token is refused on every route, its own included.
        if !server.agents {
            return write_json(403, &json!({"error": super::AGENTS_OFF}));
        }
        let admitted = match agent_token_route(&token, &path, &method) {
            Some(TokenRoute::Tools) => true,
            Some(TokenRoute::Sync) => match server.agent_token_edits(&token).await {
                Ok(edits) => edits,
                Err(_) => {
                    return write_json(
                        503,
                        &json!({"error": "authentication service temporarily unavailable"}),
                    )
                }
            },
            None => false,
        };
        if !admitted {
            let mut reply = write_json(
                401,
                &json!({"error": "an agent token works only on its document's tools (and its /mcp endpoint), and an Edit token also on its history, project, assets and source-change routes"}),
            );
            // A token for another project on a connector's `/mcp/<slug>` is
            // sent to that project's authorization server, as the handler
            // would have done for a missing one.
            if server.connectors_open() && !arrival.is_docs_host() {
                if let Some(slug) = path
                    .strip_prefix("/mcp/")
                    .filter(|slug| !slug.contains('/') && server.valid_slug(slug))
                {
                    set(
                        &mut reply,
                        "www-authenticate",
                        &super::mcp_http::mcp_challenge(&arrival.reader_origin(), slug),
                    );
                    set(&mut reply, "cache-control", "no-store");
                }
            }
            return reply;
        }
    }
    arrival.client_network.clone_from(&network);
    // Authenticate before request-budget admission so the budget can be
    // keyed on the authenticated principal rather than only the network.
    let authentication = server
        .authenticated_identity(request.headers(), &arrival)
        .await;
    let identity = authentication.clone().unwrap_or_default();
    let authorization = origins::header(request.headers(), "authorization");
    let delegated_agent = authorization
        .as_deref()
        .and_then(|value| value.strip_prefix("Bearer "))
        .is_some_and(|token| token.starts_with(librepaper_base::auth::AGENT_GRANT_PREFIX));
    // The desktop app's agent holds a delegated grant; off is off for it too.
    if delegated_agent && !server.agents {
        return write_json(403, &json!({"error": super::AGENTS_OFF}));
    }
    if delegated_agent && authentication.is_ok() && !agent_document_path(&server, &path) {
        return write_json(
            403,
            &json!({"error": "agent token is limited to its document"}),
        );
    }
    if !server.cost.admit_request(&network, &identity.id) {
        server.metrics.record_refusal("request_budget");
        let scope = if identity.id.is_empty() {
            "network"
        } else {
            "principal"
        };
        return refusal("request_budget", scope);
    }
    // A relayed file waits for a transfer permit only now, after the request
    // budget has counted it, so the budget bounds how many requests can wait.
    // The wait holds no work permit: the one taken above goes back for its
    // duration and is taken again afterwards. A waiting request holds nothing
    // but its own task. The transfer permit is held until the response body
    // has streamed.
    let permit = if transfer_path(&path) {
        _work = None;
        let Some(transfer) = acquire_transfer(server.cost.transfers.clone(), TRANSFER_WAIT).await
        else {
            server.metrics.record_refusal("transfer_concurrency");
            return refusal("transfer_concurrency", "deployment");
        };
        _work = match take_work() {
            Some(permit) => Some(permit),
            None => {
                server.metrics.record_refusal("work_concurrency");
                return refusal("work_concurrency", "deployment");
            }
        };
        Some(transfer)
    } else {
        None
    };
    request.extensions_mut().insert(RequestContext {
        arrival,
        peer,
        authentication: authentication.clone(),
    });
    let mut response = if path == "/api/status" {
        if !direct_operator_request(peer, request.headers()) {
            plain(403, "operator status requires a direct loopback connection")
        } else if method != Method::GET {
            plain(405, "method not allowed")
        } else {
            write_json(200, &server.cost_snapshot().await)
        }
    } else {
        with_body_deadline(request, |req| next.run(req)).await
    };
    if path.starts_with("/api/")
        || path.starts_with("/raw/")
        || path.starts_with("/pdf/")
        || path.starts_with("/auth/")
    {
        default_cache_control(&mut response);
    }
    match permit {
        Some(permit) => {
            let (parts, body) = response.into_parts();
            let stream = body.into_data_stream().map(move |item| {
                let _hold = &permit;
                item
            });
            Response::from_parts(parts, Body::from_stream(stream))
        }
        None => response,
    }
}

/// Marks a response `private, no-store` unless it is a validated one. A
/// handler that sets an `ETag` together with its own `Cache-Control`, as
/// `/project` does, keeps that policy so the browser can revalidate.
fn default_cache_control(response: &mut Reply) {
    let headers = response.headers();
    if headers.contains_key(header::ETAG) && headers.contains_key(header::CACHE_CONTROL) {
        return;
    }
    set(response, "cache-control", "private, no-store");
}

/// Which of its document's routes an `lpt_` token may be presented on, by
/// the role the route needs.
#[derive(Debug, PartialEq, Eq)]
enum TokenRoute {
    /// `GET /tools`, `POST /tools/{name}` and the connector's `/mcp/<slug>`:
    /// any token. The tools hold a token to its own role.
    Tools,
    /// What a project sync uses: the history list and versions, the project,
    /// the assets and source changes. Only a token with the Edit role.
    Sync,
}

/// The kind of route an `lpt_` token may be presented on for this request,
/// with the slug the token names, or nothing for a route it may not use.
fn agent_token_route(token: &str, path: &str, method: &Method) -> Option<TokenRoute> {
    let parsed = token.parse::<librepaper_base::ids::AgentToken>().ok()?;
    // The connector's JSON-RPC endpoint for the token's own project, any
    // method: the handler answers a wrong method itself, with the 405 the
    // streamable-HTTP transport asks for.
    if path.strip_prefix("/mcp/") == Some(parsed.slug.as_str()) {
        return Some(TokenRoute::Tools);
    }
    let rest = path
        .strip_prefix("/api/documents/")?
        .strip_prefix(parsed.slug.as_str())?;
    let one_segment = |name: &str| !name.is_empty() && !name.contains('/');
    match (method, rest) {
        (&Method::GET, "/tools") => Some(TokenRoute::Tools),
        (&Method::POST, rest) if rest.strip_prefix("/tools/").is_some_and(one_segment) => {
            Some(TokenRoute::Tools)
        }
        (&Method::GET, "/history" | "/project")
        | (&Method::PUT | &Method::POST, "/assets")
        | (&Method::POST, "/source-change") => Some(TokenRoute::Sync),
        (&Method::GET, rest) if rest.strip_prefix("/history/").is_some_and(one_segment) => {
            Some(TokenRoute::Sync)
        }
        (&Method::GET | &Method::HEAD, rest)
            if rest.strip_prefix("/assets/").is_some_and(one_segment) =>
        {
            Some(TokenRoute::Sync)
        }
        _ => None,
    }
}

fn agent_document_path(server: &Server, path: &str) -> bool {
    agent_document_slug(path).is_some_and(|slug| server.valid_slug(slug))
}

fn agent_document_slug(path: &str) -> Option<&str> {
    let slug = path
        .strip_prefix("/api/documents/")
        .or_else(|| path.strip_prefix("/ws/"))
        .or_else(|| path.strip_prefix("/mcp/"))
        .and_then(|rest| rest.split('/').next())?;
    (!slug.is_empty()).then_some(slug)
}

/// Metadata and range selection precede reading. Range and conditional
/// requests never fetch the bytes that will not be sent to this caller.
///
/// The bytes are whatever someone uploaded, so the answer is never a page:
/// octet-stream with no sniffing, a download if navigated to, and a sandbox
/// with no script and an opaque origin if a browser renders it anyway. A
/// `fetch` reads the body unaffected, which is how the reader takes figures.
pub(super) async fn blob_response(
    blobs: Arc<dyn librepaper_engine::storage::blob::BlobStore>,
    key: String,
    digest: &str,
    headers: &HeaderMap,
    head: bool,
) -> Reply {
    let length = match blobs.length(&key).await {
        Ok(length) => length,
        Err(librepaper_engine::storage::blob::BlobError::NotFound) => {
            return plain(404, "not found")
        }
        Err(_) => return plain(503, "storage temporarily unavailable"),
    };
    let etag = format!("\"{digest}\"");
    if headers
        .get(header::IF_NONE_MATCH)
        .and_then(|h| h.to_str().ok())
        .is_some_and(|value| {
            value
                .split(',')
                .any(|tag| tag.trim() == etag || tag.trim() == "*")
        })
    {
        let mut response = Response::new(Body::empty());
        *response.status_mut() = StatusCode::NOT_MODIFIED;
        set(&mut response, "etag", &etag);
        return response;
    }
    let range = headers.get(header::RANGE).and_then(|h| h.to_str().ok());
    let range = if headers
        .get(header::IF_RANGE)
        .and_then(|h| h.to_str().ok())
        .is_some_and(|value| value != etag)
    {
        None
    } else {
        range
    };
    let (start, end, partial) = match range {
        None => (0, length, false),
        Some(range) => match byte_range(range, length) {
            Some((start, end)) => (start, end, true),
            None => {
                let mut response = plain(416, "range not satisfiable");
                set(&mut response, "content-range", &format!("bytes */{length}"));
                return response;
            }
        },
    };
    let body = if head {
        Body::empty()
    } else {
        let stream = futures_util::stream::unfold(
            (blobs, key, start),
            move |(blobs, key, offset)| async move {
                if offset >= end {
                    return None;
                }
                let next = offset.saturating_add(1024 * 1024).min(end);
                match blobs.get_range(&key, offset..next).await {
                    Ok(bytes) => Some((Ok::<_, std::io::Error>(bytes), (blobs, key, next))),
                    Err(error) => Some((
                        Err(std::io::Error::other(error.to_string())),
                        (blobs, key, end),
                    )),
                }
            },
        );
        Body::from_stream(stream)
    };
    let mut response = Response::new(body);
    *response.status_mut() = if partial {
        StatusCode::PARTIAL_CONTENT
    } else {
        StatusCode::OK
    };
    set(&mut response, "content-type", "application/octet-stream");
    set(&mut response, "x-content-type-options", "nosniff");
    set(&mut response, "content-disposition", "attachment");
    set(&mut response, "content-security-policy", "sandbox");
    set(&mut response, "content-length", &(end - start).to_string());
    set(&mut response, "accept-ranges", "bytes");
    set(&mut response, "etag", &etag);
    set(&mut response, "cache-control", "private, no-store");
    if partial {
        set(
            &mut response,
            "content-range",
            &format!("bytes {start}-{}/{length}", end - 1),
        );
    }
    response
}

fn byte_range(value: &str, length: u64) -> Option<(u64, u64)> {
    if length == 0 {
        return None;
    }
    let (start, end) = value.strip_prefix("bytes=")?.split_once('-')?;
    if start.is_empty() {
        let suffix = end.parse::<u64>().ok()?;
        return (suffix > 0).then_some((length.saturating_sub(suffix), length));
    }
    let start = start.parse::<u64>().ok()?;
    let end = if end.is_empty() {
        length
    } else {
        end.parse::<u64>().ok()?.saturating_add(1).min(length)
    };
    (start < end && start < length).then_some((start, end))
}

#[cfg(test)]
mod blob_response_tests {
    use super::*;
    use librepaper_engine::storage::blob::{BlobStore, FsStore};

    /// Stored bytes are someone's upload. Whole or in part, they are never
    /// answered as something a browser would sniff, display or run.
    #[tokio::test]
    async fn stored_bytes_are_never_a_page() {
        let directory = tempfile::tempdir().unwrap();
        let store = Arc::new(FsStore::new(directory.path(), false));
        store
            .put_new(
                "figure",
                b"<svg><script>alert(1)</script></svg>".to_vec(),
                "image/svg+xml",
            )
            .await
            .unwrap();
        let mut ranged = HeaderMap::new();
        ranged.insert(header::RANGE, "bytes=0-3".parse().unwrap());
        for (headers, status) in [
            (HeaderMap::new(), StatusCode::OK),
            (ranged, StatusCode::PARTIAL_CONTENT),
        ] {
            let response =
                blob_response(store.clone(), "figure".into(), "abc", &headers, false).await;
            assert_eq!(response.status(), status);
            for (name, value) in [
                ("content-type", "application/octet-stream"),
                ("x-content-type-options", "nosniff"),
                ("content-disposition", "attachment"),
                ("content-security-policy", "sandbox"),
            ] {
                assert_eq!(response.headers()[name], value, "{status}: {name}");
            }
        }
    }
}

#[cfg(test)]
mod agent_scope_tests {
    use super::{agent_document_slug, agent_token_route, TokenRoute};
    use axum::http::Method;
    use librepaper_base::ids::AgentToken;

    #[test]
    fn delegated_credentials_are_confined_to_document_and_socket_routes() {
        assert_eq!(
            agent_document_slug("/api/documents/paper/tools"),
            Some("paper")
        );
        assert_eq!(agent_document_slug("/ws/paper"), Some("paper"));
        assert_eq!(agent_document_slug("/api/list"), None);
        assert_eq!(agent_document_slug("/api/account/erase"), None);
        assert_eq!(agent_document_slug("/api/documents"), None);
        assert_eq!(agent_document_slug("/api/documents/"), None);
    }

    const SHA: &str = "0190b1c2-0000-7000-8000-000000000001";

    #[test]
    fn a_token_reaches_its_tools_and_the_sync_routes_by_role() {
        let token = AgentToken {
            origin: "https://paper.example".into(),
            slug: "paper".parse().unwrap(),
            key: "key".into(),
        }
        .to_string();
        let route = |method: Method, path: &str| agent_token_route(&token, path, &method);
        let tools = Some(TokenRoute::Tools);
        let sync = Some(TokenRoute::Sync);
        assert_eq!(route(Method::GET, "/api/documents/paper/tools"), tools);
        assert_eq!(
            route(Method::POST, "/api/documents/paper/tools/document_read"),
            tools
        );
        assert_eq!(route(Method::POST, "/mcp/paper"), tools);
        assert_eq!(route(Method::GET, "/mcp/paper"), tools);
        assert_eq!(route(Method::POST, "/mcp/other"), None);
        assert_eq!(route(Method::POST, "/mcp/paper/extra"), None);
        assert_eq!(agent_document_slug("/mcp/paper"), Some("paper"));
        assert_eq!(route(Method::GET, "/api/documents/paper/history"), sync);
        assert_eq!(
            route(Method::GET, &format!("/api/documents/paper/history/{SHA}")),
            sync
        );
        assert_eq!(route(Method::GET, "/api/documents/paper/project"), sync);
        assert_eq!(
            route(Method::GET, &format!("/api/documents/paper/assets/{SHA}")),
            sync
        );
        assert_eq!(
            route(Method::HEAD, &format!("/api/documents/paper/assets/{SHA}")),
            sync
        );
        assert_eq!(route(Method::PUT, "/api/documents/paper/assets"), sync);
        assert_eq!(route(Method::POST, "/api/documents/paper/assets"), sync);
        assert_eq!(
            route(Method::POST, "/api/documents/paper/source-change"),
            sync
        );
    }

    #[test]
    fn a_token_reaches_nothing_else_and_nothing_of_another_document() {
        let token = AgentToken {
            origin: "https://paper.example".into(),
            slug: "paper".parse().unwrap(),
            key: "key".into(),
        }
        .to_string();
        let route = |method: Method, path: &str| agent_token_route(&token, path, &method);
        for (method, path) in [
            (Method::GET, "/api/documents/other/history"),
            (Method::GET, "/api/documents/paper-two/history"),
            (Method::POST, "/api/documents/paper/tools"),
            (Method::GET, "/api/documents/paper/tools/document_read"),
            (Method::POST, "/api/documents/paper/history"),
            (Method::GET, "/api/documents/paper/history/"),
            (Method::POST, "/api/documents/paper/history/trim"),
            (
                Method::PATCH,
                &format!("/api/documents/paper/history/{SHA}"),
            ),
            (
                Method::GET,
                &format!("/api/documents/paper/history/{SHA}/archive"),
            ),
            (Method::POST, "/api/documents/paper/restore"),
            (Method::PUT, "/api/documents/paper/project"),
            (Method::GET, "/api/documents/paper/assets"),
            (
                Method::DELETE,
                &format!("/api/documents/paper/assets/{SHA}"),
            ),
            (Method::GET, "/api/documents/paper/assets/a/b"),
            (Method::GET, "/api/documents/paper/source-change"),
            (Method::GET, "/api/documents/paper/sync"),
            (Method::GET, "/api/documents/paper/source"),
            (Method::GET, "/api/documents/paper/share"),
            (Method::GET, "/api/documents/paper"),
            (Method::GET, "/api/list"),
            (Method::GET, "/ws/paper"),
        ] {
            assert_eq!(route(method.clone(), path), None, "{method} {path}");
        }
        assert_eq!(
            agent_token_route(
                "lpt_not-a-token",
                "/api/documents/paper/history",
                &Method::GET
            ),
            None
        );
    }
}

#[cfg(test)]
mod writer_readiness_tests {
    use super::*;
    use crate::server::http_test_support::deployment;
    use librepaper_engine::storage::store::DocumentInput;
    use std::net::SocketAddr;

    #[tokio::test]
    #[ignore = "requires LIBREPAPER_TEST_POSTGRES_URL"]
    async fn a_lost_writer_makes_readiness_fail_and_notifies_the_serving_task() {
        let Some(deployment) = deployment(
            DocumentInput {
                slug: "writer-readiness-loss".into(),
                title: "Writer readiness".into(),
                source_format: "markdown".into(),
            },
            vec![(
                "paper.md".into(),
                "# Writer readiness\n".as_bytes().to_vec(),
            )],
            librepaper_base::auth::Policy::allowing("github", &["owner"]),
            librepaper_base::auth::Policy::default(),
        )
        .await
        else {
            return;
        };
        let catalog = deployment.catalog.clone();
        let mut server = deployment.server;
        server.install_writer(deployment._writer);
        let server = Arc::new(server);
        let lost_signal = server.clone();
        let serving_loss = tokio::spawn(async move { lost_signal.writer_loss().await });

        let writer = server.writer.as_ref().unwrap();
        let writer_guard = writer.lock().await;
        assert!(!server.check_ready().await);
        assert!(
            !server.writer_is_lost(),
            "mutex contention is not evidence of lease loss"
        );
        drop(writer_guard);

        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let address = listener.local_addr().unwrap();
        let app = server
            .clone()
            .router()
            .into_make_service_with_connect_info::<SocketAddr>();
        let serving = tokio::spawn(async move { axum::serve(listener, app).await });
        let client = reqwest::Client::new();
        let base = format!("http://{address}");

        assert_eq!(
            client
                .get(format!("{base}/ready"))
                .send()
                .await
                .unwrap()
                .status(),
            200
        );

        // The deployment's session-scoped advisory lock identifies exactly
        // the installed writer connection. Terminating it models the
        // irreversible session loss that PostgreSQL reports to the process.
        let lock_key = 0x4c_50_44_4f_43_4f_57_4e_u64 as i64;
        let backend: i32 = sqlx::query_scalar(
            "SELECT pid FROM pg_locks WHERE locktype='advisory' AND mode='ExclusiveLock' \
             AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) \
             AND granted AND classid::bigint=((($1::bigint >> 32) & 4294967295)) \
             AND objid::bigint=($1::bigint & 4294967295)",
        )
        .bind(lock_key)
        .fetch_one(catalog.pool())
        .await
        .unwrap();
        let terminated: bool = sqlx::query_scalar("SELECT pg_terminate_backend($1)")
            .bind(backend)
            .fetch_one(catalog.pool())
            .await
            .unwrap();
        assert!(terminated, "terminate the installed writer session");

        assert_eq!(
            client
                .get(format!("{base}/ready"))
                .send()
                .await
                .unwrap()
                .status(),
            503
        );
        tokio::time::timeout(std::time::Duration::from_secs(1), serving_loss)
            .await
            .expect("lease loss must wake the serving task")
            .expect("lease loss waiter must finish");
        assert_eq!(
            client
                .get(format!("{base}/health"))
                .send()
                .await
                .unwrap()
                .status(),
            200,
            "liveness remains independent of database readiness"
        );
        assert_eq!(
            client
                .get(format!("{base}/api/config"))
                .send()
                .await
                .unwrap()
                .status(),
            503,
            "ordinary requests stop being admitted after lease loss"
        );
        serving.abort();
    }
}

#[cfg(test)]
mod cache_control_tests {
    use super::*;

    fn cache_control(response: &Reply) -> &str {
        response.headers()["cache-control"].to_str().unwrap()
    }

    #[test]
    fn a_response_without_a_validator_is_no_store() {
        let mut response = Response::new(Body::empty());
        default_cache_control(&mut response);
        assert_eq!(cache_control(&response), "private, no-store");

        let mut response = Response::new(Body::empty());
        set(&mut response, "cache-control", "no-store");
        default_cache_control(&mut response);
        assert_eq!(cache_control(&response), "private, no-store");
    }

    #[test]
    fn a_validated_response_keeps_its_own_policy() {
        let mut response = Response::new(Body::empty());
        set(&mut response, "etag", "\"abc\"");
        set(&mut response, "cache-control", "private, no-cache");
        default_cache_control(&mut response);
        assert_eq!(cache_control(&response), "private, no-cache");

        let mut response = Response::new(Body::empty());
        set(&mut response, "etag", "\"abc\"");
        default_cache_control(&mut response);
        assert_eq!(cache_control(&response), "private, no-store");
    }
}

#[cfg(test)]
mod comment_budget_tests {
    use super::CommentBudgets;

    #[test]
    fn a_budget_of_zero_refuses_at_once() {
        let budgets = CommentBudgets::default();
        assert!(!budgets.take("link", 0, 10));
    }

    #[test]
    fn a_budget_of_n_allows_exactly_n_in_an_hour() {
        let budgets = CommentBudgets::default();
        for _ in 0..3 {
            assert!(budgets.take("link", 3, 10));
        }
        assert!(!budgets.take("link", 3, 10));
        assert!(!budgets.take("link", 3, 10));
    }

    #[test]
    fn a_new_hour_resets_the_count() {
        let budgets = CommentBudgets::default();
        assert!(budgets.take("link", 1, 10));
        assert!(!budgets.take("link", 1, 10));
        assert!(budgets.take("link", 1, 11));
    }

    #[test]
    fn keys_are_independent() {
        let budgets = CommentBudgets::default();
        assert!(budgets.take("a", 1, 10));
        assert!(!budgets.take("a", 1, 10));
        assert!(budgets.take("b", 1, 10));
    }

    #[test]
    fn a_refund_gives_one_action_back_and_housekeeping_drops_old_hours() {
        let budgets = CommentBudgets::default();
        assert!(budgets.take("a", 1, 10));
        budgets.refund("a", 10);
        assert!(budgets.take("a", 1, 10));
        budgets.housekeep(11);
        assert!(budgets.spent.lock().unwrap().is_empty());
    }
}

#[cfg(test)]
mod transfer_admission_tests {
    use super::*;

    #[tokio::test]
    async fn refusals_say_how_long_to_wait() {
        for (reason, wait) in [
            ("transfer_concurrency", 1_u64),
            ("work_concurrency", 1),
            ("request_budget", 60),
            ("request_memory", 60),
        ] {
            let reply = refusal(reason, "deployment");
            assert_eq!(reply.headers()["retry-after"], wait.to_string(), "{reason}");
            let bytes = axum::body::to_bytes(reply.into_body(), 1 << 20)
                .await
                .unwrap();
            let body: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(body["retry_after"], wait, "{reason}");
        }
    }

    #[test]
    fn transfer_paths_are_the_relayed_ones_and_not_signed_links() {
        assert!(transfer_path("/assets/app.js"));
        assert!(!transfer_path("/published/x"));
        let digest = "a".repeat(64);
        assert!(transfer_path(&format!(
            "/api/documents/abc/assets/{digest}"
        )));
        assert!(!transfer_path(&format!(
            "/api/documents/abc/assets/{digest}/link"
        )));
        assert!(!transfer_path("/api/documents/abc"));
        assert!(!transfer_path("/api/documents/abc/assets/check"));
    }

    #[tokio::test(start_paused = true)]
    async fn a_waiting_transfer_gets_the_permit_when_one_frees() {
        let transfers = Arc::new(tokio::sync::Semaphore::new(1));
        let held = transfers.clone().acquire_owned().await.unwrap();
        let waiting = tokio::spawn(acquire_transfer(transfers.clone(), TRANSFER_WAIT));
        tokio::time::sleep(Duration::from_secs(3)).await;
        drop(held);
        assert!(waiting.await.unwrap().is_some());
    }

    #[tokio::test(start_paused = true)]
    async fn a_transfer_still_waiting_after_the_deadline_is_refused() {
        let transfers = Arc::new(tokio::sync::Semaphore::new(1));
        let _held = transfers.clone().acquire_owned().await.unwrap();
        let started = tokio::time::Instant::now();
        assert!(acquire_transfer(transfers, TRANSFER_WAIT).await.is_none());
        assert!(started.elapsed() >= TRANSFER_WAIT);
    }
}

#[cfg(test)]
mod body_deadline_tests {
    use super::*;
    use futures_util::stream;
    use tokio::time::{sleep, Instant};

    async fn read(request: Request<Body>) -> Reply {
        match to_bytes(request.into_body(), 1024).await {
            Ok(_) => plain(200, "ok"),
            Err(_) => plain(400, "body read failed"),
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_stalled_read_releases_the_work_slot() {
        let work = tokio::sync::Semaphore::new(1);
        let request = Request::new(Body::from_stream(stream::pending::<
            Result<Bytes, std::io::Error>,
        >()));
        let started = Instant::now();
        let reply = {
            let _permit = work.acquire().await.unwrap();
            with_body_deadline(request, read).await
        };
        assert_eq!(reply.status(), 408);
        assert_eq!(started.elapsed(), BODY_IDLE);
        assert_eq!(work.available_permits(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn trickling_bytes_cannot_extend_the_total_deadline() {
        let data = stream::unfold((), |()| async {
            sleep(Duration::from_secs(9)).await;
            Some((Ok::<_, std::io::Error>(Bytes::from_static(b"x")), ()))
        });
        let started = Instant::now();
        let reply = with_body_deadline(Request::new(Body::from_stream(data)), read).await;
        assert_eq!(reply.status(), 408);
        assert_eq!(started.elapsed(), Duration::from_secs(60));
    }

    #[tokio::test(start_paused = true)]
    async fn completed_upload_does_not_time_out_the_handler() {
        let reply = with_body_deadline(Request::new(Body::from("ok")), |req| async {
            assert_eq!(to_bytes(req.into_body(), 2).await.unwrap(), "ok");
            sleep(Duration::from_secs(90)).await;
            plain(200, "done")
        })
        .await;
        assert_eq!(reply.status(), 200);
    }
}
