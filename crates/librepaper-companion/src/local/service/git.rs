//! Running the person's own Git in a repository, for Git sync.
//!
//! This file shapes the answers. The runtime in `crate::local::git` finds Git,
//! makes it non-interactive and bounds it.
//!
//! LibrePaper never holds a forge credential. A network failure, missing
//! credential or missing repository is a 502 with the reason `network`, `auth`
//! or `not-found` and the redacted words of Git as `detail`. Any other refusal
//! by Git is a 422 with its words as `error`.

use super::*;

use crate::local::git::{self, remote, validate, Limit, Output, RunError};

/// The message a send commits with when the request names none.
pub(super) const SYNC_MESSAGE: &str = "Edits from LibrePaper";

/// A refusal: the status and the JSON body to answer with.
type Failure = (u16, Value);

fn refuse(status: u16, error: &str) -> Failure {
    (status, json!({"error": error}))
}

pub(super) fn refuse_because(status: u16, reason: &str, error: &str) -> Failure {
    (status, json!({"reason": reason, "error": error}))
}

/* ---------------------------------------------------------- running Git */

/// Runs Git in `root`. A Git that is missing or too old, or a command that
/// ran out of time, is already the answer to send.
pub(super) async fn run(root: &Path, limit: Limit, args: &[&str]) -> Result<Output, Failure> {
    git::run(root, limit, args)
        .await
        .map_err(|error| run_failure(error, limit))
}

/// Runs a command against the approved effective URL through a one-command
/// synthetic address.
pub(super) async fn run_pinned(
    root: &Path,
    limit: Limit,
    url: &str,
    args: &[&str],
) -> Result<Output, Failure> {
    let synthetic = format!(
        "librepaper-pinned-{}://origin",
        librepaper_base::util::new_request_key()
    );
    let instead_of_key = format!("url.{url}.insteadOf");
    let push_instead_of_key = format!("url.{url}.pushInsteadOf");
    let mut owned = Vec::new();
    owned.extend(args.iter().map(|arg| {
        if *arg == "@APPROVED_ORIGIN@" {
            synthetic.clone()
        } else {
            (*arg).to_owned()
        }
    }));
    let pinned_args: Vec<&str> = owned.iter().map(String::as_str).collect();
    let env = [
        ("GIT_CONFIG_COUNT", "2"),
        ("GIT_CONFIG_KEY_0", instead_of_key.as_str()),
        ("GIT_CONFIG_VALUE_0", synthetic.as_str()),
        ("GIT_CONFIG_KEY_1", push_instead_of_key.as_str()),
        ("GIT_CONFIG_VALUE_1", synthetic.as_str()),
    ];
    git::run_input_with_env(root, limit, &pinned_args, None, &env)
        .await
        .map_err(|error| run_failure(error, limit))
}

/// The live tip of one origin branch; a deleted ref is distinct from outage.
pub(super) async fn live_branch_tip(
    root: &Path,
    url: &str,
    source_ref: &str,
) -> Result<Option<String>, Failure> {
    let output = run_pinned(
        root,
        Limit::Transport,
        url,
        &[
            "ls-remote",
            "--heads",
            "--exit-code",
            "--",
            "@APPROVED_ORIGIN@",
            source_ref,
        ],
    )
    .await?;
    if output.code == 2 {
        return Ok(None);
    }
    if !output.success() {
        return Err(remote_failure(&output));
    }
    let listing = output.text();
    let Some((oid, name)) = listing.trim().split_once('\t') else {
        return Err(refuse(
            500,
            "Git returned an invalid remote branch listing.",
        ));
    };
    if name != source_ref {
        return Err(refuse(500, "Git returned a different remote branch."));
    }
    Ok(Some(oid.to_owned()))
}

fn run_failure(error: RunError, limit: Limit) -> Failure {
    match error {
        RunError::Missing => refuse_because(
            409,
            "git-missing",
            "Git is not installed on this computer. Install Git 2.38 or newer.",
        ),
        RunError::TooOld(version) => refuse_because(
            409,
            "git-old",
            &format!("Git {version} is too old. The Git panel needs Git 2.38 or newer."),
        ),
        RunError::Spawn(message) => refuse(500, &message),
        RunError::Timeout if limit == Limit::Transport => network_failure(
            remote::Kind::Network,
            "Git took too long to reach the remote.",
        ),
        RunError::Timeout => refuse(500, "Git took too long to answer."),
        RunError::TooLarge => refuse(500, "Git produced more output than allowed."),
    }
}

/// What Git said, without the credentials of any URL in it.
pub(super) fn words(output: &Output) -> String {
    if output.stderr.trim().is_empty() {
        validate::redact(&output.said())
    } else {
        validate::redact(&output.stderr)
    }
}

/// Git refused, and the reason is its own words.
pub(super) fn declined(output: &Output) -> Failure {
    refuse(422, &words(output))
}

/// A failure of the remote, for the sign-in help and the retry.
fn network_failure(kind: remote::Kind, detail: &str) -> Failure {
    (
        502,
        json!({"reason": kind.as_str(), "detail": detail, "error": detail}),
    )
}

/// A failed command that talks to a remote: the remote's doing when what Git
/// said shows it, else Git's own refusal.
pub(super) fn remote_failure(output: &Output) -> Failure {
    match remote::classify(&output.said()) {
        Some(kind) => network_failure(kind, &words(output)),
        None => declined(output),
    }
}

/// Resolves Git URL rewrite rules without contacting the remote.
pub(super) async fn effective_url(root: &Path, url: &str) -> Result<String, Failure> {
    let output = run(root, Limit::Local, &["ls-remote", "--get-url", "--", url]).await?;
    if !output.success() {
        return Err(declined(&output));
    }
    let resolved = output.text();
    if resolved.is_empty() {
        return Err(declined(&output));
    }
    Ok(resolved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_command_is_sorted_into_what_the_panel_acts_on() {
        let failed = |stderr: &str| Output {
            code: 128,
            stdout: Vec::new(),
            stderr: stderr.to_string(),
        };

        let (status, body) = remote_failure(&failed(
            "fatal: could not read Username for 'https://token@github.com': terminal prompts disabled\n",
        ));
        assert_eq!((status, &body["reason"]), (502, &json!("auth")));
        let detail = body["detail"].as_str().unwrap();
        assert!(detail.contains("terminal prompts disabled"), "{detail}");
        assert!(!detail.contains("token@"), "{detail}");
        assert_eq!(body["error"], body["detail"]);

        let (status, body) = remote_failure(&failed(
            "fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com",
        ));
        assert_eq!((status, &body["reason"]), (502, &json!("network")));

        let (status, body) = remote_failure(&failed("remote: Repository not found."));
        assert_eq!((status, &body["reason"]), (502, &json!("not-found")));

        // Not the remote's doing: Git's own words, as a refusal.
        let (status, body) = remote_failure(&failed(
            "error: Your local changes to the following files would be overwritten by merge:\n\ta.txt",
        ));
        assert_eq!(status, 422);
        assert!(body["error"].as_str().unwrap().contains("a.txt"));
        assert!(body.get("reason").is_none());
    }

    #[test]
    fn a_missing_git_and_a_slow_remote_have_their_own_answers() {
        let (status, body) = run_failure(RunError::Missing, Limit::Local);
        assert_eq!((status, &body["reason"]), (409, &json!("git-missing")));
        let (status, body) = run_failure(RunError::TooOld("2.30.1".into()), Limit::Local);
        assert_eq!((status, &body["reason"]), (409, &json!("git-old")));
        assert!(body["error"].as_str().unwrap().contains("2.30.1"));
        let (status, body) = run_failure(RunError::Timeout, Limit::Transport);
        assert_eq!((status, &body["reason"]), (502, &json!("network")));
        assert_eq!(run_failure(RunError::Timeout, Limit::Local).0, 500);
        assert_eq!(run_failure(RunError::TooLarge, Limit::Local).0, 500);
    }
}
