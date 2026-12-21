# Live visual editor language inventory

[Stage 12](languages.md) starts at `Editor.svelte`. Its `useProseMirror` condition requires Visual mode, an editable target and a format accepted by `prosemirror-shared/formats.js`.

`ProseMirrorPane.svelte` loads `compiler-visual/host.js` for Markdown, Typst, HTML, LaTeX and Org, including when tracking changes. Only Quarto uses `prosemirror-v2/host.js` and its projection in `view.js`. Both hosts share source controls, overlay editing, search, review mapping and decorations, grapheme boundaries, style delimiters and escaping in `prosemirror-shared/`. The compiler editor also calls the source planners below for structured edits.

## Pipeline ownership

| Layer | Modules and responsibilities |
| --- | --- |
| Compiler Visual | `compiler-visual/engine.js` obtains a document render. `contract.js` validates source associations and `surface.js` coordinates editing. The host also uses source parsers and command planners for operations that need syntax knowledge. |
| Source parsing | `parse.js` dispatches by format and assembles a source-backed snapshot of blocks, inline fields, objects and comments. `markdown-native.js`, `org.js`, `latex.js`, `latexenv.js`, `latex-table.js`, `latex-figure.js`, `typst.js`, `typsttable.js`, `typst-links.js` and `typst-string.js` recognize format-specific constructs. `yaml.js`, `cells.js`, `fixed.js` and `includes.js` identify smaller source owners and their bounds. Comments and balanced scanning draw on `prosemirror-shared/comments.js` and `inline-scanner.js`. |
| Model and commands | `model.js` plans field edits, spans, paragraph operations and moves against the parsed snapshot. `field-spelling.js` classifies field edit behavior. `headings.js`, `lists.js`, `display.js`, `citations.js`, `replace-range.js`, `mark-range.js`, `typing-style.js`, `clipboard.js` and `vim-block.js` plan command-specific edits. `styles.js`, `escapes.js`, `links.js` and `org-edit.js` retain syntax-specific spelling and safeguards. A parse result can carry opaque source or a rendered object even when a planner cannot edit its contents as prose. |
| V2 projection | `projection.js` defines the V2 ProseMirror schema, projects the snapshot into a document and maps between source and visual positions. It consumes field values and ranges, including their source ownership, and uses `indentation.js` and `softbreak.js` alongside the model. `review-map.js` maps review ranges through that projection. |
| V2 view | `view.js` coordinates ProseMirror transactions, source synchronization, keyboard and clipboard handling, decorations and node views. `source-control.js`, `overlay.js`, `ime.js`, `search.js` and `review.js` handle source controls, composition and auxiliary interactions. `render.js`, `figure.js` and `outputs.js` provide object and output presentation. The pane handles the app binding for edits and incoming source changes. |

## Format coverage

| Format | Recognized constructs and source ownership |
| --- | --- |
| Markdown | Comrak supplies the rendered document and source locations. Source planners handle edits to headings, lists, tasks, quotes, math, fenced code, pipe tables and YAML front matter. |
| Quarto | Uses the V2 Markdown scanner and block projection. Quarto-specific branches recognize executable inline expressions and cell caption ranges. Fences and directives retain their surrounding source. Output presentation uses `outputs.js`. |
| LaTeX | LaTeXML-Oxide supplies HTML and text provenance. Source planners recognize sectioning, known macro arguments and environments, lists, inline and display math, front matter commands, figures and supported table forms. Macro shadowing and unsupported constructs can leave source opaque. Table and figure helpers own their respective syntax and ranges. |
| Typst | Typst supplies HTML and source spans. Source planners recognize headings, list and task markers, math, supported style calls and text blocks, tables and links. String runs and content bodies retain source ranges. Unknown code can remain source. |
| HTML | parse5 supplies locations in authored HTML. HTML-specific planners preserve markup around edited text. |
| Org | `compiler-visual/org.js` maps the renderer’s UTF-8 ranges into the shared Visual contract. Structural commands still use `orgBlocks` for headings, lists, tasks and protected syntax. `org-edit.js` rechecks source edits against Org syntax. |
| Rnw and MyST | Neither format is registered as a separate visual capability in `formats.js`. |

## Shared structures and services

- Heading, paragraph, field, math object and other shared projection structures receive format-specific source ranges. The planners continue to own the syntax and edit guards that let them map a local source edit back to the visual document.
- Markdown and Quarto front matter uses `yamlFrontMatter` and `encodeYamlEdit` in `yaml.js`. LaTeX metadata fields derive from `latexFrontBlock`. Citation insertion has a live planner in `citations.js` and project bibliography integration in `Editor.svelte`.
- Task recognition sits with each format parser. `tasks.js` decorates recognized boxes and plans cycling using `tasks/grammar.js` and `tasks/edit.js`.
- V2 uses KaTeX for supported Quarto formulas. Org’s document renderer emits `data-math-style` spans. Typst and LaTeX math come from the document render. The former Typst paper renderer and per-block compiler loaders have retired.

## First shared behavior

Ordinary text edits in `model.js`, styled typing in `typing-style.js` and range replacement in `replace-range.js` apply native escaping and protect literal dollar signs in Markdown and Quarto. `escapeLiteralText` in `escapes.js` owns that shared encoding. The model supplies preceding source for contextual Typst escaping. Styled typing and range replacement share `escapeInlineText` for Markdown and Quarto script punctuation and Typst slash and backtick delimiters. The styled-typing fallback also escapes Markdown and Quarto ampersands and spaces within script marks. `styles.js` defines alternate delimiters used by parsing, styled typing, and the mark reconstruction shared by mark and range edits. Typing prefers underscore emphasis inside strong text in Markdown and Quarto. Reconstruction preserves authored delimiters on its first attempt and considers underscore strong delimiters on its last attempt. The style-exit planner in `clipboard.js` also uses the helper and currently has callers in tests.
