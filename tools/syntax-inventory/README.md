# Syntax inventory

A large inventory of LaTeX, Typst, Markdown and Quarto syntax, for parser coverage, visual mode and completion work. It has two layers.

- `names/` is extracted by the scripts in `extract/` from the tools themselves: the commands that LaTeX packages define, the Typst standard library, the Quarto schema and the Pandoc extensions. It is close to exhaustive and has no examples. Do not edit it by hand.
- `constructs/` is curated. Each record is one construct with a small example that compiles, its place in a document and the behavior proposed for visual mode.

## Construct records

Each file under `constructs/` is a YAML list. One record looks like this.

```yaml
- id: latex.table.multicolumn
  concept: table-cell-span
  name: Cell spanning several columns
  syntax: '\multicolumn{columns}{alignment}{content}'
  names: [multicolumn]
  context: table
  priority: P1
  behavior: container
  editable: [content]
  requires: [booktabs]
  example: |
    \begin{tabular}{ll}
    \multicolumn{2}{c}{Results} \\
    a & b \\
    \end{tabular}
  variants:
    - |
      \begin{tabular}{ll}
      \multicolumn{2}{c}{\textbf{Main} results} \\
      \end{tabular}
  source: https://latexref.xyz/_005cmulticolumn.html
  notes: The content argument is prose.
```

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Unique. `<language>.<topic>.<name>`, lowercase, words joined by hyphens. Language is `latex`, `typst`, `markdown` or `quarto` |
| `concept` | yes | The idea shared across languages. Take it from `concepts.txt` when one fits. Otherwise use a new short hyphenated name |
| `name` | yes | Short plain English name |
| `syntax` | yes | The general form with placeholder words |
| `names` | yes | Commands, environments, functions or options used, without `\` or `#`. `[]` for pure markup |
| `context` | yes | `preamble`, `block`, `inline`, `math`, `table`, `metadata` or `cell` (executable cell) |
| `priority` | yes | `P0` in nearly every document, `P1` common, `P2` useful, `P3` rare. A judgment until usage counts exist |
| `behavior` | yes | See below |
| `editable` | no | The arguments or parts that hold prose an author would type into |
| `requires` | no | LaTeX packages, loaded in this order. For Typst, full `@preview/name:version` imports |
| `class` | no | LaTeX document class when it is not `article` |
| `engine` | no | `lualatex` or `xelatex` when pdfLaTeX cannot compile it |
| `setup` | no | Preamble or top-of-file source the example needs |
| `example` | yes | A fragment that compiles as the document body, or as the preamble when `context` is `preamble` |
| `extensions` | no | Pandoc extensions, off by default, that the example needs |
| `body` | no | For a `preamble` example, body text that exercises the definition. It follows the example and every variant |
| `variants` | no | More fragments with the same setup: options, nesting, unusual but legal spelling |
| `source` | yes | URL of the official page that documents it |
| `notes` | no | Traps for a parser or an editor |
| `validate` | no | `false` when the example cannot compile alone. Say why in `notes` |

### Behavior

Proposals, following section 2 of `SPEC-visual-editor.md`.

- `text`: ordinary editable prose, including marks such as bold
- `container`: a structure whose children or arguments are editable
- `inline-object`: one selectable object in a line of text
- `block-object`: one selectable block
- `generated`: output with no directly editable text, such as a table of contents
- `protected`: source that must be kept exactly and is edited as source, such as setup code

### Example files

Examples may use these names without supplying them: the image `figure.png`, the bibliography `references.bib` with keys `smith2020`, `jones2019` and `lee2021`, the data file `data.csv`, and the source files `chapter.tex`, `chapter.typ` and `chapter.qmd`. Write original examples. Do not copy them from manuals, TeXstudio or any other project.

## Using it

```sh
bun validate.mjs                                  # record format, counts
bun validate.mjs --compile --tmp DIR --jobs 8     # compile or parse every example, add --skip-cached to reuse results
bun concepts.mjs                                  # rebuild concepts.md, the cross-language coverage table
```

Compiling needs `pdflatex`, `lualatex`, `xelatex`, `typst` and `quarto` on PATH. LaTeX and Typst examples are compiled. Markdown is parsed with Pandoc and Quarto with Quarto's own reader (`quarto-reader.lua`). Code cells are never run. Pandoc accepts almost any text, so a pass there shows the example is readable. It does not show that it means what the record says: look at `native.txt` in the output directory.

## Refreshing the names

```sh
node extract/latex.mjs --tmp DIR && node extract/latex-merge.mjs
cargo run --release --manifest-path extract/typst/Cargo.toml -- names/typst
bun extract/quarto.mjs --share "$(quarto --paths | tail -1)"
```

- LaTeX comes from loading each entry of `extract/latex-packages.txt` in LuaTeX. `names/latex/all.tsv` has one row per command with the packages that define it. `unknown` in the `args` column means a helper macro reads the arguments. Commands that exist only inside an environment, such as `\draw`, are not listed.
- Typst is pinned to the library version in `extract/typst/Cargo.toml`.
- The files hold names, types and values only. No text from GPL data sets or from documentation is copied.

## What is a judgment

Priorities and visual mode behaviors are proposals. No usage counts back the priorities yet.
