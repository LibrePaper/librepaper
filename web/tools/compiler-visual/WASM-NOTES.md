# Local LaTeXML WASM trial

This scratch experiment leaves production pins unchanged. The compiler observer is based on `26fcd8480`, with a scratch provenance ABI (`_provenance_ptr` / `_provenance_len`). Preamble snapshots reuse compiler state. Every body is still compiled in full. This does not establish incremental body rendering.

## Build the browser worker

Run from LibrePaper’s `web/` directory with Bash, Git, GNU sed, tar, Docker and network access. Use a fresh scratch directory outside the repository.

```sh
trial=$(mktemp -d)
bash tools/compiler-visual/oxide/wasm/build.sh "$trial"
export LP_OXIDE_WASM="$trial/dist"
```

For the [reader trial](README.md), set this absolute path alongside `LP_COMPILER_VISUAL` before building the reader and server. The app runs LaTeXML in a browser worker without a native bridge. A prebuilt instrumented directory can be reused by setting `LP_OXIDE_WASM=/absolute/path/to/dist`.

The script stages the fork pinned in `oxide/oxide.ref`, wasm-latex at `551da9a80a43bb056a598a59a0bffd8828a0ffa0` and a copy of the local adapter. Set `OXIDE` and `WASM_LATEX` to local Git clones containing those commits to avoid fetching them. Pass `--stage-only` after the scratch directory to inspect the patched sources without Docker.

The scratch wrapper uses its locked Cargo dependencies, Emscripten 6.0.9 and Rust 1.100.1 with opt-level 2, 16 codegen units and no LTO. It generates kernel dumps in the container and exports the provenance functions. The original measurements reused TeX Live 2023 dumps. The container resolves distribution packages and native dump generator dependencies at build time, so this recipe does not guarantee byte-identical binaries. The scratch output omits production release receipts.

## Run the harnesses

With the web dependencies installed and Chromium available, set `DIST` to the instrumented build output containing `latexml.js`, `latexml.wasm`, CSS and worker support scripts. Both harnesses load `$DIST/latexml-worker.js` by default.

```sh
export DIST="$LP_OXIDE_WASM"
EDITS=20 node tools/compiler-visual/wasm-typing.mjs > "$trial/typing.ndjson"
FRESH=4 RUNS=20 MEMORY=1 OUT="$trial/bench.json" \
  node tools/compiler-visual/wasm-bench.mjs \
  tools/compiler-visual/oxide ../docs/examples/tutorial-latex
```

The compiler benchmark adds a synthetic 10,000-word document. `MODES=full-then-preamble RUNS=100 MEMORY=1` selects a stress run. `DEBUG_DIR="$trial/debug"` optionally saves the first matched cold/warm HTML and provenance mismatch per fixture. Use trusted synthetic inputs because captures contain document content. Set `BROWSER` for the compiler benchmark or `CHROMIUM` for the typing harness to override the executable path. All resources are served on loopback. External browser requests are blocked.

## Recorded evidence

These figures come from the original local trial. Raw logs are excluded. Timings below are milliseconds, median/p95 across typing rows starting at index 2, excluding initial full compile and initial preamble warm-up. The measurements depend on the local machine.

| Fixture / edit target | Local typing | Warm compile | DOM + mapping + validation + reconciliation |
| --- | ---: | ---: | ---: |
| Unicode / CRLF | 0.60 / 0.7 | 19.25 / 22.5 | 2.00 / 3.2 |
| Demo / Hello world | 0.60 / 0.7 | 25.60 / 29.2 | 2.80 / 3.6 |
| Demo / Measurement methods | 0.60 / 0.8 | 23.55 / 28.4 | 2.85 / 3.7 |
| Demo / Southern coast | 0.65 / 0.9 | 24.50 / 32.6 | 2.65 / 4.4 |
| Tutorial | 0.60 / 0.7 | 72.65 / 89.0 | 3.60 / 5.0 |
| Generated 10k | 0.60 / 0.7 | 102.85 / 113.4 | 4.75 / 7.7 |

All 120 insertions preserved the expected source and caret at the chosen targets. Compilation, DOM parsing, mapping, validation and reconciliation are measured separately in the NDJSON. Local typing excludes asynchronous compilation.

The patched compiler comparison reported 63 matched comparisons with identical HTML, provenance and source tables across the demo, tutorial and generated document. Only rows with a matching fresh baseline establish parity. Unpaired warm rows report null. Assertions check rendered numbered markers, provenance text and exact source ranges using one-based scalar columns with exclusive ends. The tutorial include mutation also checks rendered changed include text. Accepted warning status 1 is retained in logs.

The tutorial stress sequence had 100 warm attempts and 99 snapshot hits after the initial full compile, followed by preamble/reset/include trials. All 104 rows passed assertions. There is no fresh baseline in this mode, so it measures continued operation and source checks.

During the 99 consecutive cache hits, linear memory capacity held at 153.6 MiB. The separate JavaScript snapshot held 54.4 MiB for the tutorial and 58.6 MiB for the synthetic document. Including invalidations, sampled aggregate private memory across Chromium renderer processes reached 455 and 471 MiB respectively. These before/after samples include other browser allocations and can miss short peaks. A longer run on a low-memory device would help assess whether retaining multiple workers is affordable.

The original warm worker assigned the first body text after a same-line `\begin{document}` column 2 instead of 18. The experimental worker now bypasses the snapshot for this layout. Fresh and guarded results matched for all six same-line trials. Resource coverage and broader editor parity remain open.
