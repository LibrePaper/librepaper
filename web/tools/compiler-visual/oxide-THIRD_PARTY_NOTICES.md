# LibrePaper LaTeXML / Oxide WASM assets

This notice travels with the digest-addressed `oxide-*` asset directory
emitted by `web/tools/compiler-visual/vite.mjs`. It covers the LaTeXML browser
worker, its JavaScript glue, WASM and CSS/resource files.

## Source pointers

- [LaTeXML-Oxide source at the pinned revision](https://github.com/vincentarelbundock/latexml-oxide/tree/26fcd8480527cb3f749af6cd8f022f4eb3ebcd5a)
- WASM adapter and provenance code: `web/tools/compiler-visual/oxide/wasm/`
  and `web/tools/compiler-visual/oxide/latexml-provenance/`
- wasm-latex revision and the applied adapter patch: `web/tools/compiler-visual/oxide/wasm/wasm-latex.patch`
- Locked Rust dependencies: `web/tools/compiler-visual/oxide/latexml-provenance/Cargo.lock`
- [wasm-latex MIT license](https://github.com/LibrePaper/wasm-latex/blob/551da9a80a43bb056a598a59a0bffd8828a0ffa0/LICENSE)
- [wasm-latex third-party notices](https://github.com/LibrePaper/wasm-latex/blob/551da9a80a43bb056a598a59a0bffd8828a0ffa0/THIRD_PARTY_NOTICES.md)

The verbatim LaTeXML-Oxide `LICENSE`, `THIRD-PARTY-NOTICES`, LGPL-2.1,
LGPL-3.0 and GPL-3.0 texts are bundled under `LICENSES/oxide/` beside the
hashed asset directory.

The LaTeXML-Oxide source archive includes the [LGPL-2.1 text](https://github.com/vincentarelbundock/latexml-oxide/blob/26fcd8480527cb3f749af6cd8f022f4eb3ebcd5a/licenses/LGPL-2.1.txt),
[LGPL-3.0 text](https://github.com/vincentarelbundock/latexml-oxide/blob/26fcd8480527cb3f749af6cd8f022f4eb3ebcd5a/licenses/LGPL-3.0.txt),
the repository's [CC0 license](https://github.com/vincentarelbundock/latexml-oxide/blob/26fcd8480527cb3f749af6cd8f022f4eb3ebcd5a/LICENSE), and its [third-party notice](https://github.com/vincentarelbundock/latexml-oxide/blob/26fcd8480527cb3f749af6cd8f022f4eb3ebcd5a/THIRD-PARTY-NOTICES).
The corresponding license texts and applicable notices for all transitive
dependencies must accompany redistribution. The exact kpathsea and libmarpa
source versions come from the pinned build inputs.

## Relinking / corresponding source

Use the pinned source and adapter inputs above with
`bash web/tools/compiler-visual/oxide/wasm/build.sh <empty-scratch-dir>`.
The script stages the sources and applies the local patches before invoking
the browser build. For a corresponding-source offer, retain the staged
`latexml-oxide`, `latexml-provenance`, wasm-latex source, patches, Dockerfile,
Cargo lockfiles and the exact toolchain inputs used for the build. Re-run the
same build from those retained inputs to relink the WASM. Do not advertise a
release receipt or an unverified binary as corresponding source.

The full license texts are shipped under `LICENSES/oxide/` beside the asset.
