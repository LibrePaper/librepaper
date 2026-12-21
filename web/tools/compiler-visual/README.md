# Compiler-backed Visual and Preview trial

Production builds leave these flags unset and keep the pinned renderers. The flags apply at build time. Rebuild the reader and server after changing them.

- `LP_COMPILER_VISUAL` enables the Markdown, Typst and authored HTML trial. Visual and HTML Preview can share a compiler result. Source ranges must be verified before a write.
- `LP_Q2=1` independently enables Q2 for browser Quarto HTML drafts. Full source locations are off. Quarto Visual, local execution, saved results and PDF retain their existing paths. Unsupported drafts can fall back, so check which worker replied.
- `LP_RENDER_CACHE=1` enables the render-cache trial at runtime. It uses the existing `LP_COMPILER_VISUAL` build and the optional `LP_Q2` worker. The existing `shareResults` preference controls uploads. Document readers can retrieve the matching draft.
- `LP_OXIDE` adds the [native LaTeXML demo](oxide/README.md) to the compiler trial on loopback. The unsandboxed compiler accepts a trusted fixture with reviewed prose slots. Each changed input triggers a full conversion. The [standalone WASM trial](WASM-NOTES.md) measures browser compilation separately.

## Build locally

Run from `web/` with the usual web dependencies and pinned assets installed. The probe build uses Rust 1.99.1 with `wasm32-unknown-unknown`, cached Cargo dependencies and sibling clones of `wasm-markdown` (v0.6.0), `wasm-typst` (v0.7.0) and `wasm-bibliography` (v0.2.3). The bibliography clone must contain the **v0.2.3 tag**. Override clone locations with `WASM_MARKDOWN`, `WASM_TYPST` and `WASM_BIBLIOGRAPHY`. The script patches temporary archives.

```sh
set -eu
scratch=$(mktemp -d)
export LP_COMPILER_VISUAL="$scratch/probes"
bash tools/compiler-visual/build.sh

export LP_Q2=1 Q2_ROOT="$scratch/crates/wasm-quarto-hub-client"
curl -fL https://github.com/quarto-dev/q2/releases/download/v2.0.54/quarto-hub-client-wasm-2.0.54.tar.gz -o "$scratch/q2.tar.gz"
echo "a2aa147291626f27bde5fe287b960890ef1cb1e6418bf9aa119edfedc5a37436  $scratch/q2.tar.gz" | sha256sum -c -
tar -xzf "$scratch/q2.tar.gz" -C "$scratch"

export VITE_VISUAL_TRIAL_FORMATS=markdown,quarto,typst,latex,html
bun run build
(cd .. && cargo build -p librepaper)
```

For the LaTeX cases, follow the linked native build instructions and export `LP_OXIDE=http://127.0.0.1:4195/` before building the reader. The browser test starts the bridge itself and needs the local LaTeX asset mirror (`MIRROR`).

## Exercise the routes

Use an administrative URL for a local test PostgreSQL server. Use Node and Chromium (`CHROMIUM` overrides the executable). The first command exercises edits in the embedded reader. The second measures tutorial and synthetic documents in an isolated browser harness.

```sh
export LIBREPAPER_TEST_POSTGRES_URL="postgresql://user:password@localhost/postgres"
FORMATS=markdown,typst,html,quarto node tools/compiler-visual/browser.mjs
EDITS=20 WORDS=30000 node tools/compiler-visual/parity.mjs
```

Omit `FORMATS` for the reader test with the native demo configured. Separately, `node tools/compiler-visual/quarto-local.mjs` runs trusted R and Python fixtures through installed Quarto and exercises saved output matching. It requires local execution dependencies.

Before retiring a renderer, compare matched edits, unchanged surrounding bytes, caret recovery, output and diagnostics on real projects. Require zero wrong-source writes. Count fallback cases separately and measure cold and warm latency, memory and net code removed. Verify execution results, exports and redistribution requirements before replacing those paths.

## Measured results and limits

The embedded reader persisted the expected source, refreshed HTML Preview and returned to Source in nine cases across five formats. These included HTML escaping, Typst syntax and the native LaTeX demo’s heading and table cell. The local Quarto fixtures for R and Python detected stale output, refreshed it and preserved it across a prose edit. Saved results still require the existing renderer.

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
