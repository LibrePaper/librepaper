//! Opt-in preview relay. Never stored in the document or its shared results.

use std::time::Instant;

use super::*;

const MAX_UPLOAD: usize = 16 * 1024 * 1024;
const CAPACITY: usize = 4 * MAX_UPLOAD;
const TTL: Duration = Duration::from_secs(300);
pub(super) const CAPABILITY_HEADER: &str = "x-librepaper-render-cache";

fn disabled_response() -> Reply {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header(CAPABILITY_HEADER, "disabled")
        .body(Body::empty())
        .expect("static render-cache response is valid")
}

struct Entry {
    storage_id: String,
    key: String,
    bytes: Bytes,
    created: Instant,
}

#[derive(Default)]
pub(super) struct Cache(VecDeque<Entry>);

impl Cache {
    fn get(&self, storage_id: &str, key: &str) -> Option<Bytes> {
        self.0
            .iter()
            .find(|e| e.storage_id == storage_id && e.key == key && e.created.elapsed() < TTL)
            .map(|e| e.bytes.clone())
    }

    fn put(&mut self, storage_id: String, key: String, bytes: Bytes) {
        self.0
            .retain(|e| e.storage_id != storage_id && e.created.elapsed() < TTL);
        let mut size = bytes.len() + self.0.iter().map(|e| e.bytes.len()).sum::<usize>();
        // Bound metadata for tiny uploads too.
        while size > CAPACITY || self.0.len() >= 256 {
            size -= self.0.pop_front().unwrap().bytes.len();
        }
        self.0.push_back(Entry {
            storage_id,
            key,
            bytes,
            created: Instant::now(),
        });
    }
}

fn cache_key(query: &str) -> Option<String> {
    url::form_urlencoded::parse(query.as_bytes())
        .find(|(name, _)| name == "key")
        .filter(|(_, value)| results::is_fingerprint(value))
        .map(|(_, value)| value.into_owned())
}

impl Server {
    pub(super) async fn handle_render_cache(
        &self,
        request: Request<Body>,
        context: &RequestContext,
        slug: &str,
    ) -> Reply {
        let Some(cache) = &self.render_cache else {
            return disabled_response();
        };
        let headers = request.headers();
        if cross_site_refused(headers, &context.arrival) {
            return write_json(403, &cross_site_refusal());
        }
        let Some(key) = cache_key(request.uri().query().unwrap_or_default()) else {
            return StatusCode::BAD_REQUEST.into_response();
        };
        if !self.valid_slug(slug) {
            return StatusCode::BAD_REQUEST.into_response();
        }
        match request.method().as_str() {
            "GET" => {
                let auth = match self
                    .authorize::<access::rung::Read>(context, headers, slug, None)
                    .await
                {
                    Ok(auth) => auth,
                    Err(refusal) => return access::deny(&refusal),
                };
                match cache.lock().unwrap().get(&auth.entry.storage_id, &key) {
                    Some(bytes) => bytes.into_response(),
                    None => StatusCode::NOT_FOUND.into_response(),
                }
            }
            "PUT" => {
                let auth = match self
                    .authorize::<access::rung::Edit>(context, headers, slug, None)
                    .await
                {
                    Ok(auth) => auth,
                    Err(refusal) => return access::deny(&refusal),
                };
                if header_of(headers, "content-type").as_deref() != Some("application/octet-stream")
                {
                    return StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response();
                }
                let Ok(bytes) = to_bytes(request.into_body(), MAX_UPLOAD).await else {
                    return StatusCode::PAYLOAD_TOO_LARGE.into_response();
                };
                match self
                    .mutate(&auth, |_, entry| async move {
                        cache.lock().unwrap().put(entry.storage_id, key, bytes);
                    })
                    .await
                {
                    Ok(()) => StatusCode::NO_CONTENT.into_response(),
                    Err(refusal) => access::deny(&refusal),
                }
            }
            _ => StatusCode::METHOD_NOT_ALLOWED.into_response(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_lowercase_hex() {
        let key = "a0".repeat(32);
        assert_eq!(cache_key(&format!("key={key}")), Some(key.clone()));
        assert_eq!(cache_key(&format!("key={}", key.to_uppercase())), None);
        assert_eq!(cache_key("key=123"), None);
        assert_eq!(cache_key(""), None);
    }

    #[test]
    fn disabled_cache_advertises_capability() {
        let response = disabled_response();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(response.headers()[CAPABILITY_HEADER], "disabled");
    }

    #[test]
    fn document_isolation_replacement_and_expiry() {
        let mut cache = Cache::default();
        cache.put("a".into(), "old".into(), Bytes::from("one"));
        assert!(cache.get("b", "old").is_none());
        cache.put("a".into(), "new".into(), Bytes::from("<script>"));
        assert!(cache.get("a", "old").is_none());
        let reply = cache.get("a", "new").unwrap().into_response();
        assert_eq!(
            reply.headers()[header::CONTENT_TYPE],
            "application/octet-stream"
        );
        cache.0[0].created -= TTL;
        assert!(cache.get("a", "new").is_none());
    }

    #[test]
    fn full_cache_evicts_oldest_upload() {
        let mut cache = Cache::default();
        let bytes = Bytes::from(vec![0; MAX_UPLOAD]);
        for id in 0..5 {
            cache.put(id.to_string(), "k".into(), bytes.clone());
        }
        assert!(cache.get("0", "k").is_none());
        assert_eq!(cache.get("1", "k"), Some(bytes));
    }
}
