# Quarto 2 browser WASM assets

This notice travels with the digest-addressed `q2-*` asset directory emitted
by `web/tools/compiler-visual/vite.mjs`. It covers the patched Q2 web-target
package used by the production Visual/Preview route.

## Source pointers and pins

- Upstream **source** archive: `https://codeload.github.com/quarto-dev/q2/tar.gz/refs/tags/v2.0.54`
- Source archive SHA-256: the value recorded in `web/tools/q2/source.sha256`
- [Q2 LICENSE at v2.0.54](https://github.com/quarto-dev/q2/blob/v2.0.54/LICENSE)

The verbatim Q2 `LICENSE` from the extracted v2.0.54 source archive is bundled
under `LICENSES/q2/LICENSE` beside the hashed asset directory.
- Package verification and output pins: `web/tools/q2/assets.mjs`
- Reproducible build inputs and patch: `web/tools/q2/build.sh`,
  `web/tools/q2/source.sha256`, `web/tools/q2/q2-text-provenance.patch`
- Locked dependency graph: the `Cargo.lock` in the extracted Q2 source archive

Q2 itself is MIT-licensed. The reviewed dependency graph also includes
MPL-licensed `cssparser`/`selectors`, CC BY-SA CSL data, OFL font data, and
EPL-licensed Viz.js/Graphviz components. Retain the complete notices from the
extracted source tree and any selected `Q2_CSL_DIR` files with a release bundle.

## Relinking / corresponding source

From `web/`, set `Q2_SOURCE_ARCHIVE` to the verified source archive and run
`bash tools/q2/build.sh`. The script extracts the archive, applies
`tools/q2/q2-text-provenance.patch` and uses locked dependencies and the pinned
`wasm-bindgen-cli` version. The build writes the package and its manifest to
`web/wasm/q2`; `Q2_ROOT` may point at a retained package for an explicit
relink. Keep the archive, extracted sources, patch, lockfiles, toolchain
versions, generated manifest and complete license/source bundle together.

The emitted Q2 package uses network-disabled bridge shims. Optional resources
are included only when configured by the build.
