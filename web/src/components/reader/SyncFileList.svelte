<script>
  // The files a transfer would move, one row each: an icon, the path, and the
  // kind of change when there is one. `files` holds paths or entries
  // `{ path, change?, icon?, note?, failed? }`. With `onopen`, a row is a
  // button that calls it with the path. `limit` shows that many rows, with a
  // button that shows the rest; 0 shows all.
  import { m } from "../../lib/paraglide/messages.js";
  import Icon from "../Icon.svelte";
  import SyncMore from "./SyncMore.svelte";

  let { files = [], limit = 0, onopen = null, disabled = false } = $props();

  // The one-letter marks are git's own (A, M, D, R); the tooltip says the word.
  const MARK = { added: "A", modified: "M", deleted: "D", renamed: "R" };
  const NAME = {
    added: () => m.gitlist_added(),
    modified: () => m.gitlist_modified(),
    deleted: () => m.gitlist_deleted(),
    renamed: () => m.gitlist_renamed(),
  };
  const entries = $derived(files.map((file) => (typeof file === "string" ? { path: file } : file)));
  let expanded = $state(false);
  const shown = $derived(limit && !expanded ? entries.slice(0, limit) : entries);
</script>

{#snippet label(entry)}
  <Icon name={entry.icon ?? "file"} size={14} />
  <span class="path" data-tip-wait="long" data-tip={entry.path}>{entry.path}</span>
  {#if entry.note}<span class="note">{entry.note}</span>{/if}
{/snippet}

{#if entries.length}
  <ul class="file-list">
    {#each shown as entry (entry.path)}
      <li class={{ failed: entry.failed }}>
        {#if onopen}
          <button type="button" class="file-open" aria-label={m.gitlist_open_changes({ path: entry.path })} {disabled} onclick={() => onopen(entry.path)}>
            {@render label(entry)}
          </button>
        {:else}
          <span class="file-open">{@render label(entry)}</span>
        {/if}
        {#if entry.change}
          <span class="kind mark-{entry.change}" data-tip={NAME[entry.change]?.() ?? ""}>
            <span aria-hidden="true">{MARK[entry.change] ?? ""}</span><span class="sr-only">{NAME[entry.change]?.() ?? ""}</span>
          </span>
        {/if}
      </li>
    {/each}
  </ul>
  <SyncMore total={entries.length} {limit} bind:expanded />
{/if}

<style>
  .note { flex: none; color: var(--panel-muted); }
  .file-list { display: grid; margin: var(--spacing) 0 0; padding: 0; list-style: none; font-size: var(--panel-meta-size); }
  li { display: flex; align-items: center; gap: var(--spacing); min-height: 30px; min-width: 0; }
  .file-open { display: flex; align-items: center; gap: var(--spacing); min-width: 0; overflow: hidden; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: start; }
  button.file-open { color: var(--color-link); cursor: pointer; }
  button.file-open:hover:not(:disabled) { text-decoration: underline; }
  .file-open :global(svg) { flex: none; color: var(--panel-muted); }
  .path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .kind { flex: none; margin-inline-start: auto; min-width: 1ch; text-align: center; font-family: var(--font-mono, monospace); font-weight: 600; }
  .mark-added { color: var(--color-success-text); }
  .mark-modified { color: var(--color-warning-text); }
  .mark-deleted { color: var(--color-error-text); }
  .mark-renamed { color: var(--panel-muted); }
  .failed { color: var(--color-error-text); }
  @media (max-width: 767px) {
    button.file-open { min-height: 2.75rem; }
  }
</style>
