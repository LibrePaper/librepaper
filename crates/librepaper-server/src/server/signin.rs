//! Signing in: the provider pages, the OAuth callback, the terminal's device
//! flow, the visitor cookie an anonymous reader gets, and the cookies
//! themselves.

use super::*;
use librepaper_base::auth::{valid_challenge, SignInError, DESKTOP_ATTEMPT_COOKIE};
use librepaper_base::util::constant_time_eq;

/// Keeps a browser's key from ever colliding with a handle, since neither a
/// GitHub login nor an email address can contain a colon.
pub const VISITOR_PREFIX: &str = "visitor:";

/// The value of one cookie on a request, if it was sent.
pub fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    for line in headers.get_all(header::COOKIE) {
        let Ok(line) = line.to_str() else { continue };
        for pair in line.split(';') {
            let pair = pair.trim();
            if let Some((key, value)) = pair.split_once('=') {
                if key.trim() == name {
                    return Some(value.trim().to_string());
                }
            }
        }
    }
    None
}

/// A cookie as every one here is set: on the whole site, unreadable by
/// scripts, sent only on same-site navigations, and Secure wherever the
/// deployment is HTTPS -- behind a proxy that terminates TLS included, which
/// is why the scheme is read from the request rather than the connection.
pub(super) fn set_cookie(name: &str, value: &str, max_age: i64, https: bool) -> String {
    let mut cookie = format!("{name}={value}; Path=/; Max-Age={max_age}; HttpOnly; SameSite=Lax");
    if https {
        cookie.push_str("; Secure");
    }
    cookie
}

pub(super) fn clear_cookie(name: &str, https: bool) -> String {
    set_cookie(name, "", -1, https).replace("Max-Age=-1", "Max-Age=0")
}

pub(super) fn add_cookie(response: &mut Reply, cookie: &str) {
    if let Ok(value) = HeaderValue::from_str(cookie) {
        response.headers_mut().append(header::SET_COOKIE, value);
    }
}

pub(super) fn url_escape(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

pub(super) fn url_unescape(value: &str) -> String {
    url::form_urlencoded::parse(format!("v={value}").as_bytes())
        .find(|(k, _)| k == "v")
        .map(|(_, v)| v.to_string())
        .unwrap_or_default()
}

/// A sign-in on its way to the provider: the two secrets the authorize URL
/// carries and the state cookie keeps until the provider sends the person
/// back.
struct Begin {
    state: String,
    verifier: String,
}

impl Begin {
    fn new() -> Begin {
        Begin {
            state: token::<16>(Encoding::Hex),
            verifier: pkce_verifier(),
        }
    }

    /// Sets the state cookie and sends the browser to the provider. The
    /// provider's id rides in the cookie, so a sign-in started with one
    /// provider cannot be finished at another's callback. The next path is
    /// arbitrary caller-supplied text, so it is URL-encoded before it rides
    /// beside the other fields in one cookie value. The desktop challenge, when
    /// the sign-in is for the desktop app, is the last field, empty otherwise.
    /// The verifier is exactly as private as the state: the cookie is HttpOnly
    /// and __Host- on HTTPS, and the server keeps nothing between the two halves
    /// of the flow.
    fn redirect(
        &self,
        provider: &str,
        authorize_url: &str,
        next: &str,
        desktop: Option<&str>,
        https: bool,
    ) -> Reply {
        let value = format!(
            "{provider}|{}|{}|{}|{}",
            self.state,
            url_escape(next),
            self.verifier,
            desktop.unwrap_or_default()
        );
        let mut response = redirect(authorize_url);
        add_cookie(
            &mut response,
            &set_cookie(&cookie_name(https, STATE_COOKIE), &value, 600, https),
        );
        response
    }
}

/// The state cookie's fields: the provider, the state token, the URL-escaped
/// next path, the PKCE verifier and, for a sign-in begun by the desktop app,
/// the desktop challenge. Only the next path and the challenge may be empty.
/// A cookie written before the desktop field existed has four fields and is
/// read with no challenge, so a browser sign-in in flight during an upgrade
/// still finishes. A cookie with a three-field shape from before the provider
/// was added is not read as anything, so such a sign-in fails once rather than
/// finishing without a provider to hold it to.
fn parse_state(value: &str) -> Option<(&str, &str, &str, &str, Option<&str>)> {
    let mut fields = value.splitn(5, '|');
    let provider = fields.next()?;
    let state = fields.next()?;
    let next = fields.next()?;
    let verifier = fields.next()?;
    let desktop = fields.next().filter(|challenge| !challenge.is_empty());
    if provider.is_empty() || state.is_empty() || verifier.is_empty() {
        return None;
    }
    if desktop.is_some_and(|challenge| !valid_challenge(challenge)) {
        return None;
    }
    Some((provider, state, next, verifier, desktop))
}

/// Said for a state cookie that is malformed, for another provider or for
/// another sign-in, so a refusal does not say which of them it was.
const MISMATCH: &str = "sign-in state did not match; try again";

/// What a callback carries once it has been tied to the sign-in that began
/// it.
struct Callback {
    next: String,
    verifier: String,
    /// The desktop app's challenge, when the sign-in is the desktop app's.
    desktop: Option<String>,
}

/// Checks a callback against the state cookie before anything is asked of a
/// provider. The state ties it to the redirect that started it, so a link
/// someone else crafted cannot sign you in as them. The provider ties it to
/// the route it arrived on, so a sign-in started with one provider cannot
/// finish at another.
#[allow(clippy::result_large_err)] // the refusal is the HTTP reply itself
fn read_callback(
    method: &Method,
    headers: &HeaderMap,
    query: &HashMap<String, String>,
    provider: &str,
    https: bool,
) -> Result<Callback, Reply> {
    if *method != Method::GET {
        let mut response = plain(405, "method not allowed");
        set(&mut response, "allow", "GET");
        return Err(response);
    }
    let Some(value) = cookie(headers, &cookie_name(https, STATE_COOKIE)) else {
        return Err(plain(400, "sign-in expired; try again"));
    };
    let Some((started_with, state, next, verifier, desktop)) = parse_state(&value) else {
        return Err(plain(400, MISMATCH));
    };
    if started_with != provider || query.get("state").map(String::as_str) != Some(state) {
        return Err(plain(400, MISMATCH));
    }
    Ok(Callback {
        next: url_unescape(next),
        verifier: verifier.to_string(),
        desktop: desktop.map(str::to_string),
    })
}

/// An OAuth error code is shown only when it looks like one. The value is
/// the provider's, or whoever built the link, and ends up on a page.
fn shown_error(code: &str) -> &str {
    let plausible =
        (1..=40).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_lowercase() || b == b'_');
    if plausible {
        code
    } else {
        "error"
    }
}

/// The first `limit` characters, for a log line that quotes a provider.
fn truncated(value: &str, limit: usize) -> String {
    value.chars().take(limit).collect()
}

impl Server {
    /// The page offering the choice, served from the shell the way the 404
    /// page is: the same bytes to every caller, and the `next` path carried
    /// through in the query so the page can put it on every link. A caller
    /// that cannot take HTML gets the addresses as a line of text.
    pub(super) fn sign_in_page(&self, headers: &HeaderMap, next: &str) -> Reply {
        let accepts_html = header_of(headers, "accept").is_some_and(|a| a.contains("text/html"));
        match self.shell.get("/signin.html") {
            Some(asset) if accepts_html => {
                let mut response = write_asset(asset, headers);
                // The page is the same for everybody, but the answer it leads
                // to is not, and a shared cache holding it would be answering
                // for this deployment's configuration long after it changed.
                set(&mut response, "cache-control", "no-store");
                response
            }
            _ => {
                let links: Vec<String> = self
                    .providers()
                    .iter()
                    .map(|provider| {
                        format!("/auth/login/{}?next={}", provider.id, url_escape(next))
                    })
                    .collect();
                plain(200, &format!("sign in at {}", links.join(" or ")))
            }
        }
    }

    /// The end of every flow. Every provider finishes here: the account is
    /// upserted, and then either the browser is signed in, or, for a sign-in
    /// the desktop app began, a one-time hand-off is issued for the app to
    /// redeem and the browser is sent to say so. `email` is a contact address
    /// read separately from the provider, for a provider such as GitHub whose
    /// handle is not an address; without one, a handle that is an address is
    /// used.
    pub(super) async fn sign_in(
        &self,
        arrival: &Arrival,
        who: &Identity,
        email: Option<String>,
        desktop: Option<&str>,
        next: &str,
    ) -> Reply {
        let https = arrival.is_https();
        let mut signed_who = who.clone();
        {
            let catalog = &self.store.catalog;
            let profile = librepaper_engine::storage::postgres::NewAccount {
                kind: "registered".into(),
                provider: Some(who.provider.clone()),
                provider_subject: Some(who.id.clone()),
                handle: who.handle.clone(),
                display_name: who.name.clone(),
                email: email.or_else(|| who.handle.contains('@').then(|| who.handle.clone())),
            };
            match crate::server::upsert_account_job(catalog, profile).await {
                Ok(account) if account.status == "active" => {
                    signed_who.id = account.id.to_string();
                    signed_who.session_generation = account.session_generation.to_string();
                }
                Ok(_) => return plain(403, "this account is not active"),
                Err(librepaper_engine::storage::postgres::Error::Conflict(_)) => {
                    return plain(403, "this account is not active")
                }
                Err(err) => return plain(503, &format!("could not establish account: {err}")),
            }
        }
        // The account stays unprovisioned and the next sign-in tries again.
        if let Err(error) = self.initialize_account_examples(&signed_who).await {
            tracing::warn!("could not prepare account examples: {error}");
        }
        let Some(challenge) = desktop else {
            return self.session_reply(&signed_who, next, https);
        };
        // The browser is not signed in. The desktop app holds the verifier and
        // trades the code for the session itself, so the code is the only secret
        // this page carries. The challenge rides beside it, so the app can tell
        // which of its attempts the code belongs to; it is a hash, not a secret.
        let Some(code) = self
            .desktop_handoffs
            .issue(&signed_who, challenge, &local_path(next))
        else {
            return plain(503, "could not finish the sign-in; try again");
        };
        let mut response = redirect(&format!(
            "/auth/desktop/done?code={code}&attempt={challenge}"
        ));
        add_cookie(
            &mut response,
            &clear_cookie(&cookie_name(https, STATE_COOKIE), https),
        );
        response
    }

    /// Sets the session cookie for `who`, drops the state cookie and redirects
    /// to `next`. The one place a session cookie is set: a browser sign-in
    /// reaches it from `sign_in`, and a desktop hand-off from its finish route.
    pub(super) fn session_reply(&self, who: &Identity, next: &str, https: bool) -> Reply {
        let mut response = redirect(&local_path(next));
        let lifetime = self.session_lifetime.as_secs() as i64;
        let session = sign_session(&self.key, who, now_unix() + lifetime);
        add_cookie(
            &mut response,
            &set_cookie(
                &cookie_name(https, SESSION_COOKIE),
                &session,
                lifetime,
                https,
            ),
        );
        add_cookie(
            &mut response,
            &clear_cookie(&cookie_name(https, STATE_COOKIE), https),
        );
        response
    }

    /// Starts a sign-in with one provider: a fresh state and PKCE verifier,
    /// the state cookie, and the redirect to the provider's authorize page.
    async fn start_sign_in(
        &self,
        id: &str,
        query: &HashMap<String, String>,
        arrival: &Arrival,
    ) -> Reply {
        let https = arrival.is_https();
        // The return path is cleaned here, before it rides in the state
        // cookie, so a link key that reached a URL by mistake goes no
        // further.
        let next = local_path(&query.get("next").cloned().unwrap_or_default());
        // The desktop app's challenge, present when the sign-in was started in
        // the app. It is checked here so a malformed one never reaches a cookie.
        let desktop = query.get("desktop").cloned();
        if let Some(challenge) = &desktop {
            if !valid_challenge(challenge) {
                return plain(400, "invalid desktop sign-in");
            }
        }
        let desktop = desktop.as_deref();
        let begin = Begin::new();
        if id == PROVIDER_GITHUB && self.app.configured() {
            let callback = arrival.callback_url();
            let url =
                self.app
                    .authorize_url(&callback, &begin.state, &begin.verifier, "user:email");
            return begin.redirect(id, &url, &next, desktop, https);
        }
        let Some(provider) = self.oidc(id) else {
            return plain(404, "this deployment has no such sign-in");
        };
        let redirect_uri = arrival.oidc_callback_url(id);
        match provider
            .start(&redirect_uri, &begin.state, &begin.verifier)
            .await
        {
            Ok(url) => begin.redirect(id, &url, &next, desktop, https),
            Err(reason) => {
                tracing::warn!("could not start a sign-in with {id}: {reason}");
                plain(
                    502,
                    "the sign-in provider is unavailable; try again shortly",
                )
            }
        }
    }

    /// Finishes a sign-in with an OpenID Connect provider. Everything that
    /// can be refused without asking the provider is refused first.
    async fn finish_oidc_sign_in(
        &self,
        id: &str,
        method: &Method,
        headers: &HeaderMap,
        query: &HashMap<String, String>,
        arrival: &Arrival,
    ) -> Reply {
        let Some(provider) = self.oidc(id) else {
            return plain(404, "this deployment has no such sign-in");
        };
        let callback = match read_callback(method, headers, query, id, arrival.is_https()) {
            Ok(callback) => callback,
            Err(refusal) => return refusal,
        };
        // The description is the provider's own text, so it goes to the log
        // and never to the page.
        if let Some(error) = query.get("error") {
            let description = query
                .get("error_description")
                .map(String::as_str)
                .unwrap_or_default();
            tracing::info!(
                "{id} refused a sign-in: {:?}, {:?}",
                truncated(error, 100),
                truncated(description, 200)
            );
            return plain(
                400,
                &format!(
                    "{} refused the sign-in: {}",
                    provider.label,
                    shown_error(error)
                ),
            );
        }
        let code = query.get("code").map(String::as_str).unwrap_or_default();
        if code.is_empty() {
            return plain(400, &format!("{} sent no code; try again", provider.label));
        }
        let signed_in = provider
            .sign_in(
                code,
                &arrival.oidc_callback_url(id),
                &callback.verifier,
                query.get("iss").map(String::as_str),
            )
            .await;
        match signed_in {
            Ok(who) => {
                self.sign_in(
                    arrival,
                    &who,
                    None,
                    callback.desktop.as_deref(),
                    &callback.next,
                )
                .await
            }
            Err(error) => {
                match &error {
                    SignInError::Discovery(reason)
                    | SignInError::Exchange(reason)
                    | SignInError::Provider(reason) => {
                        tracing::warn!("sign-in with {id} failed: {reason}");
                    }
                    SignInError::Refused(reason) => {
                        tracing::info!("sign-in with {id} was refused: {reason}");
                    }
                    SignInError::Busy | SignInError::State => {}
                }
                plain(error.status(), &error.message(&provider.label))
            }
        }
    }

    /// The sign-in routes: the door, each provider's redirect, the callbacks
    /// they return to, signing out, and the two endpoints the page and the CLI
    /// ask about the current state.
    pub(super) async fn handle_auth(
        &self,
        method: &Method,
        path: &str,
        headers: &HeaderMap,
        query: Option<&str>,
        arrival: &Arrival,
    ) -> Option<Reply> {
        let https = arrival.is_https();
        let query: HashMap<String, String> = query
            .map(|q| {
                url::form_urlencoded::parse(q.as_bytes())
                    .into_owned()
                    .collect()
            })
            .unwrap_or_default();
        match path {
            // The one door. The shell links here rather than to a provider,
            // so no page has to know which providers this deployment has.
            "/auth/login" => {
                // The return path is cleaned here, before it rides in the state
                // cookie or a redirect, so a link key that reached a URL by
                // mistake goes no further.
                let next = local_path(&query.get("next").cloned().unwrap_or_default());
                // Somebody already signed in, for example from the marketing
                // site's Sign in button, goes straight to where they were headed.
                if let Ok(who) = self.authenticated_identity(headers, arrival).await {
                    if who.is_signed_in() {
                        return Some(redirect(&local_path(&next)));
                    }
                }
                let providers = self.providers();
                match providers.as_slice() {
                    // Nothing to sign in to: this deployment is open to
                    // everyone and was started without any provider.
                    [] => Some(plain(
                        404,
                        "this deployment has no sign-in: reading and commenting remain available, but publishing requires signing in",
                    )),
                    // The page always comes, even with one provider. In a plain
                    // browser it continues to a lone provider on its own, unless
                    // the person just signed out or a hand-off failed; in the
                    // desktop app the person clicks, so the browser never opens
                    // by surprise.
                    _ => Some(self.sign_in_page(headers, &next)),
                }
            }
            // The page the browser lands on after a desktop sign-in. It is the
            // same sign-in page, which shows the code for the app and offers to
            // open it, whether or not this browser is signed in.
            "/auth/desktop/done" => {
                if *method != Method::GET {
                    let mut response = plain(405, "method not allowed");
                    set(&mut response, "allow", "GET");
                    return Some(response);
                }
                Some(self.sign_in_page(headers, "/"))
            }
            // The app's half of a desktop sign-in: the code from the browser and
            // the verifier only the app holds. The app window set the attempt
            // cookie through a same-origin POST before it opened the browser, so
            // a link someone else sends carries no matching cookie and cannot
            // sign this browser in. A code is redeemed once, whether or not the
            // verifier was right.
            "/auth/desktop/finish" => {
                if *method != Method::GET {
                    let mut response = plain(405, "method not allowed");
                    set(&mut response, "allow", "GET");
                    return Some(response);
                }
                let code = query.get("code").map(String::as_str).unwrap_or_default();
                let verifier = query
                    .get("verifier")
                    .map(String::as_str)
                    .unwrap_or_default();
                let return_to = local_path(&query.get("next").cloned().unwrap_or_default());
                let failed = || {
                    redirect(&format!(
                        "/auth/login?handoff_failed=1&next={}",
                        url_escape(&return_to)
                    ))
                };
                // The code is used up first, whatever follows, so a finish
                // address that reaches a log is already spent. It then signs
                // in only where the attempt cookie matches the verifier.
                let taken = self.desktop_handoffs.take(code, verifier);
                let attempt = cookie(headers, &cookie_name(https, DESKTOP_ATTEMPT_COOKIE));
                let presented = librepaper_base::digest::Digest::of(verifier.as_bytes()).to_hex();
                let bound = attempt.is_some_and(|challenge| {
                    constant_time_eq(challenge.as_bytes(), presented.as_bytes())
                });
                if !bound {
                    return Some(failed());
                }
                let mut response = match taken {
                    Some((who, next)) => self.session_reply(&who, &next, https),
                    None => failed(),
                };
                add_cookie(
                    &mut response,
                    &clear_cookie(&cookie_name(https, DESKTOP_ATTEMPT_COOKIE), https),
                );
                Some(response)
            }
            // The attempt POST takes a body, so routes.rs reads it and answers
            // the POST itself. Anything else that reaches here is refused.
            "/api/auth/desktop/attempt" => {
                let mut response = plain(405, "method not allowed");
                set(&mut response, "allow", "POST");
                Some(response)
            }
            // GitHub's callback is the one that keeps the bare path, so no
            // OAuth app already registered against it has to be edited.
            "/auth/callback" => {
                let started = read_callback(method, headers, &query, PROVIDER_GITHUB, https);
                let callback = match started {
                    Ok(callback) => callback,
                    Err(refusal) => return Some(refusal),
                };
                let code = query.get("code").cloned().unwrap_or_default();
                let token = match self
                    .app
                    .exchange(&code, &arrival.callback_url(), &callback.verifier)
                    .await
                {
                    Ok(token) => token,
                    Err(err) => {
                        return Some(plain(400, &format!("github refused the sign-in: {err}")))
                    }
                };
                let who = match self.app.login(&token).await {
                    Ok(who) => who,
                    Err(_) => return Some(plain(502, "github would not say who you are")),
                };
                let email = self.app.contact_email(&token).await;
                Some(
                    self.sign_in(
                        arrival,
                        &who,
                        email,
                        callback.desktop.as_deref(),
                        &callback.next,
                    )
                    .await,
                )
            }
            "/auth/logout" | "/auth/logout-all" => {
                // A GET here would be a plain link or a browser prefetch either
                // could trigger from a hostile page, and cookies alone do not
                // stop that on a same-site document host; POST plus rule A's
                // checks below do.
                if *method != Method::POST {
                    let mut response = plain(405, "method not allowed");
                    set(&mut response, "allow", "POST");
                    return Some(response);
                }
                if cross_site_refused(headers, arrival) {
                    return Some(write_json(403, &cross_site_refusal()));
                }
                Some(
                    self.log_out(headers, arrival, path == "/auth/logout-all")
                        .await,
                )
            }
            // Where the terminal sends the person. It is a page rather than an
            // API because the person has to see the code and the account
            // before anything is bound to either, and a page is what a link in
            // a terminal can open.
            "/auth/device" => {
                let code = normalized(&query.get("code").cloned().unwrap_or_default());
                let who = match self.authenticated_identity(headers, arrival).await {
                    Ok(who) => who,
                    Err(AuthenticationFailure::Unavailable) => {
                        return Some(plain(503, "authentication service temporarily unavailable"));
                    }
                    Err(AuthenticationFailure::Invalid) => Identity::anonymous(),
                };
                if !who.is_signed_in() {
                    // The code rides through the sign-in in `next`, so the
                    // person lands back on the approval rather than on the
                    // front page with the code left in the terminal.
                    return Some(redirect(&format!(
                        "/auth/login?next={}",
                        url_escape(&format!("/auth/device?code={code}"))
                    )));
                }
                Some(self.device_page(headers, &code))
            }
            "/api/me" => {
                let id = match self.authenticated_identity(headers, arrival).await {
                    Ok(id) => id,
                    Err(AuthenticationFailure::Unavailable) => {
                        return Some(write_json(
                            503,
                            &json!({"error": "authentication service temporarily unavailable"}),
                        ));
                    }
                    Err(AuthenticationFailure::Invalid) => {
                        let mut response = write_json(
                            200,
                            &json!({
                                "id": "",
                                "provider": "",
                                "handle": "",
                                "name": "",
                                "picture": "",
                                "can_publish": false,
                                "can_comment": self.commenters.allows(&Identity::anonymous()),
                                "comments_need_login": !self.commenters.public,
                                "providers": self.providers(),
                                "owners": self.owners.public_description(),
                                "editors": self.editors.public_description(),
                                "suggesters": self.suggesters.public_description(),
                                // Older clients read the owners list as
                                // "publishers".
                                "publishers": self.owners.public_description(),
                                "commenters": self.commenters.public_description(),
                                "site": self.site.clone().unwrap_or_default(),
                                "legal": {
                                    "terms_url": self.legal_terms_url,
                                    "privacy_url": self.legal_privacy_url,
                                },
                            }),
                        );
                        self.clear_dead_session(&mut response, headers, arrival)
                            .await;
                        return Some(response);
                    }
                };
                let mut response = write_json(
                    200,
                    &json!({
                        // The stable catalogue account id lets companion
                        // features bind local data to the signed-in account.
                        // Anonymous and share-link-only callers receive no id.
                        "id": id.id,
                        "provider": id.provider,
                        // The handle is the caller's own, and reaches only the
                        // caller: it is what the page checks against the
                        // switches, and an email provider's handle is an
                        // email address.
                        "handle": id.handle,
                        "name": id.name,
                        // Where the bar fetches the account's own picture
                        // from: the provider's URL, loaded by a page that
                        // sends no referrer, and told to nobody else.
                        "picture": id.picture_url(),
                        "can_publish": self.may_own(&id),
                        "can_comment": self.commenters.allows(&id),
                        "comments_need_login": !self.commenters.public,
                        // A wholly public deployment has no OAuth app at all,
                        // so there is nothing to sign in to and the page hides
                        // the button.
                        "providers": self.providers(),
                        "owners": self.owners.public_description(),
                        "editors": self.editors.public_description(),
                        "suggesters": self.suggesters.public_description(),
                        // Older clients read the owners list as
                        // "publishers".
                        "publishers": self.owners.public_description(),
                        "commenters": self.commenters.public_description(),
                        // Where signing out goes: the site in front of this
                        // deployment, or nothing at all, which the page reads
                        // as its own front page.
                        "site": self.site.clone().unwrap_or_default(),
                        // The operator's terms and privacy links, each a URL
                        // or null when not configured.
                        "legal": {
                            "terms_url": self.legal_terms_url,
                            "privacy_url": self.legal_privacy_url,
                        },
                    }),
                );
                if !id.is_signed_in() {
                    self.clear_dead_session(&mut response, headers, arrival)
                        .await;
                }
                Some(response)
            }
            // Retain while released CLI clients may begin device sign-in
            // through this endpoint; remove only after an announced support
            // cutoff expires.
            "/api/auth/config" => Some(write_json(200, &json!({"client_id": self.app.client_id}))),
            // What this deployment will accept, so the upload page can refuse a
            // 30 MB mistake before it is sent rather than after.
            "/api/config" => Some(write_json(
                200,
                &config_body(
                    &self.config,
                    self.latex.as_deref(),
                    self.agents,
                    self.local_builds,
                    self.dropbox_app_key.as_deref(),
                ),
            )),
            // The rest of the sign-in routes name their provider in the path.
            other => {
                if let Some(id) = other.strip_prefix("/auth/login/") {
                    return Some(self.start_sign_in(id, &query, arrival).await);
                }
                if let Some(id) = other.strip_prefix("/auth/callback/") {
                    let reply = self
                        .finish_oidc_sign_in(id, method, headers, &query, arrival)
                        .await;
                    return Some(reply);
                }
                None
            }
        }
    }

    /// A bearer takes precedence over any cookie. Only a browser session
    /// can sign the account out everywhere, and only locally issued device
    /// tokens can be revoked by the terminal.
    async fn log_out(&self, headers: &HeaderMap, arrival: &Arrival, all: bool) -> Reply {
        let https = arrival.is_https();
        let name = cookie_name(https, SESSION_COOKIE);
        let authorization = header_of(headers, "authorization");
        let device = authorization.is_some();
        let credential = match authorization {
            Some(value) => match value.strip_prefix("Bearer ") {
                Some(token) if !all && token.starts_with(DEVICE_TOKEN_PREFIX) => token.to_owned(),
                _ => return plain(401, "a valid browser session is required"),
            },
            None => cookie(headers, &name).unwrap_or_default(),
        };
        let unavailable = || plain(503, "authentication service temporarily unavailable");
        let who = match self.authenticated_identity(headers, arrival).await {
            Ok(who) => who,
            Err(AuthenticationFailure::Unavailable) => return unavailable(),
            Err(AuthenticationFailure::Invalid) => Identity::anonymous(),
        };
        if !who.is_signed_in() && (device || all) {
            return plain(401, "a valid credential is required");
        }
        if who.is_signed_in() {
            let catalog = &self.store.catalog;
            if all {
                let (Ok(id), Ok(generation)) = (who.id.parse(), who.session_generation.parse())
                else {
                    return plain(401, "a valid browser session is required");
                };
                match catalog.revoke_all_sessions(id, generation).await {
                    Ok(true) => {}
                    Ok(false) => return plain(401, "session already ended"),
                    Err(_) => return unavailable(),
                }
            } else {
                let Some(deadline) = self.credential_deadline(headers, arrival) else {
                    return plain(401, "credential expired");
                };
                let digest = Sha256::digest(credential.as_bytes());
                if catalog.revoke_session(&digest, deadline).await.is_err() {
                    return unavailable();
                }
            }
            // The admin console keeps its own cookie on its own origin.
            if !device && who.provider == PROVIDER_GITHUB {
                crate::server::graphs::routes::end_admin_sessions(&who.handle);
            }
        }
        let mut response = write_json(
            200,
            &json!({"logged_out": true, "revoked": who.is_signed_in()}),
        );
        if !device {
            add_cookie(&mut response, &clear_cookie(&name, https));
        }
        response
    }

    /// When the credential on this request stops being valid: the session
    /// cookie's expiry, or a device token's. Nothing for a request carrying
    /// neither, including a GitHub bearer and an agent grant, whose deadlines
    /// this server cannot read.
    fn credential_deadline(&self, headers: &HeaderMap, arrival: &Arrival) -> Option<i64> {
        if let Some(authorization) = header_of(headers, "authorization") {
            let token = authorization.strip_prefix("Bearer ")?;
            return device_deadline(&self.key, token);
        }
        let cookie = cookie(headers, &cookie_name(arrival.is_https(), SESSION_COOKIE))?;
        session_deadline(&self.key, &cookie)
    }

    /// The approval page, served the way the sign-in page is: the same bytes
    /// to every caller, never stored by a cache, and a line of text for a
    /// caller that cannot take HTML. The page asks `/api/me` for the account
    /// it would sign in and reads the code out of the query itself.
    pub(super) fn device_page(&self, headers: &HeaderMap, code: &str) -> Reply {
        let accepts_html = header_of(headers, "accept").is_some_and(|a| a.contains("text/html"));
        match self.shell.get("/device.html") {
            Some(asset) if accepts_html => {
                let mut response = write_asset(asset, headers);
                // It names the code and the account, so it is nobody's to keep
                // but this browser's, and not for long.
                set(&mut response, "cache-control", "no-store");
                response
            }
            _ => plain(
                200,
                &format!("open this page in a browser to approve the code {code}"),
            ),
        }
    }

    /// The desktop app's POST that begins the browser half of a sign-in. The
    /// challenge it stores is what the finish step checks the verifier
    /// against, so the cookie is set only for the window that sent it.
    pub(super) fn desktop_attempt(
        &self,
        headers: &HeaderMap,
        arrival: &Arrival,
        body: &[u8],
    ) -> Reply {
        if cross_site_refused(headers, arrival) {
            return write_json(403, &cross_site_refusal());
        }
        let payload: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
        let challenge = payload
            .get("challenge")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if !valid_challenge(challenge) {
            return plain(400, "invalid desktop sign-in");
        }
        let https = arrival.is_https();
        let mut response = Response::new(Body::empty());
        *response.status_mut() = StatusCode::NO_CONTENT;
        add_cookie(
            &mut response,
            &set_cookie(
                &cookie_name(https, DESKTOP_ATTEMPT_COOKIE),
                challenge,
                600,
                https,
            ),
        );
        response
    }

    /// The three POSTs the terminal flow is made of. They are here rather than
    /// in `handle_auth` because they are the only sign-in routes with a body,
    /// and reading one takes the request apart.
    ///
    /// None of them is rate-limited beyond the ceiling on the table itself:
    /// starting a flow is the only one that costs anything to hold, and the
    /// ceiling is what bounds that.
    pub(super) async fn handle_device(
        &self,
        path: &str,
        headers: &HeaderMap,
        arrival: &Arrival,
        body: &[u8],
        source: &str,
    ) -> Reply {
        let payload: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
        let field = |name: &str| {
            payload
                .get(name)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string()
        };
        match path {
            // No account is needed to ask: the terminal has none yet, which is
            // the whole reason it is asking.
            "/api/auth/device" => {
                let Some((device, user)) = self.pending.start_for(source) else {
                    return write_json(
                        429,
                        &json!({"error": "too many sign-ins are pending; try again in a few minutes"}),
                    );
                };
                write_json(
                    200,
                    &json!({
                        "device_code": device,
                        "user_code": user,
                        "verification_url": format!(
                            "{}/auth/device?code={user}",
                            arrival.reader_origin()
                        ),
                        "expires_in": self.pending.max_age(),
                        "interval": DEVICE_POLL_INTERVAL,
                    }),
                )
            }
            // The one state-changing step, and the one a link alone must never
            // be able to take: a page someone else sends you must not be able
            // to put your identity on their terminal. So it is a POST with the
            // checks /auth/logout uses, and never a GET.
            "/api/auth/device/approve" => {
                if cross_site_refused(headers, arrival) {
                    return write_json(403, &cross_site_refusal());
                }
                let who = match self.authenticated_identity(headers, arrival).await {
                    Ok(who) => who,
                    Err(AuthenticationFailure::Unavailable) => {
                        return write_json(
                            503,
                            &json!({"error": "authentication service temporarily unavailable"}),
                        );
                    }
                    Err(AuthenticationFailure::Invalid) => Identity::anonymous(),
                };
                if !who.is_signed_in() {
                    return write_json(401, &json!({"error": "sign in to approve"}));
                }
                // The token this approval produces must not outlive the
                // credential approving it, or a token could approve its own
                // successor forever, past any bound the operator set. A
                // credential with no deadline this server can read (a GitHub
                // bearer, an agent grant) cannot approve.
                let Some(deadline) = self.credential_deadline(headers, arrival) else {
                    return write_json(401, &json!({"error": "sign in to approve"}));
                };
                if !self.pending.approve(&field("user_code"), &who, deadline) {
                    return plain(404, "that code is not one this server is waiting for");
                }
                write_json(200, &json!({"approved": true}))
            }
            // The terminal's poll. `authorization_pending` carries a 400, as
            // OAuth's own device flow answers it, so a client that already
            // knows the shape needs no special case for this one.
            "/api/auth/device/token" => match self.pending.claim(&field("device_code")) {
                DeviceOutcome::Pending => {
                    write_json(400, &json!({"error": "authorization_pending"}))
                }
                DeviceOutcome::Expired => write_json(400, &json!({"error": "expired_token"})),
                DeviceOutcome::Approved(who, deadline) => {
                    // Bounded together with browser sessions when the operator
                    // set a lifetime (see `Server::bound_sessions`), and never
                    // past the deadline of the credential that approved it.
                    let now = now_unix();
                    let expiry = (now + self.device_token_lifetime.as_secs() as i64).min(deadline);
                    if expiry <= now {
                        return write_json(400, &json!({"error": "expired_token"}));
                    }
                    // Device credentials have their own purpose and versioned
                    // envelope. Browser session cookies remain a separate
                    // credential even though both carry the same identity.
                    let token = sign_device(&self.key, &who, expiry);
                    write_json(200, &json!({"token": token, "expires_in": expiry - now}))
                }
            },
            _ => plain(404, "not found"),
        }
    }

    /// Names a browser the first time it is served a page, so an upload it
    /// makes without signing in belongs to it and to nobody else. Only pages
    /// carry it: an image or a font is not where a session starts.
    pub(super) fn issue_visitor(
        &self,
        headers: &HeaderMap,
        arrival: &Arrival,
        asset: &ShellFile,
        response: &mut Reply,
    ) {
        if !asset.kind.starts_with("text/html") {
            return;
        }
        let https = arrival.is_https();
        // The visitor cookie only names anonymous commenters. Where commenting
        // needs sign-in, the server neither sets it nor keeps one a browser
        // already holds.
        if !self.commenters.public {
            if cookie(headers, &cookie_name(https, VISITOR_COOKIE)).is_some() {
                add_cookie(
                    response,
                    &clear_cookie(&cookie_name(https, VISITOR_COOKIE), https),
                );
                set(response, "cache-control", "private, no-store");
            }
            return;
        }
        // An unsigned or forged cookie verifies as absent, so it is replaced
        // with a signed one.
        if let Some(value) = cookie(headers, &cookie_name(https, VISITOR_COOKIE)) {
            if !read_visitor(&self.key, &value).is_empty() {
                return;
            }
        }
        let value = sign_visitor(&self.key, &token::<16>(Encoding::Hex));
        add_cookie(
            response,
            &set_cookie(
                &cookie_name(https, VISITOR_COOKIE),
                &value,
                365 * 24 * 3600,
                https,
            ),
        );
        // This response carries a freshly minted visitor cookie, and a shared
        // cache handing that same identity to the next browser would defeat
        // the point of having one.
        set(response, "cache-control", "private, no-store");
    }
}

/// The body of `/api/config`: what this deployment will accept, so the
/// upload page can refuse a 30 MB mistake before it is sent rather than
/// after, plus the few facts about this deployment a page needs up front.
fn config_body(
    config: &librepaper_base::config::Configuration,
    latex: Option<&str>,
    agents: bool,
    local_builds: bool,
    dropbox_app_key: Option<&str>,
) -> serde_json::Value {
    let mut body = json!(config);
    if let Some(fields) = body.as_object_mut() {
        fields.insert("latex".to_string(), json!(latex.is_some()));
        // The pinned release directory URL, not the mirror root.
        fields.insert("latexMirror".to_string(), json!(latex));
        // The host's two switches, so the page offers nothing that would be refused.
        fields.insert("agents".to_string(), json!(agents));
        fields.insert("local_builds".to_string(), json!(local_builds));
        // The key is public in a PKCE sign-in. Absent, the page offers no Dropbox.
        if let Some(key) = dropbox_app_key {
            fields.insert("dropbox".to_string(), json!({ "app_key": key }));
        }
        // The server version, so a diagnostics report can name the build.
        fields.insert("version".to_string(), json!(env!("CARGO_PKG_VERSION")));
    }
    body
}

#[cfg(test)]
mod tests {
    use super::{config_body, parse_state, set_cookie};
    use librepaper_base::auth::{cookie_name, SESSION_COOKIE};

    #[test]
    fn the_config_names_the_dropbox_app_only_when_there_is_one() {
        let config = librepaper_base::config::Configuration::default();
        let body = config_body(&config, None, true, true, None);
        assert!(body.get("dropbox").is_none(), "{body}");
        let body = config_body(&config, None, true, true, Some("abc123"));
        assert_eq!(body["dropbox"], serde_json::json!({ "app_key": "abc123" }));
    }

    #[test]
    fn the_state_cookie_reads_with_or_without_a_desktop_field() {
        let challenge = "a".repeat(64);
        // A cookie from before the desktop field existed has four fields.
        assert_eq!(
            parse_state("github|state-1|%2Fdocs|verifier-1"),
            Some(("github", "state-1", "%2Fdocs", "verifier-1", None))
        );
        // A browser sign-in writes the field empty.
        assert_eq!(
            parse_state("github|state-1|%2Fdocs|verifier-1|"),
            Some(("github", "state-1", "%2Fdocs", "verifier-1", None))
        );
        assert_eq!(
            parse_state(&format!("github|state-1|%2Fdocs|verifier-1|{challenge}")),
            Some((
                "github",
                "state-1",
                "%2Fdocs",
                "verifier-1",
                Some(challenge.as_str())
            ))
        );
        // A field that is not a challenge makes the whole cookie unreadable.
        assert!(parse_state("github|state-1|%2Fdocs|verifier-1|not-a-challenge").is_none());
    }

    #[test]
    fn https_session_cookie_is_secure_host_only_and_http_only() {
        let name = cookie_name(true, SESSION_COOKIE);
        let cookie = set_cookie(&name, "signed-session", 3600, true);

        assert_eq!(name, "__Host-librepaper_session");
        assert!(cookie.contains("; Path=/"), "{cookie}");
        assert!(cookie.contains("; Secure"), "{cookie}");
        assert!(cookie.contains("; HttpOnly"), "{cookie}");
        assert!(cookie.contains("; SameSite=Lax"), "{cookie}");
        assert!(
            !cookie.to_ascii_lowercase().contains("; domain="),
            "{cookie}"
        );

        // The host-only cookie belongs to the reader. SameSite does not
        // distinguish its sibling document host, so the request guard must
        // still reject a docs-origin request even when that cookie is sent.
        let origins = crate::server::origins::Origins::configure(
            "https://paper.example",
            Some("https://docs.paper.example"),
        )
        .unwrap();
        assert_ne!(
            origins.reader().unwrap().host(),
            origins.docs().unwrap().host()
        );
    }
}
