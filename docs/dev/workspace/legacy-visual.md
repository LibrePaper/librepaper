# Legacy CodeMirror visual editor retirement

The Visual Markup command uses the same format predicate as the editor and
trial settings. For supported editable documents, `Editor.svelte` mounts
`ProseMirrorPane.svelte` in Visual and CodeMirror in Source.

The retired paper browser harness attached the `paperVisual` extension to
CodeMirror. It exercised caret-driven source reveal, fold pills, rendered
widget overlays and layout and typing measurements for that extension.
The live app's `prosemirror-browser.mjs` suite exercises Visual typing and
navigation, review and search, figures, tables, and source editing of protected
objects. The standalone `tools/pm/v2-browser-suite.mjs` exercises the same
editing engine. The browser runner runs `visual-typing-budget-browser.mjs`
exclusively. The fixture uses the live app benchmark to type 150 keys at each
of three caret positions in 32 KiB synthetic documents for Markdown, Quarto,
Org, Typst and LaTeX. It gates p95 input-handler and frame latency.

The retained `paper/` modules include the Typst renderer used by
`prosemirror-shared/engines.js`, and adapters, blocks and renderers exercised
by unit tests, `web/tools/paper-golden.mjs` and the Typst block benchmark.
The pure fold finders remain in use by the paper format adapters. The task
model uses the Markdown tokenizer, the LaTeX document index uses the metadata
helpers, and the visual token golden tool imports the shared tokenizer. The
visual-format browser test still exercises the standalone formatting helper.
