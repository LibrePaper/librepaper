<script>
  import DropboxDiff from "./DropboxDiff.svelte";
  import { m } from "../../lib/paraglide/messages.js";
  import { configured as apiConfigured, connect } from "../../lib/dropbox/api.js";
  import { preview, differences, sync } from "../../lib/dropbox/transfer.js";
  import { locale } from "../../lib/locale.js";

  let { slug = "", configured = apiConfigured, linkKey = "" } = $props();
  let client = $state(null);
  let account = $state("");
  let folder = $state("");
  let hasFolder = $state(false);
  let draftFolder = $state("");
  let folders = $state([]);
  let choosing = $state(false);
  let rows = $state([]);
  let loading = $state(false);
  let busy = $state(false);
  let error = $state("");
  let folderError = $state(null);
  let folderFailureText = $derived(folderError?.tag === "missing_scope" ? m.dropbox_folder_scope_error() : folderError?.status || folderError?.tag ? m.dropbox_folder_error_detail({ status: String(folderError.status || "unknown"), tag: String(folderError.tag || "unknown") }) : m.dropbox_folder_failed());
  let result = $state(null);
  let diff = $state(null);
  let diffBusy = $state(false);
  let lastSync = $state("");
  let confirming = $state(false);
  let previewed = $state(false);

  const storageKey = () => `librepaper-dropbox:${slug}`;
  const cacheKey = (key, accountId = client?.accountId || "") => `${storageKey()}:${accountId}:${key}`;
  const visibleRows = $derived(rows.filter((row) => row.kind !== "same"));
  async function connectAccount() {
    error = ""; result = null; rows = []; diff = null; previewed = false; busy = true;
    try {
      client = await connect();
      account = client.accountId || "";
      try {
        const remembered = localStorage.getItem(cacheKey("folder", account));
        hasFolder = remembered !== null;
        folder = remembered ?? "";
        lastSync = localStorage.getItem(cacheKey(`last-sync:${folder}`, account)) || "";
      } catch { hasFolder = false; folder = ""; lastSync = ""; }
      if (!hasFolder) await openPicker();
      else choosing = false;
    } catch {
      client = null; account = "";
      error = m.dropbox_connect_failed();
    } finally { busy = false; }
  }

  async function openPicker() {
    previewed = false; error = ""; choosing = true; loading = true; rows = []; diff = null; result = null; confirming = false; draftFolder = folder;
    try { folders = await client.listFolders(draftFolder); folderError = null; }
    catch (failure) { folders = []; folderError = failure; }
    finally { loading = false; }
  }

  async function browse(path) {
    draftFolder = path;
    error = ""; loading = true;
    try { folders = await client.listFolders(draftFolder); folderError = null; }
    catch (failure) { folderError = failure; folders = []; }
    finally { loading = false; }
  }

  function chooseFolder(path) {
    hasFolder = true;
    folder = path;
    choosing = false; previewed = false;
    rows = []; result = null;
    try {
      localStorage.setItem(cacheKey("folder", account), folder);
      lastSync = localStorage.getItem(cacheKey(`last-sync:${folder}`, account)) || "";
    } catch { lastSync = ""; }
  }

  async function disconnectAccount() {
    try { await client?.disconnect(); } catch { /* the remote session may already be gone */ }
    client = null; account = ""; rows = []; result = null; choosing = false; diff = null; confirming = false; previewed = false;
  }

  async function loadPreview() {
    if (!client || busy || !hasFolder) return;
    loading = true; error = ""; result = null; rows = [];
    try {
      rows = (await preview(slug, client, folder, linkKey)).map((row) => row.kind === "blocked" ? { ...row, action: "skip" } : row);
      previewed = true;
      if (rows.some((row) => row.kind === "blocked")) error = m.dropbox_blocked_files();
    } catch { error = m.dropbox_preview_failed(); rows = []; previewed = false; }
    finally { loading = false; diff = null; }
  }

  function setAll(action) {
    rows = rows.map((row) => row.kind === "conflict" && row.local && row.remote ? { ...row, action } : row);
  }

  async function showDiff(row) {
    diffBusy = true; diff = null; error = "";
    try {
      const comparison = await differences(slug, client, folder, row, linkKey);
      diff = comparison ? { path: row.path, ...comparison } : { path: row.path, binary: true };
    }
    catch { error = m.dropbox_diff_failed(); }
    finally { diffBusy = false; }
  }

  function applySync() {
    if (!client || busy || !hasFolder) return;
    confirming = true;
  }

  async function confirmSync() {
    if (!client || busy || !hasFolder) return;
    busy = true; error = "";
    try {
      result = await sync(slug, client, folder, visibleRows, linkKey);
      lastSync = new Date().toISOString();
      try { localStorage.setItem(cacheKey(`last-sync:${folder}`, account), lastSync); } catch { /* optional */ }
      rows = []; diff = null;
      previewed = false;
      confirming = false;
    } catch { error = m.dropbox_sync_failed(); rows = []; diff = null; confirming = false; previewed = false; }
    finally { busy = false; }
  }

  function folderName(item) { return item.name || item.path.split("/").filter(Boolean).at(-1) || item.path; }
  function parentPath(path) { const parts = path.split("/").filter(Boolean).slice(0, -1); return parts.length ? `/${parts.join("/")}` : ""; }
  function formattedSyncTime(value) { return new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)); }
  const unresolved = $derived(rows.some((row) => row.action == null));
  const planned = $derived(visibleRows.reduce((count, row) => {
    if (row.action === "import") count.imported++;
    else if (row.action === "export") count.exported++;
    else if (row.action === "deleteLocal" || row.action === "deleteRemote") count.deleted++;
    else count.skipped++;
    return count;
  }, { imported: 0, exported: 0, skipped: 0, deleted: 0 }));
  function actionFor(row) {
    if (row.kind === "conflict" && !row.local || row.kind === "deletedLocal") return m.dropbox_delete_choice({ side: m.dropbox_local_side() });
    if (row.kind === "conflict" && !row.remote || row.kind === "deletedRemote") return m.dropbox_delete_choice({ side: m.dropbox_title() });
    if (row.kind === "blocked") return m.dropbox_blocked_label();
    return m.dropbox_action({ path: row.path });
  }
</script>

<section class="panel dropbox-panel" aria-label={m.dropbox_title()}>
  <h2 class="sr-only">{m.dropbox_title()}</h2>
  {#if !configured}
    <p>{m.dropbox_connect_failed()}</p>
  {:else if !client}

    <button class="btn btn-sm lp-control-brand" onclick={connectAccount} disabled={busy}>{m.dropbox_connect()}</button>
  {:else}
    <p>{m.dropbox_connected()}</p>
    {#if !choosing && hasFolder}
    <div class="dropbox-folder">
      <strong>{m.dropbox_folder_label()}</strong>
      <span>{folder || m.dropbox_folder_root()}</span>
      <button class="btn btn-sm lp-control-tonal-brand" onclick={openPicker} disabled={busy || loading || confirming}>{m.dropbox_change_folder()}</button>
    </div>
    <p class="dropbox-last-sync">{lastSync ? m.dropbox_last_sync({ time: formattedSyncTime(lastSync) }) : m.dropbox_never_synced()}</p>
    <div class="dropbox-actions">
      <button class="btn btn-sm lp-control-brand" onclick={loadPreview} disabled={busy || loading || choosing || confirming}>{m.dropbox_sync()}</button>
      <button class="btn btn-sm lp-control-tonal-brand" onclick={connectAccount} disabled={busy || loading || confirming}>{m.dropbox_reconnect()}</button>
    </div>
    {/if}
    <div class="dropbox-actions">
      <button class="btn btn-sm lp-control-tonal-brand" onclick={disconnectAccount} disabled={busy || loading || confirming}>{m.dropbox_disconnect()}</button>
    </div>
  {/if}

  {#if choosing && client}
    <section class="dropbox-picker" aria-label={m.dropbox_choose_folder()}>
      <strong>{m.dropbox_choose_folder()}</strong>
      <p>{draftFolder || m.dropbox_folder_root()}</p>
      {#if draftFolder}<button class="btn btn-sm lp-control-tonal-brand" onclick={() => browse(parentPath(draftFolder))}>{m.dropbox_folder_up()}</button>{/if}
      {#if loading}<p>{m.dropbox_preview_loading()}</p>
      {:else if folderError}
        <p role="alert">{folderFailureText}</p>
        <button class="btn btn-sm lp-control-brand" onclick={() => browse(draftFolder)}>{m.common_retry()}</button>
      {:else if folders.length}
        <ul>{#each folders as item (item.path)}<li><button class="btn btn-sm lp-control-tonal-brand" onclick={() => browse(item.path)}>{folderName(item)}</button></li>{/each}</ul>
      {:else}<p>{m.dropbox_folder_empty()}</p>{/if}
      <button class="btn btn-sm lp-control-brand" disabled={loading || Boolean(folderError)} onclick={() => chooseFolder(draftFolder)}>{m.dropbox_choose_folder()}</button>
      <button class="btn btn-sm lp-control-tonal-brand" onclick={() => hasFolder ? (choosing = false) : disconnectAccount()} disabled={loading}>{hasFolder ? m.common_cancel() : m.dropbox_disconnect()}</button>
    </section>
  {/if}

  {#if loading && !choosing}<p aria-live="polite">{m.dropbox_preview_loading()}</p>{/if}
  {#if error && !choosing}<p role="alert">{error}</p>{/if}
  {#if result}<p role="status">{m.dropbox_result({ imported: result.imported || 0, exported: result.exported || 0, skipped: result.skipped || 0, deleted: result.deleted || 0 })}</p>{/if}
  {#if visibleRows.length}
      {#if visibleRows.some((row) => row.kind === "conflict" && row.local && row.remote)}
      <div class="dropbox-bulk">
      <span>{m.dropbox_conflict_bulk()}</span>
      <button class="btn btn-sm lp-control-tonal-brand" onclick={() => setAll("export")} disabled={busy || confirming}>{m.dropbox_keep_all_local()}</button>
      <button class="btn btn-sm lp-control-tonal-brand" onclick={() => setAll("import")} disabled={busy || confirming}>{m.dropbox_keep_all_remote()}</button>
    </div>
      {/if}
    <ul class="dropbox-rows">
      {#each visibleRows as row, index (`${row.path}:${index}`)}
        <li>
          <strong>{row.path}</strong>
          {#if row.kind === "import"}<span>{m.dropbox_title()} → {m.dropbox_local_side()}</span>{:else if row.kind === "export"}<span>{m.dropbox_local_side()} → {m.dropbox_title()}</span>{/if}
          {#if row.kind === "blocked"}
            <span>{m.dropbox_blocked_label()}</span>
          {:else}
            <label>{actionFor(row)}
              <select bind:value={row.action} disabled={busy || confirming}>
                {#if row.kind === "conflict"}
                  <option value={null}>{m.dropbox_choose_resolution()}</option>
                  {#if !row.local}<option value="deleteRemote">{m.dropbox_delete_remote()}</option><option value="import">{m.dropbox_keep_remote()}</option>
                  {:else if !row.remote}<option value="export">{m.dropbox_delete_restore_local()}</option><option value="deleteLocal">{m.dropbox_delete_local()}</option>
                  {:else}<option value="export">{m.dropbox_keep_local()}</option><option value="import">{m.dropbox_keep_remote()}</option>{/if}
                  <option value="skip">{m.common_skip()}</option>
                {:else if row.kind === "deletedLocal"}
                  <option value={null}>{m.dropbox_choose_resolution()}</option><option value="deleteRemote">{m.dropbox_delete_remote()}</option><option value="import">{m.dropbox_keep_remote()}</option><option value="skip">{m.common_skip()}</option>
                {:else if row.kind === "deletedRemote"}
                  <option value={null}>{m.dropbox_choose_resolution()}</option><option value="export">{m.dropbox_delete_restore_local()}</option><option value="deleteLocal">{m.dropbox_delete_local()}</option><option value="skip">{m.common_skip()}</option>
                {:else if row.kind === "export"}
                  <option value="export">{m.dropbox_keep_local()}</option><option value="skip">{m.common_skip()}</option>
                {:else}
                  <option value="import">{m.dropbox_keep_remote()}</option><option value="skip">{m.common_skip()}</option>
                {/if}
              </select>
            </label>
            {#if row.kind === "conflict"}<button class="btn btn-sm lp-control-tonal-brand" onclick={() => showDiff(row)} disabled={diffBusy || busy || confirming}>{m.dropbox_view_diff()}</button>{/if}
          {/if}
        </li>
      {/each}
    </ul>
    <button class="btn btn-sm lp-control-brand" onclick={applySync} disabled={busy || confirming || unresolved}>{busy ? m.dropbox_busy() : m.dropbox_review_done()}</button>
  {:else if !loading && !choosing && client && previewed && !result}
    <p>{m.dropbox_preview_empty()}</p>
  {/if}
  {#if confirming}
    <section class="dropbox-confirm" aria-labelledby="dropbox-confirm-title">
      <h3 id="dropbox-confirm-title">{m.dropbox_confirm_title()}</h3>
      <p>{m.dropbox_confirm_summary({ imported: planned.imported, exported: planned.exported, skipped: planned.skipped, deleted: planned.deleted })}</p>
      <button class="btn btn-sm lp-control-tonal-brand" onclick={() => confirming = false} disabled={busy}>{m.common_cancel()}</button>
      <button class="btn btn-sm lp-control-brand" onclick={confirmSync} disabled={busy}>{busy ? m.dropbox_busy() : m.dropbox_confirm()}</button>
    </section>
  {/if}
  {#if diff}
    <section class="dropbox-diff" aria-label={diff.path}>
      <h3>{diff.path}</h3>
      {#if diff.binary}<p>{m.dropbox_diff_binary()}</p>{:else}
        <DropboxDiff local={diff.local} remote={diff.remote} />
      {/if}
      <button class="btn btn-sm lp-control-tonal-brand" onclick={() => diff = null}>{m.dropbox_close_diff()}</button>
    </section>
  {/if}
</section>

<style>
  .dropbox-panel { display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; gap: .75rem; overflow-wrap: anywhere; }
  .dropbox-panel p { margin: 0; }
  .dropbox-folder, .dropbox-actions, .dropbox-bulk { display: flex; align-items: center; flex-wrap: wrap; gap: .5rem; }
  .dropbox-folder span { flex: 1; overflow-wrap: anywhere; }
  .dropbox-last-sync { color: var(--panel-muted); font-size: .9em; }
  .dropbox-picker, .dropbox-diff, .dropbox-confirm { border: 1px solid var(--color-border); border-radius: .5rem; padding: .75rem; }
  .dropbox-picker ul, .dropbox-rows { list-style: none; margin: .5rem 0; padding: 0; }
  .dropbox-picker li { margin: .25rem 0; }
  .dropbox-picker li button { width: 100%; text-align: left; }
  .dropbox-rows li { display: grid; gap: .4rem; padding: .6rem 0; border-bottom: 1px solid var(--color-border); }
  .dropbox-rows label { display: grid; align-items: center; gap: .5rem; }
  .dropbox-rows select { flex: 1; }
  .dropbox-panel button { white-space: normal; height: auto; }
</style>
