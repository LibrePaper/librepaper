# Local Visual and HTML corpus diagnostics

Run from `web/` in a prepared checkout with the usual dependencies, generated messages
(`bun run i18n`), Chromium, the pinned Typst WASM files and the same compiler assets used by the web build. LaTeX HTML also needs
OpenSSL and a local wasm-latex mirror containing the release pinned by `assets.lock`.
The browser only contacts the two local servers. Package downloads from Typst
Universe are blocked. The harness never invokes a native build or requests PDF output.

```sh
node --experimental-transform-types --test tests/browser/corpus/*.test.mjs

node --experimental-transform-types tests/browser/corpus/run.mjs \
  --source-only --limit 500 --out /tmp/lp-edits

node --experimental-transform-types tests/browser/corpus/run.mjs \
  --mirror ../../wasm-latex/mirror --screenshots --out /tmp/lp-docs

node --experimental-transform-types tests/browser/corpus/run.mjs \
  --kind project --limit 12 --max-bytes 4000000 \
  --mirror ../../wasm-latex/mirror --screenshots --out /tmp/lp-projects
```

The default root is `~/Downloads/corpus`. Use `--root` to point to a different
directory with the same `manifest.jsonl`. Rows need a relative `path`, `language`
(latex or typst), `kind` and optionally `bytes`. Projects use the first available
entry in `main_files` or `entry_files`. The editor opens that file. Preview receives
the supported text, image and font files from the project. A project with no
recorded size can still exceed the byte limit on disk.

The default sample alternates formats, taking 50 documents across the range of
recorded sizes up to 150000 bytes. Use `--format latex` or `--format typst` to
restrict it. Repeat `--path` with exact manifest paths to replay specific cases
instead of sampling. The byte limit still applies. Use `--timeout` to change
the browser evaluation timeout in milliseconds, which defaults to 30000.

Keep the corpus, screenshots and results outside the repository. Use a separate
`--out` directory per run. The harness replaces `results.jsonl`, `report.md` and
numbered screenshots. JSON lines are saved as each case finishes. To compare
revisions, replay the same paths using the same browser and renderer assets.

## Reading the results

- The structural planner baseline counts native UTF-16 ranges from the source parser.
  Visual coverage separately counts text in verified compiler runs. The
  denominator includes markup, comments, setup and code. A zero-field document
  deserves inspection, especially if Preview shows prose.
- Source probes insert and delete inside a word in up to four fields per document
  (prose, list item, heading, other). Each accepted change must match a literal
  source splice. The inverse edit is planned after reparsing. The browser also
  dispatches a ProseMirror insertion inside a compiler run and deletes the
  inserted character through its source selection. Both edits must be exact.
  These probes do not exercise collaborative undo or every structural edit.
- Opening and typing measure through two animation frames in the mounted editor,
  including pending layout work. Preview runs first, so opening can reuse its compiled result.
  Heap is the observed JS heap for the page. It omits worker memory and is not a
  per-document allocation estimate.
- Recall is the share of preview word occurrences found in Visual. Precision is
  the converse. Repeated words count separately. Raw source blocks are excluded.
  Order, typography and visual placement require inspecting screenshots. Element
  totals can differ because the engines generate different markup.
- HTML returned can include placeholders and errors. Empty output can be valid
  for definition files. Missing inputs and unavailable packages are classified
  from diagnostics and DOM markers. Check the original project before attributing
  a missing image to the source. An offline dependency failure says little about
  the production renderer with working downloads.
