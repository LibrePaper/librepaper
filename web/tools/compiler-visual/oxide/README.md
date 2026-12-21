# Local LaTeXML trial

For the reader, [build the experimental WASM worker](../WASM-NOTES.md) and set `LP_OXIDE_WASM=/absolute/path/to/dist` alongside `LP_COMPILER_VISUAL` before building. The app runs the compiler in the browser and needs no native bridge. Production pins stay unchanged.

## Standalone native comparison

From this directory, clone the fork containing the observer commit pinned by `oxide.ref`. Building needs Rust 1.100.1, libxml2 and libxslt development libraries, libclang, TeX and cached Cargo dependencies. The output directory must allow execution.

```sh
scratch=$(mktemp -d)
export OXIDE="$scratch/latexml-oxide"
git clone --branch compiler-observers "$(sed -n 's/^repository=//p' oxide.ref)" "$OXIDE"
export OXIDE_BUILD_ROOT="$scratch/build"
converter=$(bash build.sh)
mkdir "$scratch/run"
cp demo.tex "$scratch/run/"
(cd "$scratch/run" && "$converter" demo.tex)
```

The executable takes one UTF-8 TeX file and replaces `output.html` and `provenance.json` in its working directory. The JSON lists rendered text nodes and their runs, including source and invocation ranges where available. Conversion time and, on Linux with procfs, resident and peak memory go to stderr.

Use trusted files only. This native converter is unsandboxed. Each invocation performs a full conversion in a fresh process.
