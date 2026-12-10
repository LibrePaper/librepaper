// Sign-in through the system browser. The page registers a sign-in with the
// shell, which keeps a verifier for it and answers with the challenge derived
// from that verifier. The page then asks the shell to open the server's login
// page in the browser, carrying the challenge. The browser hands back a
// one-time code through a librepaper://signin link that names the attempt's
// challenge, and the shell trades the code and verifier for a session in the
// window that asked. The verifier never leaves the shell until that last step.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};
use url::Url;

// A sign-in that has not come back in this time is dropped.
const EXPIRY: Duration = Duration::from_secs(10 * 60);

// The sign-ins waiting for the browser, keyed by the origin of the page that started them.
#[derive(Default)]
pub struct SignIns(Mutex<HashMap<String, Pending>>);

#[derive(Clone)]
pub struct Pending {
    pub label: String,
    pub verifier: String,
    pub provider: String,
    pub next: String,
    created: Instant,
}

impl SignIns {
    // Registers a new sign-in attempt for the origin, replacing any waiting one,
    // and returns its challenge. Every start gets a fresh verifier. Reopening the
    // browser for the same attempt does not come here; it peeks instead.
    pub fn begin(&self, origin: &str, label: &str, provider: &str, next: &str) -> String {
        self.begin_at(origin, label, provider, next, Instant::now())
    }

    fn begin_at(
        &self,
        origin: &str,
        label: &str,
        provider: &str,
        next: &str,
        now: Instant,
    ) -> String {
        let verifier = new_verifier();
        let challenge = challenge(&verifier);
        self.0.lock().expect("sign-in lock").insert(
            origin.to_string(),
            Pending {
                label: label.to_string(),
                verifier,
                provider: provider.to_string(),
                next: next.to_string(),
                created: now,
            },
        );
        challenge
    }

    // Returns the waiting sign-in for the origin without removing it. An expired
    // sign-in is dropped and gives None.
    pub fn peek(&self, origin: &str) -> Option<Pending> {
        self.peek_at(origin, Instant::now())
    }

    fn peek_at(&self, origin: &str, now: Instant) -> Option<Pending> {
        let mut waiting = self.0.lock().expect("sign-in lock");
        let pending = waiting.get(origin)?;
        if expired(pending, now) {
            waiting.remove(origin);
            return None;
        }
        Some(pending.clone())
    }

    // Drops the waiting sign-in for the origin, if there is one.
    pub fn remove(&self, origin: &str) {
        self.0.lock().expect("sign-in lock").remove(origin);
    }

    // Drops the waiting sign-in for the origin, but only when the window that
    // started it is the one asking.
    pub fn cancel(&self, origin: &str, label: &str) {
        let mut waiting = self.0.lock().expect("sign-in lock");
        if waiting.get(origin).is_some_and(|p| p.label == label) {
            waiting.remove(origin);
        }
    }
}

fn expired(pending: &Pending, now: Instant) -> bool {
    now.saturating_duration_since(pending.created) >= EXPIRY
}

// 32 random bytes as 64 lowercase hex characters.
pub fn new_verifier() -> String {
    hex::encode(rand::random::<[u8; 32]>())
}

// The challenge the server sees: the SHA-256 of the verifier's ASCII bytes, in hex.
pub fn challenge(verifier: &str) -> String {
    hex::encode(Sha256::digest(verifier.as_bytes()))
}

// A provider id as the server names it in its routes.
pub fn valid_provider(provider: &str) -> bool {
    (1..=64).contains(&provider.len())
        && provider
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

// A path inside the server. Anything else, including a link to another site, becomes "/".
pub fn clean_next(next: &str) -> String {
    if next.starts_with('/') && !next.starts_with("//") && !next.contains('\\') {
        next.to_string()
    } else {
        "/".to_string()
    }
}

// A hand-off code: 32 random bytes as 64 lowercase hex characters.
pub fn valid_code(code: &str) -> bool {
    lower_hex_64(code)
}

// An attempt's challenge, as the hand-off link names it. It has the same shape as a code.
pub fn valid_attempt(attempt: &str) -> bool {
    lower_hex_64(attempt)
}

fn lower_hex_64(text: &str) -> bool {
    text.len() == 64
        && text
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

// The login page the system browser opens. The challenge lets the server
// tie the hand-off to this shell.
pub fn start_url(origin: &str, provider: &str, next: &str, challenge: &str) -> Option<Url> {
    if !valid_provider(provider) {
        return None;
    }
    let mut url = Url::parse(origin).ok()?;
    url.set_path(&format!("/auth/login/{provider}"));
    url.set_query(None);
    url.set_fragment(None);
    url.query_pairs_mut()
        .append_pair("next", next)
        .append_pair("desktop", challenge);
    Some(url)
}

// The page that trades the code and verifier for a session in the window. The
// next path travels with them so the server can send the person back to it.
pub fn finish_url(origin: &str, code: &str, verifier: &str, next: &str) -> Option<Url> {
    if !valid_code(code) {
        return None;
    }
    let mut url = Url::parse(origin).ok()?;
    url.set_path("/auth/desktop/finish");
    url.set_query(None);
    url.set_fragment(None);
    url.query_pairs_mut()
        .append_pair("code", code)
        .append_pair("verifier", verifier)
        .append_pair("next", next);
    Some(url)
}

// Reads librepaper://signin?origin=<origin>&code=<code>&attempt=<attempt>. The
// origin comes back normalised, so it matches the key the shell stored. The
// attempt is the challenge of the sign-in the browser was opened for. Any other
// link, or one missing a part or with a malformed part, gives None.
pub fn parse_link(raw: &str) -> Option<(String, String, String)> {
    let link = Url::parse(raw).ok()?;
    if link.scheme() != "librepaper" || link.host_str() != Some("signin") {
        return None;
    }
    let origin = query(&link, "origin")?;
    let code = query(&link, "code")?;
    let attempt = query(&link, "attempt")?;
    let origin = normalised_origin(&origin)?;
    if !valid_code(&code) || !valid_attempt(&attempt) {
        return None;
    }
    Some((origin, code, attempt))
}

fn query(link: &Url, name: &str) -> Option<String> {
    link.query_pairs()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
}

fn normalised_origin(raw: &str) -> Option<String> {
    let url = Url::parse(raw).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    Some(url.origin().ascii_serialization())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORIGIN: &str = "https://librepaper.example";
    const CODE: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const ATTEMPT: &str = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

    fn is_lower_hex(text: &str) -> bool {
        text.bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    }

    #[test]
    fn verifiers_are_64_lowercase_hex_and_differ() {
        let first = new_verifier();
        let second = new_verifier();
        assert_eq!(first.len(), 64);
        assert!(is_lower_hex(&first));
        assert_ne!(first, second);
    }

    #[test]
    fn challenge_is_the_sha256_of_the_verifier() {
        // SHA-256 of "abc", a standard test vector.
        assert_eq!(
            challenge("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        let verifier = new_verifier();
        let value = challenge(&verifier);
        assert_eq!(value.len(), 64);
        assert!(is_lower_hex(&value));
    }

    #[test]
    fn provider_ids_are_checked() {
        assert!(valid_provider("github"));
        assert!(valid_provider("oidc_1-x"));
        assert!(valid_provider(&"a".repeat(64)));
        assert!(!valid_provider(""));
        assert!(!valid_provider(&"a".repeat(65)));
        assert!(!valid_provider("a b"));
        assert!(!valid_provider("a/b"));
        assert!(!valid_provider("a.b"));
    }

    #[test]
    fn next_must_be_a_local_path() {
        assert_eq!(clean_next("/notes/x?y=1"), "/notes/x?y=1");
        assert_eq!(clean_next("/"), "/");
        assert_eq!(clean_next(""), "/");
        assert_eq!(clean_next("notes"), "/");
        assert_eq!(clean_next("//evil.example"), "/");
        assert_eq!(clean_next("https://evil.example"), "/");
        assert_eq!(clean_next("/a\\b"), "/");
    }

    #[test]
    fn codes_are_64_lowercase_hex() {
        assert!(valid_code(CODE));
        assert!(!valid_code(&CODE.to_uppercase()));
        assert!(!valid_code(&CODE[1..]));
        assert!(!valid_code(&format!("{CODE}0")));
        assert!(!valid_code(&format!("{}g", &CODE[1..])));
        assert!(!valid_code(""));
    }

    #[test]
    fn start_url_escapes_next_and_carries_the_challenge() {
        let url = start_url(ORIGIN, "github", "/a b&c", "f00d").expect("a valid start");
        assert_eq!(url.origin().ascii_serialization(), ORIGIN);
        assert_eq!(url.path(), "/auth/login/github");
        let pairs: Vec<(String, String)> = url
            .query_pairs()
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        assert_eq!(
            pairs,
            vec![
                ("next".to_string(), "/a b&c".to_string()),
                ("desktop".to_string(), "f00d".to_string()),
            ]
        );
    }

    #[test]
    fn start_url_refuses_a_bad_provider() {
        assert!(start_url(ORIGIN, "bad provider", "/", "f00d").is_none());
        assert!(start_url("not a url", "github", "/", "f00d").is_none());
    }

    #[test]
    fn finish_url_carries_code_verifier_and_next() {
        let url = finish_url(ORIGIN, CODE, "v3rifier", "/a b&c").expect("a valid finish");
        assert_eq!(url.path(), "/auth/desktop/finish");
        assert_eq!(url.query_pairs().find(|p| p.0 == "code").unwrap().1, CODE);
        assert_eq!(
            url.query_pairs().find(|p| p.0 == "verifier").unwrap().1,
            "v3rifier"
        );
        assert_eq!(
            url.query_pairs().find(|p| p.0 == "next").unwrap().1,
            "/a b&c"
        );
        assert!(url.as_str().contains("next=%2Fa+b%26c"));
        assert!(finish_url(ORIGIN, "short", "v", "/").is_none());
    }

    #[test]
    fn deep_link_gives_the_origin_code_and_attempt() {
        let raw = format!(
            "librepaper://signin?origin=https%3A%2F%2Flibrepaper.example&code={CODE}&attempt={ATTEMPT}"
        );
        assert_eq!(
            parse_link(&raw),
            Some((ORIGIN.to_string(), CODE.to_string(), ATTEMPT.to_string()))
        );
    }

    #[test]
    fn deep_link_keeps_a_port_and_drops_a_path() {
        let raw = format!(
            "librepaper://signin?origin=http%3A%2F%2Flocalhost%3A8080&code={CODE}&attempt={ATTEMPT}"
        );
        assert_eq!(
            parse_link(&raw),
            Some((
                "http://localhost:8080".to_string(),
                CODE.to_string(),
                ATTEMPT.to_string()
            ))
        );
        let raw = format!(
            "librepaper://signin?origin=https%3A%2F%2Flibrepaper.example%2Ffoo&code={CODE}&attempt={ATTEMPT}"
        );
        assert_eq!(
            parse_link(&raw),
            Some((ORIGIN.to_string(), CODE.to_string(), ATTEMPT.to_string()))
        );
    }

    #[test]
    fn other_links_are_not_sign_ins() {
        let open = "librepaper://open?url=https%3A%2F%2Flibrepaper.example";
        assert_eq!(parse_link(open), None);
        let wrong_scheme =
            format!("https://signin?origin=https%3A%2F%2Flibrepaper.example&code={CODE}");
        assert_eq!(parse_link(&wrong_scheme), None);
        let wrong_host =
            format!("librepaper://other?origin=https%3A%2F%2Flibrepaper.example&code={CODE}");
        assert_eq!(parse_link(&wrong_host), None);
    }

    #[test]
    fn deep_link_needs_a_web_origin_a_valid_code_and_a_valid_attempt() {
        let ftp = format!(
            "librepaper://signin?origin=ftp%3A%2F%2Flibrepaper.example&code={CODE}&attempt={ATTEMPT}"
        );
        assert_eq!(parse_link(&ftp), None);
        let missing = format!("librepaper://signin?code={CODE}&attempt={ATTEMPT}");
        assert_eq!(parse_link(&missing), None);
        let bad_code = format!(
            "librepaper://signin?origin=https%3A%2F%2Flibrepaper.example&code=xyz&attempt={ATTEMPT}"
        );
        assert_eq!(parse_link(&bad_code), None);
        assert_eq!(parse_link("not a link"), None);
    }

    #[test]
    fn a_link_without_an_attempt_is_not_a_sign_in() {
        let raw =
            format!("librepaper://signin?origin=https%3A%2F%2Flibrepaper.example&code={CODE}");
        assert_eq!(parse_link(&raw), None);
    }

    #[test]
    fn a_link_with_a_malformed_attempt_is_not_a_sign_in() {
        let upper = ATTEMPT.to_uppercase();
        let short = &ATTEMPT[1..];
        let not_hex = format!("{}g", &ATTEMPT[1..]);
        for attempt in [upper.as_str(), short, not_hex.as_str(), ""] {
            let raw = format!(
                "librepaper://signin?origin=https%3A%2F%2Flibrepaper.example&code={CODE}&attempt={attempt}"
            );
            assert_eq!(parse_link(&raw), None, "attempt {attempt:?}");
        }
    }

    #[test]
    fn a_new_start_makes_a_new_attempt() {
        let signins = SignIns::default();
        let start = Instant::now();
        let first = signins.begin_at(ORIGIN, "main", "github", "/a", start);
        let second = signins.begin_at(
            ORIGIN,
            "window-2",
            "google",
            "/b",
            start + Duration::from_secs(1),
        );
        assert_ne!(first, second);
        let pending = signins.peek_at(ORIGIN, start).expect("a waiting sign-in");
        assert_eq!(challenge(&pending.verifier), second);
        assert_eq!(pending.label, "window-2");
        assert_eq!(pending.provider, "google");
        assert_eq!(pending.next, "/b");
    }

    #[test]
    fn a_new_sign_in_after_expiry_gets_a_new_verifier() {
        let signins = SignIns::default();
        let start = Instant::now();
        let first = signins.begin_at(ORIGIN, "main", "github", "/", start);
        let later = start + EXPIRY + Duration::from_secs(1);
        let second = signins.begin_at(ORIGIN, "main", "github", "/", later);
        assert_ne!(first, second);
    }

    #[test]
    fn origins_are_kept_apart() {
        let signins = SignIns::default();
        signins.begin(ORIGIN, "main", "github", "/");
        assert!(signins.peek("https://other.example").is_none());
        assert!(signins.peek(ORIGIN).is_some());
    }

    #[test]
    fn peek_does_not_remove_the_sign_in() {
        let signins = SignIns::default();
        let shown = signins.begin(ORIGIN, "main", "github", "/");
        let first = signins.peek(ORIGIN).expect("a waiting sign-in");
        let second = signins.peek(ORIGIN).expect("still waiting");
        assert_eq!(first.label, "main");
        assert_eq!(first.verifier, second.verifier);
        assert_eq!(challenge(&first.verifier), shown);
        signins.remove(ORIGIN);
        assert!(signins.peek(ORIGIN).is_none());
    }

    #[test]
    fn cancel_with_another_label_keeps_the_sign_in() {
        let signins = SignIns::default();
        signins.begin(ORIGIN, "main", "github", "/");
        signins.cancel(ORIGIN, "other");
        assert!(signins.peek(ORIGIN).is_some());
        signins.cancel(ORIGIN, "main");
        assert!(signins.peek(ORIGIN).is_none());
        // Cancelling with nothing waiting is harmless.
        signins.cancel(ORIGIN, "main");
    }

    #[test]
    fn an_expired_sign_in_is_not_peeked() {
        let signins = SignIns::default();
        let start = Instant::now();
        signins.begin_at(ORIGIN, "main", "github", "/", start);
        let later = start + EXPIRY + Duration::from_secs(1);
        assert!(signins.peek_at(ORIGIN, later).is_none());
        // Expiry removes it, so a later peek finds nothing either.
        assert!(signins.peek(ORIGIN).is_none());
    }

    #[test]
    fn a_fresh_sign_in_is_peeked_inside_the_expiry() {
        let signins = SignIns::default();
        let start = Instant::now();
        signins.begin_at(ORIGIN, "main", "github", "/", start);
        let soon = start + Duration::from_secs(60);
        assert!(signins.peek_at(ORIGIN, soon).is_some());
    }
}
