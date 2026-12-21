<script>
  import { m } from "../../lib/paraglide/messages.js";
  import { configured as apiConfigured, connect } from "../../lib/dropbox/api.js";
  import { preview, differences, sync } from "../../lib/dropbox/transfer.js";
  import { locale } from "../../lib/locale.js";

  let { slug = "", configured = apiConfigured, linkKey = "" } = $props();
  let client = $state(null);
  let account = $state("");
  let folder = $state("");
  let draftFolder = $state("");
  let folders = $state([]);
  let choosing = $state(false);
  let rows = $state([]);
  let loading = $state(false);
  let busy = $state(false);
  let error = $state("");
  let result = $state(null);
  let diff = $state(null);
  let diffBusy = $state(false);
  let lastSync = $state("");
  let confirming = $state(false);
  let previewed = $state(false);

  const storageKey = () => `librepaper-dropbox:${slug}`;
  const cacheKey = (key, accountId = client?.accountId || "") => `${storageKey()}:${accountId}:${key}`;
  const visibleRows = $derived(rows.filter((row) => row.kind !== "same"));
  $effect(() => {
    if (!slug || typeof localStorage === "undefined") return;
    try {
      folder = "";
      account = "";
      lastSync = "";
    } catch { /* Storage may be disabled. */ }
  });

  async function connectAccount() {
    error = ""; result = null; rows = []; diff = null; previewed = false; busy = true;
    try {
      client = await connect();
      account = client.accountId || "";
      try {
        folder = localStorage.getItem(cacheKey("folder", account)) || "";
        lastSync = localStorage.getItem(cacheKey("last-sync", account)) || "";
      } catch { folder = ""; lastSync = ""; }
      await openPicker();
    } catch {
      client = null; account = "";
      error = m.dropbox_connect_failed();
    } finally { busy = false; }
  }

  async function openPicker() {
    error = ""; choosing = true; loading = true; rows = []; diff = null; result = null; confirming = false; draftFolder = folder;
    try { folders = await client.listFolders(draftFolder); }
    catch { error = m.dropbox_folder_failed(); }
    finally { loading = false; }
  }

  async function browse(path) {
    draftFolder = path;
    error = ""; loading = true;
    try { folders = await client.listFolders(draftFolder); }
    catch { error = m.dropbox_folder_failed(); folders = []; }
    finally { loading = false; }
  }

  function chooseFolder(path) {
    folder = path;
    choosing = false; previewed = false;
    rows = []; result = null;
    try { localStorage.setItem(cacheKey("folder", account), folder); } catch { /* optional */ }
  }

  async function disconnectAccount() {
    try { await client?.disconnect(); } catch { /* the remote session may already be gone */ }
    client = null; account = ""; rows = []; result = null; choosing = false; diff = null; confirming = false; previewed = false;
  }

  async function loadPreview() {
    if (!client || busy) return;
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
    if (!client || busy) return;
    confirming = true;
  }

  async function confirmSync() {
    if (!client || busy) return;
    busy = true; error = "";
    try {
      result = await sync(slug, client, folder, rows, linkKey);
      lastSync = new Date().toISOString();
      try { localStorage.setItem(cacheKey("last-sync", account), lastSync); } catch { /* optional */ }
      rows = [];
      previewed = false;
      confirming = false;
    } catch { error = m.dropbox_sync_failed(); rows = []; diff = null; confirming = false; previewed = false; }
    finally { busy = false; }
  }

  function folderName(item) { return item.name || item.path.split("/").filter(Boolean).at(-1) || item.path; }
  function parentPath(path) { const parts = path.split("/").filter(Boolean).slice(0, -1); return parts.length ? `/${parts.join("/")}` : ""; }
  function formattedSyncTime(value) { return new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)); }
  const unresolved = $derived(rows.some((row) => row.action == null));
  const planned = $derived(rows.reduce((count, row) => {
    if (row.action === "import") count.imported++;
    else if (row.action === "export") count.exported++;
    else count.skipped++;
    if (row.action === "deleteLocal" || row.action === "deleteRemote") count.deleted++;
    return count;
  }, { imported: 0, exported: 0, skipped: 0, deleted: 0 }));
  function actionFor(row) {
    if (row.kind === "deletedLocal") return m.dropbox_delete_choice({ side: m.dropbox_local_side() });
    if (row.kind === "deletedRemote") return m.dropbox_delete_choice({ side: m.dropbox_title() });
    if (row.kind === "blocked") return m.dropbox_blocked_label();
    return m.dropbox_action({ path: row.path });
  }
</script>

<section class="panel dropbox-panel" aria-label={m.dropbox_title()}>
  <h2 class="sr-only">{m.dropbox_title()}</h2>
  {#if !configured}
    <p>{m.dropbox_connect_failed()}</p>
  {:else if !client}
    <p>{error || m.dropbox_never_synced()}</p>
    <button class="primary" onclick={connectAccount} disabled={busy}>{m.dropbox_connect()}</button>
  {:else}
    <p>{m.dropbox_connected()}</p>
    <div class="dropbox-folder">
      <strong>{m.dropbox_folder_label()}</strong>
      <span>{folder || m.dropbox_folder_root()}</span>
      <button onclick={openPicker} disabled={busy}>{m.dropbox_change_folder()}</button>
    </div>
    <p class="dropbox-last-sync">{lastSync ? m.dropbox_last_sync({ time: formattedSyncTime(lastSync) }) : m.dropbox_never_synced()}</p>
    <div class="dropbox-actions">
      <button class="primary" onclick={loadPreview} disabled={busy || loading || choosing}>{m.dropbox_sync()}</button>
      <button onclick={connectAccount} disabled={busy}>{m.dropbox_reconnect()}</button>
      <button onclick={disconnectAccount} disabled={busy}>{m.dropbox_disconnect()}</button>
    </div>
  {/if}

  {#if choosing && client}
    <div class="dropbox-picker" aria-label={m.dropbox_choose_folder()}>
      <strong>{m.dropbox_choose_folder()}</strong>
      <p>{draftFolder || m.dropbox_folder_root()}</p>
      {#if draftFolder}<button onclick={() => browse(parentPath(draftFolder))}>{m.dropbox_folder_up()}</button>{/if}
      {#if loading}<p>{m.dropbox_preview_loading()}</p>
      {:else if folders.length}
        <ul>{#each folders as item (item.path)}<li><button onclick={() => browse(item.path)}>{folderName(item)}</button></li>{/each}</ul>
      {:else}<p>{m.dropbox_folder_empty()}</p>{/if}
      {#if error}<p role="alert">{error}</p>{/if}
      <button class="primary" onclick={() => chooseFolder(draftFolder)}>{m.dropbox_choose_folder()}</button>
      <button onclick={() => choosing = false} disabled={loading}>{m.dropbox_cancel()}</button>
    </div>
  {/if}

  {#if loading && !choosing}<p aria-live="polite">{m.dropbox_preview_loading()}</p>{/if}
  {#if error && !choosing}<p role="alert">{error}</p>{/if}
  {#if result}<p role="status">{m.dropbox_result({ imported: result.imported || 0, exported: result.exported || 0, skipped: result.skipped || 0, deleted: result.deleted || 0 })}</p>{/if}
  {#if visibleRows.length}
      {#if visibleRows.some((row) => row.kind === "conflict" && row.local && row.remote)}
      <div class="dropbox-bulk">
      <span>{m.dropbox_conflict_bulk()}</span>
      <button onclick={() => setAll("export")} disabled={busy || confirming}>{m.dropbox_keep_all_local()}</button>
      <button onclick={() => setAll("import")} disabled={busy || confirming}>{m.dropbox_keep_all_remote()}</button>
    </div>
      {/if}
    <ul class="dropbox-rows">
      {#each visibleRows as row, index (`${row.path}:${index}`)}
        <li>
          <strong>{row.path}</strong>
          {#if row.kind === "blocked"}
            <span>{m.dropbox_blocked_label()}</span>
          {:else}
            <label>{actionFor(row)}
              <select bind:value={row.action} disabled={busy || confirming}>
                {#if row.kind === "conflict"}
                  <option value={null}>{m.dropbox_choose_resolution()}</option>
                  {#if !row.local}<option value="deleteRemote">{m.dropbox_delete_remote()}</option><option value="import">{m.dropbox_delete_restore_local()}</option>
                  {:else if !row.remote}<option value="export">{m.dropbox_delete_restore_local()}</option><option value="deleteLocal">{m.dropbox_delete_local()}</option>
                  {:else}<option value="export">{m.dropbox_keep_local()}</option><option value="import">{m.dropbox_keep_remote()}</option>{/if}
                  <option value="skip">{m.dropbox_skip()}</option>
                {:else if row.kind === "deletedLocal"}
                  <option value={null}>{m.dropbox_choose_resolution()}</option><option value="deleteRemote">{m.dropbox_delete_remote()}</option><option value="import">{m.dropbox_delete_restore_local()}</option><option value="skip">{m.dropbox_skip()}</option>
                {:else if row.kind === "deletedRemote"}
                  <option value={null}>{m.dropbox_choose_resolution()}</option><option value="export">{m.dropbox_delete_restore_local()}</option><option value="deleteLocal">{m.dropbox_delete_local()}</option><option value="skip">{m.dropbox_skip()}</option>
                {:else if row.kind === "export"}
                  <option value="export">{m.dropbox_keep_local()}</option><option value="skip">{m.dropbox_skip()}</option>
                {:else}
                  <option value="import">{m.dropbox_keep_remote()}</option><option value="skip">{m.dropbox_skip()}</option>
                {/if}
              </select>
            </label>
            {#if row.kind === "conflict"}<button onclick={() => showDiff(row)} disabled={diffBusy || busy || confirming}>{m.dropbox_view_diff()}</button>{/if}
          {/if}
        </li>
      {/each}
    </ul>
    <button class="primary" onclick={applySync} disabled={busy || unresolved}>{busy ? m.dropbox_busy() : m.dropbox_review_done()}</button>
  {:else if !loading && !choosing && client && previewed && !result}
    <p>{m.dropbox_preview_empty()}</p>
  {/if}
  {/if}
  {#if confirming}
    <section class="dropbox-confirm" role="dialog" aria-modal="true" aria-labelledby="dropbox-confirm-title">
      <h3 id="dropbox-confirm-title">{m.dropbox_confirm_title()}</h3>
      <p>{m.dropbox_confirm_summary({ imported: planned.imported, exported: planned.exported, skipped: planned.skipped, deleted: planned.deleted })}</p>
      <button onclick={() => confirming = false} disabled={busy}>{m.dropbox_cancel()}</button>
      <button class="primary" onclick={confirmSync} disabled={busy}>{busy ? m.dropbox_busy() : m.dropbox_confirm()}</button>
    </section>
  {/if}
  {#if diff}
    <section class="dropbox-diff" aria-label={diff.path}>
      <h3>{diff.path}</h3>
      {#if diff.binary}<p>{m.dropbox_diff_binary()}</p>{:else}
        <div><h4>{m.dropbox_diff_local()}</h4><pre>{diff.local ?? ""}</pre></div>
        <div><h4>{m.dropbox_diff_remote()}</h4><pre>{diff.remote ?? ""}</pre></div>
      {/if}
      <button onclick={() => diff = null}>{m.dropbox_close_diff()}</button>
    </section>
  {/if}
</section>

<style>
  .dropbox-panel { display: grid; gap: .75rem; padding: 1rem; }
  .dropbox-panel p { margin: 0; }
  .dropbox-folder, .dropbox-actions, .dropbox-bulk { display: flex; align-items: center; flex-wrap: wrap; gap: .5rem; }
  .dropbox-folder span { flex: 1; overflow-wrap: anywhere; }
  .dropbox-last-sync { color: var(--text-muted); font-size: .9em; }
  .dropbox-picker, .dropbox-diff, .dropbox-confirm { border: 1px solid var(--border); border-radius: .5rem; padding: .75rem; }
  .dropbox-picker ul, .dropbox-rows { list-style: none; margin: .5rem 0; padding: 0; }
  .dropbox-picker li { margin: .25rem 0; }
  .dropbox-picker li button { width: 100%; text-align: left; }
  .dropbox-rows li { display: grid; gap: .4rem; padding: .6rem 0; border-bottom: 1px solid var(--border); }
  .dropbox-rows label { display: flex; align-items: center; gap: .5rem; }
  .dropbox-rows select { flex: 1; }
  .dropbox-diff > div { display: grid; grid-template-columns: 1fr 1fr; gap: .5rem; }
  .dropbox-diff pre { max-height: 20rem; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
  .primary { font-weight: 600; }
</style>
