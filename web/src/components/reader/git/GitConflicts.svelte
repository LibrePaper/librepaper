<script>
  // The Sync tab while a merge is open. It names what is merging into the
  // branch (the project's versions, origin's commits, or a merge a local
  // repository started on its own) and lists the files changed on both
  // sides, each with how many blocks conflict. A file is one row; opening it
  // shows the file in the editor in the main area, where the reader keeps one
  // side or edits the lines. Below the list: Commit merge, which waits until
  // every file is settled, then Abort merge. The folder icon in the tab strip
  // reveals the folder. A local repository gets the same tools as a remote one.
  import { m } from "../../../lib/paraglide/messages.js";
  import Icon from "../../Icon.svelte";
  import Modal from "../../Modal.svelte";

  let { connection, link, status, onconflict = null } = $props();

  const busy = $derived(Boolean(link.busy));
  const merging = $derived(status.merging);
  const conflicts = $derived(merging?.conflicts ?? []);
  const hunks = $derived(merging?.hunks ?? {});
  // "project": Push to repository merged the project's versions in. "origin":
  // Sync with origin merged origin's commits in. "other": a merge in a local
  // repository that the app did not start.
  const source = $derived(merging?.side === "project" ? "project" : status.local ? "other" : "origin");
  const branch = $derived(status.branch || m.gitconflicts_branch());
  // Both sides of a merge the app started are named the same way: the project
  // and the repository. Only a local repository's own merge is named by branch.
  const title = $derived(source === "other" ? m.gitconflicts_title_other({ branch }) : m.gitconflicts_title_both());
  const settled = $derived(source === "other" ? m.gitconflicts_settled_other({ branch }) : m.gitconflicts_settled_both());
  // The finishing button says what it does: it finishes a first sync that
  // waits, or sends the pull or push that the conflicts stopped.
  const finishLabel = $derived(
    status.first_sync === true || link.resume === "first-sync" ? m.gitconflicts_commit_first_sync()
    : link.resume === "pull-project" || link.resume === "sync-origin" ? m.gitconflicts_commit_push()
    : link.resume === "push-project" ? m.gitconflicts_commit_pull()
    : m.gitconflicts_commit()
  );

  let aborting = $state(false);
</script>

<div class="git-merge">
  <p class="git-merge-title" role="status">{title}{#if conflicts.length}<span class="sr-only"> {m.gitconflicts_remaining({ count: conflicts.length })}</span>{/if}</p>

  {#if conflicts.length}
    <p class="panel-meta git-lead">{m.gitconflicts_lead()}</p>
    <div class="git-files-head">
      <span class="lp-text-warning" aria-hidden="true"><Icon name="triangle-alert" size={14} /></span>
      <h3 class="git-files-title">{m.gitconflicts_heading()}</h3>
      <span class="panel-meta git-files-count">{conflicts.length}</span>
    </div>
    <ul class="git-files" aria-label={m.gitweb_conflict_files()}>
      {#each conflicts as path (path)}
        <li class="git-file-item">
          <button type="button" class="git-file" disabled={busy} onclick={() => onconflict?.(path)}>
            <span class="git-file-icon panel-meta" aria-hidden="true"><Icon name="file" size={14} /></span>
            <span class="git-path" data-tip-wait="long" data-tip={path}>{path}</span>
            {#if hunks[path]}<span class="panel-meta git-count">{m.gitconflicts_count({ count: hunks[path] })}</span>{/if}
            <span class="git-resolve">{m.gitconflicts_resolve_row()}<Icon name="chevron-right" size={14} /></span>
          </button>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="panel-meta git-note">{settled}</p>
  {/if}

  <div class="git-commit">
    <button type="button" class="btn btn-sm lp-control-brand" disabled={busy || !merging?.ready} onclick={() => connection.commitMerge()}>
      {#if link.busy === "commit"}<span class="spinner" aria-hidden="true"></span>{/if}{link.busy === "commit" ? m.gitconflicts_committing() : finishLabel}
    </button>
  </div>

  <div class="git-row">
    <button type="button" class="git-action" disabled={busy} onclick={() => (aborting = true)}>
      {link.busy === "abort" ? m.gitconflicts_aborting() : m.gitconflicts_abort()}
    </button>
  </div>
</div>

<Modal bind:open={aborting}
       title={m.gitconflicts_abort_title()}
       description={source === "project" ? m.gitconflicts_abort_project() : source === "origin" ? m.gitconflicts_abort_origin() : m.gitconflicts_abort_other()}
       confirm={{ label: m.gitconflicts_abort(), tone: "error", onclick: () => { aborting = false; connection.abortMerge(); } }} />

<style>
  .git-merge-title { margin: 0; font-weight: 500; overflow-wrap: anywhere; }
  .git-lead { margin: calc(var(--spacing) * 2) 0 0; overflow-wrap: anywhere; }
  .git-files-head { display: flex; align-items: center; gap: calc(var(--spacing) * 2); margin: calc(var(--spacing) * 3) 0 0; }
  .git-files-title { flex: 1 1 0; min-width: 0; margin: 0; font-size: inherit; font-weight: 500; }
  .git-files-count { flex: none; }
  .git-files { margin: calc(var(--spacing) * 1) 0 0; padding: 0; list-style: none; border-top: 1px solid var(--color-divider); }
  .git-file-item { border-bottom: 1px solid var(--color-divider); }
  .git-file { display: flex; align-items: center; gap: calc(var(--spacing) * 2); min-width: 0; width: 100%; padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 1); border: 0; background: none; color: inherit; font: inherit; text-align: start; cursor: pointer; }
  .git-file:hover:not(:disabled) { background: var(--color-row-hover); }
  .git-file:disabled { opacity: .5; cursor: default; }
  .git-file-icon { flex: none; display: inline-flex; }
  .git-path { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-count { flex: none; }
  .git-resolve { flex: none; display: inline-flex; align-items: center; gap: calc(var(--spacing) * 1); color: var(--color-link); }
  .git-note { margin: calc(var(--spacing) * 2) 0 0; overflow-wrap: anywhere; }
  .git-commit { margin-top: calc(var(--spacing) * 3); }
  .git-commit .btn { width: 100%; }
  .git-row { display: flex; flex-wrap: wrap; align-items: center; gap: calc(var(--spacing) * 2); margin-top: calc(var(--spacing) * 3); }
  .git-action { display: inline-flex; align-items: center; gap: calc(var(--spacing) * 1.5); padding: .15rem .35rem; border: 0; border-radius: .25rem; background: none; color: var(--color-link); font: inherit; cursor: pointer; }
  .git-action:hover:not(:disabled) { background: var(--color-row-hover); }
  .git-action:disabled { opacity: .5; cursor: default; }
  @media (max-width: 767px) {
    .git-action, .git-file { min-height: 2.75rem; }
    .git-merge .btn { min-height: 2.75rem; }
  }
</style>
