# Legacy CodeMirror visual editor retirement

The Visual Markup command uses the same format predicate as the editor and
trial settings. For supported editable documents, `Editor.svelte` mounts
`ProseMirrorPane.svelte` in Visual and CodeMirror in Source.

The retired paper browser harness attached the `paperVisual` extension to
CodeMirror. It exercised caret-driven source reveal, fold pills, rendered
widget overlays and layout and typing measurements for that extension.
The `prosemirror-browser.mjs` entry point runs the production Q2 Visual matrix
by default. Set `LIBREPAPER_Q2_VISUAL` to select a Q2 scenario. Use
`web/tools/compiler-visual/ux/run.mjs` to exercise production routing.

The historical V2 browser suite and its synthetic typing budget have been
retired. Their timing results remain historical evidence and are not a current
performance gate.


The standalone CodeMirror formatting helper and its browser harness were
retired together. `editor-browser.mjs` exercises the Source menu through
`Editor.svelte` in LaTeX, Typst, Markdown, Quarto and Org. It checks the
selection through bold and italic toggles and the shared text after heading
and list edits. The old helper's underline, code, inline math and heading
removal commands have no equivalent in that menu.

## Remaining adapter and renderer inventory

The remaining CodeMirror paper adapters formed a separate dependency graph.
The repository inventory covered static and dynamic imports, exported symbols,
test and benchmark entry points, and build references outside `web/`.

| Retired modules | Former consumers |
| --- | --- |
| `paper/formats.js` and `paper/renderer.js` | Paper unit tests and the paper golden generator |
| `paper/blocks.js`, `paper/code-cells.js`, `paper/org-blocks.js`, `paper/latex-blocks.js` and `paper/latex-renderer.js` | Paper adapters, splitters and their unit tests |
| `paper/typst-blocks.js` | Paper format adapter, fold finders, legacy Typst framing tests, paper goldens and Typst block benchmark |
| `visual/fold-finders.js` | Paper format adapters and direct fold finder tests |

The paper golden generator, its five snapshots and the Typst block benchmark
were retired with their adapters. The example sources remain available to
the live editor fixtures and the Markdown token corpus. The LaTeXML fragment benchmark calls
the live `latex/html.js` adapter directly and remains available.

The compiler host replaced the per-block Typst and LaTeX renderers.
`paper/typst-renderer.js`, `prosemirror-shared/engines.js` and the LaTeX
fragment engine have retired. Production Visual uses the
document compiler for Typst, LaTeX, Markdown and Org, and parse5 source
locations for HTML. Quarto uses the patched Q2 worker for Visual and Preview.

The Markdown tokenizer used by tasks and the Markdown token goldens remains,
along with the LaTeX metadata helpers used by the document index.

## Legacy language tokenizers

The LaTeX, Org and Typst modules under `visual-markup/languages/` served
the legacy token corpus and unit tests. Their command catalogs, figure
overlays and table adapters retired with the tokenizers. The live Visual
editor has its own parsers and editing engine. The shared pipe table tests
still exercise Org cell parsing, alignment rules and formula-line boundaries.
