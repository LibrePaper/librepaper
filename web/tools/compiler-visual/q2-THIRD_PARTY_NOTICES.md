# Quarto 2 browser WASM assets

This notice travels with the digest-addressed `q2-*` asset directory emitted
by `web/tools/compiler-visual/vite.mjs`. It covers the patched Q2 web-target
package used by the Visual/Preview route.

## Source pointers and pins

- Upstream **source** archive: `https://codeload.github.com/quarto-dev/q2/tar.gz/refs/tags/v2.0.54`
- Source archive SHA-256: `de2adebd79f46228412508310ffadea396754e2ea3e610958a8a215566a4ffa1`
- Q2 `LICENSE` SHA-256: `ea2890b709b444613cf7ae578b3ba6d4ca03a31899207ed5936ebbc532e433b9`
- [Q2 LICENSE at v2.0.54](https://github.com/quarto-dev/q2/blob/v2.0.54/LICENSE)

The verbatim Q2 `LICENSE` from the extracted v2.0.54 source archive is bundled
under `LICENSES/q2/LICENSE` beside the hashed asset directory.
- Package verification and output pins: `web/tools/q2/assets.mjs`
- Reproducible build inputs and patch: `web/tools/q2/build.sh`,
  `web/tools/q2/source.sha256`, `web/tools/q2/q2-text-provenance.patch`
- Locked dependency graph: `LICENSES/q2/CARGO-LOCK-SHA256.txt` identifies
  `crates/wasm-quarto-hub-client/Cargo.lock` from the extracted source tree
  (821 package records; SHA-256 is recorded there).

Q2 itself is MIT-licensed. The bundled license texts under `LICENSES/q2/`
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

From `web/`, set `Q2_SOURCE_ARCHIVE` to the verified source archive and run
`bash tools/q2/build.sh`. The script extracts the archive, applies
`tools/q2/q2-text-provenance.patch` and uses locked dependencies and the pinned
`wasm-bindgen-cli` version. The build writes the package and its manifest to
`web/wasm/q2`; `Q2_ROOT` may point at a retained package for an explicit
relink. Keep the archive, extracted sources, patch, lockfiles, toolchain
versions, generated manifest and complete license/source bundle together.

The emitted Q2 package uses network-disabled bridge shims. Optional resources
are included only when configured by the build. This repository stages this
notice, the Q2 license, and `LICENSES/q2/CARGO-LOCK-SHA256.txt` into the same
hashed asset directory.
