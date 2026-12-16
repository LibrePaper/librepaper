# Visual editing of native academic documents

**Status** — Design proposal for a gated prototype. No editor migration, dependency change, file format change or server change is approved by this document. The baseline is LibrePaper v0.0.102 (`9e77de1cb`).

**Decision to test** — Use ProseMirror for structured visual editing, CodeMirror for native source and embedded code, and the existing Loro document for persistence and collaboration. Compare ProseMirror against a CodeMirror instance containing projected visible text. Choose a surface only after both have attempted the same difficult edits. Keep the current editor available throughout.

## 1. The experience worth building

A researcher opens an existing paper, clicks a word in a proof, corrects it, navigates through an equation, edits a figure caption and returns to source. The proof never turns into a wall of markup. The equation keeps its place. The source diff contains exactly the two corrections. A collaborator working in source can follow both edits and undo their own work independently.

Three promises govern the design, in order.

1. **Preserve the author's work.** Every write has an identifiable source target. A failed edit leaves the shared document untouched and the user's proposed content recoverable.
2. **Keep the page still.** Focus, navigation, selection and opening controls do not change document geometry. A visible caret always has an editing meaning.
3. **Let people write directly.** Ordinary authored prose is editable with one click, including inside supported containers. Specialized controls are for structure, objects and uncertain mappings.

When these goals conflict, preserve the source first. An editor that safely falls back on every paragraph also fails. Measure direct editing coverage separately from correctness.

### Scope

The first experiment covers LaTeX and Typst in existing projects. It must exercise nested prose, generated content, collaboration and real browser input. Markdown, Quarto and Org follow only after the architecture decision. Keep the compiled preview for publication fidelity. Pagination, a visual equation construction engine, arbitrary macro inversion, execution of new project code, a plugin marketplace and a new user-facing markup language are outside this proposal.

## 2. Interaction contract

The document column uses the [house style](docs/dev/house-style.md) in every focus state. Active and inactive prose use the same text, fonts, shaping and line boxes. The editor may paint carets, outlines, hints and annotations over those boxes. Reserve any control gutter when laying out the page. On narrow screens use an anchored control outside the text hit area. Never obscure a table cell, equation number or selectable text with an Edit badge.

| Target | Primary action | Structural or source action |
|---|---|---|
| Paragraph, list item, abstract, proof body, caption | Place the caret at the clicked grapheme boundary | Select the containing structure from the gutter |
| Heading | Edit the title in its permanent typography | Level and numbering controls use the native document hierarchy. Source reveals the actual command, stars and options |
| Theorem-like container | Edit its optional title and body independently | Select the frame to inspect the environment, label and native source |
| Generated title, number or proof mark | Select its owner | Show the controlling declaration when known. Never insert the displayed string into source |
| Inline math, citation or reference | Select as one inline object | Enter or Edit opens the expression or citation editor |
| Display math, image or diagram | Select as one visible block | Enter or Edit opens its native expression. Double-click is an optional shortcut |
| Figure with caption | Select the image or type in the caption | Frame action edits the entire figure |
| Simple table | Type in a cell. Tab traverses cells | Structural controls only when the adapter can preserve the grid |
| Generated table, complex grid or unknown expression | Select intact rendered content or a bounded source placeholder | Edit the smallest safe enclosing native range |
| Code or executable chunk | Edit inside an embedded source editor | Expand into the inspector. Opening or editing never implicitly runs code |

An environment is a container when its editable children can be proven independently. A theorem with one unsupported macro still has editable surrounding prose. A custom declaration such as `\newtheorem{assumption}{Assumption}` needs no LibrePaper configuration. A generated Typst loop may display many paragraphs with a single selectable source owner. No invented edit targets for individual iterations.

### Comments in Visual mode

Hide source comments and review annotations from the manuscript in Visual mode. This includes inline and standalone comments, comment markers, highlights and placeholders. They occupy no space, create no caret stops and stay out of the accessibility reading order, visual search and ordinary copy or cut. Authors can inspect source comments in Source mode and review threads in the Comments panel.

Preserve the exact source bytes, review anchors and spacing implied by each language. Edits on either side must leave the comment intact. If a selection crosses hidden syntax and the planner cannot preserve it unambiguously, keep the source unchanged and offer the edit in Source mode. Respect escaped comment delimiters, literal examples, verbatim content and executable directives such as Quarto cell options.

### Controls, focus and drafts

- Hover, keyboard focus and touch selection expose the same named actions. Tab reaches them. Escape returns to the originating selection. The common path never requires double-click or hover.
- Prefer an anchored nonmodal editor for small objects. Keep the original object visible. Use a padded, soft-wrapped source editor with an explicit Apply and Cancel for multiline or ambiguous changes. Preserve native line breaks. A temporary preview lives outside the document flow.
- Clicking away from a dirty draft preserves it and presents a clear way to resume or discard it. No silent discard on scroll, blur, file switch or remote update. Escape closes a clean editor. A dirty editor offers explicit discard.
- An optional pinned source inspector follows selection while clean. Pinning may cause one deliberate column resize. Changing the selected object must never resize the column. A dirty inspector stays bound to its original file and object. The inspector is a later enhancement.
- Reopening source restores the original range and direction. If a source caret was inside hidden syntax, remember its exact anchor until the user moves or edits visually. In visual mode select the owner or nearest meaningful boundary. Never leave an invisible source caret active behind an object.

### Whitespace, motion and selection

1. Represent a paragraph boundary once. Preserve the original blank line run until an operation explicitly edits that boundary. A hard-wrapped source newline that denotes a normal space is one editable logical space. Preserve explicit line breaks, nonbreaking spaces and semantic spacing commands separately.
2. Enter splits a paragraph using the format's native separator. At a LaTeX paragraph end, the first Enter creates a writable empty paragraph. Repeated Enter in that pending paragraph adds no separator. Backspace immediately reverses the split exactly. Cover chapter EOF and the position before `\end{document}`. Distinguish a pending caret location from a persisted empty paragraph.
3. Backspace at a paragraph start and Delete at the preceding end request the same join. The adapter owns whitespace at the seam. Preserve the original text on both sides. Refuse an uncertain join through comments, declarations, list or container boundaries. Never treat all hidden content as expendable whitespace.
4. Enter at the end of a list item creates a sibling. Enter on its empty final sibling exits one list level and leaves a paragraph in the parent container. Enter after the final paragraph of a theorem stays inside it. Provide a discoverable exit action that moves to the following paragraph or creates one outside.
5. Up and Down traverse visible rows at a remembered horizontal position. An atomic block is one stop in either direction, including consecutive blocks. Left and Right cross an inline atom once. Margin clicks land at the nearest row edge. Shift extends selection in either direction. Dragging across objects selects whole atoms.
6. A collapsed caret next to an atom selects it first on deletion toward it. A second explicit delete removes only a safely owned object. Typing with an object focused must never mutate a hidden source position. An explicit range replacement containing objects is planned as one operation or declined in full.
7. Vim normal-mode `j` and `k` traverse visible rows, counts repeat visible steps, and `w` and `b` use visible words. `gg` and `G` are explicit document motions. Enter on an object takes precedence over generic bindings, except during IME composition. Test `ciw`, `dd`, `p`, `u`, redo and search. For the trial, `dd` acts on a logical paragraph, list item or selected atom, never a soft-wrapped fragment. Display unsupported commands explicitly. Source-mode Vim retains its existing semantics.

## 3. Ownership and reuse

| Existing component | Responsibility in the trial |
|---|---|
| [Project and storage](docs/architecture/document.md), LoroText | Authoritative file identity, text, persistence, synchronization and local undo |
| [Source trees](web/src/lib/source-trees.js), [language tokens](web/src/lib/visual-markup/core/tokens.ts), [adapters](web/src/lib/visual-markup/core/language.ts) | Parse native syntax, identify bodies and arguments, retain original spelling and offsets |
| [Document index](SPEC-editor-index.md) | Names, labels, references and cross-file facts. A delayed index cannot authorize a write |
| [Paper renderers and block logic](web/src/lib/paper/) | Rendering context, numbering, existing widgets and fallback boundaries. Extract reusable logic from view code |
| [Editor.svelte](web/src/components/Editor.svelte), [binding](docs/dev/loro-codemirror.md), [undo](web/src/lib/loro-undo.js) | Inventory and extract the existing local edit path, origin handling, grouping, presence and reconciliation |
| [Review](docs/architecture/review.md), [cursor helpers](web/src/lib/loro-cursor.js), [tracking](web/src/lib/track-changes.js) | Retain source-based review records and cursor semantics. Adapt their presentation |
| [Current alignment](web/src/lib/paper/align.js) | Approximate painting and diagnostic comparison only. Never authorize a splice |

Call the new derived representation the **editing view**. Keep it distinct from [the project directory projection](web/src/lib/projection.js), which participates in the wire and digest contracts. No new Loro roots, saved rich-text JSON, second CRDT, independent undo stack, project sidecar or mandatory conversion step.

Use familiar Pandoc names where helpful. Keep native syntax trees. In the Weavon 0.3.1 investigation, a generated strong node took the source span of a later literal strong node in both LaTeX and Typst. Its [recorder](https://github.com/weavon/weavon/blob/v0.3.1/crates/weavon-ast/src/source/recorder.rs#L296-L334) aligns sparse records by kind and order. Preserve these failures as safety fixtures. A future provenance provider must pass the same tests. Neither a Weavon fork nor a Pandoc round trip is on the critical path.

## 4. The editing view

Build a small tree of editable containers, text runs, atoms, generated fragments and protected source. A paragraph contains inline runs. A figure can own an image atom and a caption subtree. A table owns rows and cells. Structure specific to a language stays in its adapter. A surface may need a richer schema, but the shared contract contains only distinctions needed for editing.

The following types describe obligations. They do not prescribe implementation classes.

```text
Snapshot     = file identity + local revision + relevant dependency revisions
Range        = [from, to) in UTF-16 code units of one source snapshot
Owner        = snapshot + native outer range + syntax kind + protected ranges
Run          = literal | transformed | atomic | generated | hidden
Position     = owner + logical boundary + affinity + preferred horizontal position
Selection    = anchor + head + selection kind + active marks
Intent       = operation + selection + payload + base snapshot
Plan         = ordered source splices + expected old slices + structural guards
               + selection after + undo grouping + affected owners
Result       = accepted plan | source fallback with reason and retained draft
```

**Coordinates.** Keep source offsets, semantic boundaries, surface positions and screen geometry distinct. Use the existing Unicode-aware cursor helpers for durable anchors. A ProseMirror position includes structural tokens. A projected CodeMirror offset may include a synthetic paragraph break or object character. Neither is a source offset. Map each selection endpoint independently. Never split a surrogate pair or offer a caret inside a grapheme cluster. Test combining accents, astral characters, emoji sequences, bidirectional text and tabs.

**Ownership.** Each source unit within the editable file belongs to exactly one leaf in the source partition, including hidden comments, delimiters and trivia. Container ranges may enclose leaves. Generated pieces consume no editable source. Repeated renderings can share an owner but cannot silently claim separate writable ranges. An include refers to a file identity. Cross-file selections may be copied, but cross-file writes are outside the trial.

**Mapping.** Literal runs map directly. A transformed run records an explicit mapping of legal boundaries, such as one visible space for a newline and indentation. Formatting marks reference their original delimiters. Hidden syntax can give several source positions the same visible boundary. Affinity and active marks disambiguate it. If no unique safe edit follows, offer native source. Comparing text, matching node types, DOM offsets, document order and AST paths alone never establish provenance.

**Identity.** Local node keys exist to retain view state across updates. Reconcile using mapped ranges and verified ownership. After a split, join, move or ambiguous reparse, discard uncertain identities. A key is never a durable edit capability. Track dependencies for labels, definitions, templates and included files separately from the file's text revision.

## 5. Editing transactions

The shared planner accepts user intent and native syntax. It never accepts replacement HTML as authority. The surface translates its operations, including paste, drop, browser autocorrection and plugin-generated transactions. A multi-step transaction must map each intermediate position back to its correct base. Unsupported combinations fall back before any partial write.

1. Capture the local selection and the snapshot that produced it. Resolve the logical operation, including its active marks and affected owners.
2. Check current write permission, file identity, editing mode, tracking policy and the ownership of every affected range. Reject unsupported structural edits in suggestion mode when they cannot be recorded and rejected faithfully.
3. Prefer a single exact splice, then several disjoint splices, then a format-specific structural operation. Generate native syntax for newly created structure. Preserve untouched spelling, labels, options, comments, indentation, line endings and whitespace. Never reserialize an existing file to apply a local edit.
4. Apply the proposed splices to a scratch representation. Check expected old slices, protected regions, syntax boundaries and the intended visible result in the affected region. A literal input such as `%` in LaTeX must either be encoded as literal text in context or offered in source. Do not let punctuation accidentally comment out the rest of the paragraph. Existing incomplete syntax elsewhere must not block safe edits.
5. Immediately before commit, recheck the snapshot and guards without yielding. If it changed, resolve durable anchors and replan against fresh syntax only when the original intent still has an unambiguous target. Equal words at another offset are insufficient. Otherwise retain the draft and show the conflict.
6. Commit through the existing session path, applying disjoint source splices from right to left in base coordinates. Feed anchor and review logic edits in its required order. Preserve origin handling and exactly one logical undo group, including any required tracking records. Never write through both a view binding and a direct Loro mutation.
7. Reconcile the editing view from committed source. Map the new selection and scroll anchor. Suppress re-emission of reconciliation as local input. If reconciliation fails, rebuild from source and offer the source editor. Never overwrite concurrent work by restoring a whole-file snapshot.

The planner can use a fast path for ordinary unambiguous text edits. Prove equivalence to the full planner on recorded and generated traces. Remote imports, undo, redo and history restoration invalidate the view through the same update path. The native source editor remains free to create temporarily invalid syntax.

### Worked acceptance cases

Each fixture must assert complete resulting file contents, selection, undo grouping and the untouched source outside the authorized ranges. Here `⏎` denotes a physical newline and `▏` a caret.

| Input and gesture | Required outcome |
|---|---|
| `The \textbf{estimate▏} matters.` with strong active, type `s` | `The \textbf{estimates▏} matters.` |
| Same visible boundary with caret outside the mark, type `s` | `The \textbf{estimate}s▏ matters.` |
| `The \textbf{estimated effect} is significant.`, delete `effect is significant` | `The \textbf{estimated }.` with the closing brace preserved. No whitespace cleanup outside the selection |
| `one⏎  two` in a normal LaTeX paragraph, replace `two` with `three` | `one⏎  three`. Deleting the logical space instead produces `onetwo` |
| `A⏎⏎⏎⏎B`, join from either side using the trial's word-separating join | `A B`. Undo restores all four newlines. Specify other punctuation and language seams separately |
| `A⏎⏎% keep⏎⏎B`, join | Decline the automatic join in the first trial. Preserve all bytes and focus the relevant source |
| `\section*[Short]{Long}` in a dialect that cannot verify that combination | Preserve opaque syntax. Never infer that an unrecognized option is disposable |
| `\section[Short]{Long}\label{sec:x}`, demote | `\subsection[Short]{Long}\label{sec:x}`. Change only the command name |
| Typst `$⏎x &= y \⏎z &= w⏎$ <eq-a>` with adjacent prose | One selectable display with two aligned rows. Replacing the math body retains the label and adjacent prose. Inline `$x$` stays in its paragraph |
| `\newcommand{\foo}{\textbf{same}}` followed by `\foo{} and \textbf{same}` | First occurrence selects the invocation. Editing the second changes only its literal argument |
| Typst `#strong[same] and *same*` | Distinct owners. Never edit the second occurrence through the first. Direct argument editing requires proof of its range |
| Typst loop followed by a paragraph with identical rendered words | Select the loop as one object. The following paragraph remains independently editable |
| Table cell containing delimiters, a merged span or a computed value | Direct edit only if content and replacement are structurally safe. Otherwise preserve the cell and offer table source |

### Clipboard, deletion and input methods

Plain copy uses visible content, with meaningful text equivalents for atoms. Offer native-source copy explicitly when the selection has a coherent source range. Do not leak hidden comments through ordinary rich copy. Plain paste uses destination escaping. Rich paste accepts a supported, sanitized subset and shows a plain-text fallback for unsupported structure. Never turn pasted HTML into executable native code. A failed cut must preserve source. Defer drag reordering until the same planner can prove its effects.

During composition keep an explicit local composition range and draft. Do not rebuild the composing DOM subtree or interpret Enter as an object command. Map unrelated remote changes around it. On overlap, preserve the composed text, reconcile the remote source, and offer reapplication to a verified range or recovery in source. Commit a completed composition once. Test cancellation, dead keys, autocorrect, mobile input and actual Japanese or Chinese IME sessions. Synthetic keyboard tests alone cannot certify composition.

## 6. Rendering, collaboration and recovery

### Layout and latency

Use ordinary editable DOM or projected text for supported prose in every focus state. Reuse renderer output for specialized objects. Avoid alternating between compiled prose and editable prose as the caret moves. Render expensive dependencies asynchronously. Key results by file, owner, source and relevant context. Discard stale results, including arrivals after a file switch. While pending, retain the last successful rendering with a stale indicator and disable writes based on stale geometry or ownership. If none exists, use a bounded source fallback.

A selection-only operation must not trigger compilation. On content changes that legitimately resize the document, preserve the first visible unaffected source anchor and its viewport offset unless following the user's caret requires scrolling. Do not pad the page with an empty box to simulate a missing figure. Measure real layout after fonts and images settle, and separately test late arrivals.

### Shared session

Start with one file and one active writer per local gesture. Source and visual panes may both be visible. One owns composition and keyboard focus. A reference implementation may route the visual plan through the existing source transaction path. Document any requirement for a mounted CodeMirror view and remove that coupling before broad rollout if it causes duplicate history, memory pressure or hidden focus changes.

Preserve current comment anchors, collaborator identity, tracked insertion and deletion semantics, search, outline navigation and file-switch restoration. Presence uses native anchors translated for display. If an anchor maps inside an opaque object, highlight its owner. If unresolved, show unresolved status. Do not search for a matching quotation to authorize reattachment. A visual replacement spanning protected syntax must be reviewable as one user intention. If faithful rejection cannot be demonstrated, disable that operation in suggestion mode and offer the established source workflow.

| Concurrent event | Required behavior |
|---|---|
| Bob inserts a paragraph above Alice's active proof | Alice's next keystroke follows the same authored location. Undo removes only her edit |
| Bob replaces the selected theorem with an identical-looking one | Old identity becomes invalid. No automatic write to the replacement |
| Bob edits the object open in Alice's inspector | Preserve both versions and offer comparison. Never apply the old whole-object draft blindly |
| Permissions become read-only, file is deleted or session disconnects | Respect current session permissions and existing offline policy. Preserve uncommitted input for recovery |
| Two offline peers independently edit structural delimiters | After sync, require source convergence. If syntax is broken, expose the affected source safely. A CRDT cannot guarantee valid merged markup |
| A change is rejected after a remote edit | Preserve the unrelated remote change and resolve comment status using the existing review rules |

## 7. Competing surfaces

Build one shared fixture runner, planner, rendering service interface and source session contract. Keep both surface adapters thin. Do not design an abstraction that assumes every operation is a linear text splice or that every document is already a ProseMirror tree.

**A. ProseMirror, leading candidate.** Use direct model, state, view and transform primitives. Represent formatting as marks, nested prose as editable children, and specialized objects as atom nodes or NodeViews. Keep generated labels outside editable content. Translate proposed transactions before accepting them. Handle appended transactions, DOM-driven changes and multi-step position maps. Preserve selection through minimal subtree updates. Test the cost of a large editable DOM, native clipboard behavior and a bounded Vim implementation early. Disable independent persistent history and collaboration.

**B. Projected CodeMirror, challenger.** Construct visible paragraph text with structural separators and object placeholders. Keep syntax and boundaries in the shared mapping. Widgets paint objects, and decorations paint stable typography. Guard every transaction, including commands and extensions. Prove that synthetic characters cannot enter saved text or the clipboard. Test nested list exits, caption editing, table selection, bidirectional movement and Vim operators. Existing source bindings cannot consume visual offsets directly.

Both surfaces use the same text, column width, fonts, object renderer, undo policy and test machine. Include v0.0.102 as a baseline for user-visible behavior and performance. Record any prototype-specific shortcuts. No surface earns credit for achieving speed by omitting expensive content or answering every action with a source dialog.

## 8. Verification and decision gates

### Corpus and evidence

Begin with the repository tutorials plus paired LaTeX and Typst fixtures for every row above. Add actual consented or openly licensed academic documents, including chapters, templates, custom macros, failed compiles, multilingual text, Quarto results and complex tables. Keep a held-out set. Record provenance and licenses. Never put private project content in CI logs. Measure length by source characters, blocks and rendered objects, with page counts as a secondary description.

For each run retain the commit, build flags, browser and OS versions, hardware, corpus digest, random seeds, action traces, native diffs, frame timings and failure screenshots. Reuse the paper browser harness, theme and golden fixtures. Keep expected native edits independent of the implementation. Snapshot updates require an explanation of each changed behavior.

### Common writing session

Use these native fragments inside complete project fixtures with a real image, bibliography and surrounding sections. The LaTeX fixture loads `amsthm` and `graphicx`. The Typst fixture includes a user-defined wrapper to test the limits of safe argument editing. No special editor registration for either declaration.

```latex
\newtheorem{assumption}{Assumption}
% In the document body
\section{Identification}
We estimate the \textbf{average effect}
using \cite{smith2020}.
\begin{assumption}[Independence]
Suppose that $X$ is observed.
\begin{enumerate}
\item Units are independent.
\item Treatment is random.
\end{enumerate}
\end{assumption}
\begin{equation}
y = x + 1
\end{equation}
\begin{figure}
\includegraphics{effects.png}
\caption{Estimated effects.}
\end{figure}
```

```typst
#let assumption(title, body) = block[For #title: #body]
= Identification
We estimate the *average effect*
using @smith2020.
#assumption[Independence][
  Suppose that $X$ is observed.
  + Units are independent.
  + Treatment is random.
]
$
  y &= x + 1 \
    &= 2
$ <eq-model>
#figure(image("effects.png"), caption: [Estimated effects.])
```

Perform the same tasks in both orders, starting once in source and once in visual mode.

1. Demote the heading, change “average” to “mean” inside the mark, and append a word at the hard wrap. Confirm the citation key survives.
2. Change the assumption title, correct “observed”, add a third item and exit the list inside the container. Repeat inside a built-in Typst block with no custom function. Direct editing is required for the LaTeX container and the built-in Typst case. For the custom function, record whether the adapter proves unique argument ownership or selects the invocation. Repeat with the function duplicating its body. The duplicated output must not act like two independent source paragraphs.
3. Navigate past the equation, inspect its exact source, cancel and then edit its expression. Correct the caption without opening figure source. Undo only the caption edit.
4. While one peer edits the proof or assumption, have another edit the preceding section in source. Switch modes, inspect the exact Git diff, undo each peer's own changes and compare the full original file. Repeat with the target removed remotely during composition.

### Hard gates

| Area | Prototype exit criterion |
|---|---|
| Integrity | Zero wrong-target writes, dropped input, duplicated input, leaked placeholders or unexpected source changes on the supported corpus. Opening, navigation and mode switches produce no source changes or undo entries |
| Editing coverage | Every required demonstration gesture works directly. At least 95% of independently annotated ordinary authored prose characters are directly editable per trial language. Report both per-document and pooled results, all exclusions and the worst documents |
| Geometry | After settling, focus, object selection, editing controls and cancellation change scroll and unaffected bounding boxes by at most 1 CSS pixel for already visible targets. Sample every animation frame to catch transient jumps |
| Navigation | No invisible stops. Keyboard-only access to each action. No selection escapes or jumping to document ends. Test reverse direction, counts, wrapped lines and consecutive atoms |
| Collaboration | Two-client source and visual traces converge after delivery. Undo, suggestions, comment anchors and recovery pass the specified cases. No duplicate commits or stale writes |
| Performance | On an agreed reference machine, target median under 8 ms and p95 under 16 ms of main-thread work per ordinary keystroke. Report input-to-paint separately, with p95 target under 50 ms. No synchronous full compiler on the typing path |
| Accessibility | Keyboard traversal, named controls, visible focus, readable generated content, zoom, screen-reader reading order and real IME input verified on the trial platforms |

Freeze benchmark hardware and workloads before scoring. Test a short article, a 100,000-character paper, a long chapter, a book-sized file, a citation-heavy document and hundreds of equations. Record cold open, warm typing, large paste, remote bursts, peak memory and scroll stability. Run at least five warm trials per case. Report timeouts as failures to measure, never zero latency. The earlier 1,531-line LaTeX typing fixture timed out before rendering. Resolve or explicitly account for that baseline before claiming a speedup.

Generate at least 10,000 seeded edit sequences per trial language before selecting a surface. Exercise syntax boundaries, repeated text, nested structures, invalid input and remote interleavings. Compare incremental results against a fresh parse, verify source outside authorized ranges, and replay undo and redo. Shrink each failure into a permanent fixture. Passing finite tests is evidence. It cannot establish universal safety.

### Selection rule

Correctness gates cannot be averaged away. If both prototypes meet the gates, score direct writing and selection (30%), nested editing (20%), collaboration and recovery (15%), performance and memory (15%), Vim and keyboard behavior (10%), and maintenance cost (10%). Score each dimension 0–5 against recorded tasks. Count bespoke commands, patched dependencies and unsupported operations. Use blinded writing sessions and record task completion, source fallbacks, errors and author preference. A tie favors the surface with fewer bespoke editing paths. If neither passes, retain the current mode and publish the failing traces before proposing more work.

## 9. Delivery sequence

| Stage | Deliverable and exit condition |
|---|---|
| 0. Baseline | Freeze fixtures, gestures, expected source diffs, accessibility matrix and performance environment. Capture current failures and successes |
| 1. Headless slice | Both languages support a paragraph, nested formatting, a theorem-like container, inline and display math, a figure caption and an opaque expression. Prove mapping, escaping, joins, splits, source fallback and undo before broad UI work |
| 2. Vertical prototypes | Implement both surfaces against the same slice. Exercise two clients, composition, long documents, clipboard and Vim before adding more syntax. Produce an evidence-backed decision record |
| 3. Selected surface | Expand structural operations, tables, citations, review, embedded source, search and all supported formats behind a per-format experimental switch |
| 4. Opt-in trial | Run real writing sessions and held-out projects on Chromium, Firefox, WebKit and supported desktop webviews. Exercise keyboard layouts, screen readers and mobile input. Collect only consented, content-free metrics |
| 5. Default by format | Require the gates and parity for established workflows in that format. Retain immediate rollback to the old editor and native source. Remove the old path only after a separate review |

One team owns the editing contract and fixture format. Independent teams can work on LaTeX, Typst, session integration, both surfaces and adversarial verification. Each change to the contract includes a counterexample and an executable fixture. Keep an independent reviewer responsible for the native diff oracle. Do not parallelize five full language implementations before the first two expose the limits of the design.

**Rollback** — Stop accepting new visual transactions, finish or preserve any pending composition and drafts, retain the last verified source selection, detach the experimental surface and reopen the existing editor on the same LoroText. No migration or reverse conversion. A wrong-target write or unrecoverable lost input blocks expansion of the experiment immediately.

**First decision for maintainers** — Approve only stages 0–2. The outcome is a working comparison, a corpus of reproducible editing cases and a decision on the surface. The earlier percentage reuse estimates and person-week estimates are hypotheses. Replace them with measured coverage, implementation effort and remaining risks after the vertical slice.

## Permanent syntax inventory coverage

Maintain an executable coverage matrix over every construct and variant in `tools/syntax-inventory`, across LaTeX, Typst, Markdown and Quarto. For each entry, record parsing and schema validity, exact native round trips, observed ProseMirror projection, and whether prose edits immediately before and after the construct map back to independently expected native source. Track dedicated edit fixtures separately from proposed behavior. Verify edits independently of parser success and the `editable` declaration.

Implement and verify P1 coverage first, then P2 and P3, in every format. Account for extracted command, environment, function and option names, and for characters represented by those constructs. Generate and test mappings wherever the extracted data safely determines the result. Classify each entry as directly editable, rendered, structured, source fallback or broken. Distinguish direct prose editing from rendered-only and structured controls, preserve exact source bytes around every edit, and extend the matrix with real, independently expected edits to each supported construct. Retain failures as regressions.
