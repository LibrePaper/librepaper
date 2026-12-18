//! Account storage status, including each document's editing log.

use super::*;

use librepaper_engine::storage::postgres::DocumentStorage;

const UPLOAD_CHECK_BODY_LIMIT: usize = 256;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct UploadCheck {
    bytes: u64,
    #[serde(default)]
    sha: Option<librepaper_base::digest::Digest>,
}

async fn read_upload_check(request: Request<Body>, asset: bool) -> Result<UploadCheck, Reply> {
    let body = to_bytes(request.into_body(), UPLOAD_CHECK_BODY_LIMIT)
        .await
        .map_err(|_| write_json(400, &json!({"error":"invalid payload"})))?;
    let value: UploadCheck = serde_json::from_slice(&body)
        .map_err(|_| write_json(400, &json!({"error":"invalid payload"})))?;
    if !valid_upload_check(&value, asset) {
        return Err(write_json(400, &json!({"error":"invalid payload"})));
    }
    Ok(value)
}

fn valid_upload_check(value: &UploadCheck, asset: bool) -> bool {
    if asset {
        value.bytes > 0
    } else {
        value.sha.is_none()
    }
}

fn quota_reply(fits: bool, scope: Option<&str>, remaining: Option<u64>) -> Reply {
    let mut value = json!({"fits": fits});
    if let Some(scope) = scope {
        value["scope"] = json!(scope);
    }
    if let Some(remaining) = remaining {
        value["remainingBytes"] = json!(remaining);
    }
    let mut response = write_json(200, &value);
    set(&mut response, "cache-control", "private, no-store");
    response
}

fn remaining(limit: i64, usage: i64) -> u64 {
    limit.saturating_sub(usage.max(0)).max(0) as u64
}

fn lookup_failed() -> Reply {
    write_json(503, &json!({"error":"storage lookup failed"}))
}

/// Advisory only. The write transaction still charges the final stored bytes.
/// For a shared project, only return whether it fits, never the owner’s balance.
async fn check_storage(
    server: &Server,
    owner_id: uuid::Uuid,
    check: UploadCheck,
    document_id: Option<uuid::Uuid>,
) -> Reply {
    let owner_usage = match server.store.catalog.usage_bytes(Some(owner_id)).await {
        Ok(v) => v,
        Err(_) => return lookup_failed(),
    };
    let total_usage = match server.store.catalog.usage_bytes(None).await {
        Ok(v) => v,
        Err(_) => return lookup_failed(),
    };
    let owner_remaining = remaining(server.config.storage.per_owner, owner_usage);
    let deployment_remaining = remaining(server.config.storage.total, total_usage);
    if check.bytes <= owner_remaining && check.bytes <= deployment_remaining {
        return quota_reply(true, None, None);
    }
    if let (Some(sha), Some(document_id)) = (check.sha, document_id) {
        match server
            .store
            .catalog
            .assets_by_digests(document_id, &[sha.to_hex()])
            .await
        {
            Ok(found)
                if found
                    .iter()
                    .any(|asset| u64::try_from(asset.byte_length) == Ok(check.bytes)) =>
            {
                return quota_reply(true, None, None)
            }
            Ok(_) => {}
            Err(_) => return lookup_failed(),
        }
    }
    if check.bytes > owner_remaining {
        return quota_reply(
            false,
            Some("owner"),
            document_id.is_none().then_some(owner_remaining),
        );
    }
    quota_reply(false, Some("deployment"), None)
}

impl Server {
    pub(super) async fn handle_upload_check(
        &self,
        request: Request<Body>,
        arrival: &Arrival,
    ) -> Reply {
        if cross_site_refused(request.headers(), arrival) {
            return write_json(403, &cross_site_refusal());
        }
        let who = match self.publisher(request.headers(), arrival).await {
            Ok(who) => who,
            Err(reply) => return reply,
        };
        let check = match read_upload_check(request, false).await {
            Ok(value) => value,
            Err(reply) => return reply,
        };
        let id = match uuid::Uuid::parse_str(&who.id) {
            Ok(id) => id,
            Err(_) => return write_json(401, &json!({"error":"invalid account"})),
        };
        check_storage(self, id, check, None).await
    }

    pub(super) async fn handle_asset_check(
        &self,
        request: Request<Body>,
        context: &RequestContext,
        slug: &str,
    ) -> Reply {
        let headers = request.headers();
        if !self.valid_slug(slug) {
            return plain(400, "bad slug");
        }
        if cross_site_refused(headers, &context.arrival) {
            return write_json(403, &cross_site_refusal());
        }
        let auth = match self
            .authorize::<access::rung::Edit>(context, headers, slug, None)
            .await
        {
            Ok(auth) => auth,
            Err(refusal) => return access::deny(&refusal),
        };
        let check = match read_upload_check(request, true).await {
            Ok(v) => v,
            Err(reply) => return reply,
        };
        let owner_id = match uuid::Uuid::parse_str(&auth.entry.publisher_id) {
            Ok(id) => id,
            Err(_) => return lookup_failed(),
        };
        let document_id = match uuid::Uuid::parse_str(&auth.entry.storage_id) {
            Ok(id) => id,
            Err(_) => return lookup_failed(),
        };
        check_storage(self, owner_id, check, Some(document_id)).await
    }
}

#[derive(Clone)]
struct AccountStorageUsage {
    charged_bytes: i64,
    document_count: i64,
    label_count: i64,
    documents: Vec<DocumentStorage>,
}

impl Server {
    #[allow(clippy::result_large_err)] // Route errors are ready-to-return HTTP responses.
    async fn quota_account(
        &self,
        headers: &HeaderMap,
        arrival: &Arrival,
    ) -> Result<(String, String), Reply> {
        if Self::is_automation(headers) {
            return Err(write_json(
                403,
                &json!({"error": "storage policy is not available for automation mode"}),
            ));
        }
        if cross_site_refused(headers, arrival) {
            return Err(write_json(403, &cross_site_refusal()));
        }
        let identity = match self.authenticated_identity(headers, arrival).await {
            Ok(identity) if identity.is_signed_in() && self.provider_configured(&identity) => {
                identity
            }
            Ok(_) | Err(AuthenticationFailure::Invalid) => {
                return Err(write_json(
                    401,
                    &json!({"error": "sign in to view storage"}),
                ))
            }
            Err(AuthenticationFailure::Unavailable) => {
                return Err(write_json(
                    503,
                    &json!({"error": "authentication service temporarily unavailable"}),
                ))
            }
        };
        Ok((identity.id, identity.session_generation))
    }

    #[allow(clippy::result_large_err)] // As quota_account: avoid boxing the HTTP response.
    async fn quota_usage(&self, account_id: &str) -> Result<AccountStorageUsage, Reply> {
        let catalog = &self.store.catalog;
        let id = uuid::Uuid::parse_str(account_id)
            .map_err(|_| write_json(401, &json!({"error":"invalid account"})))?;
        let _account = catalog
            .account(id)
            .await
            .map_err(|e| write_json(503, &json!({"error":e.to_string()})))?
            .ok_or_else(|| write_json(401, &json!({"error":"account not found"})))?;
        let charged_bytes = catalog
            .usage_bytes(Some(id))
            .await
            .map_err(|e| write_json(503, &json!({"error":e.to_string()})))?;
        let (document_count, labels) = catalog
            .document_counts_by_owner(id)
            .await
            .map_err(|e| write_json(503, &json!({"error":e.to_string()})))?;
        let documents = catalog
            .document_storage_by_owner(id)
            .await
            .map_err(|e| write_json(503, &json!({"error":e.to_string()})))?;
        Ok(AccountStorageUsage {
            charged_bytes,
            document_count,
            label_count: labels,
            documents,
        })
    }

    pub(super) async fn handle_quota_storage(
        &self,
        request: Request<Body>,
        arrival: &Arrival,
    ) -> Reply {
        let (account_id, _) = match self.quota_account(request.headers(), arrival).await {
            Ok(id) => id,
            Err(reply) => return reply,
        };
        let usage = match self.quota_usage(&account_id).await {
            Ok(usage) => usage,
            Err(reply) => return reply,
        };
        let ids: Vec<uuid::Uuid> = usage.documents.iter().map(|d| d.id).collect();
        let templates = match self.store.catalog.template_ids(&ids).await {
            Ok(templates) => templates,
            Err(error) => return write_json(503, &json!({"error": error.to_string()})),
        };
        let documents = usage
            .documents
            .iter()
            .map(|d| {
                json!({
                    "id": d.id,
                    "slug": d.slug,
                    "title": d.title,
                    "figureBytes": d.figure_bytes,
                    "archiveBytes": d.archive_bytes,
                    "historyBytes": d.history_bytes,
                    "resultsBytes": d.results_bytes,
                    "template": templates.contains(&d.id),
                })
            })
            .collect::<Vec<_>>();
        let mut response = write_json(
            200,
            &json!({
                "usage": {
                    "chargedBytes": usage.charged_bytes,
                    "documentCount": usage.document_count,
                    "labelCount": usage.label_count,
                    "hardQuotaBytes": self.config.storage.per_owner,
                    "documents": documents,
                },
                "constraints": {
                    "hardQuotaBytes": self.config.storage.per_owner,
                },
            }),
        );
        set(&mut response, "cache-control", "private, no-store");
        response
    }
}

#[cfg(test)]
mod upload_check_tests {
    use super::{remaining, valid_upload_check, UploadCheck};

    #[test]
    fn quota_remaining_saturates_at_zero_and_limit() {
        assert_eq!(remaining(10, 0), 10);
        assert_eq!(remaining(10, 7), 3);
        assert_eq!(remaining(10, 10), 0);
        assert_eq!(remaining(10, 11), 0);
        assert_eq!(remaining(10, -1), 10);
    }

    #[test]
    fn payload_validation_checks_positive_bytes_and_lowercase_sha() {
        assert!(valid_upload_check(
            &UploadCheck {
                bytes: 0,
                sha: None
            },
            false
        ));
        assert!(!valid_upload_check(
            &UploadCheck {
                bytes: 0,
                sha: None
            },
            true
        ));
        let value = UploadCheck {
            bytes: 1,
            sha: Some(librepaper_base::digest::Digest::of(b"x")),
        };
        assert!(valid_upload_check(&value, true));
        assert!(!valid_upload_check(&value, false));
        assert!(serde_json::from_str::<UploadCheck>(r#"{"bytes":1,"sha":"invalid"}"#).is_err());
        assert!(serde_json::from_str::<UploadCheck>(r#"{"bytes":-1}"#).is_err());
    }
}
