# ProseMirror writing trial

This standalone experiment exercises the writing session in [the visual editor spec](../../SPEC-visual-editor.md). It runs in the browser. No project server or account is involved.

From the repository root, with Bun and Node installed, run

```sh
(cd web && bun install --frozen-lockfile && bun run i18n)
cd tools/pm
bun install --frozen-lockfile
bun run test
bun run build
bun run start
```

Open http://127.0.0.1:4179/ or open the generated `dist/index.html` directly. Browser storage is specific to the origin. Download any work you want to keep before resetting or loading another document of the same format.

## A five-minute trial

1. Open the source pane. Click Identification, choose H2 and inspect the native heading. Undo and compare.
2. Replace a few words inside the bold span. Enter a third numbered item in the assumption. Check where the caret lands.
3. Click the equation. Cancel, then change it. Edit the caption below the chart directly. Undo the caption and check the equation.
4. Change the heading in the source pane and apply. Switch formats and repeat. Reload to check both local drafts.

## Scope

The editable state is a ProseMirror tree with a small parser and serializer for each example format. Applying source replaces that tree and starts fresh undo history. There is no live Loro document, project filesystem, Vim layer, compiler or bibliography lookup. The chart is a bundled illustration. Downloads contain only native text.

Use disposable copies. This is an interaction experiment. It cannot interpret arbitrary TeX macros or Typst functions. Unsupported syntax may appear verbatim, and editing can normalize whitespace or markup. Review the native diff before reusing exported text.
