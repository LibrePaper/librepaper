# Stages 41–46 workspace follow-up

**Release sign-off is blocked.** In a separately authorized restore, the verifier at `032754da1` reconstructed every active document head. Some historical versions failed during Loro projection. The stored frontiers decoded, and a second checkout method also failed. This does not establish permanent loss or identify the introducing revision.

Before sign-off, isolate the checkout error on a private copy, compare the same history against a previous engine and retain a minimized, non-sensitive regression case. Do not modify the original history. See [historical qualification](../../../tools/test/backup/historical.md).

## Scope since [Stage 40](stage-40.md)

- Refresh generated Visual figures when a new Run produces an image at an already visible path, while retaining missing-figure retries and rejecting obsolete asynchronous image resolutions.
- Exercise offline persistence failure and recovery, including a second server restart after the browser has closed so retransmission cannot repair the observed server state.
- Exercise concurrent undo and anchors after the editor remounts, preserving the distinction between source convergence and anchor intent.
- Strengthen historical backup restore fixtures and the observations collected after restoration. Synthetic fixtures remain distinct from released-document evidence.

## Evidence

Application changes landed in `c1a9580d4` and `e2d37cdb0`. Later changes through `efa2b0f9c` affect backup verification and its tooling. Checks ran by component.

- The mounted Visual figure test observed a replacement at the same path, retained the image element, then observed the missing state after removal. Source stayed unchanged. The Run and ProseMirror browser suites passed.
- Six deployment scenarios and ten workspace scenarios passed, including two-author undo across an editor remount, permission changes, Neovim, offline recovery, abrupt application termination with clients closed, and rollback to v0.0.105. PostgreSQL remained running during the abrupt termination.
- The candidate passed the two-author comment restoration exercise and a synthetic backup replay. With v0.0.105 the comment remained deleted after undo, before backup creation. The older release did supply a separate five-document fixture for staged and encrypted restore checks. Both paths passed at `efa2b0f9c` with five heads and ten historical versions. The separate synthetic recovery drill verified ten objects and session continuity.
- Tool, web unit and integration checks passed. Rust nextest reported 1,782 passes and 454 skips. The browser run completed 77 cases before interruption. The remaining Visual typing budget case passed separately. Database checks, external rendering, local and managed installation drills and a ten-minute relay run passed.
- A strict five-frame comparison against Stage 40 passed on repetition. The initial narrow screenshot differed by 15 pixels, also observed between reference captures. Durable source matched.

## Typing investigation

Two profiled runs per revision compared Stage 32 (`1827aad2a`) with the candidate on a 300-file project, typing 150 keys at a Markdown paragraph end in a 128 KiB file. Frame p95 ranged from 14.1 to 14.4 ms across both revisions. Handler p95 was 8.2 ms on Stage 32 and 8.3–8.6 ms on the candidate. The larger Stage 40 slowdown did not recur. These short, instrumented runs cannot rule out a smaller regression.

## Release limits

The optional MinIO transport case was unavailable. Windows coverage used a simulated Quickemu wrapper. Visual review covered Markdown, Quarto, LaTeX and Typst. Role-scoped offline recovery still requires a compatible client and preservation of the browser profile. The Stage 0 Visual comparison remains limited by its recorded Svelte failure. See [compatibility](compatibility.md) and [Stage 40 limits](stage-40.md#release-limits).
