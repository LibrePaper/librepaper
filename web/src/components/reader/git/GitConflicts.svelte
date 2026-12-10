<script>
  // A merge that stopped on files changed on both sides. It says which merge
  // it is (project into the branch, or origin into the branch). For each file
  // the person keeps one side for the conflicting lines, or opens the editor
  // to settle them by hand. A URL connection can abort the merge; a local one
  // is settled in the person's own editor. After the last file of a first
  // sync, the first sync is finished from here.
  import { m } from "../../../lib/paraglide/messages.js";
  import Modal from "../../Modal.svelte";
  import GitConflictEditor from "./GitConflictEditor.svelte";

  let { connection, link, status, local = false } = $props();

  const busy = $derived(Boolean(link.busy));
  const merging = $derived(status.merging);
  const conflicts = $derived(merging?.conflicts ?? []);
  const fromProject = $derived(merging?.side === "project");
  const incomingLabel = $derived(fromProject ? m.gitconflicts_project() : m.gitconflicts_origin());
  const currentLabel = $derived(status.branch || m.gitconflicts_branch());

  let aborting = $state(false);
  let editing = $state(false);
  let editor = $state(null);

  async function resolve(path) {
    const read = await connection.readConflict(path);
    if (!read) return;
    editor = read;
    editing = true;
  }

  async function save(text) {
    if (await connection.saveConflict(editor.path, text)) editing = false;
  }
</script>

<div class="git-box">
  <p>{fromProject ? m.gitconflicts_stopped_project() : m.gitconflicts_stopped_origin()}</p>
  {#if conflicts.length}
    {#if local}
      <ul class="git-list" aria-label={m.gitweb_conflict_files()}>{#each conflicts as path (path)}<li>{path}</li>{/each}</ul>
      <p>{m.gitweb_conflict_resolve_local()}</p>
    {:else}
      <ul class="git-conflicts" aria-label={m.gitweb_conflict_files()}>
        {#each conflicts as path (path)}
          <li class="git-conflict">
            <span class="git-path" data-tip-wait="long" data-tip={path}>{path}</span>
            <span class="panel-meta">{m.gitconflicts_for_lines()}</span>
            <span class="git-choices">
              <button type="button" class="git-action" disabled={busy} onclick={() => connection.resolve(path, "incoming")}>
                {fromProject ? m.gitconflicts_keep_project() : m.gitconflicts_keep_origin()}
              </button>
              <button type="button" class="git-action" disabled={busy} onclick={() => connection.resolve(path, "current")}>{m.gitconflicts_keep_branch()}</button>
              <button type="button" class="git-action" disabled={busy} onclick={() => resolve(path)}>
                {link.busy === "conflict" ? m.gitconflicts_opening() : m.gitconflicts_resolve()}
              </button>
            </span>
          </li>
        {/each}
      </ul>
    {/if}
  {:else if status.first_sync}
    <p>{m.gitfirstsync_finish_lead()}</p>
    <div class="git-row">
      <button type="button" class="btn btn-sm lp-control-brand" disabled={busy} onclick={() => connection.firstSync("merge")}>
        {link.busy === "first-sync" ? m.gitfirstsync_busy() : m.gitfirstsync_finish()}
      </button>
    </div>
  {/if}
  <div class="git-row">
    <button type="button" class="git-action" disabled={busy} onclick={() => connection.reveal()}>{m.gitconflicts_reveal()}</button>
    {#if !local}
      <button type="button" class="git-action" disabled={busy} onclick={() => (aborting = true)}>
        {link.busy === "abort" ? m.gitconflicts_aborting() : m.gitconflicts_abort()}
      </button>
    {/if}
  </div>
</div>

<Modal bind:open={aborting}
       title={m.gitconflicts_abort_title()}
       description={fromProject ? m.gitconflicts_abort_project() : m.gitconflicts_abort_origin()}
       confirm={{ label: m.gitconflicts_abort(), tone: "error", onclick: () => { aborting = false; connection.abortMerge(); } }} />

{#if editor}
  <GitConflictEditor bind:open={editing} path={editor.path} text={editor.merged} base={editor.base}
                     current={editor.current} incoming={editor.incoming} {currentLabel} {incomingLabel}
                     busy={link.busy === "conflict"} onsave={save} oncancel={() => (editing = false)} />
{/if}

<style>
  .git-box { margin-top: calc(var(--spacing) * 3); padding: calc(var(--spacing) * 2); border-radius: var(--radius-base); background: var(--color-row-hover); overflow-wrap: anywhere; }
  .git-box p { margin: 0 0 calc(var(--spacing) * 1.5); }
  .git-box p:last-child { margin-bottom: 0; }
  .git-list { margin: 0 0 calc(var(--spacing) * 1.5); padding-inline-start: calc(var(--spacing) * 4); font-size: var(--panel-meta-size); }
  .git-conflicts { margin: calc(var(--spacing) * 2) 0 0; padding: 0; list-style: none; border-top: 1px solid var(--color-divider); }
  .git-conflict { display: grid; grid-template-columns: minmax(0, 1fr); gap: calc(var(--spacing) * .5); padding-block: calc(var(--spacing) * 1.5); border-bottom: 1px solid var(--color-divider); }
  .git-path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-choices { display: flex; flex-wrap: wrap; gap: calc(var(--spacing) * 1); margin-inline-start: calc(var(--spacing) * -1.5); }
  .git-row { display: flex; flex-wrap: wrap; align-items: center; gap: calc(var(--spacing) * 2); margin-top: calc(var(--spacing) * 2); }
  .git-action { display: inline-flex; align-items: center; gap: calc(var(--spacing) * 1.5); padding: .15rem .35rem; border: 0; border-radius: .25rem; background: none; color: var(--color-link); font: inherit; cursor: pointer; }
  .git-action:hover:not(:disabled) { background: var(--color-row-hover); }
  .git-action:disabled { opacity: .5; cursor: default; }
  @media (max-width: 767px) {
    .git-action { min-height: 2.75rem; }
    .git-box .btn { min-height: 2.75rem; }
  }
</style>
