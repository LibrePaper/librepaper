# ProseMirror writing trial

This standalone experiment exercises the writing session in [the visual editor spec](../../SPEC-visual-editor.md). It runs in the browser. No project server or account is involved.

From the repository root, with Bun and Node installed, run

```sh
(cd web && bun install --frozen-lockfile && bun run i18n)
cd tools/pm
bun install --frozen-lockfile
bun run test
bun run build
# Optional local compiler assets. LATEX_RELEASE points to the pinned
# wasm-latex mirror directory containing release.json.
ln -s "$PWD/../../web/wasm/typst.wasm" dist/typst.wasm
ln -s "$LATEX_RELEASE" dist/latex
bun run start
```

Open http://127.0.0.1:4179/. Use the Typst module and LaTeX release pinned in `assets.lock`. Create the links after each build, using absolute paths to trusted local assets. The browser loads the compilers on demand. Without those files, or when opening `dist/index.html` directly, unsupported constructs stay in source form. Run `node --test browser.test.mjs` from this directory with the server running, both compilers present and Chromium on PATH.

Browser storage is specific to the origin. Download any work you want to keep before resetting or loading another document of the same format.

## A five-minute trial

1. Open the source pane. Click Identification, choose H2 and inspect the native heading. Undo and compare.
2. Replace a few words inside the bold span. Enter a third numbered item in the assumption. Check where the caret lands.
3. Click the equation. Cancel, then change it. Edit the caption below the chart directly. Undo the caption and check the equation.
4. Change the heading in the source pane and apply. Switch formats and repeat. Reload to check both local drafts.
5. Click **Main finding** below the authors. Edit the custom command or function and apply it. Change the definition in the source pane to update the rendering. Try removing the definition to see the source fallback.

## Scope

The editable state is a ProseMirror tree with a small parser and serializer for each example format. Applying source replaces the tree in one undoable transaction. Switching files or formats starts a new history. There is no live Loro document, project filesystem, Vim layer or bibliography lookup. The chart is a bundled illustration. Downloads contain only native text.

Use disposable copies. This is an interaction experiment. It cannot interpret arbitrary TeX macros or Typst functions. Unsupported syntax may appear verbatim, and editing can normalize whitespace or markup. Review the native diff before reusing exported text.

## What happens to custom syntax?

The trial recognizes a small set of common LaTeX commands, environments and Typst markup. Simple legacy font groups such as `{\bf text}` are directly editable and keep their native command. For opaque blocks, the trial asks LibrePaper’s LaTeXML and Typst compilers for HTML. Compilation happens locally. The trial does not fetch Typst packages. For reliable marked spans it uses whole-document output, otherwise it tries fragments with available definitions. A previous preview can remain visible during refresh. Rendering never writes back into the file. An unfamiliar invocation such as `\myresult{...}` or `#duplicate[...]` can appear as a verbatim source block. Click once to edit its native text. A line containing an unsupported inline command can be grouped into that block as well. Preamble and setup text may only appear in the Source pane.

Detection is heuristic. A familiar name can be redefined, and nested syntax, comments or unusual delimiters can confuse the scanner. Use the Source pane for ambiguous cases. The corpus test reports exact source comparisons for independent insertions in uniquely identifiable words. It does not establish compiler equivalence or fidelity for arbitrary structural edits.
