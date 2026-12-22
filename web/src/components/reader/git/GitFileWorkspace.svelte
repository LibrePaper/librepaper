<script>
  // One file's changes from the Git panel's Incoming or Outgoing list, shown
  // read-only in the main editing area. Incoming: what the project would
  // receive from the repository. Outgoing: what the repository would receive
  // from the project. The text is read from `connection` whenever `path` or
  // `side` changes.
  import { untrack } from "svelte";
  import { loadMergeEditor } from "../../../lib/merge-editor.js";
  import { m } from "../../../lib/paraglide/messages.js";
  import ComparisonBar from "../ComparisonBar.svelte";

  let { connection, path, side, comparison = null, onclose } = $props();

  let MergeEditor = $state(null);
  let mergeFailed = $state(false);
  let read = $state.raw(/** @type {any} */ (null));
  let failed = $state(false);

  const outgoing = $derived(side === "outgoing");
  const says = $derived(comparison ? path : outgoing ? m.gitfileworkspace_says_outgoing({ path }) : m.gitfileworkspace_says_incoming({ path }));
  // The left side is the one the file's changes come from: the project's
  // version when incoming, the repository's when outgoing.
  const oldLabel = $derived(comparison ? m.dropbox_diff_local() : outgoing ? m.gitfileworkspace_repository() : m.gitfileworkspace_project());
  const newLabel = $derived(comparison ? m.dropbox_diff_remote() : outgoing ? m.gitfileworkspace_project() : m.gitfileworkspace_repository());
  const showsText = $derived(Boolean(read) && !read.problem && !read.binary && !read.too_large);
  const oldText = $derived(read?.old ?? "");
  const newText = $derived(read?.new ?? "");
  const note = $derived(!showsText ? ""
    : read.old == null ? m.gitfileworkspace_added()
      : read.new == null ? m.gitfileworkspace_removed()
        : read.old === read.new ? m.gitfileworkspace_same() : "");

  // Read again whenever the file or the side changes. An answer that arrives
  // after a newer request is dropped.
  $effect(() => {
    const target = path;
    const which = side;
    if (comparison) { read = comparison; failed = false; return; }
    read = null;
    failed = false;
    let stale = false;
    untrack(() => connection.readFile(target, which)).then(
      (answer) => { if (!stale) read = answer; },
      () => { if (!stale) failed = true; },
    );
    return () => { stale = true; };
  });

  // The comparison editor is fetched only once there is text to show.
  $effect(() => {
    if (!showsText || MergeEditor || mergeFailed) return;
    loadMergeEditor().then(
      (component) => (MergeEditor = component),
      () => (mergeFailed = true),
    );
  });

  const keydown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onclose?.();
    }
  };
</script>

<!-- Escape closes from anywhere inside, the editor included. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section class="git-file-workspace" aria-label={says} aria-busy={!read && !failed} onkeydown={keydown}>
  <ComparisonBar says={says} onclose={() => onclose?.()} />
  {#if failed}
    <p class="git-file-problem" role="alert">{m.common_desktop_app_failed()}</p>
  {:else if !read}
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
        <MergeEditor {path} {oldText} {newText} unifiedBelow={720}
                     baselineLabel={oldLabel} targetLabel={newLabel} />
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
