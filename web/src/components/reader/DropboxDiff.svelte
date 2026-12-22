<script>
  import { loadMergeEditor } from "../../lib/merge-editor.js";
  import { m } from "../../lib/paraglide/messages.js";

  let { path, local = "", remote = "", onprevious = null, onnext = null, hasPrevious = false, hasNext = false } = $props();
  let MergeEditor = $state(null);
  let editor = $state(null);
  let changeCount = $state(0);
  let activeChange = $state(0);
  let failed = $state(false);
  $effect(() => {
    let stale = false;
    MergeEditor = null;
    failed = false;
    loadMergeEditor().then((component) => { if (!stale) MergeEditor = component; }, () => { if (!stale) failed = true; });
    return () => { stale = true; };
  });
</script>

<section class="dropbox-diff" aria-label={m.dropbox_view_diff()}>
  <nav class="diff-nav" aria-label={m.dropbox_view_diff()}>
    <button class="btn btn-sm lp-control-tonal" disabled={!changeCount} onclick={() => { activeChange = Math.max(0, activeChange - 1); editor?.goToChange(activeChange); }}>{m.historyworkspace_previous_change()}</button>
    <span class="diff-path">{path}</span>
    <button class="btn btn-sm lp-control-tonal" disabled={!changeCount} onclick={() => { activeChange = Math.min(changeCount - 1, activeChange + 1); editor?.goToChange(activeChange); }}>{m.historyworkspace_next_change()}</button>
  </nav>
  {#if MergeEditor}
    <div class="diff-editor"><MergeEditor bind:this={editor} {path} oldText={local} newText={remote} unifiedBelow={720}
      baselineLabel={m.dropbox_diff_local()} targetLabel={m.dropbox_diff_remote()}
      onchanges={(count) => { changeCount = count; activeChange = 0; }} /></div>
  {:else if failed}
    <p role="alert">{m.gitfileworkspace_editor_failed()}</p>
  {:else}
    <p role="status">{m.common_loading()}</p>
  {/if}
</section>

<style>
  .dropbox-diff { display: flex; flex-direction: column; min-width: 0; min-height: 0; height: min(72vh, 52rem); }
  .diff-nav { display: flex; align-items: center; gap: var(--spacing); flex: none; padding-bottom: var(--spacing); }
  .diff-path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: center; }
  .diff-editor { flex: 1; min-height: 0; overflow: hidden; }
  .diff-editor :global(.merge-editor) { height: 100%; }
  @media (max-width: 767px) { .diff-nav .btn { min-height: 2.75rem; } }
</style>
