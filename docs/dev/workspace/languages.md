# Language capabilities in the live visual editor

This independent, optional chapter describes language support in the live visual editor and a gradual way to organize its format-specific behavior. The target is the ProseMirror editor selected in `web/src/components/Editor.svelte` through `useProseMirror`, hosted by `ProseMirrorPane.svelte` and implemented under `web/src/lib/prosemirror-v2`. The CodeMirror `paperVisual` extension is a legacy implementation and test harness. Its projection and fold behavior do not define the live path. [The work order](work-order.md) governs any shared editor extraction.

The migration should keep document storage, collaboration messages and wire protocols unchanged. It should not rewrite existing parsers. It should make the live parse, view, model and projection responsibilities easier to extend while preserving current behavior.

## Current live path

The active editor pipeline is in `web/src/lib/prosemirror-v2`. The parse layer reads source into a format-aware model, the model represents editable document structure, projection maps between source ranges and the ProseMirror document, and view code renders and coordinates editing. `Editor.svelte` chooses this path for supported visual formats when the editor is editable. The older CodeMirror editor remains available for other cases and recovery.

Existing syntax and domain code remains in use. In particular, `paper/typst-renderer.js` is imported by `prosemirror-shared/engines.js`. Metadata and task handling also have dependencies that must be preserved during any reorganization. Quarto shares Markdown behavior in the legacy visual-markup path. That is useful context for reuse, but it does not establish that the live ProseMirror path already shares all Quarto and Markdown parsing.

The old fold utilities in `web/src/lib/visual/folds.js` are not wholly dead. The live `Editor.svelte` imports `hasFoldLayer` and `toggleAllFolds`, and `visual-markup/view/visual-editor.ts` and `paper/index.js` use fold refresh effects. However, searches of shipped `web/src` show that `paperVisual` and its CodeMirror `foldLayer` composition are only defined in the legacy paper path, not called by the live editor. The live editor has no shipped caller that constructs that legacy fold layer. Its legacy fold plumbing can therefore be removed as a unit only after separating the small UI command semantics that are still called by `Editor.svelte`, or after moving those semantics to the live editor. Do not remove `visual/folds.js` wholesale while these references remain.

## Capability contract

Organize each format around explicit capabilities that can be consumed by the live pipeline. A capability may recognize source, provide a semantic model, render a node, plan an edit, or map a selection. These are separate promises. An unsupported construct remains intact and available as source. The editor must not infer editability from the fact that a parser can recognize syntax.

A capability result should carry source ranges and enough ownership information to map edits and selections without regenerating unrelated text. Parsers remain format-aware. Shared ProseMirror nodes and decorations may express common concepts such as heading, paragraph, inline emphasis, math, image, table, figure, reference, code cell and metadata. Adapters own the syntax distinctions and serialization rules needed to preserve each format.

A planner can reuse the [editing contract](editing.md) directly. This sketch describes the output of an existing format-specific planner. It leaves projection and node mapping inside the Visual surface.

```ts
type FilePlan = Pick<EditIntent["files"][number], "baseSource" | "source" | "changes">
  & Pick<EditIntent, "isolateUndo">

type PlanCommand<Snapshot, Intent> =
  (snapshot: Snapshot, intent: Intent) => FilePlan | null
```

The shared editing core wraps the plan in an `EditIntent` using the file binding and revision captured before planning. Changes use half-open UTF-16 ranges with `from`, `to`, `insert` and `expected`. Preserve both the exact input and planned result. The Visual surface maps any proposed selection to directed endpoints. Keep ProseMirror types in the Visual adapter so Source commands need no ProseMirror view. The concrete plan should retain the current syntax trees, source maps and model types where they already work. Edit plans are applied through the established Loro writer semantics only when their expected source still matches. A rejected or stale plan leaves the source unchanged. Source and Visual remain independent permanent editors, and Loro's existing `UndoManager` remains the history engine.

Shared code should own transaction application, selection mapping, common node behavior and presentation where semantics agree. Format adapters should own parsing choices, command spelling, whitespace and comments, syntax-specific attributes, and source serialization. A shared renderer must not flatten distinctions that a format adapter needs to preserve.

## Mapping commands to planned edits

Suppose a toolbar command asks to make the selected text a heading at level two. The UI sends a semantic intent such as `{ type: "setHeading", level: 2, selection }` to the active adapter. For a Markdown or Quarto paragraph, the planner can propose inserting or adjusting `## ` at the appropriate line prefix while preserving any existing explicit identifier. A LaTeX adapter may choose `\subsection{...}` only when the selected source corresponds to a complete eligible paragraph and the document's heading conventions permit it. A Typst adapter can propose the appropriate `==` prefix while respecting its markup context.

The planner returns a range, expected source and replacement. The shared transaction layer verifies the precondition, applies the patch and maps the selection back into the resulting ProseMirror document. If the selection crosses unsupported syntax, the planner returns `null` and the command remains unavailable or reports that it cannot apply. It does not serialize the entire document just to perform a local command.

## Format examples and design exercises

LaTeX has macro arguments, environments, comments, custom commands and package-defined table conventions. A table capability should edit only when it has reliable cell ranges, including column spans and header semantics. It should preserve the column specification and untouched cell text. A macro it cannot interpret remains source. A heading capability should account for command context and avoid interpreting arbitrary macro definitions as document structure.

Typst mixes markup, math, function calls and scripting. Headings use equals markers, while numbering may depend on `set` and `show` rules. Tables and figures are function calls, labels use angle-bracket names, and content blocks may mix markup and code. A planner should preserve call style and labels. Unknown expressions remain source. Reuse shared table presentation only when the adapter can identify exact cell ranges and make a local edit safely.

Quarto combines YAML front matter, Markdown, executable cells, directives and project conventions. Markdown behavior can be reused where syntax and source offsets agree. Cell options and engines need Quarto-aware ownership. A heading edit must retain attributes and identifiers, while a code-cell edit must distinguish code from its options. Existing Quarto support in the legacy visual-markup path should inform the inventory, without being mistaken for a live pipeline adapter.

Rnw and MyST are design exercises outside the implementation scope. For Rnw, distinguish LaTeX prose, Sweave chunks, labels and chunk options. Consider whether LaTeX projection can be reused outside chunks and keep executable code as source until its ranges are reliable. For MyST, consider directives, roles, fenced code, cross references and front matter. Markdown paragraphs and emphasis may share capabilities, while directive bodies and role targets need MyST-aware parsing and ownership. Begin with source-preserving parse and projection before offering edit commands.

## Migration and proof

The [live language inventory](language-inventory.md) maps the `prosemirror-v2` parse, model, projection and view modules by responsibility. The [legacy dependency audit](legacy-visual.md) records remaining harnesses and the proposed removal order. Record which formats and constructs are supported on the live path, which use shared code, and which depend on existing parsers or metadata and task services. Add capability declarations around existing behavior only where that inventory finds a shared need. Move one behavior at a time, keeping call sites and output stable. Format-specific parsers and syntax stay in their current owners.

Evidence should target the live path. For each migrated behavior, preserve fixtures with comments, whitespace, uncommon valid syntax, malformed input and unknown constructs. Assert local edits preserve unrelated source byte-for-byte, stale plans are rejected, selections map correctly, and unsupported content remains editable as source. Exercise undo, collaboration transactions, rendering and keyboard commands. Keep current visual appearance by comparing the same representative live editor cases before and after the migration, including narrow and wide layouts. Existing format fixtures, ProseMirror tests and browser cases are starting points. Add focused cases at changed boundaries rather than replacing parser suites.

Retire `paperVisual` and legacy fold plumbing only as cleanup of an unshipped implementation. Confirm the shipped caller graph before deletion. The search at the time of this proposal finds no shipped caller of `paperVisual`, while `Editor.svelte` still calls fold-layer helpers for the legacy CodeMirror view and the visual-markup and paper modules still reference refresh effects. Remove those callers and imports with the legacy path, then delete now-unreachable fold code. Preserve any shared command behavior that remains reachable by the live editor. Keep `paper/typst-renderer.js`, metadata handling and task dependencies until their live consumers have been moved or deliberately retained.

The rollback rule is in [the work order](work-order.md). Revert the last change and release the prior compatible build, then exercise the same browser profile and pending work. Remove legacy code only after its shipped callers are gone and its live responsibilities have a clear owner. The desired result is a small language contract for the ProseMirror pipeline with source-preserving behavior.
