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

## Qualification
