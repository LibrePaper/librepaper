# Q2 browser experiments

Production `vite build` always ships the patched Q2 Visual worker. In a clean checkout it builds the package into ignored `web/wasm/q2/` from the verified source archive and [provenance patch](q2-text-provenance.patch), then records a manifest containing source, patch, build-script and output checksums. Existing conventional packages are rebuilt when that manifest is stale. CI can instead download the `web/wasm/q2` artifact produced by the visual-compilers workflow.

`Q2_ROOT` supplies the patched prebuilt package. It must contain the JS glue and WASM under `pkg/`; both are checked against pinned SHA-256 values in [assets.mjs](assets.mjs), and a bad package fails the build. The patched package powers Visual and Preview rendering.

## Build the patched package

Install Rustup, Git, Bash, GNU coreutils, tar, curl, Clang, LLVM's `llvm-ar`, and `wasm-bindgen-cli` version 0.2.114. Rustup installs the upstream toolchain, target and components specified by Q2's `rust-toolchain.toml` when Cargo runs. From LibrePaper's `web/` directory, run:

```sh
bash tools/q2/build.sh
sha256sum wasm/q2/pkg/wasm_quarto_hub_client.js wasm/q2/pkg/wasm_quarto_hub_client_bg.wasm
```

The script checks the SHA-256 of the Q2 v2.0.54 source archive before unpacking into a new temporary directory, applies [q2-text-provenance.patch](q2-text-provenance.patch), builds with the locked Cargo dependencies and generates a web-target package. Set `Q2_SOURCE_ARCHIVE` to use an existing copy of the same source archive. The extracted sources and binaries stay together in the temporary directory for inspection.

Generated output hashes are recorded in `wasm/q2/q2-build-manifest.json`; they are intentionally not universal pins because toolchains may produce different valid bytes. Production verifies the manifest fingerprint and each output before staging it.

## Cache selected citation styles

From `web/`, explicitly download the styles needed for the local experiment:

```sh
export Q2_CSL_DIR=/path/to/local/csl-cache
node tools/q2/prefetch-csl.mjs apa-numeric-superscript-brackets.csl
```

The build and corpus harness stage the cached styles when `Q2_CSL_DIR` is set. The worker registers the selected styles at the virtual filesystem paths Q2 uses for exact URLs under `https://raw.githubusercontent.com/citation-style-language/styles/master/`. For other URLs, import the style into the project and set `csl` to its project-relative path.

## Sidecar contract

The persistent worker brackets each patched render with `provenance_begin()` and `provenance_finish()`, including cleanup on exceptions. The result couples the final HTML with virtual file paths and a transferred `Uint32Array`. Each record holds five integers in the order `htmlStart, htmlEnd, fileIndex, srcStart, srcEnd`. Both ranges are half-open UTF-8 byte offsets. A successful render can have no provenance.

The patch captures affine source ranges for literal text emitted by the HTML writer. It can translate writer offsets into the final HTML when the complete writer fragment occurs verbatim once. LibrePaper binds those offsets to inertly parsed text and validates the exact snapshot and current DOM again before editing. Ambiguous duplicate ranges, transformed text and unmatched ranges are read-only. LibrePaper separately checks the leading title against a single plain YAML scalar and rejects ambiguous or formatted titles. Other generated text stays read-only. Source positions used by the editor are UTF-16 offsets.

## Reproduce the browser trial

Run from `web/` with the usual web dependencies, local WASM assets, Chromium and the patched package in `web/wasm/q2` or `Q2_ROOT`. The saved-results trial also requires `Q2_ROOT`. `prosemirror-browser.mjs` runs the production matrix by default. Set `LIBREPAPER_Q2_VISUAL` for a focused scenario. Use `LIBREPAPER_CHROMIUM` for a custom executable in the matrix and benchmark, or `BROWSER` for the saved-results and corpus harnesses. The saved-results trial also needs Quarto CLI, R with knitr, and Jupyter with matplotlib.

```sh
node tests/browser/prosemirror-browser.mjs
LIBREPAPER_Q2_VISUAL=bench node tests/browser/prosemirror-browser.mjs
LIBREPAPER_Q2_VISUAL=sustained node tests/browser/prosemirror-browser.mjs
LIBREPAPER_Q2_VISUAL=sustained LIBREPAPER_Q2_SUSTAINED_BYTES=500000 node tests/browser/prosemirror-browser.mjs
LIBREPAPER_Q2_VISUAL=sustained LIBREPAPER_Q2_SUSTAINED_BYTES=1000000 node tests/browser/prosemirror-browser.mjs
LIBREPAPER_Q2_VISUAL=stress node tests/browser/prosemirror-browser.mjs
LIBREPAPER_Q2_VISUAL=groups node tests/browser/prosemirror-browser.mjs
node tools/q2/saved-results.mjs
Q2_CORPUS=/path/to/corpus node tools/q2/corpus.mjs
```

The groups run exercises selection, undo, structural edits, scrolling and peer changes across paragraph groups. Browsers supporting `content-visibility: auto` group long runs of plain paragraphs when the main QMD contains at least 200,000 UTF-16 code units. Other browsers keep the existing layout.

The opt-in stress run holds a real worker request while exercising heading changes, undo and redo, and a peer edit during typing. It also checks that Enter and typing at the end of an unquoted title preserve valid YAML. Set `LIBREPAPER_Q2_STRESS_CASE` to `heading`, `history`, `peer` or `title` to isolate a failure. The heading case checks that the new text and caret survive a subsequent peer edit. The title case requires the new paragraph to start after the closing YAML fence.

The matrix exercised local edits and caret, main-file and include updates, saved outputs, unsupported-project fallback, and the Preview artifact cache. Its cases use small synthetic project trees and a single tab with injected peer updates. Cache publication timing measures a locally intercepted PUT. The R and Python saved-results harness generates outputs with the Quarto CLI and checks their placement in the browser.

The benchmark made 100 local edits and measured 100 changed warm compiler page requests for each flat synthetic QMD document. Times are in milliseconds.

| Source bytes | Keydown to frame callback, median / p95 | Warm compiler page, median / p95 |
| ---: | ---: | ---: |
| 10,003 | 8.6 / 15.8 | 17.2 / 23.7 |
| 50,035 | 9.1 / 16.4 | 62.2 / 76.1 |

The callback marks a frame opportunity. The compiler page timing measures the request through HTML and provenance mapping. It excludes editor reconciliation. The reported page JS heap excludes worker WASM memory and does not measure peak browser memory.

The sustained trial used 100,242 bytes in three files. Each of 20 bursts combined five local keystrokes with a simulated peer edit in an included file. The trial checked the caret and all three sources after each redraw. In one Chromium run the editor opened in 971 ms. Median and p95 times were 10.7 and 22 ms from keydown to frame callback, 124 and 145 ms for worker rendering, and 228 and 245 ms from include edit to the updated editor DOM. Worker WASM memory grew from 41.3 to 41.7 MiB. Sampled page heap ranged from 59 to 130 MiB, including garbage awaiting collection.

The [original corpus audit](CORPUS.md) rendered 18 of 25 documents after retries. With the cached citation style above, the raw browser compiler rendered 18 documents with identical HTML with and without capture. The Visual adapter recovered another three through diagnostic-specific retries. Of the 21 mapped documents, 20 contained writable text and one contained only YAML and R cells. The range audit found zero mismatches in 4,671 writable runs. It performed no writes. Four syntax incompatibilities remain warnings. Missing maps after successful compilation, HTML differences and wrong ranges still fail the audit.

For Q-2-3, Q-2-55 and Q-2-56 the adapter can reorder simple attributes on the reported line in the browser draft. It preserves byte lengths and leaves the project source unchanged.

When Q2 reports Q-2-62, the patched browser path can retry parsed R fences containing only numeric `fig.height` and `fig.width` options. The HTML draft omits these execution settings and pads the header to preserve source offsets. The edit overlay, saved output matching and local CLI retain the original source. The retry costs an extra compiler request.

Q2 Visual is required by production builds. If Q2 cannot provide an editable projection, the editor opens Source with a warning and preserves the document. Unsupported browser Preview drafts use the established renderer. Local execution and exact export, including PDF, continue through the existing CLI paths. Ordinary Markdown continues through its existing application route.

## Notices and redistribution

Q2 is MIT-licensed. A distribution must include applicable third-party notices for dependencies such as MPL-licensed `cssparser`/`selectors`, CC BY-SA CSL data, OFL font data and EPL-licensed Viz.js/Graphviz components, and provide the corresponding MPL/EPL sources or a written offer. Obtain the notices and source texts from the Q2 source tree and dependency registries before release.

## Reproduce edits in two deployed Reader sessions

Build the web app with the conventional package above or a pinned prebuilt via `Q2_ROOT`. Keep the usual local WASM assets available for the web build, then embed that build with `cargo build -p librepaper` from the repository root. From `web/`, run with Chromium, Node, and a disposable deployment PostgreSQL connection.

```sh
export LIBREPAPER_TEST_POSTGRES_URL="postgresql://user:password@localhost/postgres"
node tools/q2/reader-collaboration.mjs
```

Set `CHROMIUM` to override the browser executable or pass the LibrePaper binary as the first argument. The scenario uploads a self-contained QMD project with a bibliography, figure cross-reference and included chapter. Two isolated browser contexts use the deployment account to edit via Visual and observe each other's changes in Visual and Preview. The server snapshot must match the expected project text bytes after each edit.
