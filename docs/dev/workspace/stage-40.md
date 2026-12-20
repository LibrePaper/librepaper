# Stages 33–40 workspace changes

This record follows [Stage 32](stage-32.md) and describes the behavior through `98c9b92be`. The follow-up concentrated on failure paths where the ownership boundaries introduced by earlier stages affect what readers see, undo, or recover.

| Area | Behavior and coverage |
| --- | --- |
| Offline recovery | The deployment scenario submits pending offline work, then restarts again to check server durability. It excludes browser retransmission from the second restart check so a surviving client cannot repair the state being measured. |
| Search | The mounted Reader case selects a match in a second file, returns to the first file's original caret with Back, and replaces both matches on one line while preserving a match on another line. Each Source replacement gets its own undo boundary, including separation from prior typing and replacements in other files. |
| Insert | Source reports a partial write when an earlier edit committed and a later edit failed. It preserves grouped undo and keeps the captured target consumed once writing begins. Source and Visual use the same completion decision. |
| Rename | The Source rename panel checks the live item at the mapped caret against the captured name and namespace. It refuses a drifted target. Rename and Insert share Source batch-writing code. |
| Preview | Every preview that starts the busy indicator ends it when the render settles, including when explicit Run takes over publication to the frame. The coordinator serializes cleanup before starting the next render. |

## Review and stopping points

Complexity belongs where it protects an observed behavior. Native Source transactions still handle active-file edits and snippets, while guarded plans handle offscreen writes. Extracting shared batch and completion logic reduces duplication at those boundaries. A cross-file transaction or compensating rollback would change the current commit and retry semantics. Grouped undo provides a way to reverse committed Insert edits. Search retains per-file undo, and later writes stop when a write is refused.

Reader still owns browser composition, and each render route keeps its own publication rules. Reducing component size further would have diminishing returns where a new module only forwards editor state, timing or UI events. Keep the existing ownership boundaries and use behavioral failures to justify further extraction. The same threshold applies to tooling and language consolidation.

## Release limits

- Earlier rollback evidence applies to its tested build and scenario. A build predating role-scoped caches cannot find pending suggestions held only in that cache. Preserve the browser profile and reopen with a compatible build for recovery. [Stage 32](stage-32.md) · [Sessions](session.md)
- The Stage 0 reference fails with Svelte `effect_update_depth_exceeded` during the Visual edit trace. The Source trace and candidate Visual run cover parts of the comparison. Full two-mode parity remains open. [Stage 24](stage-24.md)
- The deployment fixtures, generated histories and backup restore exercise synthetic data. The release matrix still governs restored-document evidence, client and runtime coverage, and the upgrade and rollback scope. [Compatibility](compatibility.md)
