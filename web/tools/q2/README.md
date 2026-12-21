# Q2 browser experiments

`LP_Q2=1` selects the released Q2 2.0.54 browser package. See the [stock build command](../compiler-visual/README.md#build-locally). `LP_Q2_VISUAL=1` selects the patched package and enables the Visual experiment. Each package must reside under `$Q2_ROOT/pkg/`. Vite verifies both the JavaScript glue and the WASM against the selected SHA-256 pins in [assets.mjs](assets.mjs) and stages the worker under a URL derived from its assets.

## Build the patched package

Install Rustup, Git, Bash, GNU coreutils, tar, curl, Clang, LLVM's `llvm-ar`, and `wasm-bindgen-cli` version 0.2.114. Rustup installs the upstream toolchain, target and components specified by Q2's `rust-toolchain.toml` when Cargo runs. From LibrePaper's `web/` directory, run:

```sh
Q2_ROOT=$(bash tools/q2/build.sh)
export Q2_ROOT LP_Q2_VISUAL=1
sha256sum "$Q2_ROOT/pkg/wasm_quarto_hub_client.js" "$Q2_ROOT/pkg/wasm_quarto_hub_client_bg.wasm"
```

The script checks the SHA-256 of the Q2 v2.0.54 source archive before unpacking into a new temporary directory, applies [q2-text-provenance.patch](q2-text-provenance.patch), builds with the locked Cargo dependencies and generates a web-target package. Set `Q2_SOURCE_ARCHIVE` to use an existing copy of the same source archive. The extracted sources and binaries stay together in the temporary directory for inspection.

The pinned experimental WASM contains absolute source paths from its original build. A rebuild in a different scratch directory can therefore produce a different SHA-256 even with the same source and toolchain. If either output hash differs, review the toolchain, patch and resulting package, then update the experimental pins in your local worktree. After the hashes match, run `bun run build` and verify the package with the Visual and Preview fixtures before sharing the pin update. The released stock pins are independent.

## Sidecar contract

The persistent worker brackets each patched render with `provenance_begin()` and `provenance_finish()`, including cleanup on exceptions. The result couples the final HTML with virtual file paths and a transferred `Uint32Array`. Each record holds five integers in the order `htmlStart, htmlEnd, fileIndex, srcStart, srcEnd`. Both ranges are half-open UTF-8 byte offsets. A successful render can have no provenance.

The patch captures affine source ranges for literal text emitted by the HTML writer. It can translate writer offsets into the final HTML when the complete writer fragment occurs verbatim once. LibrePaper binds those offsets to inertly parsed text and validates the exact snapshot and current DOM again before editing. Ambiguous duplicate ranges, transformed text, generated text and unmatched ranges are read-only. Source positions used by the editor are UTF-16 offsets.

## Reproduce the browser trial

Run from `web/` with the usual web dependencies, local WASM assets, Chromium, and `Q2_ROOT` pointing to the patched package. Use `LIBREPAPER_CHROMIUM` for a custom executable in the matrix and benchmark, or `BROWSER` for the saved-results and corpus harnesses. The saved-results trial also needs Quarto CLI, R with knitr, and Jupyter with matplotlib.

```sh
LIBREPAPER_Q2_VISUAL=matrix node tests/browser/prosemirror-browser.mjs
LIBREPAPER_Q2_VISUAL=bench node tests/browser/prosemirror-browser.mjs
LP_Q2_VISUAL=1 node tools/q2/saved-results.mjs
Q2_CORPUS=/path/to/corpus node tools/q2/corpus.mjs
```

The matrix exercised local edits and caret, main-file and include updates, saved outputs, unsupported-project fallback, and the Preview artifact cache. Its cases use small synthetic project trees and a single tab with injected peer updates. Cache publication timing measures a locally intercepted PUT. The R and Python saved-results harness generates outputs with the Quarto CLI and checks their placement in the browser.

The benchmark made 100 local edits and measured 100 changed warm compiler page requests for each flat synthetic QMD document. Times are in milliseconds.

| Source bytes | Keydown to frame callback, median / p95 | Warm compiler page, median / p95 |
| ---: | ---: | ---: |
| 10,003 | 8.6 / 15.8 | 17.2 / 23.7 |
| 50,035 | 9.1 / 16.4 | 62.2 / 76.1 |

The callback marks a frame opportunity. The compiler page timing measures the request through HTML and provenance mapping. It excludes editor reconciliation. The reported page JS heap excludes worker WASM memory and does not measure peak browser memory.

The [corpus audit](CORPUS.md) initially rendered 11 of 25 documents. Explicitly requesting HTML and loading local CSL files brought this to 16, with identical HTML with and without capture. The Visual adapter recovered two more documents on retry. Across the 18 renders, 17 had writable prose and one contained only YAML and R cells. The range audit found no mismatches in 4,225 writable runs. It performed no writes. Five documents still failed on syntax and two required remote citation styles.

When Q2 reports Q-2-62, the patched browser path can retry parsed R fences containing only numeric `fig.height` and `fig.width` options. The HTML draft omits these execution settings and pads the header to preserve source offsets. The edit overlay, saved output matching and local CLI retain the original source. The retry costs an extra compiler request.

Q2 Visual is opt-in for Quarto documents. If the Q2 path cannot provide the Visual editor, it can fall back to the existing Quarto Visual editor. Unsupported browser Preview drafts use the established renderer. Local execution and exact export, including PDF, continue through the existing CLI paths. Ordinary Markdown continues through its existing application route.
