<script>
  import { tick, untrack } from "svelte";
  import { loadMergeEditor } from "../../../lib/merge-editor.js";
  import { m } from "../../../lib/paraglide/messages.js";
  import IconButton from "../../IconButton.svelte";
  import ComparisonBar from "../ComparisonBar.svelte";

  /** @type {{ file: import("../../../lib/reader/comparison.svelte.js").SyncFile, onclose: () => void }} */
  let { file, onclose } = $props();

  let MergeEditor = $state(null);
  let mergeFailed = $state(false);
  let read = $state.raw(/** @type {import("../../../lib/reader/comparison.svelte.js").SyncFileDiff | null} */ (null));
  let mergeEditor = $state(null);
  let changeCount = $state(0);
  let activeChange = $state(0);

  const showsText = $derived(read && !read.problem && !read.binary && !read.too_large);
  const note = $derived(!showsText || !read ? ""
    : read.old == null ? m.gitfileworkspace_added()
      : read.new == null ? m.gitfileworkspace_removed()
        : read.old === read.new ? m.gitfileworkspace_same() : "");

  $effect(() => {
    const requested = file;
    read = null;
    changeCount = 0;
    activeChange = 0;
    if (!requested.valid()) return;
    let cancelled = false;
    untrack(requested.read).then((answer) => {
      if (!cancelled && requested === file && requested.valid()) read = answer;
    });
    return () => { cancelled = true; };
  });

  $effect(() => {
    if (!showsText || MergeEditor || mergeFailed) return;
    loadMergeEditor().then(
      (component) => (MergeEditor = component),
      () => (mergeFailed = true),
    );
  });

  function go(index) {
    if (index < 0 || index >= changeCount) return;
    activeChange = index;
    mergeEditor?.goToChange(index);
  }

  const keydown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onclose();
    } else if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      go(activeChange + (event.key === "ArrowUp" ? -1 : 1));
    }
  };
</script>

<!-- Escape closes from anywhere inside, the editor included. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section class="git-file-workspace" aria-label={file.says} aria-busy={!read} onkeydown={keydown}>
  <ComparisonBar says={file.says} {onclose}>
    {#if showsText && MergeEditor}
      <span class="panel-meta panel-muted">{changeCount
        ? m.historyworkspace_change_position({ index: activeChange + 1, count: changeCount })
        : m.historyworkspace_no_changes()}</span>
      <IconButton icon="chevron-up" label={m.historyworkspace_previous_change()} size="btn-icon-sm"
                  disabled={activeChange <= 0} onclick={() => go(activeChange - 1)} />
      <IconButton icon="chevron-down" label={m.historyworkspace_next_change()} size="btn-icon-sm"
                  disabled={activeChange >= changeCount - 1} onclick={() => go(activeChange + 1)} />
    {/if}
  </ComparisonBar>
  {#if !read}
    <p class="git-file-note" role="status">{m.common_loading()}</p>
  {:else if read.problem}
    <p class="git-file-problem" role="alert">{read.problem}</p>
  {:else if read.binary}
    <p class="git-file-note">{m.gitfileworkspace_binary()}</p>
  {:else if read.too_large}
    <p class="git-file-note">{m.gitfileworkspace_too_large()}</p>
  {:else}
    {#if note}<p class="git-file-note">{note}</p>{/if}
    <div class="git-file-host">
      {#if MergeEditor}
        <MergeEditor bind:this={mergeEditor} path={file.path} oldText={read.old ?? ""} newText={read.new ?? ""}
                     unifiedBelow={720} baselineLabel={file.oldLabel} targetLabel={file.newLabel}
                     onchanges={(count) => {
                       changeCount = count;
                       activeChange = 0;
                       if (count > 0) void tick().then(() => go(0));
                     }} />
      {:else if mergeFailed}
        <p role="alert">{m.gitfileworkspace_editor_failed()}</p>
      {:else}
        <p role="status">{m.common_loading()}</p>
      {/if}
    </div>
  {/if}
</section>

<style>
  .git-file-workspace { display: flex; flex-direction: column; min-height: 0; height: 100%; }
  .git-file-note { margin: 0; padding: calc(var(--spacing) * 2); font-size: var(--text-sm); }
  .git-file-problem { margin: 0; padding: calc(var(--spacing) * 2); color: var(--color-error); }
  .git-file-host { flex: 1; min-height: 0; overflow: hidden; }
  .git-file-host :global(.merge-editor) { height: 100%; }
</style>
