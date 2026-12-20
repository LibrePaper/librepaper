# Live visual editor language inventory

[Stage 12](languages.md) starts at `Editor.svelte`. Its `useProseMirror` condition requires Visual mode, an editable target and a format accepted by `prosemirror-v2/formats.js`. `ProseMirrorPane.svelte` loads `host.js`, which connects project services and delegates to the editor in `view.js`.

## Pipeline ownership

| Layer | Modules and responsibilities |
| --- | --- |
| Parse | `parse.js` dispatches by format and assembles a source-backed snapshot of blocks, inline fields, objects and comments. `markdown-native.js`, `org.js`, `latex.js`, `latexenv.js`, `latex-table.js`, `latex-figure.js`, `typst.js`, `typsttable.js`, `typst-links.js` and `typst-string.js` recognize format-specific constructs. `yaml.js`, `cells.js`, `fixed.js` and `includes.js` identify smaller source owners and their bounds. Comments and balanced scanning draw on `prosemirror-shared/comments.js` and `inline-scanner.js`. |
| Model and commands | `model.js` plans field edits, spans, paragraph operations and moves against the parsed snapshot. `field-spelling.js` classifies field edit behavior. `headings.js`, `lists.js`, `display.js`, `citations.js`, `replace-range.js`, `mark-range.js`, `typing-style.js`, `clipboard.js` and `vim-block.js` plan command-specific edits. `styles.js`, `escapes.js`, `links.js` and `org-edit.js` retain syntax-specific spelling and safeguards. A parse result can carry opaque source or a rendered object even when a planner cannot edit its contents as prose. |
| Projection | `projection.js` defines the shared ProseMirror schema, projects the snapshot into a document and maps between source and visual positions. It consumes field values and ranges, including their source ownership, and uses `indentation.js` and `softbreak.js` alongside the model. `review-map.js` maps review ranges through that projection. |
| View | `view.js` coordinates ProseMirror transactions, source synchronization, keyboard and clipboard handling, decorations and node views. `source-control.js`, `overlay.js`, `ime.js`, `search.js` and `review.js` handle source controls, composition and auxiliary interactions. `render.js`, `figure.js` and `outputs.js` provide object and output presentation. The pane handles the app binding for edits and incoming source changes. |

## Format coverage

| Format | Recognized constructs and source ownership |
| --- | --- |
| Markdown | The live Markdown scanner handles native inline syntax and blocks such as lists, tasks and quote content. The shared parse pipeline handles heading and prose fields, math, fenced code, pipe tables and YAML front matter. |
| Quarto | Uses the same live Markdown scanner and much of the same block pipeline. Quarto-specific branches recognize executable inline expressions and cell caption ranges. Fences and directives retain their surrounding source. Output presentation uses `outputs.js`. |
| LaTeX | Recognizes sectioning, known macro arguments and environments, lists, inline and display math, front matter commands, figures and supported table forms. Macro shadowing and unsupported constructs can leave source opaque. Table and figure helpers own their respective syntax and ranges. |
| Typst | Recognizes headings, list and task markers, math, supported style calls and text blocks, tables and links. String runs and content bodies retain source ranges. Unknown code can remain source. |
| Org | Uses `orgBlocks` for its block structure and inline fields, including headings, lists, tasks and protected syntax. `org-edit.js` rechecks source edits against Org syntax. |
| Rnw and MyST | Neither format is registered as a separate visual capability in `formats.js`. |

## Shared structures and services

- Heading, paragraph, field, math object and other shared projection structures receive format-specific source ranges. The planners continue to own the syntax and edit guards that let them map a local source edit back to the visual document.
- Markdown and Quarto front matter uses `yamlFrontMatter` and `encodeYamlEdit` in `yaml.js`. LaTeX metadata fields derive from `latexFrontBlock`. Citation insertion has a live planner in `citations.js` and project bibliography integration in `Editor.svelte`.
- Task recognition sits with each format parser. `tasks.js` decorates recognized boxes and plans cycling using `tasks/grammar.js` and `tasks/edit.js`.
- Math presentation uses KaTeX and the shared renderer loader. The Typst loader in `prosemirror-shared/engines.js` uses `paper/typst-renderer.js`. The legacy CodeMirror `paperVisual` extension and its fold layer have been removed.

## First shared behavior

Ordinary text edits in `model.js`, styled typing in `typing-style.js` and range replacement in `replace-range.js` apply native escaping and protect literal dollar signs in Markdown and Quarto. `escapeLiteralText` in `escapes.js` owns that shared encoding. The model supplies preceding source for contextual Typst escaping. Styled typing and range replacement share `escapeInlineText` for Markdown and Quarto script punctuation and Typst slash and backtick delimiters. The styled-typing fallback also escapes Markdown and Quarto ampersands and spaces within script marks. `styles.js` defines alternate delimiters used by parsing, styled typing, and the mark reconstruction shared by mark and range edits. Typing prefers underscore emphasis inside strong text in Markdown and Quarto. Reconstruction preserves authored delimiters on its first attempt and considers underscore strong delimiters on its last attempt. The style-exit planner in `clipboard.js` also uses the helper and currently has callers in tests.
