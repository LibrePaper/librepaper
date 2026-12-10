//! Who else may see a document: links that carry a role.

use super::*;

/// The header a browser presents a link key on, and the query parameter the
/// socket carries it in -- the one place a browser cannot set a header. The
/// key itself never reaches a log: what is recorded anywhere is its hash.
pub const LINK_HEADER: &str = "x-librepaper-key";

pub const LINK_PARAM: &str = "k";

/// How long a new link lasts unless another expiry is asked for. A round of
/// review has an end, and a link that lives for ever is a leak waiting for a
/// forwarded email; the dialog offers to renew, which mints a new key.
pub const LINK_DEFAULT_SECONDS: i64 = 7 * 24 * 3600;

pub(super) const MAX_LINK_LABEL: usize = 80;

/// Reads a budget that may be omitted, null or a number. Omitted is None (the
/// default), null is Some(None) and a number is Some(Some(n)), so the three
/// cases stay apart.
fn double_option<'de, D>(deserializer: D) -> Result<Option<Option<i64>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::<i64>::deserialize(deserializer).map(Some)
}

/// What one call to the share route asks for. Exactly one of the four fields
/// is present: a request that names none, or several, is refused.
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct ShareRequest {
    #[serde(default)]
    pub(super) create: Option<CreateRequest>,
    /// Changes to a row's name, expiry or budget, leaving its key alone.
    #[serde(default)]
    pub(super) update: Option<UpdateRequest>,
    /// A new key for a row that keeps its kind, role, name, expiry and budget.
    #[serde(default)]
    pub(super) replace: Option<ReplaceRequest>,
    #[serde(default)]
    pub(super) revoke: Option<RevokeRequest>,
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct CreateRequest {
    /// `link` or `token`.
    #[serde(default)]
    pub(super) kind: String,
    #[serde(default)]
    pub(super) role: String,
    /// A memo for the owner. Required for a token, where it is the name the
    /// token's work is shown under.
    #[serde(default)]
    pub(super) name: String,
    /// A duration such as `7d` or `24h`. A link may also say `never`, and an
    /// absent one gets the default. A token needs one and refuses `never`.
    #[serde(default)]
    pub(super) until: String,
    /// Comment actions per clock hour; null or absent uses the deployment's
    /// ordinary comment limit.
    #[serde(default)]
    pub(super) budget: Option<i64>,
    /// Whether the link may be held without signing in. Absent is false. Only
    /// a link can say true, and only for a role the deployment's `[access]`
    /// switches allow.
    #[serde(default)]
    pub(super) anonymous: Option<bool>,
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct UpdateRequest {
    #[serde(default)]
    pub(super) id: String,
    #[serde(default)]
    pub(super) name: Option<String>,
    /// Absent or empty leaves the expiry where it is.
    #[serde(default)]
    pub(super) until: Option<String>,
    /// Absent keeps the budget, null returns it to the deployment's ordinary
    /// comment limit, a number sets it.
    #[serde(default, deserialize_with = "double_option")]
    pub(super) budget: Option<Option<i64>>,
    /// Absent keeps the setting; see `CreateRequest::anonymous`.
    #[serde(default)]
    pub(super) anonymous: Option<bool>,
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct ReplaceRequest {
    #[serde(default)]
    pub(super) id: String,
    /// A fresh expiry, under the rules of create. Absent keeps the row's own.
    #[serde(default)]
    pub(super) until: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct RevokeRequest {
    #[serde(default)]
    pub(super) id: String,
}

/// When a new link stops working. Absent means the default, `never` means it
/// does not expire, and anything else is a duration the retention flag already
/// knows how to read.
pub(super) fn link_expiry(asked: &str) -> Result<String, String> {
    let asked = asked.trim();
    if asked.eq_ignore_ascii_case("never") {
        return Ok(String::new());
    }
    let seconds = if asked.is_empty() {
        LINK_DEFAULT_SECONDS
    } else {
        librepaper_document::document::retention::parse_retention(asked)
            .map_err(|_| "an expiry is a duration such as 180d or 24h, or 'never'".to_string())?
    };
    if seconds <= 0 {
        return Err("an expiry is a duration such as 180d or 24h, or 'never'".to_string());
    }
    // A day too far to write down would come back empty, which reads as no
    // expiry at all, so it is refused rather than stored.
    librepaper_base::util::now_unix()
        .checked_add(seconds)
        .map(librepaper_base::util::format_unix)
        .filter(|until| !until.is_empty())
        .ok_or_else(|| "that expiry is too far away".to_string())
}

/// When a new token stops working. A token must expire, so an absent expiry
/// and `never` are both refused.
pub(super) fn token_expiry(asked: &str) -> Result<String, String> {
    let asked = asked.trim();
    if asked.is_empty() || asked.eq_ignore_ascii_case("never") {
        return Err("a token needs an expiry such as 1d, 7d, 30d, 180d or 365d".to_string());
    }
    link_expiry(asked)
}

/// The provider namespace of a catalog account identity.
pub(super) fn provider_of(id: &str) -> String {
    id.split_once(':')
        .map(|(provider, _)| provider.to_string())
        .unwrap_or_default()
}

/// The bearer string for an agent token on the deployment at `origin`.
pub(super) fn agent_token_text(origin: &str, slug: &str, key: &LinkKey) -> Result<String, String> {
    let slug = slug.parse().map_err(|_| "not a project slug".to_string())?;
    Ok(ids::AgentToken {
        origin: origin.to_string(),
        slug,
        key: key.expose().to_string(),
    }
    .to_string())
}

/// The key that seals a link key, from the deployment's session key. A purpose
/// string of its own keeps it off the key that signs sessions: the two are
/// derived from the same root and are used for different things.
fn sealing_key(session_key: &[u8]) -> chacha20poly1305::Key {
    let mut digest = Sha256::new();
    digest.update(b"librepaper-share-link-v1");
    digest.update(session_key);
    chacha20poly1305::Key::from(<[u8; 32]>::from(digest.finalize()))
}

/// A link key as the catalogue holds it: a nonce and the sealed bytes, so what
/// is written down is useless to anybody who does not also hold the
/// deployment's session key -- which is a file in the secrets directory, and
/// never in the catalogue. The digest goes on doing the whole job of admitting
/// a caller; this is only how the URL is said again.
///
/// An agent token is sealed the same way, and for the same reason: so its
/// owner can copy the token text again from the Agent panel. The digest of
/// its key still admits a caller alone, and a copy of the catalogue without the
/// session key holds a token that is useless to present.
pub fn seal_link_key(session_key: &[u8], key: &str) -> Vec<u8> {
    use chacha20poly1305::aead::{Aead, KeyInit};
    let cipher = chacha20poly1305::XChaCha20Poly1305::new(&sealing_key(session_key));
    let nonce = librepaper_base::util::random::<24>();
    let Ok(sealed) = cipher.encrypt(&chacha20poly1305::XNonce::from(nonce), key.as_bytes()) else {
        return Vec::new();
    };
    [nonce.as_slice(), sealed.as_slice()].concat()
}

/// The key back, or nothing. Nothing is an ordinary answer: a link minted
/// before the catalogue kept the key at all has no sealed copy, and a
/// deployment whose session key was replaced can no longer read the ones it
/// has. Either way the link goes on working -- its digest is what admits
/// anybody -- and only the offer to copy its URL is missing.
pub fn open_link_key(session_key: &[u8], sealed: &[u8]) -> String {
    use chacha20poly1305::aead::{Aead, KeyInit};
    if sealed.len() <= 24 {
        return String::new();
    }
    let cipher = chacha20poly1305::XChaCha20Poly1305::new(&sealing_key(session_key));
    let (nonce, body) = sealed.split_at(24);
    let Ok(nonce) = chacha20poly1305::XNonce::try_from(nonce) else {
        return String::new();
    };
    match cipher.decrypt(&nonce, body) {
        Ok(key) => String::from_utf8(key).unwrap_or_default(),
        Err(_) => String::new(),
    }
}

impl Server {
    /// Mints a read link for this document and returns the path to hand out.
    /// The key is generated before the write, as the share route does, since
    /// the write is what commits it. The document's other links stay as they
    /// are.
    pub(super) async fn mint_read_link(
        &self,
        slug: &str,
        caller: &Caller,
    ) -> Result<String, ModifyError> {
        let key = LinkKey::mint();
        let link = LinkGrant {
            hash: key.digest().to_hex(),
            role: Role::Reader.as_str().to_string(),
            sealed: seal_link_key(&self.key, key.expose()),
            since: librepaper_base::util::timestamp(),
            until: librepaper_base::util::format_unix(
                librepaper_base::util::now_unix() + LINK_DEFAULT_SECONDS,
            ),
            ..Default::default()
        };
        let actor = caller
            .authority(true)
            .map_err(|InvalidCredential| ModifyError::Refused("invalid account".into()))?;
        self.store
            .modify_as_owner(slug, &actor, |entry| {
                entry.add_link(link.clone());
                Ok(())
            })
            .await?;
        Ok(format!("/docs/{slug}/{}", key.expose()))
    }

    /// Who a document is shared with, and -- for its owner -- the changes to
    /// that. Reading takes a place on the document by name, so a commenter can
    /// see who else is in the room; a reader who arrived by link is not shown
    /// the other reviewers, which is most of the point of a blind review.
    /// Writing takes the owner: an editor cannot share, because the owner is
    /// the one whose quota and whose name are on the document.
    pub(super) async fn handle_share(
        &self,
        request: Request<Body>,
        arrival: &Arrival,
        slug: &str,
    ) -> Reply {
        if !self.valid_slug(slug) {
            return write_json(400, &json!({"error": "bad slug"}));
        }
        let headers = request.headers().clone();
        let method = request.method().clone();
        // The link key arrives in its header. The query form is for the socket
        // handshake only.
        //
        // The share route is the owner's alone now: a named editor used to be
        // shown a read-only version of it, but a document names its coauthors
        // through a link these days, and a stranger -- named or not -- learns
        // nothing from this route, not even that the document is there.
        let auth = match self
            .authorize_fresh::<access::rung::Owner>(&headers, arrival, slug, None)
            .await
        {
            Ok(auth) => auth,
            Err(refusal) => return access::deny(&refusal),
        };
        if auth.viewer.id.is_signed_in() && !self.provider_configured(&auth.viewer.id) {
            return write_json(
                401,
                &json!({"error": "authentication provider is not configured"}),
            );
        }
        if method == Method::GET {
            return write_json(
                200,
                &self.sharing_json(&auth.entry, &arrival.reader_origin()),
            );
        }
        if method != Method::POST {
            return plain(405, "method not allowed");
        }
        if cross_site_refused(&headers, arrival) {
            return write_json(403, &cross_site_refusal());
        }

        let Ok(body) = to_bytes(request.into_body(), 1 << 16).await else {
            return write_json(400, &json!({"error": "bad request"}));
        };
        let Ok(asked) = serde_json::from_slice::<ShareRequest>(&body) else {
            return write_json(400, &json!({"error": "bad request"}));
        };
        let actions = [
            asked.create.is_some(),
            asked.update.is_some(),
            asked.replace.is_some(),
            asked.revoke.is_some(),
        ];
        if actions.iter().filter(|present| **present).count() != 1 {
            return write_json(
                400,
                &json!({"error": "a share request is exactly one of create, update, replace or revoke"}),
            );
        }
        // The body was an await boundary, so ownership is decided again and
        // the plan and the write both run against the fresh entry and viewer.
        let shared = self
            .mutate(&auth, |current_who, current_entry| {
                async move {
                    // Everything a bad request can get wrong is answered here, with the
                    // reason, before the write. A new key is minted before the write too,
                    // because the write is what commits it; whether it does anything for
                    // anybody is `role_of`'s business from here on.
                    let mut created: Option<Value> = None;
                    let mut add: Option<LinkGrant> = None;
                    let mut swap: Option<(String, LinkGrant)> = None;
                    let mut change: Option<(String, UpdateRequest)> = None;
                    let mut remove: Option<String> = None;
                    if let Some(wanted) = &asked.create {
                        match self.plan_create(slug, &arrival.reader_origin(), wanted, &current_who)
                        {
                            Ok((grant, shown)) => {
                                created = Some(shown);
                                add = Some(grant);
                            }
                            Err(message) => return write_json(400, &json!({"error": message})),
                        }
                    }
                    if let Some(wanted) = asked.update {
                        let Some(existing) = current_entry.link_by_id(&wanted.id) else {
                            return write_json(
                                404,
                                &json!({"error": "nothing is shared under that id"}),
                            );
                        };
                        if let Err(message) = check_update(existing, &wanted, self.anonymous) {
                            return write_json(400, &json!({"error": message}));
                        }
                        change = Some((wanted.id.clone(), wanted));
                    }
                    if let Some(wanted) = &asked.replace {
                        let Some(existing) = current_entry.link_by_id(&wanted.id) else {
                            return write_json(
                                404,
                                &json!({"error": "nothing is shared under that id"}),
                            );
                        };
                        match self.plan_replace(
                            slug,
                            &arrival.reader_origin(),
                            existing,
                            wanted,
                            &current_who,
                        ) {
                            Ok((grant, shown)) => {
                                created = Some(shown);
                                swap = Some((wanted.id.clone(), grant));
                            }
                            Err(message) => return write_json(400, &json!({"error": message})),
                        }
                    }
                    if let Some(wanted) = &asked.revoke {
                        if current_entry.link_by_id(&wanted.id).is_none() {
                            return write_json(
                                404,
                                &json!({"error": "nothing is shared under that id"}),
                            );
                        }
                        remove = Some(wanted.id.clone());
                    }

                    let now = librepaper_base::util::now_unix();
                    let Ok(mutation_actor) =
                        current_who.authority(self.ceiling_for(&current_who.id))
                    else {
                        return write_json(401, &json!({"error": "invalid account"}));
                    };
                    let anonymous = self.anonymous;
                    let updated = self
                        .store
                        .modify_as_owner(slug, &mutation_actor, |entry| {
                            if let Some(link) = &add {
                                entry.add_link(link.clone());
                            }
                            if let Some((id, link)) = &swap {
                                if !entry.replace_link(id, link.clone()) {
                                    return Err("nothing is shared under that id".to_string());
                                }
                                // The old key names nothing any more, so a guest recorded
                                // against it is not a guest of this document's link either.
                                entry.prune_guests(now);
                            }
                            if let Some((id, wanted)) = &change {
                                let Some(existing) = entry.link_by_id(id) else {
                                    return Err("nothing is shared under that id".to_string());
                                };
                                let mut link = existing.clone();
                                apply_update(&mut link, wanted, anonymous)?;
                                entry.replace_link(id, link);
                            }
                            if let Some(id) = &remove {
                                if !entry.drop_link(id) {
                                    return Err("nothing is shared under that id".to_string());
                                }
                                entry.prune_guests(now);
                            }
                            Ok(())
                        })
                        .await;
                    let entry = match updated {
                        Ok(entry) => entry,
                        Err(ModifyError::NotFound) => {
                            return write_json(404, &json!({"error": "not found"}))
                        }
                        Err(ModifyError::OwnershipChanged) => {
                            return write_json(409, &json!({"error": "ownership changed"}))
                        }
                        Err(ModifyError::Refused(message)) => {
                            return write_json(400, &json!({"error": message}));
                        }
                        Err(ModifyError::Storage(err)) => {
                            tracing::warn!("could not record the sharing of {slug}: {err}");
                            return write_json(
                                500,
                                &json!({"error": "could not record the change"}),
                            );
                        }
                    };
                    // Replacements and revocations both land here: whatever just changed,
                    // any socket already open on this document may no longer be entitled
                    // to what it is holding.
                    self.reauthorize(slug).await;
                    let mut shown = self.sharing_json(&entry, &arrival.reader_origin());
                    if let Some(created) = created {
                        shown["created"] = created;
                    }
                    write_json(200, &shown)
                }
            })
            .await;
        match shared {
            Ok(reply) => reply,
            Err(refusal) => access::deny(&refusal),
        }
    }

    /// The row a `create` asks for and the `created` object that tells the
    /// owner its credential. The credential is shown once in `created`, but
    /// both a link's key and a token's key are sealed into their rows, so the
    /// owner can copy either again from the listing.
    fn plan_create(
        &self,
        slug: &str,
        origin: &str,
        wanted: &CreateRequest,
        owner: &Viewer,
    ) -> Result<(LinkGrant, Value), String> {
        if matches!(wanted.budget, Some(budget) if budget < 0) {
            return Err("a budget is a non-negative number of comments per hour".to_string());
        }
        let name = clean(&wanted.name, MAX_LINK_LABEL).trim().to_string();
        let key = LinkKey::mint();
        let mut grant = LinkGrant {
            hash: key.digest().to_hex(),
            since: librepaper_base::util::timestamp(),
            label: name.clone(),
            budget: wanted.budget,
            ..Default::default()
        };
        let shown = match wanted.kind.trim() {
            "link" => {
                let role = wanted
                    .role
                    .parse::<Role>()
                    .map_err(|_| "a link is 'reader', 'commenter', 'suggester' or 'editor'")?;
                grant.role = role.as_str().to_string();
                if wanted.anonymous == Some(true) {
                    allow_anonymous(role, self.anonymous)?;
                    grant.anonymous = true;
                }
                grant.until = link_expiry(&wanted.until)?;
                grant.sealed = seal_link_key(&self.key, key.expose());
                json!({"id": grant.id(), "kind": "link", "url": format!("/docs/{slug}/{}", key.expose())})
            }
            "token" => {
                if !self.agents {
                    return Err(AGENTS_OFF.to_string());
                }
                let role = wanted
                    .role
                    .parse::<Role>()
                    .map_err(|_| "a token is 'read', 'comment', 'suggest' or 'edit'")?;
                if name.is_empty() {
                    return Err("a token needs a name".to_string());
                }
                if wanted.anonymous == Some(true) {
                    return Err("a token cannot be used without signing in".to_string());
                }
                grant.role = role.as_str().to_string();
                grant.until = token_expiry(&wanted.until)?;
                grant.kind = LinkKind::Agent;
                grant.owner_generation = owner.id.session_generation.clone();
                grant.sealed = seal_link_key(&self.key, key.expose());
                json!({"id": grant.id(), "kind": "token", "token": agent_token_text(origin, slug, &key)?})
            }
            _ => return Err("a share is a 'link' or a 'token'".to_string()),
        };
        Ok((grant, shown))
    }

    /// The row that stands in for `existing` under a new key, and its
    /// `created` object. Kind, role, name and budget carry over, and so does
    /// the expiry unless the request gives a fresh one.
    fn plan_replace(
        &self,
        slug: &str,
        origin: &str,
        existing: &LinkGrant,
        wanted: &ReplaceRequest,
        owner: &Viewer,
    ) -> Result<(LinkGrant, Value), String> {
        if existing.kind == LinkKind::Agent && !self.agents {
            return Err(AGENTS_OFF.to_string());
        }
        let key = LinkKey::mint();
        let mut grant = existing.clone();
        grant.hash = key.digest().to_hex();
        grant.since = librepaper_base::util::timestamp();
        if let Some(until) = wanted
            .until
            .as_deref()
            .filter(|until| !until.trim().is_empty())
        {
            grant.until = match existing.kind {
                LinkKind::Link => link_expiry(until)?,
                LinkKind::Agent => token_expiry(until)?,
            };
        }
        let shown = match existing.kind {
            LinkKind::Link => {
                grant.sealed = seal_link_key(&self.key, key.expose());
                json!({"id": grant.id(), "kind": "link", "url": format!("/docs/{slug}/{}", key.expose())})
            }
            LinkKind::Agent => {
                grant.sealed = seal_link_key(&self.key, key.expose());
                grant.owner_generation = owner.id.session_generation.clone();
                json!({"id": grant.id(), "kind": "token", "token": agent_token_text(origin, slug, &key)?})
            }
        };
        Ok((grant, shown))
    }

    /// Everything the Sharing panel draws: the owner's own URL, every live
    /// link and agent token, oldest first, and what this deployment's switches will let the owner offer.
    /// Only the owner ever asks for this, so nothing here is held back from
    /// the caller. A link's and a token's key are each opened from their
    /// sealed copy, so the owner can copy either again. `origin` is the
    /// reader origin the token text is built on, the same one creation uses.
    pub(super) fn sharing_json(&self, entry: &IndexEntry, origin: &str) -> Value {
        let now = librepaper_base::util::now_unix();
        // An editor link is open to every account when the owners or editors
        // list admits every account, so then no suggester limit applies either.
        let editor_open = self.owners.admits_every_account() || self.editors.admits_every_account();
        let mut links = Vec::new();
        let mut tokens = Vec::new();
        // An expired link admits nobody, so the panel is not shown it. An
        // expired connection can still be renewed with its refresh token until
        // the grace runs out, so the owner keeps seeing it, to revoke it. A
        // row a replayed code killed can never be used or renewed again, so
        // it is not shown at all.
        let renewable_since = now - super::connector::REFRESH_GRACE_SECONDS;
        for row in entry.links.iter().filter(|row| {
            row.owner_generation != super::connector::SPENT_GENERATION
                && (row.live_at(now)
                    || (row.kind == LinkKind::Agent
                        && librepaper_base::util::parse_timestamp(&row.until)
                            .is_some_and(|until| until > renewable_since)))
        }) {
            match row.kind {
                LinkKind::Link => {
                    // The key itself, from the sealed copy the catalogue keeps.
                    // It is the one thing the owner cannot get anywhere else: a
                    // link is its URL. Empty where the seal cannot be opened,
                    // which the panel reads as "no URL to offer" and answers
                    // with the offer to replace the link.
                    let key = open_link_key(&self.key, &row.sealed);
                    let url = if key.is_empty() {
                        String::new()
                    } else {
                        format!("/docs/{}/{key}", entry.slug)
                    };
                    links.push(json!({
                        "id": row.id(),
                        "role": row.granted().as_str(),
                        "name": row.label,
                        "url": url,
                        "key": key,
                        "since": row.since,
                        "until": row.until,
                        "budget": row.budget,
                        "anonymous": row.anonymous,
                    }));
                }
                LinkKind::Agent => {
                    // The same sealed copy a link keeps. Where it cannot be
                    // opened, the row has no token to offer and no `token`
                    // field; the token still works, it just cannot be copied.
                    let token = open_link_key(&self.key, &row.sealed)
                        .parse::<LinkKey>()
                        .ok()
                        .and_then(|key| agent_token_text(origin, &entry.slug, &key).ok());
                    let mut shown = json!({
                        "id": row.id(),
                        "role": row.role,
                        "name": row.label,
                        "since": row.since,
                        "until": row.until,
                        "budget": row.budget,
                        "expired": !row.live_at(now),
                    });
                    if let Some(token) = token {
                        shown["token"] = json!(token);
                    }
                    tokens.push(shown);
                }
            }
        }
        json!({
            "slug": entry.slug,
            // The owner's own way in: the bare URL, which opens for the owner
            // by their sign-in and for nobody else. It is a link in the
            // dialog's sense only so far as it can be copied; there is
            // nothing to mint, rotate or expire about it.
            "url": format!("/docs/{}", entry.slug),
            // A visitor's key names a browser rather than a person, and is the
            // same value that owns their other uploads, so it is not a thing
            // to print: the dialog says "this browser" instead.
            "owner": {
                "login": if entry.publisher.starts_with(VISITOR_PREFIX) {
                    String::new()
                } else {
                    entry.publisher.clone()
                },
                "name": if entry.publisher.starts_with(VISITOR_PREFIX) {
                    ""
                } else {
                    entry.owner_name()
                },
                "provider": provider_of(&entry.publisher_id),
                "id": entry.publisher_id,
                "visitor": entry.publisher.starts_with(VISITOR_PREFIX),
            },
            "links": links,
            "tokens": tokens,
            "can_share": true,
            // What the deployment's switches allow, so the dialog offers only
            // the choices that would actually be accepted.
            "owners": self.owners.public_description(),
            // Kept for older clients, which read the owners list under its
            // former name.
            "publishers": self.owners.public_description(),
            "editors": self.editors.public_description(),
            "suggesters": self.suggesters.public_description(),
            // Which link roles the dialog may offer: `available` is false when
            // no account could ever act in the role, `limited` when only some
            // accounts could.
            "link_roles": {
                "editor": {
                    "available": !(self.owners.admits_nobody() && self.editors.admits_nobody()),
                    "limited": !editor_open,
                },
                "suggester": {
                    "available": !(self.owners.admits_nobody() && self.editors.admits_nobody())
                        || !self.suggesters.admits_nobody(),
                    "limited": !(editor_open || self.suggesters.admits_every_account()),
                },
            },
            "commenters_policy": self.commenters.public_description(),
            // Which link roles may be marked anonymous, so the dialog offers
            // the switch only where it would be accepted.
            "anonymous": {
                "reads": self.anonymous.reads,
                "comments": self.anonymous.comments,
                "suggests": self.anonymous.suggests,
                "edits": self.anonymous.edits,
            },
            // Whether this deployment allows agents at all.
            "agents": self.agents,
            // Whether the Agent panel offers the chat-app connector block.
            "connectors": self.connectors_open(),
        })
    }
}

/// Checks an `update` against the row it names, so a bad duration or a bad
/// token field is answered with its reason before anything is written.
fn check_update(
    existing: &LinkGrant,
    wanted: &UpdateRequest,
    anonymous: AnonymousAccess,
) -> Result<(), String> {
    apply_update(&mut existing.clone(), wanted, anonymous)
}

/// Refuses to mark a link of this role anonymous when the deployment's switch
/// for that role is off.
fn allow_anonymous(role: Role, anonymous: AnonymousAccess) -> Result<(), String> {
    if anonymous.allows(role) {
        Ok(())
    } else {
        Err(format!(
            "this deployment does not allow {} links without sign-in",
            role.as_str()
        ))
    }
}

/// Applies an `update` to a row: only the fields it sends change, and the
/// key never does.
fn apply_update(
    link: &mut LinkGrant,
    wanted: &UpdateRequest,
    anonymous: AnonymousAccess,
) -> Result<(), String> {
    if matches!(wanted.budget, Some(Some(budget)) if budget < 0) {
        return Err("a budget is a non-negative number of comments per hour".to_string());
    }
    if let Some(name) = &wanted.name {
        let name = clean(name, MAX_LINK_LABEL).trim().to_string();
        if name.is_empty() && link.kind == LinkKind::Agent {
            return Err("a token needs a name".to_string());
        }
        link.label = name;
    }
    if let Some(until) = wanted
        .until
        .as_deref()
        .filter(|until| !until.trim().is_empty())
    {
        link.until = match link.kind {
            LinkKind::Link => link_expiry(until)?,
            LinkKind::Agent => token_expiry(until)?,
        };
    }
    if let Some(budget) = wanted.budget {
        link.budget = budget;
    }
    if let Some(wanted_anonymous) = wanted.anonymous {
        if wanted_anonymous {
            if link.kind == LinkKind::Agent {
                return Err("a token cannot be used without signing in".to_string());
            }
            allow_anonymous(link.granted(), anonymous)?;
        }
        link.anonymous = wanted_anonymous;
    }
    Ok(())
}

#[cfg(test)]
mod link_key_tests {
    use super::*;

    /// What the catalogue holds is the key, and only to the deployment that
    /// sealed it. The panel's offer to copy a link rests on this: the row
    /// carries the URL back, and a copy of the catalogue without the secrets
    /// directory carries nothing.
    #[test]
    fn a_sealed_key_comes_back_only_to_the_key_that_sealed_it() {
        let session = b"a deployment's session key".to_vec();
        let key = LinkKey::mint();
        let sealed = seal_link_key(&session, key.expose());
        assert_ne!(
            sealed,
            key.expose().as_bytes(),
            "the key is not written down as it is"
        );
        assert!(!sealed
            .windows(key.expose().len())
            .any(|window| window == key.expose().as_bytes()));
        assert_eq!(open_link_key(&session, &sealed), key.expose());
        assert_eq!(
            open_link_key(b"another deployment", &sealed),
            "",
            "another deployment's secret opens nothing"
        );
        assert_eq!(
            open_link_key(&session, &[]),
            "",
            "and a link from before the catalogue kept a key has nothing to open"
        );
    }

    /// Two seals of the same key differ, because each carries its own nonce.
    /// Nothing depends on this, but a deterministic ciphertext would leak that
    /// two documents were shared with the same key, which is not a thing this
    /// column should be able to say.
    #[test]
    fn sealing_the_same_key_twice_writes_down_two_different_things() {
        let session = b"a deployment's session key".to_vec();
        let key = LinkKey::mint();
        assert_ne!(
            seal_link_key(&session, key.expose()),
            seal_link_key(&session, key.expose())
        );
    }
}

#[cfg(test)]
mod link_expiry_tests {
    use super::*;

    #[test]
    fn an_unset_expiry_defaults_to_seven_days() {
        let before = librepaper_base::util::now_unix();
        let until = link_expiry("").expect("the default expiry is valid");
        let after = librepaper_base::util::now_unix();
        let until = librepaper_base::util::parse_timestamp(&until).expect("expiry is a timestamp");

        assert!((before + 7 * 24 * 3600..=after + 7 * 24 * 3600).contains(&until));
    }

    /// A duration past what a timestamp can hold would format as empty, the
    /// value that means no expiry, so a token could be made permanent by
    /// asking for a very long one. Both kinds refuse it.
    #[test]
    fn an_expiry_too_far_away_is_refused_not_stored_as_none() {
        assert!(link_expiry("1000000000d").is_err());
        assert!(token_expiry("1000000000d").is_err());
        assert!(token_expiry("180d").is_ok_and(|until| !until.is_empty()));
    }

    /// A token for a CI job lasts a year.
    #[test]
    fn a_token_may_last_a_year() {
        let before = librepaper_base::util::now_unix();
        let until = token_expiry("365d").expect("a year is a valid token expiry");
        let after = librepaper_base::util::now_unix();
        let until = librepaper_base::util::parse_timestamp(&until).expect("expiry is a timestamp");

        assert!((before + 365 * 24 * 3600..=after + 365 * 24 * 3600).contains(&until));
        assert!(token_expiry("").is_err());
        assert!(token_expiry("never").is_err());
    }
}

#[cfg(test)]
mod request_shape_tests {
    use super::*;

    #[test]
    fn a_budget_is_omitted_null_or_a_number() {
        let omitted: UpdateRequest = serde_json::from_str(r#"{"id":"a"}"#).unwrap();
        assert_eq!(omitted.budget, None);
        let cleared: UpdateRequest = serde_json::from_str(r#"{"id":"a","budget":null}"#).unwrap();
        assert_eq!(cleared.budget, Some(None));
        let set: UpdateRequest = serde_json::from_str(r#"{"id":"a","budget":5}"#).unwrap();
        assert_eq!(set.budget, Some(Some(5)));
    }

    #[test]
    fn the_old_request_shapes_are_not_requests() {
        assert!(serde_json::from_str::<ShareRequest>(r#"{"link":{"role":"reader"}}"#).is_err());
        assert!(serde_json::from_str::<ShareRequest>(r#"{"revoke":"reader"}"#).is_err());
    }

    #[test]
    fn a_replace_may_carry_a_fresh_expiry() {
        let replace: ReplaceRequest = serde_json::from_str(r#"{"id":"a","until":"7d"}"#).unwrap();
        assert_eq!(replace.until.as_deref(), Some("7d"));
        let bare: ReplaceRequest = serde_json::from_str(r#"{"id":"a"}"#).unwrap();
        assert_eq!(bare.until, None);
    }

    #[test]
    fn a_token_needs_a_real_expiry() {
        assert!(token_expiry("").is_err());
        assert!(token_expiry("never").is_err());
        assert!(token_expiry("1d").is_ok());
        assert!(token_expiry("180d").is_ok());
    }

    #[test]
    fn an_update_never_empties_a_token_name_or_makes_it_permanent() {
        let mut token = LinkGrant {
            kind: LinkKind::Agent,
            label: "assistant".into(),
            ..Default::default()
        };
        let blank = UpdateRequest {
            id: "a".into(),
            name: Some(" ".into()),
            ..Default::default()
        };
        assert!(apply_update(&mut token, &blank, Default::default()).is_err());
        let forever = UpdateRequest {
            id: "a".into(),
            until: Some("never".into()),
            ..Default::default()
        };
        assert!(apply_update(&mut token, &forever, Default::default()).is_err());
        let mut link = LinkGrant::default();
        assert!(apply_update(&mut link, &forever, Default::default()).is_ok());
        assert!(link.until.is_empty());
    }

    #[test]
    fn an_update_marks_a_link_anonymous_only_where_the_switch_allows() {
        let on = UpdateRequest {
            id: "a".into(),
            anonymous: Some(true),
            ..Default::default()
        };
        let mut link = LinkGrant {
            role: "commenter".into(),
            ..Default::default()
        };
        let error = apply_update(&mut link, &on, Default::default()).unwrap_err();
        assert_eq!(
            error,
            "this deployment does not allow commenter links without sign-in"
        );
        assert!(!link.anonymous);
        let comments = AnonymousAccess {
            comments: true,
            ..Default::default()
        };
        assert!(apply_update(&mut link, &on, comments).is_ok());
        assert!(link.anonymous);
        let absent = UpdateRequest {
            id: "a".into(),
            ..Default::default()
        };
        apply_update(&mut link, &absent, Default::default()).unwrap();
        assert!(link.anonymous, "absent leaves the flag where it is");
        let off = UpdateRequest {
            id: "a".into(),
            anonymous: Some(false),
            ..Default::default()
        };
        apply_update(&mut link, &off, Default::default()).unwrap();
        assert!(!link.anonymous);
        let mut token = LinkGrant {
            kind: LinkKind::Agent,
            role: "reader".into(),
            ..Default::default()
        };
        let all = AnonymousAccess {
            reads: true,
            comments: true,
            suggests: true,
            edits: true,
        };
        assert!(apply_update(&mut token, &on, all).is_err());
    }
}
