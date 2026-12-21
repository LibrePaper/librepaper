<script>
  import { m } from "../../lib/paraglide/messages.js";
  import { configured as apiConfigured, connect, disconnect } from "../../lib/dropbox/api.js";
  import { preview, differences, sync } from "../../lib/dropbox/transfer.js";

  let { slug = "", configured = apiConfigured } = $props();
  let client = $state(null);
  let account = $state("");
  let folder = $state("");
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

  const storageKey = () => `librepaper-dropbox:${slug}`;
  const cacheKey = (key) => `${storageKey()}:${key}`;
  $effect(() => {
    if (!slug || typeof localStorage === "undefined") return;
    try {
      folder = localStorage.getItem(cacheKey("folder")) || "";
      account = localStorage.getItem(cacheKey("account")) || "";
      lastSync = localStorage.getItem(cacheKey("last-sync")) || "";
    } catch { /* Storage may be disabled. */ }
  });

  async function connectAccount() {
    error = ""; result = null; busy = true;
    try {
      client = await connect();
      account = client.accountId || "";
      try { localStorage.setItem(cacheKey("account"), account); } catch { /* optional */ }
      await openPicker();
    } catch {
      error = m.dropbox_connect_failed();
    } finally { busy = false; }
  }

  async function openPicker() {
    error = ""; choosing = true; loading = true;
    try { folders = await client.listFolders(folder); }
    catch { error = m.dropbox_folder_failed(); }
    finally { loading = false; }
  }

  async function browse(path) {
    folder = path;
    await openPicker();
  }

  function chooseFolder(path) {
    folder = path;
    choosing = false;
    rows = []; result = null;
    try { localStorage.setItem(cacheKey("folder"), folder); } catch { /* optional */ }
  }

  async function disconnectAccount() {
    try { await disconnect(); } catch { /* the remote session may already be gone */ }
    client = null; rows = []; result = null; choosing = false;
  }

  async function loadPreview() {
    if (!client || busy) return;
    loading = true; error = ""; result = null; rows = [];
    try {
      rows = (await preview(slug, client, folder)).map((row) => ({
        ...row,
        action: row.action || (row.status === "local-only" ? "local" : row.status === "remote-only" ? "remote" : "skip"),
      }));
    } catch (failure) { error = failure?.message || m.dropbox_sync_failed(); }
    finally { loading = false; }
  }

  function setAll(action) {
    rows = rows.map((row) => row.status === "different" ? { ...row, action } : row);
  }

  async function showDiff(row) {
    diffBusy = true; diff = null; error = "";
    try { diff = { path: row.path, ...(await differences(slug, client, folder, row)) }; }
    catch (failure) { error = failure?.message || m.dropbox_sync_failed(); }
    finally { diffBusy = false; }
  }

  async function applySync() {
    if (!client || busy) return;
    busy = true; error = "";
    try {
      result = await sync(slug, client, folder, rows);
      lastSync = new Date().toISOString();
      try { localStorage.setItem(cacheKey("last-sync"), lastSync); } catch { /* optional */ }
      rows = [];
    } catch (failure) { error = failure?.message || m.dropbox_sync_failed(); }
    finally { busy = false; }
  }

  function folderName(item) { return item.name || item.path.split("/").filter(Boolean).at(-1) || item.path; }
  function parentPath(path) { return path.split("/").filter(Boolean).slice(0, -1).join("/"); }
  function formattedSyncTime(value) { return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)); }
  function actionFor(row) {
    if (row.status === "deleted-local") return m.dropbox_delete_choice({ side: "local" });
    if (row.status === "deleted-remote") return m.dropbox_delete_choice({ side: m.dropbox_title() });
    return m.dropbox_action({ path: row.path });
  }
</script>

<section class="panel dropbox-panel" aria-label={m.dropbox_title()}>
  <h2 class="sr-only">{m.dropbox_title()}</h2>
  {#if !configured}
    <p>{m.dropbox_connect_failed()}</p>
  {:else if !client}
    <p>{account ? m.dropbox_connected_as({ account }) : m.dropbox_never_synced()}</p>
    <button class="primary" onclick={connectAccount} disabled={busy}>{account ? m.dropbox_reconnect() : m.dropbox_connect()}</button>
  {:else}
    <p>{m.dropbox_connected_as({ account })}</p>
    <div class="dropbox-folder">
      <strong>{m.dropbox_folder_label()}</strong>
      <span>{folder || m.dropbox_folder_root()}</span>
      <button onclick={openPicker} disabled={busy}>{m.dropbox_change_folder()}</button>
    </div>
    <p class="dropbox-last-sync">{lastSync ? m.dropbox_last_sync({ time: formattedSyncTime(lastSync) }) : m.dropbox_never_synced()}</p>
    <div class="dropbox-actions">
      <button class="primary" onclick={loadPreview} disabled={busy || loading}>{m.dropbox_sync()}</button>
      <button onclick={connectAccount} disabled={busy}>{m.dropbox_reconnect()}</button>
      <button onclick={disconnectAccount} disabled={busy}>{m.dropbox_disconnect()}</button>
    </div>
  {/if}

  {#if choosing && client}
    <div class="dropbox-picker" aria-label={m.dropbox_choose_folder()}>
      <strong>{m.dropbox_choose_folder()}</strong>
      <p>{folder || m.dropbox_folder_root()}</p>
      {#if folder}<button onclick={() => browse(parentPath(folder))}>{m.dropbox_folder_up()}</button>{/if}
      {#if loading}<p>{m.dropbox_preview_loading()}</p>
      {:else if folders.length}
        <ul>{#each folders as item (item.path)}<li><button onclick={() => browse(item.path)}>{folderName(item)}</button></li>{/each}</ul>
      {:else}<p>{m.dropbox_folder_empty()}</p>{/if}
      {#if error}<p role="alert">{error}</p>{/if}
      <button class="primary" onclick={() => chooseFolder(folder)}>{m.dropbox_choose_folder()}</button>
    </div>
  {/if}

  {#if loading && !choosing}<p aria-live="polite">{m.dropbox_preview_loading()}</p>{/if}
  {#if error && !choosing}<p role="alert">{error}</p>{/if}
  {#if result}<p role="status">{m.dropbox_result({ imported: result.imported || 0, exported: result.exported || 0, skipped: result.skipped || 0, deleted: result.deleted || 0 })}</p>{/if}
  {#if rows.length}
    <div class="dropbox-bulk">
      <span>{m.dropbox_conflict_bulk()}</span>
      <button onclick={() => setAll("local")}>{m.dropbox_keep_all_local()}</button>
      <button onclick={() => setAll("remote")}>{m.dropbox_keep_all_remote()}</button>
    </div>
    <ul class="dropbox-rows">
      {#each rows as row, index (`${row.path}:${index}`)}
        <li>
          <strong>{row.path}</strong>
          <label>{actionFor(row)}
            <select bind:value={row.action}>
              {#if row.status === "deleted-local"}
                <option value="skip">{m.dropbox_skip()}</option><option value="local">{m.dropbox_delete_remote()}</option><option value="remote">{m.dropbox_delete_restore_local()}</option>
              {:else if row.status === "deleted-remote"}
                <option value="skip">{m.dropbox_skip()}</option><option value="local">{m.dropbox_delete_restore_local()}</option><option value="remote">{m.dropbox_delete_local()}</option>
              {:else}
                <option value="local">{m.dropbox_keep_local()}</option><option value="remote">{m.dropbox_keep_remote()}</option><option value="skip">{m.dropbox_skip()}</option>
              {/if}
            </select>
          </label>
          {#if row.status === "different"}<button onclick={() => showDiff(row)} disabled={diffBusy}>{m.dropbox_view_diff()}</button>{/if}
        </li>
      {/each}
    </ul>
    <button class="primary" onclick={applySync} disabled={busy}>{busy ? m.dropbox_busy() : m.dropbox_confirm()}</button>
  {:else if !loading && !choosing && client && !result}
    <p>{m.dropbox_preview_empty()}</p>
  {/if}
  {#if diff}
    <section class="dropbox-diff" aria-label={diff.path}>
      <h3>{diff.path}</h3>
      <div><h4>{m.dropbox_diff_local()}</h4><pre>{diff.local ?? ""}</pre></div>
      <div><h4>{m.dropbox_diff_remote()}</h4><pre>{diff.remote ?? ""}</pre></div>
      <button onclick={() => diff = null}>{m.dropbox_close_diff()}</button>
    </section>
  {/if}
</section>

<style>
  .dropbox-panel { display: grid; gap: .75rem; padding: 1rem; }
  .dropbox-panel p { margin: 0; }
  .dropbox-folder, .dropbox-actions, .dropbox-bulk { display: flex; align-items: center; flex-wrap: wrap; gap: .5rem; }
  .dropbox-folder span { flex: 1; overflow-wrap: anywhere; }
  .dropbox-last-sync { color: var(--text-muted, #666); font-size: .9em; }
  .dropbox-picker, .dropbox-diff { border: 1px solid var(--border, #bbb); border-radius: .5rem; padding: .75rem; }
  .dropbox-picker ul, .dropbox-rows { list-style: none; margin: .5rem 0; padding: 0; }
  .dropbox-picker li { margin: .25rem 0; }
  .dropbox-picker li button { width: 100%; text-align: left; }
  .dropbox-rows li { display: grid; gap: .4rem; padding: .6rem 0; border-bottom: 1px solid var(--border, #ddd); }
  .dropbox-rows label { display: flex; align-items: center; gap: .5rem; }
  .dropbox-rows select { flex: 1; }
  .dropbox-diff > div { display: grid; grid-template-columns: 1fr 1fr; gap: .5rem; }
  .dropbox-diff pre { max-height: 20rem; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
  .primary { font-weight: 600; }
</style>
