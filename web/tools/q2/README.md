# Q2 browser experiments

`LP_Q2=1` selects the released Q2 2.0.54 browser package. See the [stock build command](../compiler-visual/README.md#build-locally). A verified patched package is selected for Visual automatically when it is available under `$Q2_ROOT/pkg/` or the local `web/wasm/q2/pkg/`. Set `LP_Q2_VISUAL=0` to opt out. Use `LP_Q2_VISUAL=1` to request it explicitly. Each package must reside under the containing root's `pkg/` directory. Vite verifies both the JavaScript glue and the WASM against the selected SHA-256 pins in [assets.mjs](assets.mjs) and stages the worker under a URL derived from its assets. Clean deployment checkouts omit the ignored local package and therefore continue without Q2 unless the build supplies `Q2_ROOT`.

## Build the patched package

Install Rustup, Git, Bash, GNU coreutils, tar, curl, Clang, LLVM's `llvm-ar`, and `wasm-bindgen-cli` version 0.2.114. Rustup installs the upstream toolchain, target and components specified by Q2's `rust-toolchain.toml` when Cargo runs. From LibrePaper's `web/` directory, run:

```sh
Q2_ROOT=$(bash tools/q2/build.sh)
export Q2_ROOT LP_Q2_VISUAL=1
sha256sum "$Q2_ROOT/pkg/wasm_quarto_hub_client.js" "$Q2_ROOT/pkg/wasm_quarto_hub_client_bg.wasm"
```

The script checks the SHA-256 of the Q2 v2.0.54 source archive before unpacking into a new temporary directory, applies [q2-text-provenance.patch](q2-text-provenance.patch), builds with the locked Cargo dependencies and generates a web-target package. Set `Q2_SOURCE_ARCHIVE` to use an existing copy of the same source archive. The extracted sources and binaries stay together in the temporary directory for inspection.

The pinned experimental WASM contains absolute source paths from its original build. A rebuild in a different scratch directory can therefore produce a different SHA-256 even with the same source and toolchain. If either output hash differs, review the toolchain, patch and resulting package, then update the experimental pins in your local worktree. After the hashes match, run `bun run build` and verify the package with the Visual and Preview fixtures before sharing the pin update. The released stock pins are independent.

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

Run from `web/` with the usual web dependencies, local WASM assets, Chromium, and `Q2_ROOT` pointing to the patched package. Use `LIBREPAPER_CHROMIUM` for a custom executable in the matrix and benchmark, or `BROWSER` for the saved-results and corpus harnesses. The saved-results trial also needs Quarto CLI, R with knitr, and Jupyter with matplotlib.

```sh
LIBREPAPER_Q2_VISUAL=matrix node tests/browser/prosemirror-browser.mjs
LIBREPAPER_Q2_VISUAL=bench node tests/browser/prosemirror-browser.mjs
LIBREPAPER_Q2_VISUAL=sustained node tests/browser/prosemirror-browser.mjs
LIBREPAPER_Q2_VISUAL=sustained LIBREPAPER_Q2_SUSTAINED_BYTES=500000 node tests/browser/prosemirror-browser.mjs
LIBREPAPER_Q2_VISUAL=sustained LIBREPAPER_Q2_SUSTAINED_BYTES=1000000 node tests/browser/prosemirror-browser.mjs
LIBREPAPER_Q2_VISUAL=stress node tests/browser/prosemirror-browser.mjs
LIBREPAPER_Q2_VISUAL=groups node tests/browser/prosemirror-browser.mjs
LP_Q2_VISUAL=1 node tools/q2/saved-results.mjs
Q2_CORPUS=/path/to/corpus node tools/q2/corpus.mjs
```

The groups run exercises selection, undo, structural edits, scrolling and peer changes across paragraph groups. Chromium groups long runs of plain paragraphs when the main QMD contains at least 200,000 UTF-16 code units. Other browsers keep the existing layout.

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

Q2 Visual is enabled by default only when the verified patched package is present. `LP_Q2_VISUAL=0` keeps the existing Quarto editor. If Q2 cannot provide an editable projection, the editor opens Source with a warning and preserves the document. Unsupported browser Preview drafts use the established renderer. Local execution and exact export, including PDF, continue through the existing CLI paths. Ordinary Markdown continues through its existing application route.

## Reproduce edits in two deployed Reader sessions

Build the web app with `LP_Q2_VISUAL=1` and `Q2_ROOT` pointing to the patched package above. Keep the usual local WASM assets available for the web build, then embed that build with `cargo build -p librepaper` from the repository root. From `web/`, run with Chromium, Node, and a disposable deployment PostgreSQL connection.

```sh
export LIBREPAPER_TEST_POSTGRES_URL="postgresql://user:password@localhost/postgres"
node tools/q2/reader-collaboration.mjs
```

Set `CHROMIUM` to override the browser executable or pass the LibrePaper binary as the first argument. The scenario uploads a self-contained QMD project with a bibliography, figure cross-reference and included chapter. Two isolated browser contexts use the deployment account to edit via Visual and observe each other's changes in Visual and Preview. The server snapshot must match the expected project text bytes after each edit.
