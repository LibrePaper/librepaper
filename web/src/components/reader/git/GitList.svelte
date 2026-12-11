<script>
  // The lists the Git panel shows in more than one place: commits (the
  // project's versions, origin's commits) and files, with the kind of change
  // when there is one. A path with no kind is just listed. `limit` shows that
  // many entries of each list, with a button that shows the rest and then one
  // that shows the first ones again; 0 shows all.
  // With `onopen`, each file is a button that calls it with the path.
  import { since } from "../../../lib/dates.js";
  import { m } from "../../../lib/paraglide/messages.js";
  import Icon from "../../Icon.svelte";

  // `sha` is off for the project's versions, which are named rather than numbered.
  let { commits = [], total = 0, files = [], remoteWeb = "", sha = true, limit = 0, onopen = null } = $props();

  // The one-letter marks are git's own (A, M, D, R); the tooltip says the word.
  const MARK = { added: "A", modified: "M", deleted: "D", renamed: "R" };
  const NAME = {
    added: () => m.gitlist_added(),
    modified: () => m.gitlist_modified(),
    deleted: () => m.gitlist_deleted(),
    renamed: () => m.gitlist_renamed(),
  };
  const entries = $derived(files.map((file) => (typeof file === "string" ? { path: file, change: "" } : file)));
  const hidden = $derived(Math.max(0, total - commits.length));
  let commitsOpen = $state(false);
  let filesOpen = $state(false);
  const shownCommits = $derived(limit && !commitsOpen ? commits.slice(0, limit) : commits);
  const shownEntries = $derived(limit && !filesOpen ? entries.slice(0, limit) : entries);
</script>

{#if commits.length}
  <ul class="git-items">
    {#each shownCommits as commit (commit.commit)}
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
  {#if commits.length > shownCommits.length}
    <button type="button" class="git-more-button" onclick={() => (commitsOpen = true)}>{m.gitlist_show_more({ count: commits.length - shownCommits.length })}</button>
  {:else if limit && commitsOpen && commits.length > limit}
    <button type="button" class="git-more-button" onclick={() => (commitsOpen = false)}>{m.common_show_less()}</button>
  {/if}
  {#if hidden}<p class="panel-meta git-more">{m.gitlist_more_commits({ count: hidden })}</p>{/if}
{/if}
{#snippet fileRow(entry)}
  <span class="git-file-icon"><Icon name="file" size={14} /></span>
  <span class="git-path-text" data-tip-wait="long" data-tip={entry.path}>{entry.path}</span>
  {#if entry.change}
    <span class="git-mark-letter git-mark-{entry.change}" data-tip={NAME[entry.change]?.() ?? ""}>{MARK[entry.change] ?? ""}<span class="sr-only"> {NAME[entry.change]?.() ?? ""}</span></span>
  {/if}
{/snippet}

{#if entries.length}
  <ul class="git-items">
    {#each shownEntries as entry (entry.path)}
      <li class="git-file">
        {#if onopen}
          <button type="button" class="git-file-row" aria-label={m.gitlist_open_changes({ path: entry.path })} onclick={() => onopen(entry.path)}>
            {@render fileRow(entry)}
          </button>
        {:else}
          <div class="git-file-row">{@render fileRow(entry)}</div>
        {/if}
      </li>
    {/each}
  </ul>
  {#if entries.length > shownEntries.length}
    <button type="button" class="git-more-button" onclick={() => (filesOpen = true)}>{m.gitlist_show_more({ count: entries.length - shownEntries.length })}</button>
  {:else if limit && filesOpen && entries.length > limit}
    <button type="button" class="git-more-button" onclick={() => (filesOpen = false)}>{m.common_show_less()}</button>
  {/if}
{/if}

<style>
  .git-items { margin: calc(var(--spacing) * 1) 0 0; padding: 0; list-style: none; font-size: var(--panel-meta-size); }
  .git-items li { display: flex; align-items: baseline; gap: calc(var(--spacing) * 1.5); min-width: 0; padding-block: calc(var(--spacing) * .5); }
  .git-sha { flex: none; font-family: var(--font-mono, monospace); }
  .git-subject { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-items li.git-file { align-items: center; }
  .git-file-row { display: flex; flex: 1 1 auto; align-items: center; gap: calc(var(--spacing) * 1.5); min-width: 0; }
  /* A row that opens its file is a button with no chrome: the text stays where it was, and hover shows the row. */
  button.git-file-row { margin-inline: calc(var(--spacing) * -1); padding-inline: calc(var(--spacing) * 1); border: 0; border-radius: .25rem; background: none; color: inherit; font: inherit; text-align: start; cursor: pointer; }
  button.git-file-row:hover { background: var(--color-row-hover); }
  .git-file-icon { display: inline-flex; flex: none; color: var(--panel-muted); }
  .git-mark-letter { flex: none; margin-inline-start: auto; padding-inline-start: calc(var(--spacing) * 1); font-family: var(--font-mono, monospace); font-weight: 600; }
  .git-mark-added { color: var(--color-success-text); }
  .git-mark-modified { color: var(--color-warning-text); }
  .git-mark-deleted { color: var(--color-error-text); }
  .git-mark-renamed { color: var(--panel-muted); }
  .git-path-text { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-more { margin: calc(var(--spacing) * 1) 0 0; }
  .git-more-button { display: block; margin-top: calc(var(--spacing) * 1); padding: .15rem .35rem; border: 0; border-radius: .25rem; background: none; color: var(--color-link); font: inherit; font-size: var(--panel-meta-size); cursor: pointer; }
  .git-more-button:hover { background: var(--color-row-hover); }
  @media (max-width: 767px) {
    .git-more-button { min-height: 2.75rem; }
    button.git-file-row { min-height: 2.75rem; }
  }
  a { color: var(--color-link); }
</style>
