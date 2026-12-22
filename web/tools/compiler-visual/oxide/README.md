# LaTeXML compiler

The [reader build](../README.md) uses the [WASM worker](../WASM-NOTES.md), fetched as `web/wasm/visual-latex.wasm`. The app runs the compiler in the browser and needs no native bridge. The worker is built in [LibrePaper/wasm-visual](https://github.com/LibrePaper/wasm-visual).

## Standalone native comparison

The native converter is built in the [wasm-visual](https://github.com/LibrePaper/wasm-visual) repository from the LaTeXML fork that carries the observer commit. Building needs Rust 1.100.1, libxml2 and libxslt development libraries, libclang, TeX and cached Cargo dependencies. The output directory must allow execution. Set `converter` to the built executable, then run it on the demo in a scratch directory.

```sh
scratch=$(mktemp -d)
mkdir "$scratch/run"
cp demo.tex "$scratch/run/"
(cd "$scratch/run" && "$converter" demo.tex)
```

The executable takes one UTF-8 TeX file and replaces `output.html` and `provenance.json` in its working directory. The JSON lists rendered text nodes and their runs, including source and invocation ranges where available. Conversion time and, on Linux with procfs, resident and peak memory go to stderr.

Use trusted files only. This native converter is unsandboxed. Each invocation performs a full conversion in a fresh process.
