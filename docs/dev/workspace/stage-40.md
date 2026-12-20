# Stages 33–40 workspace changes

This record follows [Stage 32](stage-32.md) and describes the behavior through `1bec9aea6`. The follow-up concentrated on failure paths where the ownership boundaries introduced by earlier stages affect what readers see, undo, or recover.

| Area | Behavior and coverage |
| --- | --- |
| Offline recovery | The deployment scenario submits pending offline work, then restarts again to check server durability. It excludes browser retransmission from the second restart check so a surviving client cannot repair the state being measured. |
| Search | The mounted Reader case selects a match in a second file, returns to the first file's original caret with Back, and replaces both matches on one line while preserving a match on another line. Each Source replacement gets its own undo boundary, including separation from typing before and after the command. Undoing a ten-file replacement takes ten steps in either editor. |
| Insert | Source reports a partial write when an earlier edit committed and a later edit failed. It preserves grouped undo and consumes the captured target after acceptance or a committed write. The partial case uses fault injection and establishes no frequency in production. Source and Visual use the same completion decision. |
| Rename | The Source rename panel checks the live item at the mapped caret against the captured name and namespace. It refuses a drifted target. One query validates the target and plans the edits. Rename, bibliography import and Insert check the filtered active transaction before writing other files. |
| Preview | Every preview that starts the busy indicator ends it when the render settles, including when explicit Run takes over publication to the frame. The coordinator serializes cleanup before starting the next render. |
| Run | Logs, failure indicators and dimming belong to the entry that ran. A locked preview and Visual can select different saved outputs by path and format. The open chapter uses the unlocked inclusion graph to select Run files. A Quarto include resolves images relative to its parent entry. Typst keeps paths relative to the chapter. Missing figures retry when files arrive. Unit tests cover the lock. The mounted tests cover nested Quarto images and late results separately. No mounted test exercises the entire lock workflow. |

## Review and stopping points

Astra and Fable independently reviewed the architecture against `8b6897832` and examined the implementation through `ac1e5b08c`. Astra also reviewed both included-file fixes and the remaining type and test corrections. Fable reached its usage limit during that follow-up. Both recommended stopping broad extraction. We kept the shared editing core and distinct render queues. We removed the separate rename write loop, duplicate rename validation, two coordinator predicates and the public Insert capture method. Across these stages `web/src` grew by 47 lines relative to `1827aad2a`. The benefit is fewer independent decisions and observable fixes. No new controller, scheduler, parser framework, storage migration or test tier was added.

The new mounted test reproduced an undo defect. After two replacements and a keystroke, Undo reverted the keystroke and an edit in another file. The existing browser history boundary now isolates subsequent typing. Source retains targeted offscreen writes because a replacement in a background file should not read the whole active document. Visual retains its own batch acknowledgment and selection mapping.

Complexity belongs where it protects an observed behavior. Native Source transactions still handle active-file edits and snippets, while guarded plans handle offscreen writes. Extracting shared batch and completion logic reduces duplication at those boundaries. A cross-file transaction or compensating rollback would change the current commit and retry semantics. Grouped undo provides a way to reverse committed Insert edits. Search retains per-file undo, and later writes stop when a write is refused.

Reader still owns browser composition, and each render route keeps its own publication rules. Reducing component size further would have diminishing returns where a new module only forwards editor state, timing or UI events. Keep the existing ownership boundaries and use behavioral failures to justify further extraction. The same threshold applies to tooling and language consolidation.

## Qualification

At `1bec9aea6` all 1,617 instrumented web unit tests passed with no skips. The selected source set measured 88.93% line, 85.96% branch and 86.37% function coverage. All 117 extended mutations were killed after updating two stale substitutions for the renamed history boundary. The mutation runner tests, 101 focused tests, Svelte checks, web build and bridge-enabled debug build passed. The final browser rerun passed ProseMirror, Run and preview following.

The following results span several revisions. The aggregate release tier was not run.

- The synthetic encrypted restore on `e293f2ede` matched all ten referenced objects and the database history. The restored account accepted the original session. Isolated replay matched the heads and both history entries of all five documents.
- At `b6060ef2f` all 37 web integration tests and six standard deployment scenarios passed. At `c7ce8458a` all ten workspace cases passed, including the Neovim bridge, rollback with v0.0.105 and recovery after a renderer crash, browser restart and server restart. The final server restart used SIGTERM after the client closed. It tests persisted recovery without retransmission and does not simulate abrupt server power loss.
- The deployed Visual review covers LaTeX, Typst, Markdown and Quarto. Earlier descriptions that included Org overstated that scenario's scope.
- The broad browser run at `ac1e5b08c` passed 77 files. The remaining PDF viewer passed after building the article and paper PDFs with TeX Live. At `d786ab95d` ProseMirror, Run, Reader history, preview following and live preview passed as well. Standard transport passed. Optional S3 failed to start because Quay denied the MinIO image pull and Docker Hub also denied access.
- Five strict Reader frames and durable source matched Stage 32 in both edit modes and Stage 0 with Source edits at `d786ab95d`. The harness now waits for the visible loading cover to disappear. Repeated reference screenshots showed that checking iframe readiness alone could capture the cover. Pixel and geometry comparisons remain strict.
- The seeded collaboration campaign covered 150 scenarios plus concurrent renaming. Visual peer fuzzing passed with seed 168 and 60 rounds per phase and format.
- A 300-file, 128 KiB Markdown typing comparison repeated in candidate, Stage 32, Stage 32, candidate order showed frame p95 of 14.3–14.7 ms versus 14.1–14.8 ms. Input handler p95 at plain end was 7.5–7.6 ms versus 5.0–5.8 ms. Interior and rich-marker results overlapped. No run rebuilt the directory. The small sample warrants recording the end-of-file difference without attributing a cause.
- A local debug probe compared replay of 32 small updates, a 1 MiB paste and 32 more small updates. Text, projection, version and frontiers agreed. Three batched runs took 12.5–15.8 ms and serial runs took 10.2–13.7 ms. This fixture gave no reason to change server batching. It measures neither production latency nor peak memory.

## Release limits

- A visible Run chart regenerated at the same path may still show its previous image until remount. Retry covers missing figures only.

- Keep separate offline records. A legacy record cannot prove which changes were made under suggestion-only access. Replaying unrestricted changes after a downgrade would bypass the browser permission boundary. A build predating role-scoped caches cannot find pending suggestions held only in that cache. Preserve the browser profile and reopen with a compatible build for recovery. [Stage 32](stage-32.md) · [Sessions](session.md)
- The Stage 0 reference fails with Svelte `effect_update_depth_exceeded` during the Visual edit trace. The Source trace and candidate Visual run cover parts of the comparison. The independent Stage 32 comparison can exercise both modes. It cannot prove full two-mode parity with Stage 0. [Stage 24](stage-24.md)
- The deployment fixtures, generated histories and backup restore exercise synthetic data. The release matrix still governs restored-document evidence, client and runtime coverage, and the upgrade and rollback scope. [Compatibility](compatibility.md)
