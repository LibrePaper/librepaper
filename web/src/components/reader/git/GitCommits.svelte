<script>
  // The commits the Git panel lists: the project's versions and origin's
  // commits. `limit` shows that many, with a button that shows the rest; 0
  // shows all.
  import { since } from "../../../lib/dates.js";
  import { m } from "../../../lib/paraglide/messages.js";
  import SyncMore from "../SyncMore.svelte";

  // `sha` is off for the project's versions, which are named rather than numbered.
  let { commits = [], total = 0, remoteWeb = "", sha = true, limit = 0 } = $props();

  const hidden = $derived(Math.max(0, total - commits.length));
  let expanded = $state(false);
  const shown = $derived(limit && !expanded ? commits.slice(0, limit) : commits);
</script>

{#if commits.length}
  <ul class="git-items">
    {#each shown as commit (commit.commit)}
      <li>
        {#if !sha}
          <!-- a version is known by its name -->
        {:else if remoteWeb}
          <a class="git-sha" href="{remoteWeb}/commit/{commit.commit}" target="_blank" rel="noopener noreferrer">{commit.short}</a>
        {:else}
          <span class="git-sha">{commit.short}</span>
        {/if}
        <span class="git-subject">{commit.subject}</span>
        <span class="panel-meta">{[commit.author, since(commit.when)].filter(Boolean).join(" · ")}</span>
      </li>
    {/each}
  </ul>
  <SyncMore total={commits.length} {limit} bind:expanded />
  {#if hidden}<p class="panel-meta git-more">{m.gitlist_more_commits({ count: hidden })}</p>{/if}
{/if}

<style>
  .git-items { margin: calc(var(--spacing) * 1) 0 0; padding: 0; list-style: none; font-size: var(--panel-meta-size); }
  .git-items li { display: flex; align-items: baseline; gap: calc(var(--spacing) * 1.5); min-width: 0; padding-block: calc(var(--spacing) * .5); }
  .git-sha { flex: none; font-family: var(--font-mono, monospace); }
  .git-subject { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-more { margin: calc(var(--spacing) * 1) 0 0; }
  a { color: var(--color-link); }
</style>
