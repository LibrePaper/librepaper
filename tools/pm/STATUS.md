# ProseMirror visual editor evidence and open gates

This is an evidence summary for the implementation checklist and decision gates in [§8 and §9 of the visual editor spec](../../SPEC-visual-editor.md). Passing a focused test demonstrates that behavior in its fixture. Each rollout gate needs separate evidence per format.

## LaTeX support cutoff policy

Prioritize direct editing of prose, common styles, citations, captions, theorem bodies, list items and literal table cells. Complex structures such as long tables and subfigures merit structured editing when each edit maps to an unambiguous native range. Keep the surrounding package options intact.

Stop at macro execution, generated content and arbitrary drawing or layout programs. Examples include delimited macro definitions, `\edef`, `\foreach` and TikZ. Keep declarations and comments out of prose. For visible objects, show a compiler rendering when it maps reliably to the object, with a single-click wrapped source editor. Otherwise keep a wrapped source fallback. Never write generated output back as source.

This is the target policy. Continue checking every inventory example for exact round trips and edits on either side. Require focused edit, undo and reparse evidence before claiming direct support. Record broken fallback, lost source and mapping errors as failures at every priority.

## Evidence so far

- The combined syntax expansion passed 3,464 editor tests, 18,315 inventory edit checks, five preview snapshots and web type checking. All 3,305 examples and variants parsed and round-tripped exactly. The edit suite used no known-gap exemptions. Example-list markers in Markdown and Quarto remain source objects without generated numbers. A wrapped citation and a citation inside a table cell retain their original source boundaries when adjacent text changes.
- The 2,116 registered edit fixtures span all 293 P0, 641 P1, 773 P2 and 409 P3 records. Registration alone does not establish direct editing or visual fidelity. Typst tables with generated rows retain whole-table source editing. Literal table cells, including styled and footer cells, have direct edit checks. Direct typing in Quarto captions and subcaption lists has planner and [browser coverage](cells-browser-cases.mjs). [Option and source tests](caption-options.test.mjs) also exercise the corresponding source controls.

- A Chromium long-session run at application revision `48f0bce15` completed 360 edits, full undo and full redo in each of the four formats. Exact source checkpoints passed throughout. Dispatch p95 was 8.3 ms (LaTeX), 7.6 ms (Typst), 7.1 ms (Markdown) and 7.1 ms (Quarto). Approximate input-to-paint p95 was 35.1, 35.6, 35.3 and 35.8 ms respectively. DOM node count stayed at 1,662 in every sampled checkpoint and after complete undo/redo. Heap samples varied substantially, so this run does not establish a heap bound. This is one Chromium workload and does not validate physical devices or other browsers.

- On application revision `f8630fe96`, the signed-in two-client Reader tests passed for LaTeX, Typst, Markdown and Quarto. The [preview tests](reader-sync.mjs) checked exact persisted source after edits and undo in Source and Visual modes, plus forward and inverse jumps after recompilation. The [review tests](review-gap-browser.mjs) checked that a comment stayed on its passage after a collaborator inserted a paragraph above it. Commit `916e46132` records these tests. The fixtures cover short online sessions.

- The standalone ProseMirror test suite covers parsing, native source round trips, mapping and transaction planning, comments, structures, lists, tables, styles, Typst equations and snapshots. The suite is listed in [`tools/pm/package.json`](package.json), with focused cases such as [`planner.test.mjs`](planner.test.mjs), [`fidelity.test.mjs`](fidelity.test.mjs), and [`snapshot.test.mjs`](snapshot.test.mjs). The planner file contains an optional seeded sequence test. The default suite skips it.
- The integrated [ProseMirror browser test](../../web/tests/browser/prosemirror-browser.mjs) exercises the four primary formats, including Visual and Source switching, edits, undo, comments, review, navigation, tables, cells and two-client behavior through its imported browser cases.
- With the application code at `fc6985205`, the real-server, signed-in Reader test passed for LaTeX, Typst, Markdown and Quarto with a local pinned compiler mirror and disposable PostgreSQL. It covers comment and reply attribution, highlight removal and chosen colors across two clients, tracked edits, clean view, preview updates and persisted snapshots. A suggest-only client also edited a list item, undid it while preserving a nearby remote edit, and submitted a new suggestion for acceptance. See [`visual-review-browser.mjs`](../../web/tests/e2e/visual-review-browser.mjs), [`reader-review.mjs`](reader-review.mjs), and [`reader-tracking.mjs`](reader-tracking.mjs).

- The full signed-in two-client Chromium review flow passed in all four formats using application binary `07d46ab08` with tests through `730168a75`. The remote-anchor case duplicates the commented passage elsewhere, deletes the original, and confirms neither client reattaches the old anchor to the duplicate. The comment shows as unresolved or removed, persisted source reflects the deletion, and undo restores the exact prior source. Cross-client resolve/reopen state also converges and survives the peer's Source/Visual switches. With the application at `0a1e46ee7`, [the adjacent deletion case](review-adjacent.mjs) also passed in all four formats. Both clients retained the pending insertions and reported the comment on a pending deletion. The persisted source lost only the selected sentence. See [`review-gap-browser.mjs`](review-gap-browser.mjs), [`reader-peer.mjs`](reader-peer.mjs), and [`visual-review-browser.mjs`](../../web/tests/e2e/visual-review-browser.mjs).

- On application revision `77e81f83f`, the signed-in [`visual-review-browser.mjs`](../../web/tests/e2e/visual-review-browser.mjs) flow passed for LaTeX, Typst, Markdown and Quarto, covering review, tracking, remote deletion, preview updates and hidden comments. Chromium CDP composition cancellation and nested blank-paragraph cases also passed.

- Focused Chromium interaction checks on integration revision `b83693f9e` passed equation-dialog cancellation and Tab navigation between table cells, with the figure change still in draft. The checks cover those interactions only.

- The clean section 8 benchmark at application revision `480142930` completed all 24 format/workload pairs, with five warm trials of 20 keys per pair. Across the pairs, the maximum dispatch median was 5.8 ms, worst dispatch p95 was 14.7 ms, maximum paint-proxy p95 was 41.6 ms, and measured geometry shift was 0 px. The [saved log](benchmarks/480142930.txt) records the run on an AMD Ryzen AI 7 PRO 450 with headless Chromium 157.0.8103.78. A separate synthetic keydown-to-keyup measurement in the book fixture had p95 values of 21.3 ms (LaTeX), 20.8 ms (Typst), 17.8 ms (Markdown), and 21.3 ms (Quarto). This interval includes Playwright delay. This benchmark does not establish the full performance gate.

- The clean section 8 benchmark at application revision `98b6c1954` completed the same 24 format/workload pairs and five 20-key warm trials per pair. Against `480142930`, maximum dispatch median fell from 5.8 to 4.9 ms, worst dispatch p95 from 14.7 to 7.7 ms, and maximum paint-proxy p95 from 41.6 to 37.9 ms. Measured geometry shift remained 0 px. All 24 records reported `ok`. The [saved log](benchmarks/98b6c1954.txt) records the same AMD Ryzen AI 7 PRO 450 and headless Chromium 157.0.8103.78. Per-workload sources are identified by SHA-256 in the log metadata. The paint measurement remains an approximation, and this run does not establish the full performance gate.

Immediate Home after clicking a document title, Control+Home from a later paragraph and Home on a wrapped visual line passed in Chromium, Firefox and WebKit. The initial failure came from ProseMirror’s 200 ms focus-reset guard. The editor clears the internal focus timestamp on explicit Home or End navigation. Rerun `LIBREPAPER_PM_TEMPLATE_PROSE=1 node tools/pm/platforms.mjs` when updating prosemirror-view.

At `1298b9c66` the signed-in Reader scenarios passed in Chromium for LaTeX, Typst, Markdown and Quarto, including both modes of linked navigation, compact layout, peer writing, hidden comments, review anchors, tracking and suggestions. LaTeX and Typst also exercised included-file navigation. The stale-click check ran separately against the same server build. The focused template and immediate Home cases passed in Chromium, Firefox and WebKit. The editor suite passed 3,492 tests, with the seeded test run separately (40,000 sequences), and all 18,315 inventory checks passed.

### Unicode editing and remote history

At `80852b7d2`, `cd tools/pm && PM_SEQUENCE_COUNT=10000 bun run test` passed 3,587 tests with none skipped. The [seeded test](planner.test.mjs) ran 10,000 sequences per format. Each seed starts at `0x5eed + format.length * 977`. Each sequence combines a local replacement or deletion, a simulated remote insertion, deletion or replacement, local undo, a second disjoint remote replacement and local redo. The source oracle uses the original text and independently chosen offsets. Each stage checks exact bytes, fresh serialization and semantic agreement with the live tree. Cases include repeated targets, nested lists, marks, hidden comments, malformed syntax, combining marks, joined emoji, flags and bidirectional text.

Separately, all 18,315 inventory edit checks passed. Of 6,610 possible adjacent probes across 3,305 examples, 6,607 were exact. The harness marks both sides of `latex.structure.begin-document` and the trailing side of `latex.structure.end-document-trailing-text` unavailable. All examples round-tripped exactly.

The full Chromium editor suite passed. Chromium, Firefox and WebKit also passed focused [search](unicode-search-browser.mjs), [Vim](unicode-vim-browser.mjs) and [mode switch](unicode-landing-browser.mjs) cases in all four formats. Searching after a dotted capital I selects the original word. A partial match in a decomposed accent or a joined emoji selects the whole character. Mode switches preserve the intended paragraph, range direction and undo history when the source endpoint falls inside a grapheme. Snapping applies to caret recovery only. The native edit map still rejects those interior positions.

- On application revision `88d7ec38b`, the [two-editor test](concurrent-peer.mjs) passed in Chromium, Firefox and WebKit for all four formats. With `LIBREPAPER_PM_CONCURRENT_PEER=1`, the browser runner buffers updates in both directions until both writers have edited their own copies. Same-position and disjoint insertions converged in both native documents and both Visual views. Each writer could undo and redo independently.
- In the [signed-in Chromium test](writing-simultaneous.mjs), two Visual writers inserted different words at the same offset while incoming document updates waited at each WebSocket. Both local documents and the server snapshot converged to one of the two legal orders. The first undo left the other writer’s word intact and the second restored the exact original file. All four formats passed. The [Chromium composition test](ime-browser-cases.mjs) also verified that recovery retained the completed Japanese text after deleting its anchor remotely, editing elsewhere and undoing that edit.

### Typing with one active comment

On the Markdown book workload, reusing an exact source snapshot for review marks reduced median main-thread work from 137.45 ms at `3ad3b8abb` to 10.5 ms at `f6ba5d6e9`. The 95th percentile fell from 156.5 to 15.5 ms. Median time to the second animation frame fell from 137.85 to 29.2 ms. The median still exceeds the 8 ms target.

The [paired Chromium samples](benchmarks/f6ba5d6e9-comment.jsonl) use [startHost](comparison-host.mjs) with `{ comment: true }` on both revisions. Each trial used a new 1280 × 900 page, the Markdown `book-sized` source and [runTrial](comparison-trial.mjs) with ten warmup keys and twenty measured keys. Five pairs alternated execution order. The comment on “Stable” remained attached after undo and redo in every trial. Exact source checks passed and both sampled shifts were zero. This measures one comment on a plain manuscript. It does not cover dense tracked changes or multiple simultaneous collaborators.

The full Chromium Visual suite, both Quarto result and stale-cell unit files, type checks and 3,600 ProseMirror tests including 40,000 seeded sequences passed on this application revision.

### Styled typing and sentence punctuation

The [style workload](workload-styles.mjs) exercises book-length documents with one comment, verifies exact source after every key, and checks undo, redo and comment text. Run `MIRROR=/path/to/wasm-latex/mirror node tools/pm/workload-styles.mjs --trials 1` for this diagnostic. Each case used ten warmup and twenty measured keys. The punctuation sequence repeats `a, b. ` including the final space.

Comparing [Markdown before](benchmarks/d9b206a70-styles.jsonl) and [all four formats after](benchmarks/5147fee67-styles.jsonl), Markdown median main-thread work inside bold fell from 71.8 to 9.2 ms. The punctuation sequence’s p95 fell from 80.4 to 9.8 ms. The final twelve cases recorded no sampled scroll or block shift. These single trials do not establish the performance gate. A separate eight-key diagnostic with 100 fixed comments on the Markdown book still took 15.9–19.9 ms per key.

At `5147fee67`, 3,665 ProseMirror tests passed with 40,000 seeded sequences. Type checks and the full Chromium Visual test passed. The new snapshot tests compare several interior edits in bold and italic words to fresh parses and position maps in all four formats. Complex nested marks and ambiguous punctuation retain the conservative path.

### Dense review and comment positions

Before `1b5392266`, inserting “Reviewer ” before “Editable” in the [two-session test](peers-browser-cases.mjs) moved the comment onto “Reviewer” on both clients in every format. Checking only that the underline existed missed this. The test now checks the exact comment and highlight text after tracked edits, undo and restoring annotations. It passed in Chromium, Firefox and WebKit. The full Chromium Visual test and the signed-in Reader review, tracking, suggestion and preview scenarios passed in all four formats. The focused unit tests and type checks passed.

The [100-comment diagnostic](benchmarks/1b5392266-comments.jsonl) uses `MIRROR=/path/to/wasm-latex/mirror node tools/pm/workload-styles.mjs --comments 100 --trials 1`. Each trial installs annotations once. One covers “Stable” before the edit and 99 cover specific occurrences of “repeated” across the book. Outside timed samples the test checks all 100 texts and positions after every insertion, undo and redo. All twelve cases passed without sampled geometry shifts. Median main-thread work varied from 11.1 to 13.0 ms across cases. The highest p95 was 18.1 ms. This remains above budget. The fixture exercises the mounted editor with supplied ranges and does not measure the cost of resolving 100 threads in the Reader.

### Typing with hidden source comments

On three Markdown book inputs with matching SHA-256 hashes, median synchronous dispatch time went from 14.8 to 9.6 ms for plain text, 74.0 to 9.6 ms for bold and 16.0 to 9.5 ms for punctuation. Compare the [baseline](benchmarks/0afa048a6-hidden-md.jsonl) and [updated run](benchmarks/ede4bde99-hidden-md.jsonl). The editor reuses the projected position map for verified literal insertions in blocks away from hidden spans.

The [four-format run](benchmarks/ede4bde99-hidden.jsonl) adds a multiline HTML comment containing a fence in Markdown and Quarto. Before `ede4bde99`, that fence could expose later comments. Run `node tools/pm/workload-styles.mjs --trials 1 --hidden-comments` with the mirror configured. All twelve cases kept the comment hidden, preserved the review anchor and passed source and history checks. Measured scroll shift was zero. Each case used ten warmup keys and twenty measured keys in one Chromium trial. Medians of 9.1–10.3 ms remain above the 8 ms target.

## Open gates

- The [seeded planner run](planner.test.mjs) covers disjoint remote edits in ProseMirror history. The separate same-position tests above cover insertions. They do not establish convergence for arbitrary overlapping replacements.
- Extended writing sessions, additional input methods and operating systems, physical mobile devices, varied keyboard layouts and broader desktop and screen-reader coverage remain open. The paired Chromium run covers synthetic typing on one machine. Typst book parity, broader workloads and author preference remain open.
- The performance harness measures synchronous `docChanged` dispatch work. Additional main-thread key-event work falls outside that window. The interval from `beforeinput` to the second animation frame approximates paint latency. Display presentation time remains unmeasured. The RAF geometry sample covers the measured scroller and one unaffected paragraph in this Chromium run. `performance.memory` is Chromium-specific when available.
- Per-format opt-in, rollback and default-selection decisions remain open until every hard gate in [§8](../../SPEC-visual-editor.md) has evidence.

## Additional cross-browser and corpus evidence

The integrated browser suite passed with application commit `aeb661923` in Chromium, Firefox and WebKit, including the held-out writing fixtures. Only Chromium ran the CDP composition test. WebKit verified plain text through the keyboard copy event because the browser disallowed reading the system clipboard. Native-source clipboard reads were checked in Chromium and Firefox.

Run the strict inventory report from the repository root. Use `--json` for individual cases and `--names` for extracted name details.

```sh
bun tools/pm/inventory-coverage.mjs
```

The report checks schema validity, exact round trips and edits to adjacent prose across the inventory. Dedicated fixtures exercise typing, hidden markup, source edits, deletion, undo by reversal and reparsing. Name matches measure inventory overlap only. Rendering and representative manuscript coverage require separate checks.

- The opt-in platform smoke cases passed for all four formats in Chromium, Firefox and WebKit. They exercised keyboard edits and undo with exact native-source checks, keyboard focus, source-overlay Escape restoration, and a keyboard edit after synthetic composition events. Composition events were dispatched synthetically. The separate Linux trial below uses a real input method. Run `node tools/pm/platforms.mjs` with Chromium and the Playwright Firefox and WebKit binaries installed. The Linux WebKitGTK 2.54.2 MiniBrowser also passed native key input, undo and focus checks in Xvfb. Run `LIBREPAPER_PM_NATIVE_WEBKIT=1 node web/tests/browser/prosemirror-browser.mjs` with WebKitWebDriver on port 4444 or specify `WEBKIT_WEBDRIVER_URL`. The desktop application shell remains untested.
- Chromium touch emulation at 390 × 844 passed editing, undo, overflow and source dialog checks. The Chromium interaction-stability run passed its heading and figure overlay edits and Vim navigation cases across all four formats. Reproduce with `LIBREPAPER_PM_INTERACTIONS=1 node web/tests/browser/prosemirror-browser.mjs`.
- Performance report `39bbe758c` includes 24 format/workload records, five trials each, with zero gate violations. Synchronous dispatch medians ranged from 0.5 ms to 5.9 ms. Dispatch p95 values ranged up to 15.5 ms. Estimated second-frame paint p95 ranged from 30.8 ms to 42.2 ms, with zero measured geometry movement. The paint estimate is not display presentation time. Two book-sized trial p95 notes exceeded 16 ms individually, while aggregate records had no violations. Reproduce with `LIBREPAPER_PM_PERF=1 node web/tests/browser/prosemirror-browser.mjs` and pass the log to `tools/pm/performance-report.mjs`.
- At revision `b4863320a`, all 6,614 annotated single-character replacements in the LibrePaper tutorials passed across LaTeX (1,539), Markdown (1,711), Quarto (1,550) and Typst (1,814). These repository examples complement the external samples. They do not establish the independent 95% target.
- The annotated external-manuscript probe verified exact single-character replacements for LaTeX (1,856/1,856), Markdown (2,161/2,161), Typst (1,398/1,398) and Quarto (3,261/3,261). The LaTeX sample previously missed 589 characters inside `ltgexample`. [Tutorial example tests](latex-examples.test.mjs) cover editable prose and preservation of opaque listings. This sample is too small to establish general prose coverage.
- Two signed-in Chromium clients exercised [concurrent edits and independent undo](writing-peer.mjs) and [remote deletion during composition](writing-ime.mjs) in all four formats. Chromium’s composition API supplied Japanese input. The Linux native input trial below uses an in-process Loro peer. Combining it with two signed-in clients remains open. [Writing sessions](writing-session.mjs) also cover native LaTeX and Typst projects from both starting modes, including caption undo after an equation edit.

The [annotation manifest](manuscript-spans.json) records upstream revisions, licenses and SHA-256 digests. The probe counts Unicode code points on the annotated lines, including spaces and excluding line endings. It requires matching visual text and an exact source replacement for each character. The samples omit markup-heavy lines and cover one external file per format. These results leave the independent 95% gate open.

The [expanded sample](manuscript-expanded.json) adds a second document per format and includes prose inside markup. Independent agent annotators selected the ranges from source without editor output. The second documents were held out during initial development. They come from the same upstream projects, so this measures a narrow sample. It does not replace independent human annotation or establish representative coverage.

Baseline at `fc41ebdf7`, before adapting the editor to this sample. Counts are exact replacements over annotated code points. The manifest SHA-256 is `260b19b52796326185c0e9ea85cda214ade40b5739d44dd773d49be4bac84403`.

| Format | Development | Held out | Pooled | Worst document |
| --- | --- | --- | --- | --- |
| LaTeX | scientific-thesis-template.tex 4,574/5,182 | evaluation.tex 1,938/2,096 | 6,512/7,278 (89.5%) | scientific-thesis-template.tex (88.3%) |
| Markdown | book.md 5,752/5,752 | generics.md 4,878/4,878 | 10,630/10,630 (100%) | Both (100%) |
| Quarto | r4ds.qmd 9,068/9,920 | missing-values.qmd 8,037/8,221 | 17,105/18,141 (94.3%) | r4ds.qmd (91.4%) |
| Typst | packages.typ 2,793/3,059 | apa.typ 1,865/3,603 | 4,658/6,662 (69.9%) | apa.typ (51.8%) |

With editable Quarto figure descriptions and Typst bracket titles and multiline abstracts, the same annotations yielded the following results. The held-out scores show transfer to another file from each project. No ranges changed after the baseline.

| Format | Development | Held out | Pooled | Worst document |
| --- | --- | --- | --- | --- |
| LaTeX | 4,574/5,182 | 1,938/2,096 | 6,512/7,278 (89.5%) | scientific-thesis-template.tex (88.3%) |
| Markdown | 5,752/5,752 | 4,878/4,878 | 10,630/10,630 (100%) | Both (100%) |
| Quarto | 9,904/9,920 | 8,037/8,221 | 17,941/18,141 (98.9%) | missing-values.qmd (97.8%) |
| Typst | 2,856/3,059 | 2,921/3,603 | 5,777/6,662 (86.7%) | apa.typ (81.1%) |

Allowing the caption before or after a literal Typst table and recognizing bounded row styles brought packages.typ to 3,001/3,059 (98.1%). The held-out apa.typ remained the worst at 2,921/3,603 (81.1%). Together they reached 5,922/6,662 (88.9%). The editor retains the styling functions in source without evaluating them.

With literal author names in brackets and index terms in quoted tuples, packages.typ reached 3,053/3,059 (99.8%). The held-out apa.typ stayed at 2,921/3,603 (81.1%), the worst of the pair. Pooled Typst coverage was 5,974/6,662 (89.7%). The other three scores stayed unchanged. The Chromium template test covers punctuation in both forms, followed by changes in the caption, table header, body cells and following prose.

At `2959d57a1`, editing emphasis inside LaTeX link labels added 24 successful replacements in scientific-thesis-template.tex (4,598/5,182, 88.7%). The held-out score remained 1,938/2,096, for 6,536/7,278 (89.8%) pooled. The other three formats stayed unchanged. Chromium, Firefox and WebKit covered edits in styled labels and literal Typst template metadata, including unmatched punctuation followed by body edits and undo.

The manifest records inclusive line windows and exclusions. Annotations include literal text inside custom LaTeX review commands, table labels, abstracts, captions and Quarto figure descriptions. Source comments are excluded. Some template-specific commands intentionally remain protected, and their annotated text counts as missed. The JSON report counts top-level ProseMirror blocks and non-text atoms throughout each full document. Failure lines are one-based, offsets and columns are zero-based UTF-16. Each probe starts from the original document.

Run from the repository root with a fresh directory for the external inputs.

```sh
export CORPUS=$(mktemp -d)
node --input-type=module <<'JS'
import fs from "node:fs";
for (const {file,url} of JSON.parse(fs.readFileSync("tools/pm/manuscript-expanded.json", "utf8"))) {
  const response = await fetch(url);
  if (!response.ok) throw Error(url);
  fs.writeFileSync(process.env.CORPUS + "/" + file, new Uint8Array(await response.arrayBuffer()));
}
JS
node tools/pm/manuscript-coverage.mjs "$CORPUS"
node tools/pm/manuscript-coverage.mjs "$CORPUS" tools/pm/manuscript-expanded.json --json > "$CORPUS/report.json"
node tools/pm/manuscript-coverage.mjs . tools/pm/tutorial-spans.json
node tools/pm/tutorial-coverage.mjs
node tools/pm/performance-report.mjs /path/to/saved-browser-log
```

## Native Japanese input and accessibility

Run `tools/pm/native-ime-x11.sh` with Chromium, Xvfb, xauth, xdotool, Openbox, dbus-run-session, dconf and IBus with Anthy available on PATH. The launcher creates a private display, session bus, home and input settings. GTK uses the XIM bridge to IBus. Use the launcher so keystrokes stay inside this display.

The Linux Chromium 157 trial used IBus 1.5.33 and Anthy 1.5.17. In each of the four formats the test types `kana` through X11, waits for trusted Japanese composition input, then commits かな or cancels. It checks the exact source after follow-up input and undo, peer insertions before and after commit, and recovery of local text when a simulated peer deletes the target. Chromium can report an untrusted final composition-end event on XIM. The test checks trusted composing input and verifies the final event payload and file independently. Physical keyboards, candidate conversion, mobile systems and Wayland need separate trials.

Two early attempts timed out waiting for a Quarto commit. One trace ended before any composition-end event. With 90 ms spacing for the native keys and an explicit wait for trusted composing input, three consecutive runs passed in all four formats. The cause of the missed event has not been isolated.

The Chromium accessibility check in [reading-order.mjs](reading-order.mjs) inspects inline and display equations in the accessibility tree. Each keeps its localized action name and exposes its expression as a description without source comments. The test also checks heading order and a single caption. The Linux speech check below covers simple addition. Complex notation and interactive editing still need evaluation.

## Linux desktop and screen-reader trials

The three X11 launchers share a temporary display, home and D-Bus setup. Each invocation starts a separate session. The desktop and screen-reader checks use the same X11 dependencies as the native input check, without requiring IBus or Anthy.

- Run `tools/pm/desktop-linux-x11.sh` with the debug Tauri and CLI binaries built, or set `LIBREPAPER_PM_DESKTOP_BIN` and `LIBREPAPER_BIN` to the executables. The real Linux Tauri shell loads the editor harness from a loopback server. In LaTeX, Typst, Markdown and Quarto a trusted native keystroke beside a hidden comment preserved headings, adjacent bold text, exact source and focus. Undo restored the source. The first trial exposed a rejected edit immediately before a LaTeX comment followed by bold text. [Regression tests](comment-mark-edge.test.mjs) cover plain and styled insertion at that boundary.
- Run `tools/pm/orca-x11.sh` with Chromium, Orca, gdbus, at-spi2-registryd, speech-dispatcher and sd_dummy on PATH. The accessibility bus service must be discoverable through XDG_DATA_DIRS. Orca 50.3 with Chromium 157 delivered three paragraphs in order in all four formats with Ctrl+Home and Ctrl+Down. Its speech log contained no hidden comment text and traversal preserved the source. Speech Dispatcher uses a dummy output module. This checks the words Orca requests, without assessing audio quality.
- Run `LIBREPAPER_PM_ORCA_MATH=1 tools/pm/orca-x11.sh` to include native Tab navigation to inline and display math. In LaTeX, Typst, Markdown and Quarto, Orca announced “Edit equation”, “button” and the expressions `x + 7` and `z + 9`. The hidden comment inside the display formula stayed silent. The check compares the source before and after each focus change. One subsequent run with several other tests active missed the Quarto display readout even though the formula received focus. The harness now pauses between Tab presses, flushes the private speech log line by line and checks the complete expression, including the operator. Paragraph checks use a separate response window per key so a focus announcement before Ctrl+Home cannot stand in for the next paragraph. Rapid traversal remains unverified.
- Plain Down sometimes reached the last paragraph without Orca announcing it. The debug log showed a caret event for that paragraph that Orca ignored because it considered the focus document different. The cause remains open. These short trials do not establish usability over a writing session or screen-reader handling of complex equations, tables and dialogs.

## Local Chromium measurements

On the clean application revision `d44af0c53`, Chromium 157 on Linux (Ryzen AI 7 PRO 450) passed all 24 format and workload combinations across five trials each. The highest dispatch median was 5.1 ms and the highest dispatch p95 was 8.5 ms. The highest p95 to the second animation frame was 39.4 ms. Sampled scroll and paragraph movement stayed at 0 CSS pixels. Both default and interaction browser suites passed, including Japanese input via the Chromium debugging protocol in plain and aligned grid tables, styled footnote removal and undo, and source-dialog edits to Quarto captions and Markdown metadata.

[Dispatch results](dispatch-results.csv) include all 24 format and workload pairs per revision, recorded on an AMD Ryzen AI 7 PRO 450 with headless Chromium 157.0.8103.78. Each pair received five trials of 20 identical letter insertions at a fixed word boundary. This intentionally exercises repeated characters. The synthetic 1,531-line fixture differs from the historical manuscript that timed out. These local runs leave the reference-machine comparison open.

| Workload | Format | Baseline median (ms) | Latest median (ms) | Latest p95 (ms) |
| --- | --- | ---: | ---: | ---: |
| book-sized | latex | 39.5 | 3.8 | 15.5 |
| book-sized | typst | 37.5 | 5.9 | 14.5 |
| book-sized | markdown | 35.7 | 2.8 | 13.8 |
| book-sized | quarto | 39.9 | 3.2 | 12.6 |
| large-paper-100k | latex | 4.8 | 1.6 | 2.5 |
| large-paper-100k | typst | 3.7 | 1.4 | 1.8 |
| large-paper-100k | markdown | 15.6 | 0.6 | 1.2 |
| large-paper-100k | quarto | 16.9 | 0.6 | 1.2 |
| long-chapter-1531 | latex | 30.9 | 2.4 | 3.2 |
| long-chapter-1531 | typst | 30.6 | 2.7 | 5 |
| long-chapter-1531 | markdown | 30.2 | 0.9 | 1.6 |
| long-chapter-1531 | quarto | 31.7 | 0.9 | 1.5 |

The baseline used the editor measured by `7a6cd3210`. Revision `b6206857d` advanced the native map after eligible word edits. Revision `9a0a840e0` also suspended hidden Markdown and Quarto parsing. All latest median dispatch times fell below 8 ms. At `39bbe758c` the Typst book p95 was 14.5 ms. The editor still shifts later map entries and falls back to full mapping for projected comments. The fixed typing fixture does not measure entering spaces or markup.

A separate Typst book run at `05a93d8f1` measured 100 edits in five warm trials in Chromium. Synchronous dispatch took 6.0 ms at the median and 14.6 ms at p95. Two individual trials exceeded 16 ms at p95. The estimated input-to-paint p95 was 42.9 ms. The first trial showed zero change in scroll position and target geometry across 48 sampled frames. This single workload leaves the broader latency gate open.

Cold mount ends when the ProseMirror view becomes available. Each large paste inserts 16,000 characters. Remote burst time includes creating and importing 20 peer snapshots, so it also measures test setup. Heap values are sampled during each workload and include memory left in the browser from earlier workloads. The geometry probe covers the first warm trial only. For a separate [late-layout check](late-layout-browser.mjs), run `LIBREPAPER_PM_LATE_LAYOUT=1 node web/tests/browser/prosemirror-browser.mjs`. Chromium, Firefox and WebKit passed on the editor from `da661e8ac`. The test holds back an SVG response and introduces a local Source Serif font after scrolling in each primary format. It also delays the cold Typst compiler download until the reading position settles. Each of the nine scenarios requires an upstream height change greater than one CSS pixel, retention of the same visible paragraph within one pixel on each sampled frame, and exact source preservation. Firefox and WebKit used the Playwright 1.66.0 Linux container. These fixtures cover one visible paragraph and a Typst compiler result. Add `MIRROR=/path/to/mirror` to gate a real LaTeXML release download too. All ten cases passed in all three engines with that setting. The LaTeX fixture expands a custom command to longer prose.

### Paired Chromium typing comparison

The [driver](comparison.mjs) builds the real Editor from two prepared worktrees. Both need installed dependencies, generated Paraglide messages, the pinned Loro binding and matching compiler assets. Supply a local LaTeX mirror. From the integration worktree run

```sh
MIRROR=/path/to/mirror PM_COMPARE_TIMEOUT_MS=45000 node tools/pm/comparison.mjs /absolute/path/to/legacy > /tmp/paired.jsonl
node tools/pm/comparison-report.mjs /tmp/paired.jsonl
```

The default run uses all four formats and six synthetic documents. Each pair uses identical source, local collaboration sessions and a 1280 × 900 viewport. The legacy editor width compensates for its gutter. Each trial starts a fresh browser, mounts the editor, waits for fonts and two animation frames, and selects the same native offset. Cold mount excludes page navigation and does not wait for all asynchronous compiler results. Order alternates across five pairs. Each trial inserts ten warm-up letters and twenty measured letters using Chromium's input protocol. The harness checks the entire source after every letter and verifies the exact stream through undo and redo. It permits different undo grouping.

The work estimate adds two elapsed intervals, from capture of `beforeinput` to the next message task and from the first animation frame to its next message task. Overlap counts once. Scheduling delays can enter the estimate, and work after these intervals can escape it. Paint latency is approximated by time to the second animation frame. Neither metric measures actual display presentation or isolates CPU time. The [report](comparison-report.mjs) pools 100 warm samples per editor and case and uses nearest-rank percentiles. It rejects missing pairs, failed history checks, changed source digests, differing browser versions, incompatible typography and movement over one pixel at the sampled checkpoints.

This comparison covers typing near the beginning of a document. It does not establish equivalence of offscreen rendering, final equation rendering, editing near the end, paste, collaboration or author preference.

The [recorded run](benchmarks/da661e8ac-paired.jsonl) compared legacy `186b37966` with `da661e8ac` on Linux, Ryzen AI 7 PRO 450, Chromium 157.0.8103.78. Both worktrees were clean for measured paths. The legacy Typst book exceeded the 45-second trial budget five times and required forced cleanup. The overall run therefore failed. To inspect the 23 complete cases, run `node tools/pm/comparison-report.mjs --diagnostics tools/pm/benchmarks/da661e8ac-paired.jsonl`. It returns a failing exit code and suppresses timings for the incomplete pair.

The initial driver supplied the mirror root to LaTeX. Use the [corrected LaTeX run](benchmarks/ade2e550d-latex.jsonl) for all six LaTeX cases reported below. It used the pinned release URL and the same application code, browser, machine, sources and parameters. All 60 trials passed the strict report. Both runs predate the change that skips empty preview requests.

ProseMirror had lower estimated median work in 21 of 23 comparable cases. Exceptions were the LaTeX short article (4.1 vs 3.9 ms) and LaTeX equations (10.8 vs 6.8 ms). On the synthetic 1,531-line LaTeX chapter the medians were 5.8 and 7.1 ms respectively. The original manuscript timeout remains unresolved.

All 120 ProseMirror trials preserved source and history with zero sampled movement. The highest paired ProseMirror paint proxy p95 was 31 ms. These seven ProseMirror cases missed the 8 ms median work target. Typst book numbers below are standalone measurements from the five completed ProseMirror trials.

| Case | Median work estimate (ms) | p95 (ms) |
| --- | ---: | ---: |
| LaTeX book | 11.5 | 15.9 |
| Typst book | 13.0 | 17.1 |
| Markdown book | 10.4 | 14.3 |
| Quarto book | 10.4 | 14.0 |
| LaTeX equations | 10.8 | 15.6 |
| Markdown equations | 10.0 | 13.7 |
| Quarto equations | 10.0 | 14.3 |

### Display equation follow-up

The [300-equation rerun](benchmarks/7f1792ba0-equations.jsonl) on `7f1792ba0` used the pinned release and the same paired protocol. Reproduce with `PM_COMPARE_WORKLOADS=hundreds-equations` and the mirror setting above. All 40 trials passed the strict checks. Chromium traces on the Markdown workload had attributed about 2 ms per letter to painting. Isolating paint to each equation’s scrollable box brought that part to about 0.4 ms in diagnostic runs. The paired measurements below also include the preview and proofing changes between revisions.

| Format | Legacy median (ms) | PM median (ms) | PM p95 (ms) | PM paint proxy p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| LaTeX | 6.8 | 9.1 | 12.9 | 30.3 |
| Typst | 11.4 | 7.0 | 9.4 | 30.8 |
| Markdown | 10.7 | 8.4 | 11.8 | 30.4 |
| Quarto | 12.7 | 8.3 | 11.9 | 30.1 |

Only Typst passed the 8 ms median target in this workload. The following book trials include those changes.

### Book typing with a longer trial budget

The [baseline](benchmarks/ef7010d4d-book.jsonl) and [source reuse run](benchmarks/2959d57a1-book.jsonl) used `PM_COMPARE_WORKLOADS=book-sized PM_COMPARE_TIMEOUT_MS=120000` with the pinned mirror above. The longer budget let legacy Typst complete. Both runs passed the strict comparison report for all 40 trials each. Each format and variant has five trials with 20 warm samples apiece. Times are in milliseconds per letter. Work and paint are estimates.

| Format | Legacy median in second run | PM median before | PM median after | PM p95 after | PM paint p95 after |
|---|---:|---:|---:|---:|---:|
| LaTeX | 25.0 | 11.3 | 11.1 | 15.8 | 30.1 |
| Typst | 613.6 | 13.2 | 12.9 | 17.4 | 30.4 |
| Markdown | 85.1 | 10.5 | 10.2 | 13.5 | 30.4 |
| Quarto | 97.5 | 10.5 | 10.3 | 13.9 | 30.4 |

Reusing the immutable CodeMirror document string avoids repeated conversions during validation. The median differences are small and the second revision also includes parser changes, so these runs cannot establish a causal speedup. All formats missed the 8 ms median target. Typst also missed 16 ms at p95. All four met the 50 ms paint target with zero sampled block movement.

### Hidden Typst parser

A [focused Chromium comparison](benchmarks/e320c2baf-typst-book.json) used the ProseMirror host and `runTrial` with the same synthetic Typst book before and after suspending the hidden CodeMirror language. Each revision used one browser with five fresh pages at 1280 × 900, ten warmup letters and twenty measured letters per page. This diagnostic used sequential batches without the legacy editor. It supplements the paired runs above.

Median estimated work fell from 12.9 to 10.9 ms and p95 from 17.6 to 15.8 ms. The paint proxy p95 was 30.8 ms after the change. All ten trials preserved exact source, undo and redo with zero sampled scroll or block movement. The median still exceeds 8 ms. The integrated Chromium test also checks that undo stops at a mode switch in both directions and that Typst highlighting returns in Source, including on a cached file.

Run `LIBREPAPER_PM_MATH_LAYOUT=1 node web/tests/browser/prosemirror-browser.mjs` for [equation layout](math-layout-browser.mjs), or set `LIBREPAPER_PM_PROOFING=1` instead for [browser proofing preferences](proofing-browser.mjs). Each passed in all four formats on Chromium, Firefox and WebKit. The equation check compares tall fractions with containment disabled and enabled, reaches both ends of an overflowing expression, opens and cancels the overlay by keyboard and verifies that adjacent typing keeps the same rendering. The proofing check changes the setting without replacing the editor and exercises undo and redo. It covers native spellcheck. The separate Harper browser test exercises the source editor.

### Plain paragraph layout

The [book trials](benchmarks/bdf907bec-layout.jsonl) compare screen layout containment on plain text paragraphs with a CSS override disabling it. Each trial used the ProseMirror host, Chromium at 1280 × 900 and `runTrial` with ten warmup keys and twenty measured keys in a fresh page. The order alternated across five pairs per format. Typst and Markdown ran together, then LaTeX and Quarto with the pinned compiler mirror. The rule in `bdf907bec` applied to 4,802 paragraphs in each book. There was no paint containment on paragraphs.

| Format | Median off (ms) | Median on (ms) | Work p95 off (ms) | Work p95 on (ms) | Paint proxy p95 on (ms) |
|---|---:|---:|---:|---:|---:|
| LaTeX | 11.4 | 9.9 | 15.4 | 15.6 | 31.0 |
| Typst | 11.1 | 9.3 | 14.2 | 14.5 | 30.9 |
| Markdown | 10.4 | 9.3 | 15.3 | 14.9 | 30.9 |
| Quarto | 10.4 | 9.5 | 14.7 | 14.6 | 30.7 |

All 40 trials preserved source, undo and redo with zero sampled anchor or scroll shift. Median work improved in all four formats, but still exceeded 8 ms. The p95 estimates rose slightly in LaTeX and Typst. Both p95 targets passed in all formats.

The interaction suite passed in Chromium, Firefox and WebKit. Applying bold and undoing it on a short line switched containment off and on with at most one CSS pixel of anchor or scroll movement. Earlier Firefox and WebKit runs measured navigation while the Typst equation was still rendering. The settled interaction test now waits for MathML and fonts. A separate cold-render case holds back the compiler, then measures a real equation height change above the viewport. It passed in all three browsers, including the check that scroll compensation matches the height change within one pixel.

### Two-client Reader review

The signed-in Chromium deployment run with the application code in `bdf907bec` and tests from `6c7e49392` passed for all four formats. The additional cases check keyboard navigation between two comment threads, local undo and redo after restoring annotations while preserving the peer's attributed insertion and anchors, and suggested deletions inside list items. Both clients retained an unrelated edit during undo, redo, rejection and acceptance. A suggester can withdraw their own deletion and cannot accept it.

## Reproducing evidence

Run the standalone parser/planner suite from the repository root.

```sh
cd tools/pm
bun run test
```

Run the planner's seeded sequence test for 10,000 sequences in each of the four formats.

```sh
cd tools/pm
bun run test:planner:sequences
```

Run the integrated ProseMirror browser suite from the repository root (requires the web dependencies and Chromium).

```sh
node web/tests/browser/prosemirror-browser.mjs
```

Run the opt-in performance corpus through that same browser entry. The default is all four formats and six workloads. Filters accept comma-separated names. Each selected case records cold mount, five warm typing trials, a large paste, remote insert bursts, heap samples and RAF layout geometry. A timeout is reported as a failed measurement.

```sh
LIBREPAPER_PM_PERF=1 \
LIBREPAPER_PM_PERF_FORMATS=latex,typst \
LIBREPAPER_PM_PERF_WORKLOADS=short-article,large-paper-100k \
node web/tests/browser/prosemirror-browser.mjs
```

Other workload names are `long-chapter-1531`, `book-sized`, `citation-heavy`, and `hundreds-equations`. `LIBREPAPER_PM_PERF_TIMEOUT_MS` sets the per-phase timeout. `LIBREPAPER_PM_PERF_WARM_TRIALS` overrides the default five trials.

The first Chromium run on application code `f76fcb151` typed 576 characters across 48 paragraphs per format. Every checkpoint, complete undo and complete redo preserved the expected source, including mid-word undo boundaries. Sampled DOM counts stayed constant. This short automated workload does not establish memory stability or overnight reliability.

| Format | Synchronous dispatch median / p95 (ms) | Approximate input-to-paint p95 (ms) |
|---|---:|---:|
| LaTeX | 22.4 / 29.5 | 53.8 |
| Typst | 17.7 / 27.7 | 45.0 |
| Markdown | 20.3 / 28.1 | 50.4 |
| Quarto | 21.6 / 28.4 | 52.2 |

These dispatch samples include history replay. All four missed the latency targets on this workload.

Repeating the same sequence after broadening incremental updates for ordinary prose preserved source through all checkpoints and history replay. Dispatch medians improved, but p95 remained above the 16 ms target. These are single-run diagnostics on the development machine.

| Format | Synchronous dispatch median / p95 (ms) | Approximate input-to-paint p95 (ms) |
|---|---:|---:|
| LaTeX | 2.7 / 27.7 | 52.3 |
| Typst | 2.9 / 21.8 | 46.8 |
| Markdown | 1.6 / 23.7 | 49.9 |
| Quarto | 1.6 / 25.2 | 51.4 |

After extending incremental mapping to internal spaces and single word-final hyphens before whitespace, the same Chromium workload passed exact checkpoint, undo and redo comparisons in all four formats. One development-machine run met both latency targets. The measurement includes history replay and does not establish performance on other devices.

| Format | Synchronous dispatch median / p95 (ms) | Approximate input-to-paint p95 (ms) |
|---|---:|---:|
| LaTeX | 2.4 / 9.1 | 36.8 |
| Typst | 2.7 / 7.6 | 37.0 |
| Markdown | 1.4 / 7.3 | 35.7 |
| Quarto | 1.4 / 6.7 | 34.4 |

A Chromium run with 240 edits per format passed exact source and history checks. Each format retained the same DOM node count across 23 samples. Synchronous dispatch p95 ranged from 7.3 to 8.1 ms. These samples do not establish a long-term memory bound.

- A local long-session run on `98b6c1954` completed 360 edits in each format, with exact source checks and full undo and redo. Dispatch p95 ranged from 3.4 to 4.9 ms and approximate input-to-paint p95 from 34.3 to 34.6 ms. DOM counts stayed constant within each format. Heap samples do not establish a memory bound. The run reported a dirty working tree while the benchmark log was being added.

- The [signed-in trial scenario](../../web/tests/e2e/visual-trial-browser.mjs) passed with Markdown and Typst allowed. Both required explicit opt-in and supported switching back to Source, undo and reopening. LaTeX and Quarto stayed in Source with the switch hidden.

### Extended automated history run

At revision `93bcc3e6b`, Chromium 157.0.8103.78 on Linux x86-64 (Ryzen AI 7 PRO 450) typed 1,000 separate tokens per format into 1,531-paragraph chapters. Each format passed exact source checks after each edit, every twelfth edit's undo and redo, full undo and full redo. All 87 live DOM samples per format had the same element count within that format. Some other trials ran concurrently, so these timings describe this run only.

| Format | Dispatch median / p95 (ms) | Second-frame p95 (ms) | Sampled peak JS heap (MiB) |
|---|---:|---:|---:|
| LaTeX | 2.1 / 5.2 | 34.7 | 188.4 |
| Typst | 2.7 / 7.0 | 35.3 | 187.9 |
| Markdown | 1.4 / 4.4 | 35.3 | 201.2 |
| Quarto | 1.5 / 4.5 | 35.2 | 205.1 |

Dispatch samples include history operations. Occasional second-frame samples exceeded 100 ms. These generated sessions exercise the editor under load. The blinded author trials remain open.

### Closing an editor and changing sessions

Use `LIBREPAPER_PM_LONG_SESSION=1 LIBREPAPER_PM_LONG_SESSION_RETAINED_MEMORY=1 node web/tests/browser/prosemirror-browser.mjs` for the separate Chromium retention check. This mode pauses outside timed phases, requests two garbage collections per sample and uses a new debugger session per sample so the inspector can release its references. It records aggregate heap and DOM counts, then uses a weak reference to check whether a paragraph from the old editor is still alive three seconds after mounting another paper.

In a six-edit LaTeX reproduction, the closed chapter remained reachable through the Loro undo manager's callbacks. Chromium reported 3,154 detached nodes after switching papers. Releasing the manager on editor teardown reduced that count to one. With 48 edits, full undo and full redo in each of the four formats, the sampled paragraph was collected and Chromium reported one detached node in each case. This checks component teardown. Switching between files in an open project intentionally retains per-file state.

The [session-switch check](session-drafts-browser.mjs) failed before recovery drafts were scoped to the owning document. It passed in Chromium, Firefox and WebKit with the fix. The same editor opens a second document copied from the first, with the same file ID. Both drafts survive independently, including a draft reported during teardown. Discarding one leaves the other intact. Use `LIBREPAPER_PM_SESSION_DRAFTS=1 node web/tests/browser/prosemirror-browser.mjs` for this case alone.

For a repeatable long editing session across all four formats, use `LIBREPAPER_PM_LONG_SESSION=1`. Each format mounts a 1,531-paragraph chapter with one unique edit target per paragraph, makes 48 edits, checks exact native text after every edit, periodically checks undo/redo, then undoes and redoes the complete session. The report includes phase timings, dispatch and input-to-paint samples, heap samples when the browser exposes them, DOM node counts, and ProseMirror history depths when available. Set `LIBREPAPER_PM_LONG_SESSION_FORMATS` to a comma-separated format subset or `LIBREPAPER_PM_LONG_SESSION_OPERATIONS` to change the edit count. The fixture grows to provide at least 1,531 distinct paragraph targets. This is an opt-in diagnostic; heap availability varies by browser.

```sh
LIBREPAPER_PM_LONG_SESSION=1 node web/tests/browser/prosemirror-browser.mjs
```

The [stale-click regression](reader-stale.mjs) passed with a signed-in Reader in Source and Visual modes for all four formats. The test delays a real preview click, replaces its paragraph while leaving an identical one elsewhere, and delivers the old message. It checks the caret, scroll position, focus and saved source. A fresh click must then reach the surviving passage and leave keyboard focus in the preview. Before the fix the stale click moved the caret away from the last paragraph in Markdown Source and Typst Visual. The frame now identifies the render the user saw. The Reader checks its render and source revisions, and provisional cached pages have no verified source revision. Run the command below with `LIBREPAPER_PM_STALE_PREVIEW=1` to select this case alone.

The real-server Reader test needs a built server, Chromium, a disposable PostgreSQL database configured through `LIBREPAPER_TEST_POSTGRES_URL`, and a local pinned LaTeX mirror (or `MIRROR`).

```sh
LIBREPAPER_TEST_POSTGRES_URL=postgresql://postgres:password@127.0.0.1:5432/librepaper_test \
node web/tests/e2e/visual-review-browser.mjs /path/to/librepaper /path/to/wasm-latex-mirror
```

Replace the example URL and paths with a disposable database, built server binary and local mirror.

See [§9 of the spec](../../SPEC-visual-editor.md) for the staged delivery and rollback criteria. Update this status with recorded timings and per-format gate results as evidence becomes available.
