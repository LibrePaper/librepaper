<script>
  import { onMount } from "svelte";
  import { m } from "../lib/paraglide/messages.js";
  import { undo, redo } from "../lib/loro-undo.js";

  let { target, format, project, change } = $props();
  let host = $state(null);
  let editor;
  let applying = false;
  let labels = {
    document: m.pm_document(), editMath: m.pm_edit_math(),
    apply: m.pm_apply(), cancel: m.pm_cancel(), editCitation: m.pm_edit_citation(),
    editSource: m.pm_edit_source(), figure: m.pm_figure(),
  };
  const toolbar = [
    ["undo", m.pm_undo(), "↶"], ["redo", m.pm_redo(), "↷"],
    ["bold", m.pm_bold(), "B"], ["italic", m.pm_italic(), "I"],
    ["h1", m.pm_heading1(), "H1"], ["h2", m.pm_heading2(), "H2"], ["h3", m.pm_heading3(), "H3"],
    ["paragraph", m.pm_paragraph(), "¶"], ["bullet", m.pm_bullet(), "•≡"],
    ["ordered", m.pm_ordered(), "1≡"], ["displayMath", m.pm_math(), "∑"],
  ];

  export function focus() { editor?.focus(); }

  export function formatSelection(id) {
    const command = ({ bullets: "bullet", numbers: "ordered", inlineMath: "math" })[id] ?? id;
    return editor?.command(command) ?? false;
  }

  export function sync(next) {
    if (!editor || !target || next === editor.getSource()) return;
    applying = true;
    try { editor.setSource(next); } finally { applying = false; }
  }


  function fromVisual(next) {
    if (applying || !target || target.state.readOnly) return;
    const view = target;
    const old = view.state.doc.toString();
    if (old === next) return;
    view.dispatch({ changes: change(old, next) });
  }

  onMount(() => {
    let disposed = false;
    async function start() {
      const { createEditor } = await import("../lib/prosemirror/editor.js");
      if (disposed || !host || !target) return;
      editor = createEditor(host, {
        source: target.state.doc.toString(), format, project,
        labels, onChange: fromVisual,
        onUndo: () => undo(target), onRedo: () => redo(target),
      });
    }
    void start();
    return () => { disposed = true; editor?.destroy(); editor = null; };
  });
</script>

<div class="pm-app-pane">
  <div class="pm-app-toolbar" role="toolbar" aria-label={m.pm_formatting()}>
    {#each toolbar as [command, label, icon]}
      <button type="button" title={label} aria-label={label} onclick={() => editor?.command(command)}>
        {#if command === "bold"}<strong>{icon}</strong>
        {:else if command === "italic"}<em>{icon}</em>
        {:else}{icon}{/if}
      </button>
    {/each}
  </div>
  <div class="pm-app-scroll"><article class="pm-app-page"><div bind:this={host} class="pm-paper"></div></article></div>
</div>

<style>
  .pm-app-pane { display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:var(--color-subtle); }
  .pm-app-toolbar { position:sticky; top:0; z-index:2; display:flex; flex-wrap:wrap; align-items:center; gap:.2rem; min-height:2.75rem; padding:.35rem .6rem; border-bottom:1px solid var(--color-border); background:var(--color-raised); }
  .pm-app-toolbar button { min-width:2rem; height:2rem; padding:0 .45rem; border:1px solid transparent; border-radius:.35rem; background:transparent; color:inherit; cursor:pointer; }
  .pm-app-toolbar button:hover { border-color:var(--color-border); background:var(--color-row-hover); }
  .pm-app-scroll { min-height:0; flex:1; overflow:auto; padding:1.25rem; }
  .pm-app-page { width:min(100%, 54rem); min-height:100%; margin:0 auto; padding:clamp(1.5rem,5vw,4rem); background:var(--color-raised); box-shadow:0 2px 16px color-mix(in srgb,var(--color-text) 7%,transparent); }
  @media(max-width:600px) { .pm-app-scroll { padding:.5rem; } .pm-app-page { padding:1.25rem; } }
</style>
