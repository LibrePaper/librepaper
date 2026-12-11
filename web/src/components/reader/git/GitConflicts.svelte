<script>
  // The Sync tab while a merge is open. It names the merge (the project into
  // the branch, or origin into the branch) and lists the files changed on both
  // sides, each with how many blocks conflict. A file opens to keep one side
  // for its conflicting lines or to Resolve… in the editor, which the reader
  // opens in the main area. Below the list: Commit merge, which waits until
  // every file is settled, then Abort merge and Reveal folder. A local
  // repository is settled in the person's own editor, so it gets the list and
  // Reveal folder only.
  import { m } from "../../../lib/paraglide/messages.js";
  import Icon from "../../Icon.svelte";
  import Modal from "../../Modal.svelte";

  let { connection, link, status, local = false, onconflict = null } = $props();

  const busy = $derived(Boolean(link.busy));
  const merging = $derived(status.merging);
  const conflicts = $derived(merging?.conflicts ?? []);
  const hunks = $derived(merging?.hunks ?? {});
  const fromProject = $derived(merging?.side === "project");
  const branch = $derived(status.branch || m.gitconflicts_branch());
  const title = $derived(fromProject ? m.gitconflicts_merge_project({ branch }) : m.gitconflicts_merge_origin({ branch }));

  let aborting = $state(false);
  let openPath = $state("");
</script>

<div class="git-merge">
  <p class="git-merge-title" role="status">{title}</p>

  {#if local}
    <ul class="git-files" aria-label={m.gitweb_conflict_files()}>
      {#each conflicts as path (path)}
        <li class="git-file">
          <span class="lp-text-warning"><Icon name="triangle-alert" size={14} /></span>
          <span class="git-path" data-tip-wait="long" data-tip={path}>{path}</span>
        </li>
      {/each}
    </ul>
    <p class="panel-meta git-note">{m.gitweb_conflict_resolve_local()}</p>
  {:else}
    {#if conflicts.length}
      <ul class="git-files" aria-label={m.gitweb_conflict_files()}>
        {#each conflicts as path (path)}
          {@const opened = openPath === path}
          <li class="git-file-item">
            <button type="button" class="git-file git-file-button" aria-expanded={opened}
                    onclick={() => (openPath = opened ? "" : path)}>
              <span class="lp-text-warning"><Icon name="triangle-alert" size={14} /></span>
              <span class="git-path" data-tip-wait="long" data-tip={path}>{path}</span>
              {#if hunks[path]}<span class="panel-meta git-count">{m.gitconflicts_count({ count: hunks[path] })}</span>{/if}
              <Icon name={opened ? "chevron-down" : "chevron-right"} size={14} />
            </button>
            {#if opened}
              <div class="git-choices">
                <span class="panel-meta">{m.gitconflicts_for_lines()}</span>
                <span class="git-choice-row">
                  <button type="button" class="git-action" disabled={busy} onclick={() => connection.resolve(path, "incoming")}>
                    {fromProject ? m.gitconflicts_keep_project() : m.gitconflicts_keep_origin()}
                  </button>
                  <button type="button" class="git-action" disabled={busy} onclick={() => connection.resolve(path, "current")}>{m.gitconflicts_keep_branch()}</button>
                  <button type="button" class="git-action" disabled={busy} onclick={() => onconflict?.(path)}>{m.gitconflicts_resolve()}</button>
                </span>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
    {:else}
      <p class="panel-meta git-note">{m.gitconflicts_all_settled()}</p>
    {/if}

    <div class="git-commit">
      <button type="button" class="btn btn-sm lp-control-brand" disabled={busy || !merging?.ready} onclick={() => connection.commitMerge()}>
        {#if link.busy === "commit"}<span class="spinner" aria-hidden="true"></span>{/if}{link.busy === "commit" ? m.gitconflicts_committing() : m.gitconflicts_commit()}
      </button>
    </div>
  {/if}

  <div class="git-row">
    {#if !local}
      <button type="button" class="git-action" disabled={busy} onclick={() => (aborting = true)}>
        {link.busy === "abort" ? m.gitconflicts_aborting() : m.gitconflicts_abort()}
      </button>
    {/if}
    <button type="button" class="git-action" disabled={busy} onclick={() => connection.reveal()}>{m.gitconflicts_reveal()}</button>
  </div>
</div>

<Modal bind:open={aborting}
       title={m.gitconflicts_abort_title()}
       description={fromProject ? m.gitconflicts_abort_project() : m.gitconflicts_abort_origin()}
       confirm={{ label: m.gitconflicts_abort(), tone: "error", onclick: () => { aborting = false; connection.abortMerge(); } }} />

<style>
  .git-merge-title { margin: 0; font-weight: 500; overflow-wrap: anywhere; }
  .git-files { margin: calc(var(--spacing) * 2) 0 0; padding: 0; list-style: none; border-top: 1px solid var(--color-divider); }
  .git-file-item { border-bottom: 1px solid var(--color-divider); }
  .git-file { display: flex; align-items: center; gap: calc(var(--spacing) * 2); min-width: 0; width: 100%; padding-block: calc(var(--spacing) * 1.5); }
  li.git-file { border-bottom: 1px solid var(--color-divider); }
  .git-file-button { border: 0; background: none; color: inherit; font: inherit; text-align: start; cursor: pointer; }
  .git-file-button:hover { background: var(--color-row-hover); }
  .git-path { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-count { flex: none; }
  .git-choices { display: grid; gap: calc(var(--spacing) * .5); padding: 0 0 calc(var(--spacing) * 1.5) calc(var(--spacing) * 6); }
  .git-choice-row { display: flex; flex-wrap: wrap; gap: calc(var(--spacing) * 1); margin-inline-start: calc(var(--spacing) * -1.5); }
  .git-note { margin: calc(var(--spacing) * 2) 0 0; overflow-wrap: anywhere; }
  .git-commit { margin-top: calc(var(--spacing) * 3); }
  .git-commit .btn { width: 100%; }
  .git-row { display: flex; flex-wrap: wrap; align-items: center; gap: calc(var(--spacing) * 2); margin-top: calc(var(--spacing) * 3); }
  .git-action { display: inline-flex; align-items: center; gap: calc(var(--spacing) * 1.5); padding: .15rem .35rem; border: 0; border-radius: .25rem; background: none; color: var(--color-link); font: inherit; cursor: pointer; }
  .git-action:hover:not(:disabled) { background: var(--color-row-hover); }
  .git-action:disabled { opacity: .5; cursor: default; }
  @media (max-width: 767px) {
    .git-action, .git-file-button { min-height: 2.75rem; }
    .git-merge .btn { min-height: 2.75rem; }
  }
</style>
