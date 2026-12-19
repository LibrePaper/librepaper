# Git transfer direction and outcomes

## Purpose

The Git panel needs a stable way to explain both the direction of a transfer and what happened. At present, the companion records action names and a small summary in `activity.jsonl`, while `GitActivity.svelte` infers meaning from those fields. That inference has drifted: the UI treats `ok: true` plus `summary.stopped: "conflicts"` as stopped in some places, but the Rust recorder defines `ok` from whether the route returned `Ok` or `Err`. Existing conflict routes can return an ordinary successful JSON response containing `stopped`, so the row can be announced as successful while its label, alert icon, or sentence says it stopped. The contract should give both sides one interpretation without changing the wire payload or persisted activity record.

This chapter covers the adapter between route responses and the activity UI. It does not change Git policy, command execution, or the merge safeguards described in the Git implementation. Preserve checks for dirty worktrees, branch and remote identity, pending interrupted transfers, fast-forward and merge conditions, conflict resolution, and safe abort behavior. The adapter describes results after existing safeguards decide what can proceed.

## Directions and actions

Use direction to describe where project files move. `to-repository` means project-to-repository, the familiar push direction. `to-project` means repository-to-project, the familiar pull direction. Its no-op sentence must describe the repository as having nothing to send, not the project as having nothing to send. Direction is a presentation property, not a new route or a replacement for action identity. Actions such as `sync-origin` and `first-sync` remain distinct because they coordinate two sides and have their own decisions and labels. Connect, commit, and abort remain their own actions too.

Historical records use `pull-project` for project-to-repository and `push-project` for repository-to-project. Translate those aliases at the presentation boundary, preserving the stored action when reading or displaying its operation label. Direction lookup should accept both historical and current names. A future action must not silently inherit a direction based on a loose prefix or default. Unknown actions keep their action text and have no direction icon.

## Typed outcome adapter

Introduce typed internal outcomes in Rust and a small typed result union in the web adapter, with these cases: `unchanged`, `transferred`, `conflicts`, `refused`, and `failed`. The adapter takes the action, route result, and its summary fields, then returns a presentation outcome with an optional transfer direction and the existing details needed by the row. It must not change the response body, activity JSONL shape, or route status codes. Rust remains the source of route facts. The web adapter interprets those facts consistently for current and historical entries.

Classification order matters. First recognize an explicit conflict stop, even when the enclosing route result was successful. Then recognize refusal only when the route exposes structured refusal evidence. Do not infer refusal from human-readable error text. Then distinguish an ordinary route failure. For successful transfer actions, use existing `pushed`, `merged`, `files`, and `nothing` summary facts to decide between unchanged and transferred. Actions that do not represent a file transfer use their existing action-specific labels and should not be forced into a transfer classification. This ordering prevents a conflict stop from being hidden by `ok: true`, while keeping a rejected request distinct from an unexpected command failure.

The mapping below is normative for transfers. `ok` is the recorder's existing boolean. `stopped` comes from the existing summary. The activity record does not retain refusal reasons, so the history adapter cannot reliably classify old refusals. Missing evidence stays unclassified and never implies success.

| Recorded facts | Typed outcome | Meaning in the row |
| --- | --- | --- |
| `stopped: "conflicts"`, regardless of `ok` | `conflicts` | Merge paused for conflict resolution |
| Structured refusal reason, absent conflict stop | `refused` | Safeguard or precondition declined the operation |
| `ok: false`, absent conflict stop and refusal | `failed` | Operation failed while running |
| `ok: true`, transfer action, explicit no-op evidence | `unchanged` | Already up to date or nothing to move |
| `ok: true`, transfer action, explicit moved-file or completed-push/merge evidence | `transferred` | Files moved in the displayed direction |
| Missing or contradictory outcome evidence | Unclassified | Preserve facts without announcing success |

The adapter should retain raw fields for detail sentences, file counts, comparison links, and technical steps. It should not rewrite those fields into a second record model. A stopped conflict is neither successful transfer nor ordinary failure, even if its HTTP response was successful, and should have warning styling and an accessible stopped announcement. Refused actions need a clear declined state, while failed actions retain the error text.

## Rust and web responsibilities

The companion's `activity.rs` is responsible for capturing the route's final response, `ok`, summary, error, timestamp, and command steps. Refactor `git.rs::run_pull`, `git.rs::run_push_for_branch`, and `connection.rs::pull_remote_on_branch` to return typed internal results rather than communicating their decisions through JSON indexing. Route handlers should translate those results into the same existing JSON payloads at the boundary. Keep refusal reasons internal unless the existing response already exposes structured evidence. Keep the record limited to its current fields. In particular, do not persist a new `direction` or `outcome` value because that would create a second interpretation to maintain and would require record migration. The route owns facts such as `stopped`, `pushed`, and `merged`; its safeguards remain authoritative.

The web adapter should centralize action alias translation, direction lookup, and outcome classification. `GitActivity.svelte` should consume the adapter result for the icon, status announcement, alert treatment, row label, and success/error detail choice. Remove local tests of `entry.ok` or `summary.stopped` when they duplicate classification. Keep action-specific translated strings and existing sentence generation in the component or its message helpers. Any new interface wording must follow the message catalogue rules in the repository instructions.

The current implementation is concentrated in `crates/librepaper-companion/src/local/service/activity.rs`, which writes and returns entries, and `web/src/components/reader/git/GitActivity.svelte`, which groups and renders them. The connection routes that produce transfer facts live under `crates/librepaper-companion/src/local/service/`, including `connection.rs` and `connection_plan.rs`. `web/src/lib/reader/web-connection.svelte.js` owns the browser connection flow, with `web/src/lib/reader/web-git.svelte.js` as its Git facade. `GitWeb.svelte` and `GitSync.svelte` consume that state and must keep their interactive success, refusal, and direction labels aligned with the history adapter. Keep the adapter close to the web Git presentation logic so route and UI changes can be reviewed independently.

## Migration and tests

No data migration is needed. Existing `activity.jsonl` lines remain readable, including the `pull-project` and `push-project` aliases, and new records keep the same keys and meanings. Roll out the adapter by translating both legacy names and current names in one place. Unknown historical actions must continue rendering without a crash.

Add focused unit coverage for the adapter truth table, including the contradictory `ok: true` plus `stopped: "conflicts"` case, structured refusal evidence, missing evidence, failed operations, no-op pushes and pulls, completed transfers, and both historical aliases. Cover the typed Rust helper outcomes while preserving handler payload assertions. Add component coverage proving that conflicts show a stopped warning and announcement rather than success, and that direction icons point according to project-file movement. Retain existing route tests for safeguards and response shapes. These tests document the boundary and avoid changing route behavior as part of presentation cleanup.

## Rollback

Rollback can revert the Rust internal typing and web adapter with no record migration, because handlers retain the established payloads. Reverting only the web adapter and its UI integration is also safe. Since neither response fields nor persisted activity records change, old application code can continue reading records written while the adapter was deployed. Preserve alias handling in whichever version remains deployed so logs created by earlier releases keep their direction. If the adapter exposes a mismatch in a route fact, correct that route's existing fact generation under its own tests rather than teaching the UI a one-off exception.
