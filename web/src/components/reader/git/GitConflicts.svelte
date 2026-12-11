<script>
  // The Sync tab while a merge is open. It names what is merging into the
  // branch (the project's versions, origin's commits, or a merge a local
  // repository started on its own) and lists the files changed on both
  // sides, each with how many blocks conflict. A file opens to keep one side
  // for its conflicting lines or to Resolve… in the editor, which the reader
  // opens in the main area. Below the list: Commit merge, which waits until
  // every file is settled, then Abort merge. The folder icon in the tab strip reveals the folder. A local
  // repository gets the same tools as a remote one.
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
  const title = $derived(
    source === "project" ? m.gitconflicts_title_project({ branch })
    : source === "origin" ? m.gitconflicts_title_origin({ branch })
    : m.gitconflicts_title_other({ branch })
  );
  const settled = $derived(
    source === "project" ? m.gitconflicts_settled_project({ branch })
    : source === "origin" ? m.gitconflicts_settled_origin({ branch })
    : m.gitconflicts_settled_other({ branch })
  );

  let aborting = $state(false);
  let openPath = $state("");
</script>

<div class="git-merge">
  <p class="git-merge-title" role="status">{title}{#if conflicts.length}<span class="panel-meta git-remaining">{m.gitconflicts_remaining({ count: conflicts.length })}</span>{/if}</p>

  {#if conflicts.length}
    <p class="panel-meta git-lead">{m.gitconflicts_lead()}</p>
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
                  {source === "project" ? m.gitconflicts_keep_project() : source === "origin" ? m.gitconflicts_keep_origin() : m.gitconflicts_keep_incoming()}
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
    <p class="panel-meta git-note">{settled}</p>
  {/if}

  <div class="git-commit">
    <button type="button" class="btn btn-sm lp-control-brand" disabled={busy || !merging?.ready} onclick={() => connection.commitMerge()}>
      {#if link.busy === "commit"}<span class="spinner" aria-hidden="true"></span>{/if}{link.busy === "commit" ? m.gitconflicts_committing() : m.gitconflicts_commit()}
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
  .git-remaining { margin-inline-start: calc(var(--spacing) * 2); font-weight: 400; }
  .git-lead { margin: calc(var(--spacing) * 2) 0 0; overflow-wrap: anywhere; }
  .git-files { margin: calc(var(--spacing) * 2) 0 0; padding: 0; list-style: none; border-top: 1px solid var(--color-divider); }
  .git-file-item { border-bottom: 1px solid var(--color-divider); }
  .git-file { display: flex; align-items: center; gap: calc(var(--spacing) * 2); min-width: 0; width: 100%; padding-block: calc(var(--spacing) * 1.5); }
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
