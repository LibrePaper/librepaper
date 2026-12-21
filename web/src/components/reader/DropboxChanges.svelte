<script>
  import { m } from "../../lib/paraglide/messages.js";
  import Icon from "../Icon.svelte";
  import { Menu } from "@skeletonlabs/skeleton-svelte";
  import MenuIconButton from "../MenuIconButton.svelte";
  import ExplorerMenu from "../ExplorerMenu.svelte";

  let { rows = $bindable([]), disabled = false, onDiff = undefined, failedPath = "" } = $props();
  let expanded = $state("");
  const conflicts = $derived(rows.filter((row) => ["conflict", "deletedLocal", "deletedRemote"].includes(row.kind)));
  const ordinary = $derived(rows.filter((row) => !["conflict", "deletedLocal", "deletedRemote", "same"].includes(row.kind)));
  const eligible = $derived(rows.filter((row) => ["import", "export"].includes(row.kind)));

  function chooseAll(action) {
    for (const row of rows) {
      if (row.kind === "blocked" || row.kind === "same") continue;
      if (action === "export" && row.kind === "export" || action === "import" && row.kind === "import" || action === "skip") row.action = action;
    }
  }

  function reset() {
    for (const row of rows) if (row.kind !== "blocked") row.action = row.recommended;
  }

  function label(row) {
    if (row.kind === "conflict") return m.dropbox_differ();
    if (row.kind === "deletedLocal" || row.kind === "deletedRemote") return m.gitconflicts_resolve_row();
    return row.kind === "export" ? m.dropbox_upload() : m.common_download();
  }

  function iconFor(row) {
    if (row.local?.kind === "asset" || row.remote?.kind === "asset") return "image";
    return "file-text";
  }

  function currentText(row) {
    if (row.kind === "blocked") return m.common_skip();
    if (row.action === "skip") return m.common_skip();
    if (["deleteLocal", "deleteRemote"].includes(row.action)) return row.action === "deleteLocal" ? m.dropbox_delete_local() : m.dropbox_delete_remote();
    if (row.action === "export") return row.kind === "export" ? m.dropbox_upload() : m.dropbox_keep_local();
    if (row.action === "import") return row.kind === "import" ? m.common_download() : m.dropbox_keep_remote();
    return m.gitconflicts_resolve_row();
  }

  function disclosureLabel(row) {
    if (row.kind === "deletedLocal" || row.kind === "conflict" && !row.local) return m.dropbox_delete_choice({ side: m.dropbox_local_side() });
    if (row.kind === "deletedRemote" || row.kind === "conflict" && !row.remote) return m.dropbox_delete_choice({ side: m.dropbox_title() });
    return m.dropbox_differ();
  }

  function iconForAction(row) {
    if (row.action == null) return "triangle-alert";
    if (row.action === "skip") return "x";
    if (row.action === "deleteLocal" || row.action === "deleteRemote") return "trash";
    if (row.action === "export") return "arrow-up";
    return "arrow-down";
  }

  function bulkSelect(value) {
    if (value === "upload") chooseAll("export");
    else if (value === "download") chooseAll("import");
    else if (value === "skip") chooseAll("skip");
    else reset();
  }
</script>

{#snippet rowItem(row)}
  <li class:failed={failedPath === row.path}>
    <div class="row-main">
      {#if ["conflict", "deletedLocal", "deletedRemote"].includes(row.kind)}
        <button class="row-help" title={row.path} aria-expanded={expanded === row.path}
          onclick={() => expanded = expanded === row.path ? "" : row.path}>
          <Icon name="chevron-right" /><span class="path">{row.path}</span>
        </button>
      {:else}
        <Icon name={iconFor(row)} />
        <span class="path" title={row.path}>{row.path}</span>
      {/if}
      {#if failedPath === row.path}<span class="failure" role="img" aria-label={m.dropbox_failed()} title={m.dropbox_failed()}><Icon name="x" /></span>{/if}
    </div>
    {#if row.kind === "blocked"}
      <span class="blocked-choice"><Icon name="x" />{m.common_skip()}</span>
    {:else}
      <div class="row-choice">
        <label class="sr-only" for={`dropbox-action-${row.path}`}>{label(row)}: {row.path}</label>
        <span class="choice-face" title={currentText(row)} class:unresolved={row.action == null} class:deleting={row.action === "deleteLocal" || row.action === "deleteRemote"}><Icon name={iconForAction(row)} /><span>{currentText(row)}</span><Icon name="chevron-down" /></span>
        <select id={`dropbox-action-${row.path}`} bind:value={row.action} disabled={disabled}>
          {#if row.kind === "conflict" || row.kind === "deletedLocal" || row.kind === "deletedRemote"}
            <option value={null}>{m.gitconflicts_resolve_row()}</option>
          {/if}
          {#if row.kind === "deletedLocal" || row.kind === "conflict" && !row.local}
            <option value="deleteRemote">{m.dropbox_delete_remote()}</option>
            <option value="import">{m.dropbox_keep_remote()}</option>
          {:else if row.kind === "deletedRemote" || row.kind === "conflict" && !row.remote}
            <option value="export">{m.dropbox_delete_restore_local()}</option>
            <option value="deleteLocal">{m.dropbox_delete_local()}</option>
          {:else if row.kind === "conflict"}
            <option value="export">{m.dropbox_keep_local()}</option>
            <option value="import">{m.dropbox_keep_remote()}</option>
          {:else if row.kind === "export"}
            <option value="export">{m.dropbox_upload()}</option>
          {:else}
            <option value="import">{m.common_download()}</option>
          {/if}
          <option value="skip">{m.common_skip()}</option>
        </select>
      </div>
    {/if}
    {#if expanded === row.path}
      <div class="explanation panel-meta">
        <p>{disclosureLabel(row)}</p>
        {#if row.local && row.remote}
          {#if row.local.kind === "asset" || row.remote.kind === "asset"}
            <p>{m.dropbox_diff_binary()}</p>
          {:else}
            <button class="diff-button" type="button" onclick={() => onDiff?.(row)} disabled={disabled}>{m.dropbox_view_diff()}</button>
          {/if}
        {/if}
      </div>
    {/if}
  </li>
{/snippet}

<section class="dropbox-changes" aria-label={m.dropbox_pending()}>
  <header class="changes-heading">
    <h3>{m.dropbox_pending()}</h3>
    <span class="change-count">{m.dropbox_files({ count: rows.length })}</span>
    <Menu onSelect={(chosen) => bulkSelect(chosen.value)} positioning={{ placement: "bottom-end", gutter: 4, flip: true, fitViewport: true, overflowPadding: 8 }}>
      <MenuIconButton icon="ellipsis" buttonSize="btn-icon-sm" label={m.dropbox_bulk()} disabled={disabled} />
      <ExplorerMenu>
        <Menu.Item value="upload" class="menuitem" disabled={!eligible.some((row) => row.kind === "export")}><Icon name="arrow-up" />{m.dropbox_upload_all()}</Menu.Item>
        <Menu.Item value="download" class="menuitem" disabled={!eligible.some((row) => row.kind === "import")}><Icon name="arrow-down" />{m.dropbox_download_all()}</Menu.Item>
        <Menu.Item value="skip" class="menuitem" disabled={!rows.some((row) => row.kind !== "blocked" && row.kind !== "same")}><Icon name="x" />{m.dropbox_skip_all()}</Menu.Item>
        <Menu.Item value="reset" class="menuitem" disabled={!rows.some((row) => row.kind !== "blocked" && row.action !== row.recommended)}><Icon name="refresh-cw" />{m.dropbox_reset()}</Menu.Item>
      </ExplorerMenu>
    </Menu>
  </header>

  {#if conflicts.length}
    <section class="change-group" aria-labelledby="dropbox-conflicts-heading">
      <h4 id="dropbox-conflicts-heading">{m.dropbox_conflicts()} <span>{m.dropbox_files({ count: conflicts.length })}</span></h4>
      <ul>
        {#each conflicts as row (row.path)}{@render rowItem(row)}{/each}
      </ul>
    </section>
  {/if}

  {#if ordinary.length}
    <section class="change-group" aria-labelledby={conflicts.length ? "dropbox-other-heading" : undefined}>
      {#if conflicts.length}<h4 id="dropbox-other-heading">{m.dropbox_other()} <span>{m.dropbox_files({ count: ordinary.length })}</span></h4>{/if}
      <ul>
        {#each ordinary as row (row.path)}{@render rowItem(row)}{/each}
      </ul>
    </section>
  {/if}
</section>

<style>
  .dropbox-changes { display: flex; flex: 1 1 0; min-height: 0; flex-direction: column; gap: calc(var(--spacing) * 1.5); overflow: auto; }
  .dropbox-changes :global(svg) { width: calc(var(--spacing) * 4); height: calc(var(--spacing) * 4); }
  .changes-heading { position: sticky; z-index: 1; top: 0; display: flex; align-items: center; gap: calc(var(--spacing) * 1.5); padding-block: var(--spacing); background: var(--color-sidebar); }
  h3, h4 { min-width: 0; margin: 0; font-size: var(--panel-meta-size); font-weight: var(--panel-title-weight); }
  .changes-heading h3 { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .change-count, h4 span { color: var(--color-text-secondary); font-size: var(--panel-meta-size); font-weight: 400; white-space: nowrap; }
  .change-count { margin-inline-start: auto; }
  .change-group { display: grid; grid-template-columns: minmax(0, 1fr); flex: none; min-width: 0; gap: var(--spacing); }
  .change-group > h4 { display: flex; align-items: baseline; justify-content: space-between; border-bottom: 1px solid var(--color-divider); padding-block-end: var(--spacing); }
  ul { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--spacing); margin: 0; padding: 0; list-style: none; }
  li { display: grid; grid-template-columns: minmax(0, 1fr) fit-content(70%); align-items: center; column-gap: calc(var(--spacing) * 2); row-gap: var(--spacing); min-width: 0; border-radius: var(--radius-base); padding: var(--spacing); }
  li:hover { background: var(--color-row-hover); }
  li.failed { color: var(--color-error-text); }
  .row-main, .row-choice { display: flex; min-width: 0; align-items: center; gap: var(--spacing); }
  .row-main > :global(svg) { flex: none; color: var(--color-text-secondary); }
  .path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .row-choice { position: relative; min-width: 0; }
  .choice-face { display: flex; min-width: 0; align-items: center; gap: var(--spacing); border: 1px solid transparent; border-radius: var(--radius-base); color: var(--color-text-secondary); font-size: var(--panel-meta-size); }
  .choice-face > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .choice-face :global(svg) { flex: none; }
  .row-choice select { position: absolute; inset: 0; width: 100%; min-width: 0; opacity: 0; cursor: pointer; }
  .row-choice:focus-within .choice-face { border-color: var(--color-brand); outline: 2px solid var(--color-brand); outline-offset: 1px; }
  .blocked-choice { display: flex; align-items: center; gap: var(--spacing); color: var(--color-text-secondary); font-size: var(--panel-meta-size); }
  .row-help { display: flex; min-width: 0; align-items: center; gap: var(--spacing); cursor: pointer; }
  .row-help[aria-expanded="true"] :global(svg) { transform: rotate(90deg); }
  .unresolved { color: var(--color-warning-text); }
  .deleting { color: var(--color-error-text); }
  .explanation { grid-column: 1 / -1; padding-inline-start: calc(var(--spacing) * 5); }
  .failure { display: inline-flex; flex: none; color: var(--color-error-text); }
  .diff-button { border: 0; padding: 0; background: transparent; color: var(--color-link); font: inherit; text-decoration: underline; }
</style>
