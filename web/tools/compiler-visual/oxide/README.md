# Local LaTeXML trial

From this directory, clone the fork containing the observer commit pinned by `oxide.ref`. Building needs Rust 1.100.1, libxml2 and libxslt development libraries, libclang, TeX and cached Cargo dependencies. The output directory must allow execution.

```sh
scratch=$(mktemp -d)
export OXIDE="$scratch/latexml-oxide"
git clone --branch compiler-observers "$(sed -n 's/^repository=//p' oxide.ref)" "$OXIDE"
export OXIDE_BUILD_ROOT="$scratch/build"
bash build.sh
LP_OXIDE_ORIGIN=http://127.0.0.1:4186 bun server.mjs demo.json
```

Skip the build if a matching executable and receipt are already present. The dump directory is optional. Set `LP_OXIDE=http://127.0.0.1:4195/` when building the experimental reader. Use the exact local origin above or change it to the reader’s origin. Load only `demo.tex`, preserving the trailing newline. Try changing “Hello world.” to “Hello earth.”

The server reads the trusted file list and prose slots from its local manifest. Each slot identifies a unique phrase on a one-based line. Edits must preserve the rest of each line and can change only exact, uniquely claimed text with a limited ASCII alphabet. The Visual host and the bridge both reject edits outside those slots. Only use fixtures you trust with reviewed plain prose slots. The native compiler is unsandboxed.

The initial page is cached. Each changed input performs a full native conversion and returns HTML and text provenance together. This does not measure WASM or incremental rendering.
