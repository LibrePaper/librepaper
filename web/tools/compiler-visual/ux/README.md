# Visual editing audit

Run from `web/` in the trial worktree. Use the [same build and browser setup](../README.md#build-locally) as `../browser.mjs`, with all five formats enabled, Q2, the instrumented LaTeXML worker and the corresponding server binary. Keep the trial flags in a disposable shell. Leave production pins, configuration and existing documents alone.

Use Node, the web dependencies, local WASM assets and Chromium on PATH (or set `CHROMIUM` to its executable). Set `LIBREPAPER_TEST_POSTGRES_URL` to an administrative URL on a disposable local PostgreSQL instance. Set `MIRROR` to the LaTeX asset mirror if it is outside the sibling `wasm-latex/mirror` directory. To exercise the runtime cache, export `LP_RENDER_CACHE=1` and keep that setting consistent across retries.

## Run and inspect

```sh
audit=$(mktemp -d)
ux=tools/compiler-visual/ux
LIST=1 node "$ux/run.mjs" > "$audit/plan.jsonl"
CASES='^(?!.*equation-cut-paste)' JOBS=3 node "$ux/run.mjs" > "$audit/main.jsonl"
CASES='^equation-cut-paste$' JOBS=1 node "$ux/run.mjs" > "$audit/move.jsonl"
node "$ux/report.mjs" "$audit/main.jsonl" "$audit/move.jsonl" > "$audit/index.html"
```

Open `index.html` locally. Select a cell to compare the original document, expected edit and saved source. Keep the raw logs. Case failures are reported as JSON rows, so inspect the report even when Node exits successfully. Compare the plan with completed rows if a run stops early.

- `LIST=1` prints the selected cases without starting a deployment. `CASES` is a JavaScript regular expression matched against both `format/id` and `id`. For example, retry one case with `CASES='^typst/function-prefix$' JOBS=1`. Append the retry file to the report command. The last row for each format and ID wins.
- `JOBS` limits concurrent tabs. Run equation moves separately and serially because they use keyboard cut and paste. Other paste fixtures dispatch a synthetic clipboard event.
- Pass an alternate compiled server path as the first argument after `run.mjs`. The runner creates temporary deployments in batches, publishes a fresh document for each case and uses a new Chromium page with loopback requests and local WASM. It opens Visual alongside HTML Preview. Quarto uses its existing Visual editor.

## Interpret the evidence

Each fixture has surrounding sentinel paragraphs. String expectations compare the full saved source, including those paragraphs. Predicates and regular expressions check only their stated conditions. The runner also checks that Visual remains open, collects page errors and runs case-specific assertions. Visual text, Preview text and the DOM caret are diagnostic snapshots unless explicitly asserted. A pass does not certify pixel fidelity, compiler identity or every possible source spelling.

Separate setup errors from failed interactions. Inspect changed source for equivalent markup, unexpected deletion or edits to the wrong occurrence. An unchanged document can be correct for cancellation or protected content. Retry timeouts serially before classifying them. Timings include browser automation and waits and should not be read as typing latency.

## Explore tutorials and formatting regressions

Set `DEEP=1` to run the 103 full-project cases. Each case uploads an independent copy of a tutorial under `docs/examples`, with its bibliography, project image and section file. Some cases add a second figure, repeated citation, repeated inline equation or labelled heading. The runner compares the named main file with the expected source and checks the supporting file digests and project file count. The separate 35 focused cases use short documents to isolate selection and caret behavior.

```sh
DEEP=1 JOBS=3 node "$ux/run.mjs" > "$audit/tutorials.jsonl"
CASES='marks-typst-|replacement-shares|numbered-heading-text' JOBS=3 node "$ux/run.mjs" > "$audit/focused.jsonl"
node "$ux/report.mjs" "$audit/tutorials.jsonl" "$audit/focused.jsonl" > "$audit/explore.html"
```

The Typst formatting cases compare the style of every visible non-space character and preserve the source space count. The figure tests check that images decode and measure caption spacing in both panes. The Typst pencil cases change the image width from 24% to 48% and 12%, then test physical widths and height in a separate project. Citation cases edit surrounding text, link labels and reference targets. They do not test replacing bibliography keys through a citation picker.
