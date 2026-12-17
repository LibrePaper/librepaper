# ProseMirror simplification baseline

Phase 0 freezes `prosemirror-integration` at `071bc9b85`. Refactoring happens on `prosemirror-simplify`, with isolated implementation worktrees. The reference is the comparison point, not a destination for refactoring commits. Completed work integrates into `dev`; `main` remains reserved for releases.

## Recorded baseline

These figures are supplied baseline evidence, not checks rerun for this document:

- `web/src/lib/prosemirror`: 109 JavaScript files, 28,495 lines, including 2,569 generated lines in `typst-symbols.js`; 25,926 handwritten lines.
- 3,798 editor tests, including 40,000 deterministic sequences; 18,319 inventory checks.
- Chromium browser checks and type checks green.

Current pooled annotated-corpus results before migration:

| Format | Editable annotated codepoints | Ratio |
| --- | ---: | ---: |
| LaTeX | 6,659 / 7,278 | 91.5% |
| Typst | 5,974 / 6,662 | 89.7% |
| Markdown | 10,630 / 10,630 | 100.0% |
| Quarto | 17,941 / 18,141 | 98.9% |

The goal is to remove at least 10,000 handwritten lines through simplification and consolidation. Report generated and handwritten changes separately. Moving code outside the counted directory, deleting evidence, or narrowing supported behavior does not meet that goal.

## Dependency direction

The native source session and its Loro history remain authoritative. Application `Editor.svelte` owns the mounted source view and document session; `ProseMirrorPane.svelte` connects the visual editor to native source transactions, source selections, and host undo/redo. The standalone PM client is another host of that contract.

Within the editing view, `editor.js` coordinates ProseMirror state, plugins, node views, object/source dialogs, composition, and source reconciliation. Format adapters project native syntax into `core.js`'s shared schema and preserve original spellings. `positions.js` maps source and surface boundaries. `planner.js` produces guarded native splices from visual transactions; it must not acquire a second authoritative document or history. Preview adapters depend on existing paper/compiler renderers for display, not permission to write. Review, comments, and collaboration remain tied to native-source anchors and the existing session path.

The initial migration removes the optional serialized-string/local-history editor path in favor of one native `onChange(plan)` plus host `onUndo`/`onRedo` contract. Remaining test utilities that compute source differences are not automatically dead production code.

## Phases and acceptance

1. **Freeze evidence and inventory ownership.** Keep the reference revision, corpus annotations, inventory expectations, browser scenarios, and benchmark workload identities fixed. Record current clients and dependency boundaries before removing paths.
2. **Unify the host transaction contract.** Migrate every real client, remove duplicate editor history and serialized-source fallback, and retain source validation, recovery, composition, and selection restoration. Test-only clients must exercise the same contract where they model production behavior.
3. **Consolidate repeated implementation.** Reduce duplication across format adapters, mapping, planning, reconciliation, and editor orchestration in independently reviewable changes. Preserve format-specific ownership rules and smallest-safe native fallback boundaries.
4. **Verify the combined result and account for reduction.** Review diffs centrally, run affected checks centrally, compare identical workloads and corpus probes, and report net handwritten deletion alongside behavioral and performance evidence.

Each phase must preserve exact source bytes for untouched ranges, native undo ownership, independent endpoint mapping, grapheme boundaries, source comments, recovery drafts, and review permissions. Preserve browser and signed-in two-client workflows, including tracking, suggestions, clean view, concurrent edits, IME, and delayed rendering. Do not weaken fixtures, annotations, invariants, thresholds, or expected source replacements to make a refactor pass. An unresolved regression blocks that phase; a line-count target does not justify accepting it.

## Limits and evidence

[STATUS.md](STATUS.md) describes the accumulated behavior and performance evidence and its limits. The [benchmark directory](benchmarks/) contains workload identities and recorded measurements. Those runs generally identify earlier application revisions; they are historical evidence, not measurements of the exact frozen baseline or a refactored build. New comparisons must label both measured revisions and dirty state explicitly.

Corpus coverage measures exact replacement of independently annotated source codepoints. It does not certify unannotated constructs, arbitrary macro inversion, IME, collaboration, or a representative manuscript population. Preserve the known gaps above instead of describing this baseline as complete format coverage.

Synthetic composition and CDP input are distinct from native IME sessions. Headless Chromium timings do not establish mobile, desktop-webview, accessibility, or all-engine parity. Existing unsupported syntax must continue to retain exact source through bounded fallback. A refactor must neither silently expand execution nor convert uncertain source ownership into an authorized write.

## Master migration: ownership through one operation path

This section supersedes the broad implementation phases above. Their acceptance requirements and frozen evidence still apply. Each shared operation must replace its competing paths. The 10,000-line reduction remains an **unproven target**. Source fidelity and editing behavior take priority.

### What exists at `da5759852`

The native session owns source and undo. `editor.js` shares `planNativeChange` and `commitNativePlan` between ordinary edits and non-rebased composition; rebased composition and source dialogs still have separate transitions. Its snapshot cache still calls `parse` and `createPositionMap`. `parseWithOwnership`, `createOwnedPositionMap`, and lazy `block-ownership.js` descriptors are experimental diagnostics, not the production editor snapshot path. `describeInline` reconstructs runs through the shared `walkInline`; those runs are not yet parser-emitted ordinal fields. Parser-provided container body bounds have replaced some syntax rediscovery, but do not provide complete child ownership.

### Target contract

- **One source authority.** Every proposal names its base source/revision and becomes guarded native splices accepted by the existing host contract. PM is a projection and transaction input, never an independent authoritative document or undo stack. Refusal preserves the existing draft/recovery behavior.
- **Parser-owned fields by ordinal.** Adapters record block/child/field ordinals, exact owner and editable-body ranges, wrapper order and identity, and literal/decoded/opaque classification while recognizing syntax. Repeated equal text must have separate owners; neither substring search nor text equality assigns an occurrence. Coordinates remain UTF-16 internally, with the existing grapheme and association rules. Sidecars are snapshot-local and absent from serialized document attributes. Keep parser-owned body bounds already required by existing consumers until their migration is proven.
- **Closed operation vocabulary.** Normalize supported PM transactions to `ReplaceText`, `SetMarks`, `SplitParagraph`, `JoinParagraph`, `InsertBlock`, `DeleteBlock`, or `ReplaceObjectSource`. Each operation carries an owner/field ordinal, local range, and required selection association. A batch is ordered operations on one base, with explicit mapping between steps. An unknown step refuses rather than silently serializing a wider block. Literal metadata uses `ReplaceText` with its field codec; compiler-backed unknown constructs use exact object source replacement.
- **Format codecs and opaque boundaries.** A field codec encodes inserted prose and validates the resulting field, including escaped punctuation, lexical separators, and table width/pipe constraints. Preserve untouched native bytes by splicing exact owned ranges. Opaque code, math, macro programs, shortcodes, and unsupported decoding remain exact source objects. A codec may return the existing refusal; ownership does not authorize arbitrary source inversion.
- **One guarded commit/reconcile path.** Typing, paste, completed IME, and object dialogs submit the same native proposal envelope. Remote-rebased composition supplies a rebased proposal and caret intent to that path. Validate the base and expected slices before host mutation; only accepted source advances snapshots, clears eligible recovery, updates review/previews, and triggers context reconciliation. Preserve native history grouping and isolate-undo intent.
- **One pending lifecycle.** Represent creation, waiting, first text, retention, withdrawal, cancellation, and remote resumption once. Reuse `paragraphs.js` lifecycle metadata; the plugin state and editor's pending transaction batch must describe that same lifecycle. Blank-gap projection remains a source representation rule, not another pending controller. Preserve list-exit and IME cancellation transitions explicitly.

### First complete slice: `ReplaceText`

Implement replacement inside nested styled prose and table cells in LaTeX, Typst, Markdown, and Quarto. Include insertion, replacement, and deletion at both text edges, empty-wrapper removal/retention, adjacent atoms, and repeated identical words/wrappers/cells. Resolve the field by ordinal before applying its codec. Carry the existing hidden-comment projection through native coordinates; do not absorb or expose comments to make a range contiguous.

Exercise real typing, completed and cancelled composition, and plain-text paste through the same operation. After every accepted edit, edit again using the refreshed snapshot, including after clearing all editable text. Compare exact source, displayed content, both association endpoints, selections and marks; a correct first edit followed by an unmappable second edit fails the slice. Nested styling must retain wrapper spelling and ordering. Table cells must retain alignment, fixed-width behavior, row delimiters, and independent repeated-cell ownership.

The slice replaces the overlapping ReplaceText branches in `transactionSplices`, `inlineTextPlan`, `styledRunsChange`, and `styledAtomInsertion` in `planner.js`. Consolidate their shared `nativeTextSplice` behavior into the operation executor. Parser-owned wrapper boundaries replace the source probing in `insideWrappers`, `outsideWrappers`, and `emptiedWrapperRange` only after empty-wrapper and atom-edge policies have explicit equivalents. `inlineTextPlan` currently also handles metadata; migrate its literal codecs before deleting the whole function. `styledRunsChange` also handles mark changes; retain its unmigrated responsibility until `SetMarks` has equivalent evidence.

For migrated ReplaceText fields, remove routing through `serializeOwnedBlocks` and the associated diff fallback in `sourceChangesForDiff`. Keep structural fallback for unmigrated operations until each has its own closed-operation implementation. Do not remove table fitting, control-word termination, item/row guards, hidden-comment guards, or context reconciliation when introducing ownership ranges. The codec and commit path must retain these behaviors.

### Proof and deletion gates

1. Establish independently expected source ranges and replacements for the slice, including repeated identical content, decoded escapes and hidden comments. Compare against frozen parsing, serialization, mapping and paired edits; explicitly prove any new sidecar fields instead of broadly ignoring fingerprints or attributes. Diagnostic ownership agreement alone is not independent proof.
2. Bind parser sidecars in production snapshots once. Run the operation path without separately walking the same inline content to build diagnostic runs. Preserve current exposers for pending blanks, divs, URL/item/table spaces and trailing whitespace; when exposure invalidates an owner, use an explicit supported projection or the existing fallback.
3. Require existing unit, inventory, corpus, real Chromium/native-IME and relevant engine evidence centrally, without narrowing fixtures or annotations. Include two-peer concurrent same-position and disjoint edits, remote arrival during composition, convergence of source and projection, local undo/redo preserving peer edits, and attributed review/clean-view anchors.
4. Compare the same book/table/equation workloads and revisions. Preserve `snapshot.js`'s `advancePlainWordEdit` and `positions.js`'s incremental map advancement; no whole-document parse, provenance walk, JSON clone, fingerprint, or occurrence scan on a warm ordinary key. Measure work/paint and retained memory separately, outside instrumentation overhead. No speed claim follows merely from fewer lines.
5. Delete the superseded branches and their now-dead helpers in the same reviewed migration that enables the slice. Keep tests for those behaviors, record actual net handwritten deletion including new abstractions, and document remaining fallback callers. A routing flag, unused legacy path, renamed file, or moved implementation is not completed deletion. Extend the vocabulary one operation at a time only after the first slice meets all gates.
