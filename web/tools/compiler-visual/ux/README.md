# Visual editing audit

Run from `web/` in the trial worktree. Use the [same build and browser setup](../README.md#build-locally) as `../browser.mjs`, with all six formats enabled, Q2, the instrumented LaTeXML worker and the corresponding server binary. Keep the trial flags in a disposable shell. Leave production pins, configuration and existing documents alone.

Use Node, the web dependencies, local WASM assets and Chromium on PATH (or set `CHROMIUM` to its executable). Set `LIBREPAPER_TEST_POSTGRES_URL` to an administrative URL on a disposable local PostgreSQL instance. Set `MIRROR` to the LaTeX asset mirror if it is outside the sibling `wasm-latex/mirror` directory. To exercise the runtime cache, export `LP_RENDER_CACHE=1` and keep that setting consistent across retries.

## Run and inspect

```sh
audit=$(mktemp -d)
ux=tools/compiler-visual/ux
LIST=1 node "$ux/run.mjs" > "$audit/plan.jsonl"
JOBS=3 node "$ux/run.mjs" > "$audit/main.jsonl"
node "$ux/report.mjs" "$audit/main.jsonl" > "$audit/index.html"
```

Open `index.html` locally. Select a cell to compare the original document, expected edit and saved source. Keep the raw logs. Case failures are reported as JSON rows, so inspect the report even when Node exits successfully. Compare the plan with completed rows if a run stops early.

- `LIST=1` prints the selected cases without starting a deployment. `CASES` is a JavaScript regular expression matched against both `format/id` and `id`. For example, retry one case with `CASES='^typst/function-prefix$' JOBS=1`. Append the retry file to the report command. The last row for each format and ID wins.
- `JOBS` limits concurrent cases. Within each deployment batch, the runner executes recordings, live workflows, the `moves` group and `equation-cut-paste` serially to keep keyboard focus and clipboard contents with the active case. The collaboration case opens a second tab on the same document.
- Pass an alternate compiled server path as the first argument after `run.mjs`. The runner creates temporary deployments in batches, publishes a fresh document for each case and uses a new Chromium page with loopback requests and local WASM. It opens Visual alongside HTML Preview. Quarto uses compiler Visual, with Q2 providing its HTML and source anchors.

## Run the patched Q2 cases

Build the trial server with the patched WASM package. Run the normal and full-project Quarto cases against that binary from `web/`.

```sh
UX_Q2=1 JOBS=1 node "$ux/run.mjs" "$server" > "$audit/q2-normal.jsonl"
UX_Q2=1 DEEP=1 JOBS=1 node "$ux/run.mjs" "$server" > "$audit/q2-deep.jsonl"
node "$ux/report.mjs" "$audit/q2-normal.jsonl" "$audit/q2-deep.jsonl" > "$audit/q2.html"
```

Use `LIST=1` with either invocation to list the planned cases. All runs wait for the compiler Visual surface. Q2 mode selects Quarto cases and continues through failures. Each failed case makes the run exit nonzero. Cross-format clipboard cases still open donor documents in their original formats.

## Record a Visual editing interaction

Recording is an opt-in development tool. Use the same build and disposable database as the audit, plus a graphical session for scratch Chromium. Supply a UTF-8 source fragment. The runner adds sentinel text and any required document wrapper. Use `FORMAT=markdown`, `quarto`, `typst`, `latex` or `html`.

```sh
RECORD="$audit/edit-heading.json" FORMAT=markdown BODY=/path/to/fixture.md \
  node "$ux/run.mjs"
```

Perform the edit in Visual, then press F8 with any source overlay closed. Escape outside a source overlay aborts the recording. The runner captures the saved source, replays the steps on a fresh copy and writes the JSON file only if replay reproduces the saved source. Use a new lowercase filename with hyphens for every capture. Pauses of at least 400 ms are replayed for up to 1.5 seconds. Time spent inside a source dialog is excluded.

Capture supports text clicks and selections, typing, common editing and navigation keys, supported shortcuts, direct toolbar buttons and link or figure source overlays. It is meant for single-file Visual interactions. Source and Preview interactions, toolbar menus, clipboard actions, drag-and-drop and IME composition are outside its supported actions. Replay locates text selections by their nearby Visual text and occurrence, so changed rendering can invalidate a locator even when the source still matches.

Read `body`, `expected` and `steps` before sharing or adding a recording to `recordings/` for the regular UX matrix. Check that `expected` is the source you intended, including which occurrence changed. Reproducing a saved result can reproduce a bug. Use synthetic fixtures only. Recordings, logs and reports can contain source and typed text in plaintext.

## Replay recordings

Use `REPLAY=1` for bundled recordings, or set `REPLAY` to one JSON file or a directory of JSON files. Replay exits nonzero if a case fails. Run it after changes to the Visual path or when triaging a captured interaction.

```sh
REPLAY="$audit/edit-heading.json" node "$ux/run.mjs" > "$audit/replay.jsonl"
node "$ux/report.mjs" "$audit/replay.jsonl" > "$audit/replay.html"
```

Click the case result to see numbered recorded steps alongside the original, expected and actual source. For a manual retry, start with the original source and follow the steps in order. Selection offsets count UTF-16 code units relative to the displayed context, and occurrence numbers and overlay indices start at zero. An overlay step with a null result cancels the dialog.

## Run the workflow audit

Run the 13 workflows and 47 additional journeys across all six formats in Chromium. The following command creates a new directory with both logs and an interactive report. It exits unsuccessfully on failed, missing, unexpected or duplicate results.

```sh
node "$ux/matrix.mjs" "$audit/matrix"
```

Use `node "$ux/matrix.mjs" --report-only "$audit/matrix"` to check the logs and rebuild the report. A dagger identifies a variation. For example, the Markdown fixture checks the caption and nearby prose without changing image width. The collaboration cases use two tabs in one session. Most paste cases dispatch a page-local clipboard event. The five cross-format cases use Ctrl+C and Ctrl+V between two projects in the same Chromium session.

### Clipboard coverage

Run `CASES='^journey-clipboard-' node "$ux/run.mjs" > "$audit/clipboard.jsonl"` to exercise all 22 clipboard journeys in each format. The short cases compare exact saved source. The full Google Docs and LibreOffice Writer cases use captured HTML and text from `web/tests/fixtures/paste/captured`. They check source boundaries, prose order, native formatting, and the table, then inspect both Visual and Preview. These tests replay captured payloads without opening the original applications.

Structural imports need a complete ordinary paragraph. For a partial selection the editor tries inline formatting, then its usual plain-text insertion. HTML input is parsed without mounting it. Only supported content is serialized into document syntax. Images, arbitrary CSS, embedded objects and RTF fields are outside this importer. RTF support covers styled prose with Unicode or Windows-1252 escapes when the browser exposes an RTF type. Mismatched rich and plain payloads fall back to the plain text. Paste as plain text bypasses conversion, including automatic detection of rectangular tab-separated data.

To run the two selections separately, use the commands below. The normal run includes focused single-file fixtures and live workflows. The deep run uses full tutorial projects.

```sh
CASES='^(workflow|journey)-' node "$ux/run.mjs" > "$audit/workflows.jsonl"
DEEP=1 CASES='^(workflow|journey)-' node "$ux/run.mjs" > "$audit/science-workflows.jsonl"
node "$ux/report.mjs" "$audit/workflows.jsonl" "$audit/science-workflows.jsonl" > "$audit/workflows.html"
```

The report groups workflows and editing journeys into rows with one column per format. Click a result for its detail. An unsupported cell records the fixture’s reason and needs no browser session. A missing cell means the supplied logs do not cover that format and interaction.

Run `node --test tools/compiler-visual/ux/matrix.test.mjs` from `web/` to check that both `LIST=1` modes together list each workflow and journey exactly once per format.

## Interpret the evidence

Each fixture has surrounding sentinel paragraphs. String expectations compare the full saved source, including those paragraphs. Predicates and regular expressions check only their stated conditions. The runner also checks that Visual remains open, collects page errors and runs case-specific assertions. Visual text, Preview text and the DOM caret are diagnostic snapshots unless explicitly asserted. A pass does not certify pixel fidelity, compiler identity or every possible source spelling.

Separate setup errors from failed interactions. Inspect changed source for equivalent markup, unexpected deletion or edits to the wrong occurrence. An unchanged document can be correct for cancellation or protected content. Retry timeouts serially before classifying them. Timings include browser automation and waits and should not be read as typing latency.

## Compare formats

Use `CASES='parity-|structure-'` to compare the five formats. These groups exercise analogous source structures and report each format separately.

- `parity` checks multiline code display and attempts a source-overlay edit in a plain fence (Typst, Markdown and Quarto), a `verbatim` block (LaTeX) or `<pre><code>` (HTML). It also checks an accented heading edit and the source overlay on the second of two identical links. Typst and LaTeX generate the heading number. Markdown, HTML and Quarto carry it as authored text in these fixtures.
- `structures` checks initial scroll position in both panes and edits the second repeated value in a table. Typst uses a string caption on a table figure, LaTeX uses `\caption` inside a table, Quarto uses a table caption line and HTML uses `<caption>`. Markdown uses adjacent prose as the table label. Direct caption or label edits run in LaTeX, Quarto, HTML and Markdown. The Typst fixtures cover a whole-figure edit from the caption pencil and a compiler-numbered Chinese heading.

The matrix covers the listed source spellings. Check the recorded results for which edits each format supports, especially when code display passes and the source control is unavailable.

## Explore tutorials and formatting regressions

Set `DEEP=1` to run the full-project cases. Each case uploads an independent copy of a tutorial under `docs/examples`, with its bibliography, project image and section file. Some cases add a second figure, repeated citation, repeated inline equation or labelled heading. The runner compares the named main file with the expected source and checks the supporting file digests and project file count. Focused cases use short documents to isolate selection and caret behavior.

```sh
DEEP=1 JOBS=3 node "$ux/run.mjs" > "$audit/tutorials.jsonl"
CASES='marks-typst-|replacement-shares|numbered-heading-text' JOBS=3 node "$ux/run.mjs" > "$audit/focused.jsonl"
node "$ux/report.mjs" "$audit/tutorials.jsonl" "$audit/focused.jsonl" > "$audit/explore.html"
```

The Typst formatting cases compare the style of every visible non-space character and preserve the source space count. The figure tests check that images decode and measure caption spacing in both panes. The Typst pencil cases change the image width from 24% to 48% and 12%, then test physical widths and height in a separate project. Citation cases edit surrounding text, link labels and reference targets. They do not test replacing bibliography keys through a citation picker.
