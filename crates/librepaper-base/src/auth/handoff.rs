//! The one-time hand-off that carries a sign-in from the system browser back
//! to the desktop app. The browser finishes the provider's flow and is given a
//! code; the app, which started the flow and holds the verifier, trades the
//! code and the verifier for the session. Neither half alone can sign in.

use std::collections::HashMap;
use std::sync::Mutex;

use super::{now_unix, Identity};
use crate::digest::Digest;
use crate::util::{constant_time_eq, token, Encoding};

/// How long a hand-off code may be redeemed after it is issued.
pub const HANDOFF_MAX_AGE: i64 = 300;

/// The most hand-offs held at once. A code is issued only when the browser
/// has just finished a sign-in, so this is a ceiling on memory, not a limit
/// any honest sign-in is near.
pub const HANDOFFS_MAX: usize = 10_000;

struct Handoff {
    who: Identity,
    challenge: String,
    next: String,
    created: i64,
}

/// The pending hand-offs, keyed by the digest of their code, so a code is
/// never held in the clear. In memory only: a restart forgets them, and the
/// app's sign-in starts again.
#[derive(Default)]
pub struct DesktopHandoffs {
    entries: Mutex<HashMap<Digest, Handoff>>,
}

/// Whether text is a PKCE-style challenge this server accepts: exactly 64
/// lowercase hex characters, the SHA-256 of a verifier.
pub fn valid_challenge(challenge: &str) -> bool {
    challenge.len() == 64
        && challenge
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

impl DesktopHandoffs {
    pub fn new() -> DesktopHandoffs {
        DesktopHandoffs::default()
    }

    /// Issues a code for a signed-in identity, bound to the challenge the app
    /// sent and the path to return to. `None` when the store is full.
    pub fn issue(&self, who: &Identity, challenge: &str, next: &str) -> Option<String> {
        self.issue_at(who, challenge, next, now_unix())
    }

    /// Redeems a code. The entry is removed whether or not the verifier
    /// matches, so a code is never tried twice. The verifier's digest is
    /// compared in constant time.
    pub fn take(&self, code: &str, verifier: &str) -> Option<(Identity, String)> {
        self.take_at(code, verifier, now_unix())
    }

    fn issue_at(&self, who: &Identity, challenge: &str, next: &str, now: i64) -> Option<String> {
        let mut entries = self.entries.lock().expect("desktop hand-offs poisoned");
        sweep(&mut entries, now);
        if entries.len() >= HANDOFFS_MAX {
            return None;
        }
        let code = token::<32>(Encoding::Hex);
        entries.insert(
            Digest::of(code.as_bytes()),
            Handoff {
                who: who.clone(),
                challenge: challenge.to_string(),
                next: next.to_string(),
                created: now,
            },
        );
        Some(code)
    }

    fn take_at(&self, code: &str, verifier: &str, now: i64) -> Option<(Identity, String)> {
        let mut entries = self.entries.lock().expect("desktop hand-offs poisoned");
        sweep(&mut entries, now);
        let handoff = entries.remove(&Digest::of(code.as_bytes()))?;
        let presented = Digest::of(verifier.as_bytes()).to_hex();
        if !constant_time_eq(presented.as_bytes(), handoff.challenge.as_bytes()) {
            return None;
        }
        Some((handoff.who, handoff.next))
    }
}

/// Drops every hand-off older than the redemption window.
fn sweep(entries: &mut HashMap<Digest, Handoff>, now: i64) {
    entries.retain(|_, handoff| handoff.created + HANDOFF_MAX_AGE > now);
}

#[cfg(test)]
mod tests {
    use super::{DesktopHandoffs, HANDOFF_MAX_AGE};
    use crate::auth::Identity;
    use crate::digest::Digest;

    const VERIFIER: &str = "verifier-from-the-app";
    const NOW: i64 = 1_000_000;

    fn challenge_of(verifier: &str) -> String {
        Digest::of(verifier.as_bytes()).to_hex()
    }

    fn who() -> Identity {
        Identity::from_provider("github", "42", "alice", "Alice", "")
    }

    #[test]
    fn a_hand_off_redeems_once_with_the_right_verifier() {
        let handoffs = DesktopHandoffs::new();
        let challenge = challenge_of(VERIFIER);
        let code = handoffs.issue_at(&who(), &challenge, "/docs", NOW).unwrap();
        assert_eq!(code.len(), 64);

        let (redeemed, next) = handoffs.take_at(&code, VERIFIER, NOW + 1).unwrap();
        assert_eq!(redeemed, who());
        assert_eq!(next, "/docs");
        assert!(handoffs.take_at(&code, VERIFIER, NOW + 1).is_none());
    }

    #[test]
    fn a_wrong_verifier_fails_and_uses_up_the_code() {
        let handoffs = DesktopHandoffs::new();
        let challenge = challenge_of(VERIFIER);
        let code = handoffs.issue_at(&who(), &challenge, "/docs", NOW).unwrap();

        assert!(handoffs.take_at(&code, "guess", NOW).is_none());
        assert!(handoffs.take_at(&code, VERIFIER, NOW).is_none());
    }

    #[test]
    fn an_expired_hand_off_fails() {
        let handoffs = DesktopHandoffs::new();
        let challenge = challenge_of(VERIFIER);
        let code = handoffs.issue_at(&who(), &challenge, "/docs", NOW).unwrap();

        let expired = NOW + HANDOFF_MAX_AGE;
        assert!(handoffs.take_at(&code, VERIFIER, expired).is_none());
    }

    #[test]
    fn an_unexpired_hand_off_redeems_up_to_the_last_second() {
        let handoffs = DesktopHandoffs::new();
        let challenge = challenge_of(VERIFIER);
        let code = handoffs.issue_at(&who(), &challenge, "/", NOW).unwrap();

        assert!(handoffs
            .take_at(&code, VERIFIER, NOW + HANDOFF_MAX_AGE - 1)
            .is_some());
    }

    #[test]
    fn only_well_formed_challenges_are_valid() {
        let good = challenge_of(VERIFIER);
        assert!(super::valid_challenge(&good));
        assert!(!super::valid_challenge(""));
        assert!(!super::valid_challenge(&good.to_uppercase()));
        assert!(!super::valid_challenge(&good[1..]));
        assert!(!super::valid_challenge(&format!("{good}0")));
        assert!(!super::valid_challenge(&format!("{}g", &good[1..])));
    }
}
