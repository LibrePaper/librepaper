<script>
  // What a transfer will do, shown in place of the Sync tab until it is
  // confirmed or cancelled, read from the last check. Push to repository lists
  // the versions and files that will arrive, Pull from repository lists the files
  // and names the version, Sync with origin lists what comes in and what goes
  // out. Nothing runs until the confirm button.
  import { untrack } from "svelte";
  import { m } from "../../../lib/paraglide/messages.js";
  import Icon from "../../Icon.svelte";
  import GitList from "./GitList.svelte";

  let {
    // "pull" | "push" | "sync"
    kind = "pull",
    check = null,
    branch = "",
    reviewBranch = "",
    // "branch" | "review", for sync
    target = "branch",
    remoteWeb = "",
    onconfirm,
    oncancel,
  } = $props();

  // The version name starts as the commit summary.
  let message = $state(untrack(() => check?.branch?.message ?? ""));

  const project = $derived(check?.project ?? null);
  const outgoing = $derived(check?.branch ?? null);
  const origin = $derived(check?.origin && !check.origin.error ? check.origin : null);
  const review = $derived(kind === "sync" && target === "review");

  const title = $derived(kind === "pull" ? m.gitpreview_pull_title()
    : kind === "push" ? m.gitpreview_push_title()
    : review ? m.gitpreview_review_title() : m.gitpreview_sync_title());
  const sentence = $derived(kind === "pull" ? m.gitpreview_pull_body({ branch })
    : kind === "push" ? m.gitpreview_push_body()
    : review ? m.gitpreview_review_body({ branch: reviewBranch })
    : m.gitpreview_sync_body({ branch }));
  // Whether the check holds what this action's preview shows.
  const ready = $derived(kind === "pull" ? Boolean(project) : kind === "push" ? Boolean(outgoing) : Boolean(origin));
  // Nothing to move: the transfer is refused here rather than run for nothing.
  const empty = $derived.by(() => {
    if (!check) return false;
    if (kind === "pull") return !project || (!project.versions_total && !project.files.length);
    if (kind === "push") return !outgoing || !outgoing.files.length;
    return false;
  });
</script>

<div class="git-preview">
  <button type="button" class="git-back" onclick={oncancel}>
    <Icon name="arrow-left" size={14} /><span>{title}</span>
  </button>
  <p class="git-sentence">{sentence}</p>

  {#if !ready}
    <p class="panel-meta" role="status"><span class="spinner" aria-hidden="true"></span> {m.gitstatus_checking()}</p>
  {:else if kind === "pull"}
    {#if empty}
      <p class="panel-meta">{m.gitpreview_pull_empty()}</p>
    {:else if project}
      {#if project.versions_total}
        <details class="git-details">
          <summary><span class="git-chev" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>{m.gitpreview_versions({ count: project.versions_total })}</summary>
          <GitList commits={project.versions} total={project.versions_total} sha={false} />
        </details>
      {/if}
      {#if project.files.length}
        <details class="git-details">
          <summary><span class="git-chev" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>{m.gitpreview_files({ count: project.files.length })}</summary>
          <GitList files={project.files} />
        </details>
      {/if}
    {/if}
  {:else if kind === "push"}
    {#if outgoing}
      <label class="panel-meta git-label" for="git-preview-message">{m.gitpreview_version_name()}</label>
      <input id="git-preview-message" class="input" type="text" autocomplete="off" bind:value={message} />
      {#if outgoing.author}<p class="panel-meta git-author">{m.gitpreview_author({ author: outgoing.author })}</p>{/if}
      {#if empty}
        <p class="panel-meta">{m.gitpreview_push_empty()}</p>
      {:else}
        <details class="git-details">
          <summary><span class="git-chev" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>{m.gitpreview_files({ count: outgoing.files.length })}</summary>
          <GitList files={outgoing.files} />
        </details>
      {/if}
    {/if}
  {:else if origin}
    <p class="panel-meta git-author">{m.gitpreview_destination({ branch: review ? reviewBranch : branch })}</p>
    {#if origin.incoming_total}
      <details class="git-details">
        <summary><span class="git-chev" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>{m.gitpreview_incoming({ count: origin.incoming_total })}</summary>
        <GitList commits={origin.incoming} total={origin.incoming_total} {remoteWeb} />
      </details>
    {/if}
    {#if origin.outgoing_total}
      <details class="git-details">
        <summary><span class="git-chev" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>{m.gitpreview_outgoing({ count: origin.outgoing_total })}</summary>
        <GitList commits={origin.outgoing} total={origin.outgoing_total} {remoteWeb} />
      </details>
    {/if}
  {/if}

  <div class="git-row">
    <button type="button" class="btn btn-sm lp-control-brand"
            disabled={!ready || empty || (kind === "push" && !message.trim())}
            onclick={() => onconfirm?.(kind === "push" ? message.trim() : undefined)}>{title}</button>
    <button type="button" class="btn btn-sm" onclick={oncancel}>{m.common_cancel()}</button>
  </div>
</div>

<style>
  .git-back { display: inline-flex; align-items: center; gap: calc(var(--spacing) * 1.5); max-width: 100%; padding: .15rem .35rem; margin-inline-start: calc(var(--spacing) * -1.5); border: 0; border-radius: .25rem; background: none; color: inherit; font: inherit; font-weight: 500; cursor: pointer; }
  .git-back:hover { background: var(--color-row-hover); }
  .git-back span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-sentence { margin: calc(var(--spacing) * 1.5) 0 0; overflow-wrap: anywhere; }
  .git-label { display: block; margin-top: calc(var(--spacing) * 3); }
  .git-author { margin: calc(var(--spacing) * 1.5) 0 0; overflow-wrap: anywhere; }
  .git-details { margin-top: calc(var(--spacing) * 2); }
  .git-details summary { display: flex; align-items: center; gap: calc(var(--spacing) * 1.5); cursor: pointer; list-style: none; }
  .git-details summary::-webkit-details-marker { display: none; }
  .git-chev { flex: none; display: inline-flex; transition: transform .15s; }
  details[open] > summary .git-chev { transform: rotate(90deg); }
  .git-row { display: flex; flex-wrap: wrap; align-items: center; gap: calc(var(--spacing) * 2); margin-top: calc(var(--spacing) * 4); }
  @media (max-width: 767px) {
    .git-back { min-height: 2.75rem; }
    .git-preview .btn { min-height: 2.75rem; }
  }
</style>
