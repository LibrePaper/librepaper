# Retiring the legacy CodeMirror visual editor

## Shipped editor paths

`web/src/components/Reader.svelte` exposes the Visual Markup command and uses the same `prosemirror-v2/formats.js` predicate as the editor and trial settings. In `web/src/components/Editor.svelte`, `useProseMirror` selects `ProseMirrorPane.svelte` for supported editable documents. The source view mounts CodeMirror. No shipped entry point instantiates `paperVisual` from `web/src/lib/paper/index.js`.

- The paper harness installs the legacy fold layer. Its former editor command was always unavailable in the shipped editor and has been removed.
- The shipped Visual editor handles formatting through ProseMirror. The old `FormatToolbar.svelte` and `visual-markup/format-tools.js` have been removed. The task model uses the Markdown language and tokenizer directly. The LaTeX document-index adapter uses `visual-markup/metadata.js`.
- `web/src/lib/prosemirror-shared/engines.js` dynamically imports `paper/typst-renderer.js`. Keep that renderer and its shared dependencies, including WASM loading, package resolution and figure handling. Quarto processing under `web/src/lib/engines/quarto.js` and source parsers under `web/src/lib/source-trees.js` have their own callers.

## Harness dependencies

`web/tests/helpers/paper-editor.svelte` instantiates `paperVisual`. The browser tests that load it are `paper-editing-browser.mjs`, `paper-latex-browser.mjs`, `paper-overlays-browser.mjs`, `paper-overlays-formats-browser.mjs`, `paper-space-browser.mjs`, `paper-title-block-browser.mjs`, `paper-typing-budget-browser.mjs` and `paper-typst-template-browser.mjs`. The harness imports both `markup.css` and `visual-markup.css`. The extension mounts fold and step-into-block behavior and pulls in the paper format, decoration, overlay and rendering modules.

`web/tests/browser/visual-format-browser.mjs` is the remaining consumer of `visual-markup/formatting.js`. Unit tests import parts of both directories directly. They cover paper format adapters, blocks, renderers and mapping, as well as visual tokens, reveals, folds, tables, catalogues and document facts. `web/tools/paper-golden.mjs` and `web/tools/paper-bench/typst-blocks.mjs` import paper adapters and renderers. `web/tools/visual-golden.mjs` imports the visual tokenizer. Removing the legacy browser mount alone would leave these consumers in place.

## Removal order

1. The first cleanup removed `VisualCodeMirrorEditor` and its options type. Neither had an app or harness consumer.
2. The paper harness imports language and widget registrations explicitly. This removed the last dependency on `markup.ts` and allowed the old toolbar, configuration, theme and hover modules to be deleted. The unused `visualExtension()`, its private decoration state and effects, and the toolbar's lookup of its cached tokens have been removed. The paper harness still uses the shared caret reveal state, widget registration, and step-into-block plugin.
3. Review each paper browser scenario against the live ProseMirror and source editor suites. Port still-relevant behavior to those surfaces before retiring the original fixtures and extension. Keep the paper browser harness intact until those replacements are in place.
4. Remove `paper/index.js` and then prune its dependencies after checking shipped, test and tool imports independently. Audit each stylesheet separately before removing it. Keep Typst rendering and live tokenizer, metadata and parser dependencies. Adapt golden and benchmark tools if their retained coverage still reaches a legacy module.

## Browser scenario audit

`prosemirror-browser.mjs` runs the live app cases listed below. The standalone ProseMirror browser suite under `tools/pm/v2-browser-suite.mjs` adds coverage of the same editing engine. The original paper fixtures remain in place.

| Legacy browser fixture | Live coverage and gaps |
| --- | --- |
| `paper-editing-browser.mjs` | `v2-vim-browser.mjs` covers visible paragraph motion and Vim deletion, paste and undo around styled text. `v2-writing-selections-browser.mjs` covers editing and undo through formatting ranges, and `v2-org-browser.mjs` clicks into inline code, types and undoes. The exploratory trace's character and word motions across individual delimiter boundaries and its per-key measurements of hidden source and layout have no direct replacement. |
| `paper-latex-browser.mjs` | `v2-preview-browser.mjs` compares title, prose and heading styles against reference markup. `latex-html-browser.mjs` recompiles changed paragraphs with real LaTeXML, and `source-grammar-browser.mjs` covers Source math, verbatim and section syntax. The old fixture alone follows the caret-triggered widget swap and checks that pending fragment renders never flash raw commands or move the following paragraph. |
| `paper-overlays-browser.mjs` | `v2-annotations-browser.mjs` checks painted and clickable comment ranges and objects, and `prosemirror-browser.mjs` and `editor-browser.mjs` exercise tracked edits in Visual and Source. The old fixture additionally checks comments and changes across the caret-driven source/rendered transition, including repaint after a text edit and source placement from a click inside a rendered word. |
| `paper-overlays-formats-browser.mjs` | `v2-annotations-browser.mjs` covers comment and object painting, `v2-search-browser.mjs` covers search marks and source ranges, and the app suite covers tracked changes. These split checks leave a gap for a comment and search match on the same styled word with tracked additions and removals present in the same document across all four legacy formats. |
| `paper-space-browser.mjs` | `v2-figure-browser.mjs`, `v2-figuretex-browser.mjs`, `v2-table-navigation-browser.mjs` and the standalone `stable` case cover figure source and captions, table navigation and object layout. `v2-vim-browser.mjs` covers paragraph navigation. The legacy fixture additionally covers click placement beside wrapped rows, local Vim motion between adjacent LaTeX environments, exact theorem and proof source, and vertical stability through heading activation and paragraph insertion at the document boundary. |
| `paper-title-block-browser.mjs` | `v2-org-browser.mjs` checks title and author, click-to-open preamble source and its absence in a title-only Org document. The standalone `metadata` case covers Quarto front matter and source-preserving title edits. The legacy pill's directive summary and caret-triggered source reveal and redraw are specific to the old harness. |
| `paper-typing-budget-browser.mjs` | The app suite's opt-in `v2-app-bench.mjs` exercises large documents and reports typing timings for LaTeX, Typst, Markdown and Quarto. It does not reproduce the legacy Org case or its p50/p95 main-thread thresholds for 150 keystrokes in tutorial-derived documents. |
| `paper-typst-template-browser.mjs` | The standalone `metadata` case covers Typst title and abstract and native write-back. `v2-display-browser.mjs` covers display equation insertion, exact source and undo, and `v2-vim-browser.mjs` covers visible navigation. Tests still lack the real template's whole-document heading query after typing, centered content, exactly-once header output, and the two-row display formula beside inline math. The caret-driven collapse and reveal of the `#v` line belongs to the old editor. |

The caret reveal and step-into-block behavior, HTML widget overlay copies, legacy paper layout measurements, and the old typing budget are candidates for test-only isolation with `paper-editor.svelte`. Keep shared adapters, tokenizers and renderers at their current paths until their live and tooling imports have been audited.
