<script>
  import { StateEffect } from "@codemirror/state";
  import { EditorView } from "@codemirror/view";
  import { onMount } from "svelte";
  import Editor from "../../src/components/Editor.svelte";
  import "../../src/lib/visual-markup/markup.css";
  import "../../src/lib/visual-markup/visual-markup.css";
  import { formatOf, sourceFormatOf } from "../../src/lib/formats.js";
  import { resolveInclude } from "../../src/lib/opening.js";
  import { paperVisual } from "../../src/lib/paper/index.js";
  import { mode } from "../../src/lib/theme.js";

  let { visual = false, paper: _paper, ...props } = $props();
  let host;
  let editor;

  // These fixtures exercise the legacy decorations on the real source editor.
  onMount(() => {
    if (!visual) return;
    const view = EditorView.findFromDOM(host.querySelector(".cm-editor"));
    const path = Object.entries(props.session.tree().files)
      .find(([, entry]) => entry.id === props.file)?.[0] ?? "";
    const format = formatOf(path);
    const resultsFiles = () => props.resultsFiles?.() ?? null;
    const resultsRevision = () => props.resultsRevision ?? "";
    const quartoResults = (file) => props.quartoResults?.(file) ?? null;

    view.dispatch({
      effects: StateEffect.appendConfig.of([
        paperVisual({
          format,
          path: () => path,
          imageUrl: props.imageUrl,
          resultsFiles,
          resultsRevision,
          quartoResults: format === "quarto" ? quartoResults : null,
          dark: mode() === "dark",
          project: format === "typst" || format === "latex" ? () => {
            const { texts, digests } = props.session.tree();
            return {
              main: path,
              texts,
              assets: digests,
              assetUrl: (file) => props.imageUrl?.(file) ?? null,
              figureBytes: (hashes) => props.figureBytes?.(hashes) ?? Promise.resolve({}),
              resultsFiles,
              resultsRevision: resultsRevision(),
              quartoResults: () => quartoResults(path),
            };
          } : null,
          openInclude: (name) => {
            const { files, texts } = props.session.tree();
            const entry = files[resolveInclude(sourceFormatOf(path), path, name, texts)];
            if (entry?.kind === "text") editor.openAt(entry.id, 1);
          },
        }),
        EditorView.theme({
          "& .cm-gutters": { display: "none" },
          "& .cm-activeLine": { background: "transparent" },
        }),
      ]),
    });
  });
</script>

<div bind:this={host} style:display="contents">
  <Editor bind:this={editor} {...props} visual={false} />
</div>
