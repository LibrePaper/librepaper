# Retiring the legacy CodeMirror visual editor

## Shipped editor paths

`web/src/components/Reader.svelte` exposes the Visual Markup command and uses `web/src/lib/visual-markup/formats.js` for format eligibility. In `web/src/components/Editor.svelte`, `useProseMirror` selects `ProseMirrorPane.svelte` for supported editable documents. The source view mounts CodeMirror. No shipped entry point instantiates `paperVisual` from `web/src/lib/paper/index.js`.

- `Editor.svelte` still imports `hasFoldLayer` and `toggleAllFolds` from `web/src/lib/visual/folds.js`, plus `applyFormat`, `formatState` and `markup.css` from `visual-markup/`. Formatting imports `getLanguage`, `walk` and `visualTokens` through `markup.ts`. `formatState` falls back to inspecting source when the visual decoration field is absent. `visual/folds.js` also imports reveal state from that barrel. These edges keep parts of the old visual implementation reachable even though the current editor does not mount it.
- `FormatToolbar.svelte` uses `visual-markup/format-tools.js`. The task model uses the Markdown language and tokenizer directly. The LaTeX document-index adapter uses `visual-markup/metadata.js`.
- `web/src/lib/prosemirror-shared/engines.js` dynamically imports `paper/typst-renderer.js`. Keep that renderer and its shared dependencies, including WASM loading, package resolution and figure handling. Quarto processing under `web/src/lib/engines/quarto.js` and source parsers under `web/src/lib/source-trees.js` have their own callers.

## Harness dependencies

`web/tests/helpers/paper-editor.svelte` instantiates `paperVisual`. The browser tests that load it are `paper-editing-browser.mjs`, `paper-latex-browser.mjs`, `paper-overlays-browser.mjs`, `paper-overlays-formats-browser.mjs`, `paper-space-browser.mjs`, `paper-title-block-browser.mjs`, `paper-typing-budget-browser.mjs` and `paper-typst-template-browser.mjs`. The extension loads `visual-markup.css`, mounts fold and step-into-block behavior, and pulls in the paper format, decoration, overlay and rendering modules.

`web/tests/browser/visual-format-browser.mjs` directly imports `visual-markup/formatting.js`. Unit tests import parts of both directories directly. They cover paper format adapters, blocks, renderers and mapping, as well as visual tokens, reveals, folds, tables, catalogues and document facts. `web/tools/paper-golden.mjs` and `web/tools/paper-bench/typst-blocks.mjs` import paper adapters and renderers. `web/tools/visual-golden.mjs` imports the visual tokenizer. Removing the legacy browser mount alone would leave these consumers in place.

## Removal order

1. Remove unreferenced entry points first. `VisualCodeMirrorEditor` and its options type had no app or harness consumer. The first cleanup removes the wrapper while preserving the configuration API, decoration extension, token lookup and step-into-block plugin.
2. The removed wrapper was the last caller of `visualExtension()` in the application source. Review that export and its state effects when narrowing the remaining imports. Decouple live source formatting and fold commands from the legacy barrel. Preserve language registration and source toolbar behavior, and retain any live command behavior while narrowing the legacy imports. Keep the formatting browser harness and fold unit coverage during this work.
3. Review each paper browser scenario against the live ProseMirror and source editor suites. Port still-relevant behavior to those surfaces before retiring the original fixtures and extension. Keep the paper browser harness intact until those replacements are in place.
4. Remove `paper/index.js` and then prune its dependencies after checking shipped, test and tool imports independently. Remove `visual-markup.css` with its last consumer and handle `markup.css` separately because the source editor imports it. Keep Typst rendering and live tokenizer, metadata, formatting and parser dependencies. Adapt golden and benchmark tools if their retained coverage still reaches a legacy module.
