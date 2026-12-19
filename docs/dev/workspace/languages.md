# Language capabilities and editor migration

This chapter describes how language support should fit the proposed workspace architecture. The current application already has language tokenizers, shared widgets, a paper editor field, format-specific fold finders and edit commands. This proposal organizes those pieces behind explicit capabilities and migrates incrementally. It does not require a storage or wire protocol change, a parser rewrite, or identical editing features in every format.

## Current implementation

`web/src/lib/visual-markup/core/language.ts` defines a `Language` registry. A language provides tokenization, token styling, commands, and optional table, figure, image, summary and toolbar behavior. LaTeX, Typst, Markdown, Org and Quarto modules live under `web/src/lib/visual-markup/languages`. The paper view in `web/src/lib/paper/index.js` draws each supported format using shared widgets and reveals source around selections. Formatting tools, indexes and task models also consume the token model. The package README records this shared use.

Folding is separate. `web/src/lib/visual/fold-finders.js` finds format-specific hidden ranges, and `web/src/lib/visual/folds.js` decorates them. The paper view reserves ranges it draws itself, allowing the fold layer to avoid overlap. Commands are described in `web/src/lib/commands.js` and connect to editor-specific implementations. These are related behaviors, but they are not yet one declared language contract.

The names `paperVisual` and “fold command” can suggest a separate visual editor implementation. In current code `paperVisual` is the CodeMirror extension that projects source as editable visual blocks; the shared language package supplies much of its structure. The proposal is to make that relationship explicit and reduce duplicated knowledge, not to replace a functioning renderer wholesale.

## Proposed language contract

Treat a language adapter as a set of capabilities over source ranges. Keep syntax recognition format-aware and let shared editor machinery consume neutral results. Each adapter should state which capabilities it supplies and which are unavailable. A missing capability means the editor preserves and exposes source for that construct. It must never silently discard or normalize unknown syntax.

The core contract should cover source identity and mapping, syntax facts, visual projection, edit planning and folding. Syntax facts identify ranges and semantic roles such as heading, inline emphasis, math, image, reference, table, figure, code cell, include, front matter and metadata. A fact should carry source offsets and stable ownership information sufficient for selection mapping. Projection chooses whether a fact is drawn as native text, a shared widget, or untouched source. Edit planners accept an intent and a source snapshot, then return a proposed patch set with preconditions or a rejection. They do not mutate the document directly. Fold discovery returns ranges and labels with the same range conventions.

Capabilities should be independently optional. A language may support headings and inline marks while leaving tables as source, or provide table parsing without figure editing. The UI can use capability declarations to expose only safe actions. This avoids a false promise that support for a format means every construct can be edited visually.

Shared code belongs in the neutral projection layer when it implements common drawing, selection, range mapping or patch application. Syntax rules, source serialization and format-specific invariants belong in language adapters. Reuse a parser only when its tree and offsets preserve the source forms the editor needs. Do not introduce a common parser abstraction that erases format distinctions merely to make adapters look alike.

## Incremental migration

First document a capability matrix for the five existing formats using observable behavior from `visual-markup/languages`, the paper extension and fold finders. Then route one family of operations at a time through adapters. Start with facts and fold discovery, followed by edit planners for one construct such as headings or tables. Keep existing entry points as compatibility facades while callers move. Avoid moving files solely to satisfy a new directory diagram.

LaTeX illustrates why planner contracts matter. A table editor may encounter `tabular`, `tabularx`, column specifications, multicolumn cells, comments and macro-wrapped content. The planner should preserve untouched bytes and reject edits whose cell ownership is ambiguous. A heading insertion can use `\\section{...}` only where the current context and document conventions support it. A visual title block should not imply that arbitrary macro definitions are safely editable.

Typst has different boundaries. Headings are `=`, `==` and related markup, but numbering and outline behavior can depend on surrounding `set` and `show` rules. Tables and figures have function-call syntax, labels use `<name>`, and content blocks can mix markup and code. A planner should preserve call style, labels and surrounding formatting. Unknown scripting expressions remain source. Reusing the shared table widget is reasonable when the adapter can supply exact cell ranges and serialize a local edit without reformatting unrelated arguments.

Quarto combines YAML front matter, Pandoc Markdown, fenced executable cells, directives and project-level semantics. A heading planner can share Markdown presentation while preserving attributes and explicit identifiers. A cell planner must distinguish executable code and options from prose, and retain engine-specific syntax. The Quarto adapter can reuse Markdown facts where syntax and offsets agree, while adding cell, cross-reference and front matter facts of its own.

Rnw and MyST are design exercises, not implementation commitments. For Rnw, identify LaTeX prose, Sweave chunks, chunk labels and chunk options as distinct owned regions. Could LaTeX projection be reused outside chunks, and could code blocks remain source-only? The answer should be capability by capability. For MyST, consider directives, roles, fenced code, cross references and front matter. Markdown paragraphs and emphasis may reuse common facts, while directive bodies and role targets need MyST-aware ownership. In both cases, begin with source preservation and folding before promising visual edits.

## Reuse, retirement and proof

Do not delete `paperVisual` because of its name. Retire or rename the export only after all callers have moved, its behavior is represented by the shared projection composition, and format parity is demonstrated. A rename can be a later cleanup independent of capability migration.

Likewise, do not remove the existing fold command or fold machinery as an architectural simplification. First show that each current fold kind has an adapter equivalent, including preamble/header interaction, include actions, comments, generated definitions and Org-specific cases. Prove that ranges do not overlap drawn blocks, source can be revealed and re-hidden, and selection and cursor positions remain stable through edits. A language adapter may own fold discovery while the shared layer retains decoration, command wiring and reveal behavior.

Evidence should combine unit fixtures and browser behavior. For each language, keep representative source with comments, whitespace, unusual but valid syntax, malformed syntax and unknown constructs. Assert that an edit changes only its planned range, untouched source roundtrips byte-for-byte, and failed planning leaves the document unchanged. Compare visual projections before and after migration at representative narrow and wide editor widths. Exercise selection mapping, undo, collaboration transactions, folds and source reveal. Existing visual token goldens, language tests, editing tests and browser cases provide starting points; add focused cases at the changed boundary rather than replacing the suite wholesale.

## Appearance, source fidelity and rollback

The editor should keep its current appearance while the internal contracts change. Shared widgets, CSS classes, typography, spacing, colors, fold pills and keyboard behavior are part of the compatibility surface. Record representative screenshots and interaction scenarios before changing projection ownership. A language adapter migration should not introduce a format-specific visual redesign unless that is separately agreed.

Roundtrip quality means source outside the requested edit remains byte-for-byte stable wherever feasible. For edited regions, preserve comments, ordering, line endings and style choices not required by the edit. When exact local serialization cannot be guaranteed, retain source mode for that construct and explain the unavailable capability in the UI. Never claim roundtrip support based only on parsing and regenerating an entire document.

Ship each migration in small slices behind the existing format selection and adapter registration. Keep the old path callable until the new adapter passes its focused evidence. If projection or edits regress, restore the old caller routing and retain the new adapter code for diagnosis. Since this proposal changes neither document storage nor protocol, rollback should not require data migration. Remove legacy paths only in a later change after usage and parity are established.
