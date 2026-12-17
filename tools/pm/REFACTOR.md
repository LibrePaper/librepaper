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
