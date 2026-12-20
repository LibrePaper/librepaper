# Stage 25 workspace simplification

Stage 25 follows [Stage 24](stage-24.md) and uses `21c7ab676` as its starting revision. It narrows ownership at the editor, preview, and session boundaries and removes unused code after moving relevant coverage to the shipped paths.

## Decisions and assessment

| Area | Change and remaining boundary |
| --- | --- |
| Session and permissions | One import sequence handles join work, and one callback installs each session. Workspace and timeline read live directory authority. The session still owns durability, and the browser still decides whether a local or server save covers the work it is about to leave. [Session contract](session.md) |
| Paths and review | Review, history, Agent and navigation use projected file paths. Review filters distinguish collision-suffixed paths through the live directory. Bulk decisions count applied changes and preserve permission and ownership checks. Stored path records retain their original meaning. |
| Editing | Planned changes require live text bindings and share splice validation. Source Insert preflights edits, and CodeMirror filters run once on a composed snippet or bibliography edit. Native Source and Visual input remain distinct. The bridge resolves per-file paths without sorting the directory. |
| Preview and Run | Publication rechecks ownership after asynchronous work and requires a successful commit. A late cached page cannot replace a committed result waiting for frame readiness. Run replay uses the result accepted for display, including when a newer result has been recorded. |
| Offline recovery | Record conversion preserves included and concurrent edits. Hydration starts from the stored graph so subsequent work stays eligible for persistence. The role-scoped cache and compatibility limits from Stage 23 still apply. |
| Dead code and coverage | The unshipped paper renderer family, unused Visual command registry and format tables, and unused formatting helper were retired. Live Typst, editor formatting and mounted review cases exercise the retained behavior. Several browser fixtures now share a driver. |

The changes remove specific duplicate write paths, permission copies, and unused implementations. They concentrate more correctness checks at the live binding and publication boundaries. The reduced code volume establishes a smaller maintenance surface. Performance, compatibility, and native input parity still depend on the qualification evidence.

## Boundaries retained

- **Syntax.** The editor still uses format-specific parsing and mapping. A universal index would need to preserve exact source ranges, stable file identity, and the distinctions among commands, preview and navigation across all supported formats. Share demonstrated splice or lookup behavior where those contracts align.
- **Scheduling.** Keep preview coalescing, explicit Compile Now, Run, export and agent work under their current request policies. A common scheduler could centralize queue bookkeeping, but it would also have to preserve captured inputs, frame eligibility, local consent and cancellation boundaries. This stage fixes publication and replay at the owning boundaries.
- **WASM.** Keep established Loro and renderer adapters and the existing lazy worker paths. Moving editor logic or scheduling into WASM would add a runtime boundary and require source-coordinate, cancellation, transfer and startup evidence. The recorded ownership fixes work with the current runtime split.

The current work leaves the [release matrix](compatibility.md) and rollback requirements in force. In particular, a prior build cannot replay pending suggestions from a role-scoped cache introduced after that build. Preserve the profile so a compatible client can recover them.

## What the independent reviews changed

Astra and Fable both identified the first-open persistence gap and the loss of accepted Quarto output on a temporary file switch. The browser now schedules a save for nonempty live work on an empty first read. A previously accepted Run can return with its file, while a delayed result that missed publication remains available only by user choice. On a clean flush the adapter compares version vectors by operation coverage. An independent probe with ten peers imported in opposite orders produced different bytes for 47 of 50 equal vector pairs.

Bulk withdrawal now uses the existing Rust fragment restoration helper to reattach comments before later changes move the text. The regression checks a passage after a non-BMP character, including the transition from pending deletion to an exact UTF-16 range. The low-level single rejection still lets callers manage anchors separately. Browser file moves already use the checked relocation planner. The raw rename helper used by fixtures does not establish a user-facing overwrite defect.

An unresolved cache remains a recovery condition. Idle compaction keeps the original bytes and reports failure so a caller can distinguish incomplete replay from a fully usable snapshot. Source Insert checks the active transaction and auxiliary targets before writing. The undo group provides no rollback guarantee if an unexpected failure occurs after dispatch. No such failure was reproduced with the synchronous writers.

## Qualification

The final application build used `280f652b6`. The change from Stage 24 removes 4,164 net lines from `web/src`. This includes retired implementations and says little about the complexity of the remaining coordination code.

- `make test-rust` passed formatting, Clippy and 1,782 tests. The default nextest profile skipped 453. The room regression verifies the tracked-edit, ownership, bulk rejection and anchor operations. The deployment integration case separately verifies agent withdrawal, repeat attempts and author restrictions.
- The web integration run passed 37 tests against the local test environment, including the PostgreSQL scenarios. The tooling run passed 3,102. Svelte reported no errors or warnings. The application and embedded bridge built successfully.
- The mounted Changes, Editor, Insert, Anchors, Files, Palettes, ProseMirror, Run and Citations browser cases passed. The history deployment exercised restore, durable source, discussion, offline delivery and two trim cycles.
- `tools/test/suite workspace` passed all ten cases with the previous v0.0.105 binary, rollback required and the full Visual review enabled. This includes the Neovim bridge, offline role changes and revocation, and collaborative review in LaTeX, Typst, Org, Markdown and Quarto.
- The Stage 24 reference screenshot limitations still apply. This stage did not rerun the release matrix or establish a new performance baseline.
- The final Node web unit run passed 1,601 tests with zero skips. The coverage runner measured 86.53% lines, 83.95% branches and 84.51% functions for instrumented web source, excluding generated Paraglide modules. The extended campaign killed all 117 curated mutations, with no runner errors or survivors.
