<script>
  import { locale } from "../../lib/locale.js";
  import { m } from "../../lib/paraglide/messages.js";
  import Icon from "../Icon.svelte";
  import { resolve } from "../../lib/dropbox/plan.js";
  import SyncPull from "./SyncPull.svelte";

  let { rows = $bindable([]), disabled = false, emptyTarget = false, onDiff, failedPath = "", localFolder = false, versionName = $bindable(""), onTransfer } = $props();

  const limit = 5;
  let expanded = $state({ conflicts: false, incoming: false, outgoing: false, blocked: false });
  const conflicts = $derived(rows.filter((row) => row.kind === "conflict"));
  const incoming = $derived(rows.filter((row) => row.action === "import" || row.action === "deleteLocal"));
  const outgoing = $derived(rows.filter((row) => row.action === "export" || row.action === "deleteRemote"));
  const blocked = $derived(rows.filter((row) => row.kind === "blocked"));
  const allowed = (row, side) => side !== "remote" || !row.emptyTarget;
  const eligible = (side) => conflicts.filter((row) => allowed(row, side));
  const bulkSide = (side) => eligible(side).length > 0 && eligible(side).every((row) => row.action === resolve(row, side));
  const pullLabel = $derived(m.sync_pull_count({ count: incoming.length }));
  const pushLabel = $derived(localFolder ? m.syncfolderchanges_push({ count: outgoing.length }) : m.sync_push_dropbox({ count: outgoing.length }));
  const remoteName = $derived(localFolder ? m.localfolder_title() : m.dropbox_title());
  const radioPrefix = $derived(localFolder ? "folder" : "dropbox");
  const incomingFiles = $derived(incoming.filter(row => row.kind !== "conflict"));
  const outgoingFiles = $derived(outgoing.filter(row => row.kind !== "conflict"));

  function setAll(side) {
    for (const row of eligible(side)) row.action = resolve(row, side);
  }
  function setOne(row, side) {
    if (allowed(row, side)) row.action = resolve(row, side);
  }
  function sideLabel(row, side) {
    if (side === "skip") return m.common_skip();
    const entry = side === "local" ? row.local : row.remote;
    return entry ? (side === "local" ? m.dropbox_local_side() : remoteName) : m.gitlist_deleted();
  }
  function changeMark(row) {
    if (row.action.startsWith("delete")) return { letter: "D", label: m.gitlist_deleted(), tone: "deleted" };
    if (row.local && row.remote) return { letter: "M", label: m.gitlist_modified(), tone: "modified" };
    return { letter: "A", label: m.gitlist_added(), tone: "added" };
  }
  function fileIcon(row) {
    return row.local?.kind === "asset" || row.remote?.kind === "asset" ? "image" : "file";
  }
</script>

{#snippet disclosure(group, count)}
  {#if count > limit}
    <button type="button" class="more-files" aria-expanded={expanded[group]}
      onclick={() => expanded[group] = !expanded[group]}>
      {expanded[group] ? m.changes_show_less() : m.gitlist_show_more({ count: count - limit })}
    </button>
  {/if}
{/snippet}

<div class="dropbox-sync">
  {#if conflicts.length}
    <section class="conflicts" aria-label={m.sync_conflicts()}>
      <header class="conflict-heading"><h3>{m.sync_conflicts()}</h3></header>
      <div class="conflict-labels"><strong>{m.sync_keep()}</strong><span>{m.dropbox_local_side()}</span><span>{remoteName}</span><span>{m.common_skip()}</span></div>
      <div class="conflict-bulk"><strong>{m.sync_all()}</strong>{#each ["local", "remote", "skip"] as side (side)}<label class="radio-cell"><input type="radio" name={`${radioPrefix}-conflict-all`} value={side} checked={bulkSide(side)} disabled={disabled || !eligible(side).length} onchange={() => setAll(side)} /><span class="sr-only">{side === "local" ? m.dropbox_local_side() : side === "remote" ? remoteName : m.common_skip()}</span></label>{/each}</div>
      <ul class="conflict-list">
        {#each expanded.conflicts ? conflicts : conflicts.slice(0, limit) as row (row.path)}
          <li class:failed={failedPath === row.path}>
            <button class="conflict-file" type="button" data-tip={m.gitlist_open_changes({ path: row.path })} aria-label={m.gitlist_open_changes({ path: row.path })} onclick={() => onDiff?.(row)} disabled={disabled}>
              <span>{row.path}</span><Icon name="diff" size={14} />
            </button>
            {#each ["local", "remote", "skip"] as side (side)}
              <label class="radio-cell"><input type="radio" name={`${radioPrefix}-conflict-file-${row.path}`} value={side} checked={row.action === (side === "skip" ? "skip" : resolve(row, side))} disabled={disabled || !allowed(row, side)} onchange={() => setOne(row, side)} /><span class="sr-only">{sideLabel(row, side)}: {row.path}</span></label>
            {/each}
            {#if !row.local || !row.remote}
              <span class="deleted-side">{m.dropbox_delete_choice({ side: row.local ? remoteName : m.dropbox_local_side() })}</span>
            {/if}
          </li>
        {/each}
      </ul>
      {@render disclosure("conflicts", conflicts.length)}
    </section>
  {/if}

  {#each [true, false] as pull}
    {@const files = pull ? incomingFiles : outgoingFiles}
    {@const group = pull ? "incoming" : "outgoing"}
    {#if pull ? incoming.length : outgoing.length}
      <section class="change-section">
        {#if files.length}
          <header>
            <h3>{pull ? (localFolder ? m.syncfolderchanges_changed() : m.sync_changed_dropbox()) : m.sync_changed_project()}</h3>
            <span class="panel-meta">{files.length.toLocaleString(locale())}</span>
          </header>
          <ul>
            {#each expanded[group] ? files : files.slice(0, limit) as row (row.path)}
              {@const mark = changeMark(row)}
              <li class:failed={failedPath === row.path}>
                <button class="ordinary-file" type="button" data-tip={m.gitlist_open_changes({ path: row.path })}
                  aria-label={m.gitlist_open_changes({path: row.path})} onclick={() => onDiff(row)} {disabled}>
                  <Icon name={fileIcon(row)} size={14} /><span class="path">{row.path}</span>
                </button>
                <span class="kind sync-mark-{mark.tone}" data-tip={mark.label}>
                  <span aria-hidden="true">{mark.letter}</span><span class="sr-only">{mark.label}</span>
                </span>
              </li>
            {/each}
          </ul>
          {@render disclosure(group, files.length)}
        {/if}
        {#if pull}
          <SyncPull label={pullLabel} bind:versionName disabled={disabled || emptyTarget} onclick={() => onTransfer("pull")} />
        {:else}
          <div class="push-action">
            <button class="btn btn-sm lp-control-tonal-brand" {disabled} onclick={() => onTransfer("push")}>
              <Icon name="arrow-up" size={14} />{pushLabel}
            </button>
          </div>
        {/if}
      </section>
    {/if}
  {/each}
  {#if blocked.length}
    <section class="change-section blocked">
      <ul>
        {#each expanded.blocked ? blocked : blocked.slice(0, limit) as row (row.path)}
          <li>
            <Icon name="triangle-alert" size={14} />
            <span class="path">{row.path}</span>
            <span>{m.dropbox_blocked_label()}</span>
          </li>
        {/each}
      </ul>
      {@render disclosure("blocked", blocked.length)}
    </section>
  {/if}
</div>

<style>
  .dropbox-sync { display:grid; gap:calc(var(--spacing) * 3); min-width:0; color:var(--color-text); font-size:var(--panel-meta-size); }
  h3 { margin:0; font-size:var(--panel-font-size); font-weight:var(--panel-title-weight); }
  .conflict-heading,.change-section header { display:flex; align-items:center; justify-content:space-between; min-height:2rem; }

  .conflict-labels,.conflict-bulk,.conflict-list li { display:grid; grid-template-columns:minmax(0,1fr) 76px 62px 42px; align-items:center; }
  .conflict-labels { min-height:1.8rem; color:var(--panel-muted); }
  .conflict-labels strong { color:var(--color-text); font-weight:500; }
  .conflict-labels span { text-align:center; }
  .conflict-bulk { min-height:1.8rem; border-bottom:1px solid var(--color-divider); }
  .conflict-bulk strong { font-weight:600; }
  .conflict-list,.change-section ul { display:grid; margin:0; padding:0; list-style:none; }
  .conflict-list li { min-height:30px; }
  .conflict-file, .ordinary-file { display:flex; align-items:center; gap:var(--spacing); min-width:0; overflow:hidden; padding:0; border:0; background:transparent; color:var(--color-link); font:inherit; text-align:left; cursor:pointer; }
  .conflict-file span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .radio-cell { display:grid; place-items:center; }
  .radio-cell input { appearance:none; display:grid; place-items:center; width:13px; height:13px; margin:0; border:1px solid var(--panel-muted); border-radius:50%; background:var(--color-raised); cursor:pointer; }
  .radio-cell input:checked { border-color:var(--color-brand); background:var(--color-brand); }
  .radio-cell input:checked::after { width:5px; height:5px; border-radius:50%; background:var(--color-on-brand); content:""; }
  .radio-cell input:focus-visible,.conflict-file:focus-visible { outline:2px solid var(--color-brand); outline-offset:2px; }
  .change-section { display:grid; gap:var(--spacing); padding-top:var(--spacing); border-top:1px solid var(--color-divider); }
  .change-section li { display:flex; align-items:center; gap:var(--spacing); min-height:30px; }
  .change-section li > :global(svg) { flex:none; color:var(--panel-muted); }
  .path { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .kind { margin-left:auto; min-width:1ch; text-align:center; font-family:var(--font-mono,monospace); font-weight:600; }
  .sync-mark-added { color:var(--color-success-text); }
  .sync-mark-modified { color:var(--color-warning-text); }
  .sync-mark-deleted { color:var(--color-error-text); }
  .more-files { justify-self:start; padding:var(--spacing); border:0; background:transparent; color:var(--color-link); font:inherit; cursor:pointer; }
  .push-action { display:flex; justify-content:flex-end; }
  .push-action .btn { display:inline-flex; align-items:center; gap:var(--spacing); }

  .failed { color:var(--color-error-text); }
  .deleted-side { grid-column:1/-1; color:var(--color-warning-text); }
  .ordinary-file:hover, .conflict-file:hover { text-decoration:underline; }
  .change-section, .dropbox-sync { grid-template-columns:minmax(0,1fr); }
  .radio-cell { min-height:1.875rem; cursor:pointer; }
  .conflict-labels { overflow-wrap:anywhere; }
</style>
