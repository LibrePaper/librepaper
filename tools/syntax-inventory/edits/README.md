# Edit fixtures

One fixture per construct ID, across all four formats and priorities P0–P3. Coverage and failures change as the inventory grows: use the reports below for current results rather than a count in this document. A fixture says what a person can change in Visual mode and exactly what the source must look like afterwards. The expected results come from `SPEC-visual-editor.md`, sections 2 and 5, never from what the code does today.

The format baselines (`latex.yaml`, `typst.yaml`, `markdown.yaml`, `quarto.yaml`) are extended by focused family files, including the `wave-*` and `p3-*` files. Each is a YAML list. The build script loads every `.yaml` file in this directory and resolves each ID against `constructs/`.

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
| `type` | Words of the example that are visible, editable prose. A text that repeats is written `{text: 'x', nth: 2}` | The word is in editable text. Replacing it changes those bytes of the source and nothing else |
| `objects` | Exact source of each thing that is selected as one unit (math, citation, reference, image, code cell, opaque command). A text that repeats is written `{text: 'x', nth: 2}` | Some object node owns exactly that source. Its source can be edited in the object dialog, and deleting it removes exactly those bytes. Around a deleted block, one blank line stays if either side had one |
| `hidden` | Markup that must not appear as editable text | No editable text contains the string |
| `note` | Why, if debatable | Nothing |

Use `objects: ['$whole']` for one object owning the entire embedded example. The builder expands it to exact source after trimming trailing layout and applying any math-context wrapper. It is also valid for cells, drawings and other native blocks. Do not use it to disguise ordinary prose that should be editable.

Targets refer to the construct's `example`, not its setup or surrounding document. Strings under `type` and `objects` must occur exactly once; otherwise use `{text: 'x', nth: 2}` with a one-based occurrence. Copy source spelling and indentation exactly for multiline objects. IDs must exist in `constructs/` and may appear in only one fixture file. The builder rejects unknown fields, duplicate IDs and invalid targets without replacing `fixtures.json`.

`fixtures.json` is generated and committed alongside the YAML changes. Do not edit it by hand. The builder adds document setup and adjacent prose sentinels according to each record's context; assertions must preserve those bytes too.

Every fixture also gets these checks without asking for them:

- **unchanged**: the document round trips byte for byte.
- **beside**: the available adjacent paragraphs can be edited, and the construct's bytes stay the same.
- **undo**: after each accepted edit, applying the reverse change gives back the original source.
- **reparse**: after each accepted edit, parsing the new source gives the document the person sees.

## How to decide

- Prose a reader sees as text is `type`: paragraphs, headings, list items, captions, theorem titles and bodies, abstracts, callout titles and bodies, simple table cells, footnote text only if the construct shows it in place.
- A figure is one object. Its caption is `type` even though it lies inside that object.
- Link text is `type`, the address is `hidden`. Angle-bracket autolinks are objects. Bare URLs stay plain text in default Pandoc Markdown.
- Inline math, citations, references, footnotes, images, display math, code blocks, executable cells, raw drawings (TikZ), generated content (`\maketitle`, table of contents, bibliographies) and unknown commands are `objects`.
- Bold, italic, monospace and other marks: the text inside is `type`, the delimiters are `hidden`.
- A container's delimiters (`\begin{theorem}`, `:::`, `#align(center)[`) are `hidden`. Its body is `type`.
- A footnote is one source object. For overlays and custom function arguments, require a bounded, uniquely owned literal range before expecting direct prose edits. Arbitrary expansion, duplicated output and programming remain exact source objects; never count generated text as authored prose.
- Source comments are invisible: put the comment text in `hidden`, never in `type` or `objects`.
- Definitions and settings (`\newcommand`, `#let`, `#set`, `\usepackage`) are not manuscript text. Put their markup in `hidden`. When they stand in the body as a block of their own, list them under `objects`.
- Records with context `preamble` or `metadata` sit above the manuscript. Put their markup in `hidden` and leave out `type` and `objects`. A literal title (`\title{...}`, `title:`) is `type`. Target literal author and affiliation values when directly editable. Preserve the surrounding field syntax.
- Records with context `math` are wrapped in a display equation by the runner when they have no math delimiters of their own. Use `objects: ['$whole']`. If the example also holds prose, list its targets as usual.

## Running

From the repository root, rebuild the committed fixtures after editing YAML, then run the dedicated edit regression tests and strict inventory report:

```sh
bun tools/syntax-inventory/edits/build.mjs
node --test tools/pm/edits.test.mjs
bun tools/pm/inventory-coverage.mjs --json
```

`--json` includes individual example and variant results; `--names` adds extracted-name details. The report measures parsing, schema validity, exact round trips, adjacent edits, observed projection and dedicated edit evidence. Dedicated YAML edits apply to the base example only; variants receive their own parse, round-trip and adjacency checks. Extracted names and successful parsing alone do not demonstrate prose editability or compiler rendering.

The report includes all constructs and variants. It fails on any failed edit, including known gaps. The regression test below compares failures with `edits-known-gaps.json` and also flags resolved gaps.

```sh
EDITS_REPORT=/tmp/edits.md node --test tools/pm/edits.test.mjs   # also write a summary table
EDITS_UPDATE=1 node --test tools/pm/edits.test.mjs     # accept today's failures as the known gaps
```

`tools/pm/edits-known-gaps.json` lists the checks the editor fails today and why. A check that fails and is not listed breaks the run. So does a listed check that now passes: remove it from the file, or run with `EDITS_UPDATE=1`. Read the diff of that file before committing it, since an update also accepts new failures.

The checks drive the parser, position map and planner without a browser. Undo here means that reversing the planned source change restores the file. Undo through the shared session, keyboard gestures, selection and clipboard need the browser tests.


## Extending evidence

Read the actual construct example and its setup before choosing targets. Keep expected behavior independent of the current projection. Add focused planner regressions when implementing direct editing: check the intended native splice, source outside the authorized range, undo and fresh parsing. Source-dialog cases model source attribute changes; they do not prove a browser dialog works.

Use browser scenarios for keyboard selection, overlays, real shared-history undo, clipboard and collaboration. See [`tools/pm/STATUS.md`](../../pm/STATUS.md) for evidence and open rollout gates. Independently annotated manuscript spans measure ordinary-prose coverage separately from inventory name or fixture coverage. Neither a passing known-gap regression run nor complete fixture registration closes the spec's rollout gates.
