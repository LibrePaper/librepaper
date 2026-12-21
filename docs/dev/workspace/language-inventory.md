# Live visual editor language inventory

[Stage 12](languages.md) starts at `Editor.svelte`. Its `useProseMirror` condition requires Visual mode, an editable target and a format accepted by `prosemirror-shared/formats.js`.

`ProseMirrorPane.svelte` loads `compiler-visual/host.js` for Markdown, Quarto, Typst, HTML, LaTeX and Org, including when tracking changes. The production Visual surface uses compiler output and source associations, with shared source planners for structured edits. Common source controls, overlays, search, review mapping, decorations, grapheme boundaries, style delimiters and escaping live in `prosemirror-shared/`.

## Pipeline ownership

| Layer | Modules and responsibilities |
| --- | --- |
| Compiler Visual | `compiler-visual/engine.js` obtains a document render. `contract.js` validates source associations and `surface.js` coordinates editing. The host also uses source parsers and command planners for operations that need syntax knowledge. |
| Source parsing | `parse.js` dispatches by format and assembles a source-backed snapshot of blocks, inline fields, objects and comments. `markdown-native.js`, `org.js`, `latex.js`, `latexenv.js`, `latex-table.js`, `latex-figure.js`, `typst.js`, `typsttable.js`, `typst-links.js` and `typst-string.js` recognize format-specific constructs. `yaml.js`, `cells.js`, `fixed.js` and `includes.js` identify smaller source owners and their bounds. Comments and balanced scanning draw on `prosemirror-shared/comments.js` and `inline-scanner.js`. |
| Model and commands | `model.js` plans field edits, spans, paragraph operations and moves against the parsed snapshot. `field-spelling.js` classifies field edit behavior. `headings.js`, `lists.js`, `display.js`, `citations.js`, `replace-range.js`, `mark-range.js` and `typing-style.js` plan command-specific edits. `styles.js`, `escapes.js`, `links.js` and `org-edit.js` retain syntax-specific spelling and safeguards. A parse result can carry opaque source or a rendered object even when a planner cannot edit its contents as prose. |
| Visual surface | `compiler-visual/surface.js` coordinates ProseMirror editing against compiler-rendered content and validated source associations. The host handles source synchronization and incoming source changes; shared modules provide controls, overlays, composition, search, review, decorations and object presentation. |

## Format coverage

| Format | Recognized constructs and source ownership |
| --- | --- |
| Markdown | Comrak supplies the rendered document and source locations. Source planners handle edits to headings, lists, tasks, quotes, math, fenced code, pipe tables and YAML front matter. |
| Quarto | Uses the Q2 compiler path for rendered Visual content and source associations. Shared Markdown planners handle compatible syntax; Quarto-aware code-cell and directive planners retain source ownership and protected options. |
| LaTeX | LaTeXML-Oxide supplies HTML and text provenance. Source planners recognize sectioning, known macro arguments and environments, lists, inline and display math, front matter commands, figures and supported table forms. Macro shadowing and unsupported constructs can leave source opaque. Table and figure helpers own their respective syntax and ranges. |
| Typst | Typst supplies HTML and source spans. Source planners recognize headings, list and task markers, math, supported style calls and text blocks, tables and links. String runs and content bodies retain source ranges. Unknown code can remain source. |
| HTML | parse5 supplies locations in authored HTML. HTML-specific planners preserve markup around edited text. |
| Org | `compiler-visual/org.js` maps the renderer’s UTF-8 ranges into the shared Visual contract. Structural commands still use `orgBlocks` for headings, lists, tasks and protected syntax. `org-edit.js` rechecks source edits against Org syntax. |
| Rnw and MyST | Neither format is registered as a separate visual capability in `formats.js`. |

## Shared structures and services

- Heading, paragraph, field, math object and other shared projection structures receive format-specific source ranges. The planners continue to own the syntax and edit guards that let them map a local source edit back to the visual document.
- Markdown and Quarto front matter uses `yamlFrontMatter` and `encodeYamlEdit` in `yaml.js`. LaTeX metadata fields derive from `latexFrontBlock`. Citation insertion has a live planner in `citations.js` and project bibliography integration in `Editor.svelte`.
- Task recognition sits with each format parser. `compiler-visual/tasks.js` decorates recognized boxes and plans cycling using `tasks/grammar.js` and `tasks/edit.js`.
- Quarto math comes from Q2 output. Org’s document renderer emits `data-math-style` spans. Typst and LaTeX math come from their document renders. The former Typst paper renderer and per-block compiler loaders have retired.

## First shared behavior

Ordinary text edits in `model.js`, styled typing in `typing-style.js` and range replacement in `replace-range.js` apply native escaping and protect literal dollar signs in Markdown and Quarto. `escapeLiteralText` in `escapes.js` owns that shared encoding. The model supplies preceding source for contextual Typst escaping. Styled typing and range replacement share `escapeInlineText` for Markdown and Quarto script punctuation and Typst slash and backtick delimiters. The styled-typing fallback also escapes Markdown and Quarto ampersands and spaces within script marks. `styles.js` defines alternate delimiters used by parsing, styled typing, and the mark reconstruction shared by mark and range edits. Typing prefers underscore emphasis inside strong text in Markdown and Quarto. Reconstruction preserves authored delimiters on its first attempt and considers underscore strong delimiters on its last attempt.
