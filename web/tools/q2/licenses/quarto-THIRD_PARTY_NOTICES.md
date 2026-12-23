# Quarto 2 for the browser

This notice covers `quarto.wasm` and `quarto.js`, built from Quarto 2 (Q2) with
the patch in the `quarto/` folder of
[wasm-upstream](https://github.com/LibrePaper/wasm-upstream).

## Source pointers and pins

- Upstream **source** archive: `https://codeload.github.com/quarto-dev/q2/tar.gz/refs/tags/v2.0.54`
- Source archive SHA-256: `de2adebd79f46228412508310ffadea396754e2ea3e610958a8a215566a4ffa1`
- Q2 `LICENSE` SHA-256: `ea2890b709b444613cf7ae578b3ba6d4ca03a31899207ed5936ebbc532e433b9`
- [Q2 LICENSE at v2.0.54](https://github.com/quarto-dev/q2/blob/v2.0.54/LICENSE)

The verbatim Q2 `LICENSE` from the extracted v2.0.54 source archive is
`quarto-LICENSE` beside this notice.

- Release checksums: `SHA256SUMS` of the release
- Build inputs and patch: `sources.lock`, `quarto/Dockerfile`, `quarto/build.sh`
  and `quarto/q2-text-provenance.patch` in wasm-upstream
- Locked dependency graph: `quarto-CARGO-LOCK-SHA256.txt` identifies
  `crates/wasm-quarto-hub-client/Cargo.lock` from the extracted source tree
  (821 package records; SHA-256 is recorded there).

Q2 itself is MIT-licensed. The `quarto-*` license texts beside this notice
cover Q2, Viz.js, Font Awesome, Mermaid, Reveal.js and the MPL 2.0 terms.
For MPL source, download the unmodified crates at the versions recorded in
the WASM lockfile. Each link provides the exact source including notices.

- cssparser: [0.36.0](https://crates.io/api/v1/crates/cssparser/0.36.0/download), [0.37.0](https://crates.io/api/v1/crates/cssparser/0.37.0/download)
- cssparser-macros: [0.6.1](https://crates.io/api/v1/crates/cssparser-macros/0.6.1/download), [0.7.1](https://crates.io/api/v1/crates/cssparser-macros/0.7.1/download)
- selectors: [0.36.1](https://crates.io/api/v1/crates/selectors/0.36.1/download), [0.37.0](https://crates.io/api/v1/crates/selectors/0.37.0/download), [0.40.0](https://crates.io/api/v1/crates/selectors/0.40.0/download)

The Q2 archive contains the unmodified [Viz.js 3.31.0 runtime](https://github.com/mdaines/viz-js/tree/release-viz-3.31.0)
in `resources/graphviz`. It includes Graphviz and Expat object code.
Obtain the [Graphviz 16.1.0 source](https://gitlab.com/graphviz/graphviz/-/tree/16.1.0)
under the [Eclipse Public License](https://graphviz.org/license/) and
[Expat source](https://github.com/libexpat/libexpat). The CSL metadata in
`crates/pampa/resources/csl` identifies its authors and license. Retain
the attribution and license metadata in any additional CSL files.

## Relinking / corresponding source

In wasm-upstream, `make build/quarto` downloads and checks the source archive,
applies the patch, and builds with Quarto's locked dependencies and a pinned
`wasm-bindgen-cli` in a container. Keep the archive, patch, lockfile and
license texts together with any copy you redistribute.

The JavaScript imports a few helper modules that the host provides. LibrePaper's
do no network access.
