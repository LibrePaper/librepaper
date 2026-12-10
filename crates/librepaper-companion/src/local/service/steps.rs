//! The commands a transfer ran, for the page's "Commands" section.
//!
//! A route wraps its work in `scope`. Every Git command that changes the
//! repository or talks to a remote, and every step of the sync crate that the
//! route notes by hand, lands in the list `scope` answers with. Outside a
//! scope `note` does nothing, so the older routes pay nothing for it.

use std::cell::RefCell;
use std::future::Future;

/// One command a transfer ran.
#[derive(Clone, Debug, serde::Serialize)]
pub(super) struct Step {
    /// The command line as typed, or a `librepaper ...` pseudo command.
    pub command: String,
    pub ok: bool,
    /// The last line Git said when the command failed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

tokio::task_local! {
    static STEPS: RefCell<Vec<Step>>;
}

/// Runs `work` and answers its result with the steps noted while it ran.
pub(super) async fn scope<F: Future>(work: F) -> (F::Output, Vec<Step>) {
    STEPS
        .scope(RefCell::new(Vec::new()), async {
            let output = work.await;
            let steps = STEPS.with(|steps| steps.take());
            (output, steps)
        })
        .await
}

/// Records a step in the scope this task runs in. No-op outside a scope.
pub(super) fn note(command: impl Into<String>, ok: bool, detail: Option<String>) {
    let command = command.into();
    let _ = STEPS.try_with(|steps| {
        steps.borrow_mut().push(Step {
            command,
            ok,
            detail,
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn steps_are_collected_inside_a_scope_and_ignored_outside() {
        note("git fetch origin", true, None);
        let (value, steps) = scope(async {
            note("git fetch origin", true, None);
            note("git push", false, Some("rejected".to_owned()));
            7
        })
        .await;
        assert_eq!(value, 7);
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[1].detail.as_deref(), Some("rejected"));
        assert!(steps[0].ok && !steps[1].ok);
    }
}
