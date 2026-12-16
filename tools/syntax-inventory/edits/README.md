# Edit fixtures

One fixture per P0 construct. A fixture says what a person can change in Visual mode and exactly what the source must look like afterwards. The expected results come from `SPEC-visual-editor.md`, sections 2 and 5, never from what the code does today.

Files: `edits/latex.yaml`, `edits/typst.yaml`, `edits/markdown.yaml`, `edits/quarto.yaml`. Each is a YAML list.

```yaml
- id: latex.inline.textbf          # the record in constructs/
  type: [important]                # words a person can retype in place
  objects:                         # things selected as one unit
    - '\ref{fig:a}'
  hidden: ['\textbf{', '}']        # markup that must never be editable text
  note: One sentence, only when the expected result is debatable.
```

| Field | Meaning | What the runner checks |
|---|---|---|
| `type` | Words of the example that are visible, editable prose. Each must occur **exactly once** in the example source | The word is in editable text. Replacing it changes those bytes of the source and nothing else |
| `objects` | Exact source of each thing that is selected as one unit (math, citation, reference, image, code cell, opaque command). Each must occur **exactly once** in the example source | Some object node owns exactly that source. Its source can be edited in the object dialog, and deleting it removes exactly those bytes |
| `hidden` | Markup that must not appear as editable text | No editable text contains the string |
| `note` | Why, if debatable | Nothing |

An `objects` entry equal to the whole trimmed example means the whole construct is one block.

Every fixture also gets these checks without asking for them:

- **unchanged**: the document round trips byte for byte.
- **beside**: the paragraphs before and after the construct can be edited, and the construct's bytes stay the same.
- **undo**: after each accepted edit, applying the reverse change gives back the original source.
- **reparse**: after each accepted edit, parsing the new source gives the document the person sees.

## How to decide

- Prose a reader sees as text is `type`: paragraphs, headings, list items, captions, theorem titles and bodies, abstracts, callout titles and bodies, simple table cells, footnote text only if the construct shows it in place.
- Inline math, citations, references, footnote markers, images, display math, code blocks, executable cells, raw drawings (TikZ), generated content (`\maketitle`, table of contents, bibliographies) and unknown commands are `objects`.
- Bold, italic, monospace and other marks: the text inside is `type`, the delimiters are `hidden`.
- A container's delimiters (`\begin{theorem}`, `:::`, `#align(center)[`) are `hidden`. Its body is `type`.
- Source comments are invisible: put the comment text in `hidden`, never in `type` or `objects`.
- Definitions and settings (`\newcommand`, `#let`, `#set`, `\usepackage`) are not manuscript text. Put their markup in `hidden`. When they stand in the body as a block of their own, list them under `objects`.
- Records with context `preamble` or `metadata` sit above the manuscript. Put their markup in `hidden` and leave out `type` and `objects`, except for a title, author, date or abstract that the spec lets a person type into.
- Records with context `math` are wrapped in a display equation by the runner. Use `objects: ['$whole']`.
- A single character or a word that occurs twice in the example cannot be used. Choose another word.
