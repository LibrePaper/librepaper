# Stages 26–32 workspace changes

This record covers the changes from the Stage 25 qualification record at `ab5971830` through `a7183e778`. The original comparison point is `8b6897832`, where the workspace plan named Neovim as the third shared editing client alongside Source and Visual.

| Area | Changes in Stages 26–32 |
| --- | --- |
| Insert and bibliography | Source and Visual share setup validation. Insert consumes the captured target when writing begins. Bibliography import uses one readiness decision before entering the existing write paths. Mounted Insert coverage exercises replacement of a file at the captured path. |
| Search | Replace All preflights the full batch before writing. Search captures the uncapped matches, text and Loro container identities before editor preparation and validates live source before each write. The editor adapters propagate whether a failed replacement already committed text. Reader distinguishes a refusal before any write from a partial replacement. |
| Review | Review resolves Loro cursors against the current text container and refuses decisions whose range no longer resolves. A shared Rust and JavaScript fixture checks bulk rejection and exact UTF-16 comment recovery. The history deployment case requires both clients to see the same ordered discussion around restoration. |
| Directory and comparison | The unchecked test-only rename API was removed. Rename fixtures and the mutation campaign now exercise checked relocation. History comparison activity derives from the saved view instead of a separate active flag. |
| Rendering | Candidate preview builds one tree and captures revision and provenance before awaiting assets. Normal preview and explicit Run share figure preparation where their route rules agree. Candidate preview still requires the captured assets and verifies the candidate revision before rendering. |
| Language support | The outline, LaTeX tokenizer and folding, and live Visual parser share the standard LaTeX section hierarchy. Visual retains its own editable levels and class-specific front-block commands. Markdown link and citation completion share code-context detection. |
| Retirements and coverage | The unused Visual numbering and label scanners and the legacy LaTeX, Org, and Typst tokenizers were removed. The live ProseMirror parser and projection exercise the legacy corpus. Task goldens remain for the task scanner. The mounted editor fixture uses the shared Chromium driver. |

## Change from the original workspace baseline

Relative to `8b6897832`, `web/src` is down 15,640 net lines, including 7,288 since Stage 25. `Editor.svelte` is up 298 lines and `Reader.svelte` is down 490 lines. The source total includes retired implementations. Editor still coordinates the native surfaces, their commands and handoff. Reader still composes opening, project services and browser presentation. The shared editing core provides document sessions, guarded plans and history for Source, Visual and the Neovim bridge. [Editing contract](editing.md) · [Reader ownership](reader-ownership.md)

## Decisions after independent review

Astra and Fable reviewed the changes in separate worktrees. The resulting fixes include guarded review and undo cursors, a single candidate tree across asset loading, and checks for peer edits and replaced containers during Search startup. Source Insert has a mounted failure case for retry and undo after a partial write. The delayed Search fixture mounts the actual panel and simulates editor startup because the Reader fixture already starts editing on connection. A separate mounted Reader case starts with CRLF, waits for the editor to heal it and verifies the exact replacement in CodeMirror and the room.

The live parser and projection run on all 44 original corpus entries and eight additional shipped Markdown documents. The new tests check source ranges, protected objects and specific editable passages. Removing the old token snapshots also removes exact comparisons of the retired tokenizers. Seven Markdown task snapshots still exercise a live scanner.

An isolated Node 24 probe compared JS opening-file selection with encoding paths and text into reusable WebAssembly memory. Median times over 21 batches of 30 calls after warm-up were 19.93 and 14.00 µs for 10 files (39,360 bytes), and 2,797.86 and 198.66 µs for 100 files (585,191 bytes). Encoding alone excludes the algorithm, module startup and result decoding. These measurements cannot establish an end-to-end WASM benefit. Keep the existing implementations and shared behavior fixtures.

## Current limits

- Source can dispatch its active-file snippet through CodeMirror and write auxiliary edits separately. Search applies preflighted replacements one file at a time. A partial result preserves writes that already committed. Undo grouping provides no multi-file rollback guarantee. Search keeps per-file undo. Literal replacements can follow exact LF normalization. A regex replacement requires a retry if mounting normalized the file because both matches and captures can change.
- The shared LaTeX hierarchy describes standard command order. Editable syntax, arguments, source ranges and projection remain format-specific. Live corpus coverage exercises parser and projection behavior. Visual appearance still needs mounted-browser evidence.
- Preview, explicit Compile Now, Run, export and agent requests retain separate publication and execution rules. Shared figure preparation leaves the renderer routes, worker ordering and consent boundaries in their existing owners.
- The [release matrix](compatibility.md) and [rollback requirements](work-order.md) still govern qualification. Source line counts do not measure browser behavior, durable replay, or migration compatibility.

## Qualification

- The Rust workspace passed formatting, Clippy and 1,782 tests. The default profile skipped 453. All 37 web integration cases passed with a disposable PostgreSQL instance. A synthetic encrypted backup was restored and verified against the source data, including replay of heads and history.
- The two-author history deployment checked exact discussion order across restoration and reload, offline source delivery, one pending reply and two fresh restore and trim cycles. The randomized collaboration and concurrent rename campaign covered 100 seeds.
- The Stage 24 Source-edit comparison against `8b6897832` matched five Reader frames and durable source, including a repeat reference run. The original Visual-edit trace remains blocked by the reference failure documented in Stage 24.
- The application at `58a95a629` passed the ten workspace cases with Quarto, Visual review and rollback to v0.0.105 required. Subsequent Search corrections have separate unit and mounted-browser coverage. Older clients still cannot discover unsent suggestions that exist only in the new role-scoped cache. Preserve that cache for a compatible client.
- Mounted browser checks included Editor, Insert, Citations, Changes, Anchors, History and ProseMirror. Peer fuzzing used seed 168 and 60 rounds per phase and format. The extended mutation campaign killed all 117 mutations, including the source snapshot in the shared render capture.
- On this machine with 300 files and a roughly 131,000-character Markdown target, the three typing cases recorded frame p95 values of 14.3, 13.1 and 14.4 ms at Stage 25 and 13.3, 13.7 and 13.2 ms on the candidate. Both recorded zero directory projections while typing. These local runs do not establish a performance improvement.
- The final web unit run passed 1,614 tests with zero skips. Instrumented source excluding generated Paraglide modules reached 88.93% line, 85.98% branch and 86.39% function coverage. All 3,102 tooling tests passed. Svelte reported zero errors and warnings. The web and embedded builds passed.
- A fixed ten-line jscpd scan across web source, editor adapters and crates found 428 clones, down from 446 at Stage 25. Both rounded to 2.2% duplication. The scan includes Rust tests and misses Svelte component bodies.

Both reviewers identified the need to remember the original caret before a cross-file Search jump. The final version restores that order. Row edits and result selection use the same LF offset mapping, with unit coverage for shifted ranges and capped row subsets. The full Reader test exercises Replace All after normalization. It does not force a click during startup or exercise Back and row replacement end to end. Enter stepping immediately after opening a legacy CRLF file remains unverified.
