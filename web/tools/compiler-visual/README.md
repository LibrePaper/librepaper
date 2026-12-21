# Compiler-backed Visual and Preview

Markdown, Typst, Org, authored HTML and LaTeX use compiler-backed Visual. Visual and HTML Preview can share a compiler result. Source ranges must be verified before a write. Rebuild the reader and server after changing build inputs.

- `LP_COMPILER_VISUAL` overrides the default `web/wasm/compiler-visual` directory for Markdown, citations, Org and Typst. HTML uses parse5.
- `LP_OXIDE_WASM` overrides the default `web/wasm/oxide` directory for the [LaTeXML browser worker](WASM-NOTES.md).
- A verified patched Q2 package under `Q2_ROOT` (or the conventional local `web/wasm/q2/pkg/`) enables Q2 Visual by default, with a compact text provenance sidecar. Set `LP_Q2_VISUAL=0` to opt out.
- `LP_Q2=1` explicitly selects the stock Q2 worker for browser Quarto HTML drafts, with full source locations off. `LP_Q2_VISUAL=1` explicitly selects the patched Visual package. See the [Q2 build and package notes](../q2/README.md).
- `LP_RENDER_CACHE=1` enables the render-cache trial at runtime. The existing `shareResults` preference controls uploads. Document readers can retrieve the matching draft.

## Build locally

Run from `web/` with the usual web dependencies and pinned assets installed. To prepare missing compilers on Linux, install Git, Bash, tar, GNU sed, Rustup and Docker, then run with network access.

```sh
rustup toolchain install 1.99.1 --profile minimal --target wasm32-unknown-unknown
node tools/compiler-visual/prepare.mjs
bun run build
(cd .. && cargo build -p librepaper)
```

To reuse prebuilt assets, set both directory overrides to absolute paths before building. To rebuild individually, run `bash tools/compiler-visual/build.sh` for the four Rust modules or follow the [LaTeXML instructions](WASM-NOTES.md). The Rust build fetches the commits for `wasm-markdown` v0.6.0, `wasm-typst` v0.7.0, `wasm-orgmode` v0.2.6 and `wasm-bibliography` v0.2.3, patches temporary archives and uses each release profile with locked Cargo dependencies. Set `WASM_MARKDOWN`, `WASM_TYPST`, `WASM_ORG` and `WASM_BIBLIOGRAPHY` to local Git clones containing those commits to avoid fetching the archives. Use `LP_VISUAL_TARGET_DIR` with an absolute path to retain Cargo intermediates between builds.

For an isolated build with the optional Q2 worker, use a scratch directory outside the repository. Clean checkouts do not contain the ignored `web/wasm` artifacts, so a deployment build has no Q2 worker unless `Q2_ROOT` points at a prepared package. The build leaves production pins unchanged.

```sh
set -eu
scratch=$(mktemp -d)
export LP_COMPILER_VISUAL="$scratch/probes"
bash tools/compiler-visual/build.sh

export LP_Q2=1 Q2_ROOT="$scratch/crates/wasm-quarto-hub-client"
curl -fL https://github.com/quarto-dev/q2/releases/download/v2.0.54/quarto-hub-client-wasm-2.0.54.tar.gz -o "$scratch/q2.tar.gz"
echo "a2aa147291626f27bde5fe287b960890ef1cb1e6418bf9aa119edfedc5a37436  $scratch/q2.tar.gz" | sha256sum -c -
tar -xzf "$scratch/q2.tar.gz" -C "$scratch"

bash tools/compiler-visual/oxide/wasm/build.sh "$scratch/oxide"
export LP_OXIDE_WASM="$scratch/oxide/dist"
bun run build
(cd .. && cargo build -p librepaper)
```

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

The isolated Chromium trial measured these medians in milliseconds over 20 edits to synthetic 30,000-word documents.

| Format | Local edit | Warm render | Parse, validate and reconcile |
| --- | ---: | ---: | ---: |
| Markdown | 0.95 | 36.40 | 4.65 |
| HTML | 0.90 | 12.75 | 3.20 |
| Typst | 0.80 | 49.25 | 3.60 |
| Quarto (Q2) | — | 185.80 | — |

Local timing covers `editor.edit` only. Keystroke-to-paint latency was unmeasured. Q2 supplied Preview only. Seven separate changed conversions of the small native LaTeX fixture took a median 1,605 ms including process startup.

The trial adds no formatting commands. Authored HTML keeps document structure without reproducing arbitrary CSS in Visual. No production code was retired.

## Render-cache trial

The local cache stores compiler payloads with exact input identities. Provenance stays local and is never uploaded. The server holds untrusted HTML bytes. Readers sanitize these before display, dropping scripts, styling, links and images. Only local compilation can authorize edits or supply an export. Quarto executed results remain separate and use their existing paths.

Shared entries have a five-minute TTL, a 16 MiB entry limit and a 64 MiB total limit per server process. The cache holds one entry per document. Two clients can compile concurrently.

Run these checks from `web/`. The Reader test needs the experimental binary and a test PostgreSQL server as above.

```sh
node tools/compiler-visual/artifact-browser.mjs
node tools/compiler-visual/artifact-sanitize.mjs
node tools/compiler-visual/artifact-reader.mjs
```
