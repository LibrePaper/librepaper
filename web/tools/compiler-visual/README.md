# Compiler-backed Visual and Preview

Markdown, Quarto, Typst, Org, authored HTML and LaTeX use compiler-backed Visual. Visual and HTML Preview can share a compiler result. Source ranges must be verified before a write. Rebuild the reader and server after changing build inputs.

- `LP_COMPILER_VISUAL` overrides the default `web/wasm/compiler-visual` directory for Markdown, citations, Org and Typst. HTML uses parse5.
- `LP_OXIDE_WASM` overrides the default `web/wasm/oxide` directory for the [LaTeXML browser worker](WASM-NOTES.md).
- Production builds always include the patched Q2 Visual worker. A clean build creates the conventional ignored `web/wasm/q2` package from the verified archive and patch; CI may provide the same directory as a downloaded artifact. Its manifest fingerprints source, patch, build script and generated outputs, and stale conventional packages are rebuilt.
- `Q2_ROOT` supplies a prebuilt patched package, but production accepts it only when the JS glue and WASM match the pinned hashes. The patched Q2 worker powers Visual and Preview. See the [Q2 build and package notes](../q2/README.md).
- `LP_RENDER_CACHE=1` enables the render-cache trial at runtime. The existing `shareResults` preference controls uploads. Document readers can retrieve the matching draft.

## How Visual locates editable source

Use the compiler’s mapping from rendered HTML to source whenever it identifies the complete edit. For Typst calls, links, images and equations, Visual also checks the range against Typst’s incremental syntax tree in WASM. Org uses the shared Org syntax tree. For Quarto equations, Visual checks the rendered TeX against the exact source between two verified text runs.

The helpers in `web/src/lib/compiler-visual/source/` plan source changes and check syntax where the mapping alone is insufficient. For example, a caption’s text range cannot establish which LaTeX figure owns the image. Formatting across several runs also needs the positions of the surrounding delimiters. When a compiler can supply those positions, expose them through its adapter and keep the decision to allow the edit in LibrePaper.

## Build locally

Run from `web/` with the usual web dependencies and pinned assets installed. To prepare missing compilers on Linux, install Git, Bash, tar, GNU sed, Rustup and Docker, then run with network access.

```sh
rustup toolchain install 1.99.1 --profile minimal --target wasm32-unknown-unknown
node tools/compiler-visual/prepare.mjs
bun run build
(cd .. && cargo build -p librepaper)
```

To reuse prebuilt assets, set both directory overrides to absolute paths before building. To rebuild individually, run `bash tools/compiler-visual/build.sh` for the four Rust modules or follow the [LaTeXML instructions](WASM-NOTES.md). The Rust build fetches the commits for `wasm-markdown` v0.6.0, `wasm-typst` v0.7.0, `wasm-orgmode` v0.2.6 and `wasm-bibliography` v0.2.3, patches temporary archives and uses each release profile with locked Cargo dependencies. Set `WASM_MARKDOWN`, `WASM_TYPST`, `WASM_ORG` and `WASM_BIBLIOGRAPHY` to local Git clones containing those commits to avoid fetching the archives. Use `LP_VISUAL_TARGET_DIR` with an absolute path to retain Cargo intermediates between builds.

For an isolated tooling run, use a scratch directory outside the repository for the other compiler probes and LaTeXML build. Q2 must be supplied as a verified patched package through `Q2_ROOT`, or built into the conventional ignored `web/wasm/q2` directory by the production build. Arbitrary WASM copied into `web/wasm/q2` is rejected by package verification.

```sh
set -eu
scratch=$(mktemp -d)
export LP_COMPILER_VISUAL="$scratch/probes"
bash tools/compiler-visual/build.sh

bash tools/compiler-visual/oxide/wasm/build.sh "$scratch/oxide"
export LP_OXIDE_WASM="$scratch/oxide/dist"
export Q2_ROOT=/path/to/verified/patched-q2
bun run build
(cd .. && cargo build -p librepaper)
```

The normal production command is `bun run build`; it invokes `tools/q2/build.sh` when the conventional package is missing or stale. Prerequisites are Rustup, Git, Bash, GNU coreutils, tar, curl, Clang, LLVM's `llvm-ar`, and `wasm-bindgen-cli` 0.2.114. CI uses Node 24, installs the pinned bindgen CLI, builds Q2 once on Linux and uploads `web/wasm/q2` with the other compiler artifacts.

## Exercise the routes

Use an administrative URL for a local test PostgreSQL server. Use Node and Chromium (`CHROMIUM` overrides the executable). The first command exercises edits in the embedded reader. The second measures tutorial and synthetic documents in an isolated browser harness.

```sh
export LIBREPAPER_TEST_POSTGRES_URL="postgresql://user:password@localhost/postgres"
FORMATS=markdown,typst,html,quarto node tools/compiler-visual/browser.mjs
EDITS=20 WORDS=30000 node tools/compiler-visual/parity.mjs
FORMATS=latex node tools/compiler-visual/browser.mjs
LP_RENDER_CACHE=1 FORMATS=latex node tools/compiler-visual/artifact-reader.mjs
TEX=/path/to/project/main.tex node tools/compiler-visual/oxide-corpus.mjs
```

Omit `FORMATS` for the reader test including LaTeX with the WASM build configured. Separately, `node tools/compiler-visual/quarto-local.mjs` runs trusted R and Python fixtures through installed Quarto and exercises saved output matching. It requires local execution dependencies.

Before retiring a renderer, compare matched edits, unchanged surrounding bytes, caret recovery, output and diagnostics on real projects. Require zero wrong-source writes. Count fallback cases separately and measure cold and warm latency, memory and net code removed. Verify execution results, exports and redistribution requirements before replacing those paths.

## Measured results and limits

For the LaTeX checks, set `MIRROR` to a local wasm-latex mirror if it is outside the default sibling checkout. The corpus runner sends the entry directory to a temporary local deployment, skipping hidden files, logs, symbolic links and the archive metadata file `00README.XXX`. Use a dedicated project directory. It inserts one character in a compiler-mapped word and compares the saved files with the expected project.

The embedded WASM build passed 13 cases across five formats. The seven LaTeX cases covered ordinary prose, Unicode, escaped percent, a PNG, an included chapter, a heading and a table cell. A repeated macro expansion stayed locked. Switching to Visual on the prewarmed small LaTeX fixture took 276 ms and started no new conversion. A second browser displayed shared Preview HTML without compiling before first paint.

In separate Chromium runs on two local papers (72,021 and 76,983 main-file bytes, one and 13 files), navigation to the first editable span took 8.6 and 11.9 seconds. One browser input call took 25 and 27 ms respectively. The server snapshot matched the intended insertion after 64 and 72 ms, including input time. These are single observations, excluding subsequent reconciliation. A third project needed a prebuilt bibliography. The server excludes `.bbl` files and the compiler reported missing bibliography errors without usable provenance on a copy that omitted it.

In the earlier native bridge trial, the embedded reader persisted the expected source, refreshed HTML Preview and returned to Source in nine cases across five formats. These included HTML escaping, Typst syntax and the native LaTeX demo’s heading and table cell. The local Quarto fixtures for R and Python detected stale output, refreshed it and preserved it across a prose edit. The patched Q2 trial now displays verified saved results in both panes. See the [Q2 notes](../q2/README.md).

Before Q2 supported Visual edits, the isolated Chromium trial measured these medians in milliseconds over 20 edits to synthetic 30,000-word documents.

| Format | Local edit | Warm render | Parse, validate and reconcile |
| --- | ---: | ---: | ---: |
| Markdown | 0.95 | 36.40 | 4.65 |
| HTML | 0.90 | 12.75 | 3.20 |
| Typst | 0.80 | 49.25 | 3.60 |
| Quarto (Q2) | — | 185.80 | — |

Local timing covers `editor.edit` only. Keystroke-to-paint latency was unmeasured. The current parity harness also measures Q2 edits and reconciliation. Seven separate changed conversions of the small native LaTeX fixture took a median 1,605 ms including process startup.

Authored HTML keeps document structure without reproducing arbitrary CSS in Visual.

## Render-cache trial

The local cache stores compiler payloads with exact input identities. Provenance stays local and is never uploaded. The server holds untrusted HTML bytes. Readers sanitize these before display, dropping scripts, styling, links and images. Only local compilation can authorize edits or supply an export. Quarto executed results remain separate and use their existing paths.

Shared entries have a five-minute TTL, a 16 MiB entry limit and a 64 MiB total limit per server process. The cache holds one entry per document. Two clients can compile concurrently.

Run these checks from `web/`. The Reader test needs the experimental binary and a test PostgreSQL server as above.

```sh
node tools/compiler-visual/artifact-browser.mjs
node tools/compiler-visual/artifact-sanitize.mjs
node tools/compiler-visual/artifact-reader.mjs
```
