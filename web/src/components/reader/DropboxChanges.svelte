<script>
  import { m } from "../../lib/paraglide/messages.js";
  import Icon from "../Icon.svelte";
  import { Menu } from "@skeletonlabs/skeleton-svelte";
  import ExplorerMenu from "../ExplorerMenu.svelte";

  let { rows = $bindable([]), disabled = false, onDiff = undefined, failedPath = "" } = $props();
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

<section class="dropbox-changes" aria-label={m.dropbox_pending()}>
  <header class="changes-heading">
    <h3>{m.dropbox_pending()}</h3>
    <span class="change-count">{m.dropbox_files({ count: rows.length })}</span>
    <Menu onSelect={(chosen) => bulkSelect(chosen.value)} positioning={{ placement: "bottom-end", gutter: 4, flip: true, fitViewport: true, overflowPadding: 8 }}>
      <Menu.Trigger class="bulk-trigger" aria-label={m.dropbox_bulk()} title={m.dropbox_bulk()} disabled={disabled}><Icon name="more-horizontal" /></Menu.Trigger>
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
        {#each conflicts as row (row.path)}
          <li class:failed={failedPath === row.path}>
            <div class="row-main">
              <Icon name={iconFor(row)} />
              <span class="path" title={row.path}>{row.path}</span>
              {#if failedPath === row.path}<span class="failure" role="img" aria-label={m.dropbox_failed()} title={m.dropbox_failed()}>!</span>{/if}
            </div>
            <div class="row-choice">
              <span class="choice-face"><Icon name={iconForAction(row)} /><span>{currentText(row)}</span><Icon name="chevron-down" /></span>
              <label class="sr-only" for={`dropbox-action-${row.path}`}>{label(row)}: {row.path}</label>
              <select id={`dropbox-action-${row.path}`} bind:value={row.action} disabled={disabled || row.kind === "blocked"}>
                <option value={null}>{m.gitconflicts_resolve_row()}</option>
                {#if row.kind === "blocked"}
                  <option value="skip">{m.common_skip()}</option>
                {:else if row.kind === "deletedLocal" || row.kind === "conflict" && !row.local}
                  <option value="deleteRemote">{m.dropbox_delete_remote()}</option>
                  <option value="import">{m.dropbox_keep_remote()}</option>
                  <option value="skip">{m.common_skip()}</option>
                {:else if row.kind === "deletedRemote" || row.kind === "conflict" && !row.remote}
                  <option value="export">{m.dropbox_delete_restore_local()}</option>
                  <option value="deleteLocal">{m.dropbox_delete_local()}</option>
                  <option value="skip">{m.common_skip()}</option>
                {:else}
                  <option value="export">{m.dropbox_keep_local()}</option>
                  <option value="import">{m.dropbox_keep_remote()}</option>
                  <option value="skip">{m.common_skip()}</option>
                {/if}
              </select>
            </div>
            {#if row.kind !== "blocked"}
              <details class="row-help">
                <summary><Icon name="triangle-alert" />{row.kind === "conflict" ? m.dropbox_differ() : m.gitconflicts_resolve_row()}</summary>
                <div>
                  <p>{m.dropbox_choose_resolution()}</p>
                  {#if row.kind === "conflict" && row.local && row.remote}<button class="diff-button" type="button" onclick={() => onDiff?.(row)} disabled={disabled}>{m.dropbox_view_diff()}</button>{/if}
                </div>
              </details>
            {/if}
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if ordinary.length}
    <section class="change-group" aria-labelledby="dropbox-other-heading">
      {#if conflicts.length}<h4 id="dropbox-other-heading">{m.dropbox_other()} <span>{m.dropbox_files({ count: ordinary.length })}</span></h4>{/if}
      <ul>
        {#each ordinary as row (row.path)}
          <li class:failed={failedPath === row.path}>
            <div class="row-main">
              <Icon name={iconFor(row)} />
              <span class="path" title={row.path}>{row.path}</span>
              {#if failedPath === row.path}<span class="failure" role="img" aria-label={m.dropbox_failed()} title={m.dropbox_failed()}>!</span>{/if}
            </div>
            <div class="row-choice">
              <span class="choice-face"><Icon name={iconForAction(row)} /><span>{currentText(row)}</span><Icon name="chevron-down" /></span>
              <label class="sr-only" for={`dropbox-action-${row.path}`}>{label(row)}: {row.path}</label>
              <select id={`dropbox-action-${row.path}`} bind:value={row.action} disabled={disabled || row.kind === "blocked"}>
                {#if row.kind === "blocked"}
                  <option value="skip">{m.common_skip()}</option>
                {:else if row.kind === "export"}
                  <option value="export">{m.dropbox_upload()}</option><option value="skip">{m.common_skip()}</option>
                {:else}
                  <option value="import">{m.common_download()}</option><option value="skip">{m.common_skip()}</option>
                {/if}
              </select>
            </div>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
</section>

<style>
  .dropbox-changes { display: flex; min-height: 0; flex-direction: column; gap: calc(var(--spacing) * 1.5); overflow: auto; }
  .changes-heading { position: sticky; z-index: 1; top: 0; display: flex; align-items: center; gap: calc(var(--spacing) * 1.5); padding-block: var(--spacing); background: var(--color-sidebar); }
  h3, h4 { min-width: 0; margin: 0; font-size: var(--panel-meta-size); font-weight: 600; }
  .changes-heading h3 { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .change-count, h4 span { color: var(--color-text-secondary); font-size: var(--panel-meta-size); font-weight: 400; white-space: nowrap; }
  .bulk-trigger { display: grid; flex: none; place-items: center; margin-inline-start: auto; border: 0; border-radius: var(--radius-base); padding: calc(var(--spacing) * 1.5); background: transparent; color: var(--color-text-secondary); }
  .bulk-trigger:hover { background: var(--color-row-hover); color: var(--color-text); }
  .change-group { display: grid; gap: var(--spacing); }
  .change-group > h4 { display: flex; align-items: baseline; justify-content: space-between; border-bottom: 1px solid var(--color-border); padding-block-end: var(--spacing); }
  ul { display: grid; gap: var(--spacing); margin: 0; padding: 0; list-style: none; }
  li { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; column-gap: calc(var(--spacing) * 2); row-gap: var(--spacing); min-width: 0; border-radius: var(--radius-base); padding: var(--spacing); }
  li:hover { background: var(--color-row-hover); }
  li.failed { box-shadow: inset .2rem 0 var(--color-error-solid); }
  .row-main, .row-choice { display: flex; min-width: 0; align-items: center; gap: var(--spacing); }
  .row-main > :global(svg) { flex: none; color: var(--color-text-secondary); }
  .path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .failure { display: grid; flex: none; place-items: center; color: var(--color-error-text); }
  .row-choice { position: relative; min-width: 0; }
  .choice-face { display: flex; min-width: 0; align-items: center; gap: var(--spacing); border: 1px solid transparent; border-radius: var(--radius-base); padding-inline: var(--spacing); color: var(--color-text-secondary); font-size: var(--panel-meta-size); }
  .choice-face > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .choice-face :global(svg) { flex: none; }
  .row-choice select { position: absolute; inset: 0; width: 100%; min-width: 0; opacity: 0; cursor: pointer; }
  .row-choice:focus-within .choice-face { border-color: var(--color-brand); outline: 2px solid var(--color-brand); outline-offset: 1px; }
  .row-help { grid-column: 1 / -1; color: var(--color-text-secondary); font-size: var(--panel-meta-size); }
  .row-help summary { display: flex; align-items: center; gap: var(--spacing); cursor: pointer; list-style: none; }
  .row-help summary::-webkit-details-marker { display: none; }
  .row-help summary :global(svg) { flex: none; color: var(--color-error-text); }
  .row-help > div { display: flex; flex-wrap: wrap; align-items: center; gap: calc(var(--spacing) * 2); padding: var(--spacing) 0 0 calc(var(--spacing) * 5); }
  .row-help p { margin: 0; }
  .diff-button { border: 0; padding: 0; background: transparent; color: var(--color-link); font: inherit; text-decoration: underline; }
</style>
