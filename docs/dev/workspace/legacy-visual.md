# Legacy CodeMirror visual editor retirement

The Visual Markup command uses the same format predicate as the editor and
trial settings. For supported editable documents, `Editor.svelte` mounts
`ProseMirrorPane.svelte` in Visual and CodeMirror in Source.

The retired paper browser harness attached the `paperVisual` extension to
CodeMirror. It exercised caret-driven source reveal, fold pills, rendered
widget overlays and layout and typing measurements for that extension.
The `prosemirror-browser.mjs` suite exercises V2 typing and
navigation, review and search, figures, tables, and source editing of protected
objects. The standalone `tools/pm/v2-browser-suite.mjs` exercises the same
editing engine. The V2 harness explicitly selects that host for its historical
fixtures. The V2 view, projection and renderers live under
`web/tests/fixtures/legacy-visual/`. The app uses the compiler host and shares
the source-edit planners and styles in `web/src/lib/prosemirror-v2/`.
Production modules must never import the historical fixture.
Use `web/tools/compiler-visual/ux/run.mjs` to exercise production routing.
The browser runner runs `visual-typing-budget-browser.mjs`
exclusively. The fixture uses the V2 benchmark to type 150 keys at each
of three caret positions in 32 KiB synthetic documents for Markdown, Quarto,
Org, Typst and LaTeX. It gates p95 input-handler and frame latency with limits
of 25 and 50 ms locally and 50 and 100 ms in CI.

The retired budget measured p50 and p95 main-thread work per keystroke in
tutorial-derived documents. The synthetic workload and timing metrics in the
Visual app fixture establish a separate baseline. The legacy `BUDGET_P50`
and `BUDGET_P95` overrides do not apply.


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
fragment engine have retired. The V2 demo and its browser fixtures use
`tools/pm/v2-view.js` for single-file Typst math. Production Visual uses the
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
