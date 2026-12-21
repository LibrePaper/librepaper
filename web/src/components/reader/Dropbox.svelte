<script>
  import Icon from "../Icon.svelte";
  import IconButton from "../IconButton.svelte";
  import DropboxChanges from "./DropboxChanges.svelte";
  import DropboxDiff from "./DropboxDiff.svelte";
  import { m } from "../../lib/paraglide/messages.js";
  import { configured as apiConfigured, connect } from "../../lib/dropbox/api.js";
  import { preview, differences, sync } from "../../lib/dropbox/transfer.js";
  import { locale } from "../../lib/locale.js";

  let {
    slug = "", configured = apiConfigured, linkKey = "", revision = "", pending = false,
  } = $props();
  let client = $state(null);
  let account = $state("");
  let accountName = $state("");
  let folder = $state("");
  let hasFolder = $state(false);
  let draftFolder = $state("");
  let folders = $state([]);
  let choosing = $state(false);
  let rows = $state([]);
  let loading = $state(false);
  let busy = $state(false);
  let error = $state("");
  let failedPath = $state("");
  let folderError = $state(null);
  let diff = $state(null);
  let diffBusy = $state(false);
  let lastSync = $state("");
  let previewedRevision = $state(null);
  let previewed = $state(false);
  let selectedTab = $state("sync");
  let timeNow = $state(Date.now());

  const storageKey = () => `librepaper-dropbox:${slug}`;
  const cacheKey = (key, accountId = account) => `${storageKey()}:${accountId}:${key}`;
  const stale = $derived(previewed && (pending || previewedRevision !== revision));
  const unresolved = $derived(rows.some((row) => row.action == null));
  const planned = $derived(rows.reduce((count, row) => {
    if (row.action === "import") count.downloads++;
    else if (row.action === "export") count.uploads++;
    else if (row.action === "deleteLocal") count.here++;
    else if (row.action === "deleteRemote") count.there++;
    else if (row.action === "skip") count.skipped++;
    return count;
  }, { uploads: 0, downloads: 0, skipped: 0, here: 0, there: 0 }));
  const deletionCount = $derived(planned.here + planned.there);
  const activeCount = $derived(planned.uploads + planned.downloads + deletionCount);
  const chosenTab = $derived(selectedTab);
  $effect(() => {
    const timer = setInterval(() => { timeNow = Date.now(); }, 60_000);
    return () => clearInterval(timer);
  });

  function selectTab(tab) {
    selectedTab = tab;
  }

  function syncTime(value) {
    const date = new Date(value);
    const seconds = Math.round((date.getTime() - timeNow) / 1000);
    const units = [[31536000, "year"], [2592000, "month"], [604800, "week"], [86400, "day"], [3600, "hour"], [60, "minute"]];
    const [size, unit] = units.find(([size]) => Math.abs(seconds) >= size) || [1, "second"];
    return new Intl.RelativeTimeFormat(locale(), { numeric: "auto" }).format(Math.round(seconds / size), unit);
  }

  function fullSyncTime(value) {
    return new Intl.DateTimeFormat(locale(), { dateStyle: "full", timeStyle: "short" }).format(new Date(value));
  }

  async function connectAccount() {
    error = ""; failedPath = ""; busy = true;
    try {
      client = await connect();
      account = client.accountId || "";
      accountName = client.displayName || m.dropbox_connected();
      try {
        const remembered = localStorage.getItem(cacheKey("folder", account));
        hasFolder = remembered !== null;
        folder = remembered ?? "";
        lastSync = localStorage.getItem(cacheKey(`last-sync:${folder}`, account)) || "";
      } catch { hasFolder = false; folder = ""; lastSync = ""; }
      if (hasFolder) {
        selectTab("sync");
        busy = false;
        await loadPreview();
      } else {
        selectTab("settings");
        busy = false;
        await openPicker();
      }
    } catch (failure) {
      client = null; account = ""; accountName = "";
      error = failure?.status === 401 ? m.dropbox_expired() : m.dropbox_connect_failed();
    } finally { busy = false; }
  }

  async function openPicker() {
    if (!client || loading || busy) return;
    choosing = true; loading = true; folderError = null;
    draftFolder = hasFolder ? folder : "";
    await browse(draftFolder);
  }

  async function browse(path) {
    draftFolder = path;
    folderError = null; loading = true;
    try { folders = await client.listFolders(path); }
    catch (failure) { folderError = failure; folders = []; }
    finally { loading = false; }
  }

  async function chooseFolder(path) {
    hasFolder = true; folder = path; choosing = false; rows = []; previewed = false;
    try {
      localStorage.setItem(cacheKey("folder", account), folder);
      lastSync = localStorage.getItem(cacheKey(`last-sync:${folder}`, account)) || "";
    } catch { lastSync = ""; }
    selectTab("sync");
    await loadPreview();
  }

  async function disconnectAccount() {
    if (!window.confirm(`${m.dropbox_disconnect_title()}\n\n${m.dropbox_disconnect_body()}`)) return;
    try { await client?.disconnect(); } catch { /* the remote session may already be gone */ }
    client = null; account = ""; accountName = ""; rows = []; choosing = false;
    folders = []; folderError = null; error = ""; failedPath = ""; loading = false;
    diff = null; previewed = false; previewedRevision = null;
  }

  function identicalVersions(left, right) {
    return left.local?.hash === right.local?.hash && left.local?.rev === right.local?.rev
      && left.remote?.hash === right.remote?.hash && left.remote?.rev === right.remote?.rev;
  }

  async function loadPreview({ preserveSkips = false, skipRows = rows, recovery = false, allowBusy = false, allowPending = false } = {}) {
    if (!client || loading || (busy && !allowBusy) || !hasFolder || (pending && !allowPending)) {
      if (pending) error = m.readerb_edits_unsaved();
      return;
    }
    const checkedRevision = revision;
    const previous = preserveSkips ? skipRows.filter((row) => row.action === "skip") : [];
    loading = true; error = ""; failedPath = ""; previewed = false;
    if (!preserveSkips) rows = [];
    try {
      const fresh = await preview(slug, client, folder, linkKey);
      if (revision !== checkedRevision || (pending && !allowPending)) {
        error = m.dropbox_stale();
        rows = [];
        previewed = false;
        previewedRevision = null;
        return;
      }
      rows = fresh.filter((row) => row.kind !== "same").map((row) => {
        if (row.kind === "blocked") return { ...row, recommended: "skip", action: "skip" };
        const oldSkip = previous.find((old) => old.path === row.path && identicalVersions(old, row));
        return { ...row, recommended: row.action, ...(oldSkip ? { action: "skip" } : {}) };
      });
      previewedRevision = checkedRevision;
      previewed = true;
      if (fresh.some((row) => row.kind === "blocked")) error = m.dropbox_blocked_files();
      else if (recovery) error = "";
    } catch (failure) {
      rows = [];
      failedPath = failure?.failedPath || "";
      if (failure?.tag === "missing_scope") error = m.dropbox_folder_scope_error();
      else if (failure?.tag === "not_found") error = m.dropbox_missing();
      else if (failure?.status === 401) error = m.dropbox_expired();
      else if (failure?.stale) error = m.dropbox_stale();
      else error = m.dropbox_preview_failed();
      previewed = false;
    } finally { loading = false; diff = null; }
  }

  async function showDiff(row) {
    if (stale || pending || busy) return;
    diffBusy = true; diff = null; error = "";
    try {
      const comparison = await differences(slug, client, folder, row, linkKey);
      diff = comparison ? { path: row.path, ...comparison } : { path: row.path, binary: true };
    } catch (failure) {
      failedPath = row.path;
      error = failure?.stale ? m.dropbox_stale() : m.dropbox_diff_failed();
      if (failure?.stale) await loadPreview({ preserveSkips: true, recovery: true });
    } finally { diffBusy = false; }
  }

  async function applySync() {
    if (!client || busy || loading || stale || pending || unresolved || !activeCount) return;
    if (deletionCount && !window.confirm(`${m.dropbox_confirm_title()}\n\n${[planned.here ? m.dropbox_delete_here({ count: planned.here }) : "", planned.there ? m.dropbox_delete_there({ count: planned.there }) : ""].filter(Boolean).join("\n")}`)) return;
    busy = true; error = ""; failedPath = "";
    const priorRows = rows;
    try {
      await sync(slug, client, folder, rows, linkKey);
      lastSync = new Date().toISOString();
      timeNow = Date.now();
      try { localStorage.setItem(cacheKey(`last-sync:${folder}`, account), lastSync); } catch { /* timestamp is optional */ }
      rows = priorRows.filter((row) => row.action === "skip");
      await loadPreview({ preserveSkips: true, skipRows: priorRows, recovery: true, allowBusy: true, allowPending: true });
    } catch (failure) {
      rows = [];
      previewed = false;
      previewedRevision = null;
      diff = null;
      failedPath = failure?.failedPath || "";
      if (failure?.tag === "missing_scope") error = m.dropbox_folder_scope_error();
      else if (failure?.tag === "not_found") error = m.dropbox_missing();
      else if (failure?.status === 401) error = m.dropbox_expired();
      else if (failure?.stale || failure?.completed > 0) {
        const notice = failure.completed > 0 ? m.dropbox_partial({ count: failure.completed }) : m.dropbox_stale();
        const lastFailedPath = failedPath;
        await loadPreview({ preserveSkips: true, skipRows: priorRows, recovery: true, allowBusy: true, allowPending: true });
        error = notice;
        failedPath = lastFailedPath;
      } else {
        error = m.dropbox_sync_failed();
        return;
      }
    } finally { busy = false; }
  }

  function folderName(item) { return item.name || item.path.split("/").filter(Boolean).at(-1) || item.path; }
  function parentPath(path) { const parts = path.split("/").filter(Boolean).slice(0, -1); return parts.length ? `/${parts.join("/")}` : ""; }
</script>

<section class="panel dropbox-panel" aria-label={m.dropbox_title()}>
  <header class="dropbox-header">
    <h2>{m.dropbox_title()}</h2>
    <IconButton icon="refresh-cw" label={m.dropbox_check()} onclick={() => loadPreview({ preserve: true })}
      disabled={!client || !hasFolder || loading || busy || pending || choosing} />
  </header>

  <nav class="dropbox-tabs" aria-label={m.dropbox_title()}>
    <button class:active={chosenTab === "sync"} aria-current={chosenTab === "sync" ? "page" : undefined} onclick={() => selectTab("sync")}>{m.dropbox_sync_tab()}</button>
    <button class:active={chosenTab === "settings"} aria-current={chosenTab === "settings" ? "page" : undefined} onclick={() => selectTab("settings")}>{m.dropbox_settings()}</button>
  </nav>

  {#if chosenTab === "settings"}
    <section class="dropbox-settings" aria-label={m.dropbox_settings()}>
      {#if !configured}
        <p>{m.dropbox_connect_failed()}</p>
      {:else if !client}
        <p>{m.dropbox_intro()}</p>
        <button class="btn btn-sm lp-control-brand" onclick={connectAccount} disabled={busy}>{busy ? m.dropbox_busy() : m.dropbox_connect()}</button>
      {:else}
        <p class="dropbox-account"><strong>{accountName}</strong></p>
        <div class="dropbox-folder-picker">
          <span class="dropbox-folder-icon" aria-hidden="true"><Icon name="folder" size="1rem" /></span>
          <span class="dropbox-folder-name" title={folder || m.dropbox_folder_root()}>{folder || m.dropbox_folder_root()}</span>
          <button class="btn btn-sm lp-control-tonal-brand" onclick={openPicker} disabled={busy || loading}>{hasFolder ? m.dropbox_change_folder() : m.dropbox_choose_folder()}</button>
        </div>
        <button class="btn btn-sm lp-control-quiet dropbox-disconnect" onclick={disconnectAccount} disabled={busy || loading}>{m.dropbox_disconnect()}</button>
      {/if}
      {#if choosing}
        <section class="dropbox-picker" aria-label={m.dropbox_choose_folder()}>
          <p class="dropbox-picker-path">{draftFolder || m.dropbox_folder_root()}</p>
          {#if draftFolder}<button class="btn btn-sm lp-control-tonal-brand" onclick={() => browse(parentPath(draftFolder))} disabled={loading}>{m.dropbox_folder_up()}</button>{/if}
          {#if loading}<p aria-live="polite">{m.dropbox_preview_loading()}</p>
          {:else if folderError}
            <p role="alert">{folderError?.tag === "missing_scope" ? m.dropbox_folder_scope_error() : folderError?.status === 401 ? m.dropbox_expired() : m.dropbox_folder_failed()}</p>
            <button class="btn btn-sm lp-control-brand" onclick={() => browse(draftFolder)}>{m.common_retry()}</button>
          {:else if folders.length}
            <ul>{#each folders as item (item.path)}<li><button class="btn btn-sm lp-control-tonal-brand" onclick={() => browse(item.path)}>{folderName(item)}</button></li>{/each}</ul>
          {:else}<p>{m.dropbox_folder_empty()}</p>{/if}
          <button class="btn btn-sm lp-control-brand" disabled={loading || Boolean(folderError)} onclick={() => chooseFolder(draftFolder)}>{m.dropbox_choose_folder()}</button>
          {#if hasFolder}<button class="btn btn-sm lp-control-tonal-brand" onclick={() => choosing = false} disabled={loading}>{m.common_cancel()}</button>{/if}
        </section>
      {/if}
    </section>
  {:else}
    <section class="dropbox-sync" aria-label={m.dropbox_sync_tab()}>
      {#if !configured}
        <p>{m.dropbox_connect_failed()}</p>
      {:else if !client}
        <p>{m.dropbox_intro()}</p>
        <button class="btn btn-sm lp-control-brand" onclick={connectAccount} disabled={busy}>{busy ? m.dropbox_busy() : m.dropbox_connect()}</button>
      {:else if choosing}
        <p>{m.dropbox_choose_folder()}</p>
        <button class="btn btn-sm lp-control-brand" onclick={() => selectTab("settings")}>{m.dropbox_settings()}</button>
      {:else}
        <div class="dropbox-sync-context">
          <span class="dropbox-folder-icon" aria-hidden="true"><Icon name="folder" size="1rem" /></span>
          <span class="dropbox-folder-name" title={folder || m.dropbox_folder_root()}>{folder || m.dropbox_folder_root()}</span>
          {#if lastSync}<time datetime={lastSync} title={fullSyncTime(lastSync)}>{syncTime(lastSync)}</time>{:else}<span class="dropbox-never-synced">{m.dropbox_never_synced()}</span>{/if}
        </div>
        {#if pending}<p class="dropbox-stale-message" role="status">{m.dropbox_pending_changes()}</p>
        {:else if stale}<p class="dropbox-stale-message" role="status">{m.dropbox_stale()}</p>{/if}
        {#if loading}<p class="dropbox-loading" aria-live="polite">{m.dropbox_preview_loading()}</p>{/if}
        {#if error}<p class="dropbox-error" role="alert">{failedPath ? `${error} ${failedPath}` : error}</p>{/if}
        {#if error === m.dropbox_expired()}
          <button class="btn btn-sm lp-control-tonal-brand" onclick={connectAccount} disabled={busy}>{m.dropbox_reconnect()}</button>
        {:else if error && (error === m.dropbox_stale() || error === m.dropbox_sync_failed() || failedPath)}
          <button class="btn btn-sm lp-control-tonal-brand" onclick={() => loadPreview({ preserve: true, recovery: true })} disabled={loading || pending}>{m.common_retry()}</button>
        {/if}
        {#if previewed && !visibleRows.length && !loading}<p class="dropbox-empty">{m.dropbox_preview_empty()}</p>{/if}
        {#if visibleRows.length}
          <DropboxChanges bind:rows={visibleRows} disabled={busy || loading || stale || pending} onDiff={showDiff} {failedPath} />
        {/if}
        {#if diff}
          <section class="dropbox-diff-shell" aria-label={m.dropbox_view_diff()}>
            <h3>{diff.path}</h3>
            {#if diff.binary}<p>{m.dropbox_diff_binary()}</p>{:else}<DropboxDiff local={diff.local} remote={diff.remote} />{/if}
            <button class="btn btn-sm lp-control-tonal-brand" onclick={() => diff = null}>{m.dropbox_close_diff()}</button>
          </section>
        {/if}
        <footer class="dropbox-footer">
          <div class="dropbox-counts" aria-live="polite">
            {#if planned.uploads}<span>{m.dropbox_uploads({ count: planned.uploads })}</span>{/if}
            {#if planned.downloads}<span>{m.dropbox_downloads({ count: planned.downloads })}</span>{/if}
            {#if planned.skipped}<span>{m.dropbox_skipped({ count: planned.skipped })}</span>{/if}
            {#if planned.deletions}<span>{m.dropbox_deletions({ count: planned.deletions })}</span>{/if}
            {#if unresolved}<span>{m.dropbox_unresolved({ count: visibleRows.filter((row) => row.action == null).length })}</span>{/if}
          </div>
          <button class="btn btn-sm lp-control-brand dropbox-apply" onclick={applySync} disabled={busy || loading || stale || pending || unresolved || activeCount === 0}>
            {#if busy}<Icon name="loader-circle" class="spin" size="1rem" />{/if}
            {m.dropbox_sync_files({ count: activeCount })}
          </button>
        </footer>
      {/if}
    </section>
  {/if}
</section>

<style>
  .dropbox-panel { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; gap: .75rem; }
  .dropbox-header { display: flex; flex: none; align-items: center; justify-content: space-between; gap: .5rem; padding: 0 var(--panel-padding, calc(var(--spacing) * 4)); }
  .dropbox-header h2 { min-width: 0; margin: 0; font-size: var(--text-lg); font-weight: 650; }
  .dropbox-tabs { display: flex; flex: none; gap: calc(var(--spacing) * 2); border-bottom: 1px solid var(--color-border); padding: 0 var(--panel-padding, calc(var(--spacing) * 4)); }
  .dropbox-tabs button { border: 0; border-bottom: 2px solid transparent; padding: .45rem .15rem; background: transparent; color: var(--panel-muted); font: inherit; cursor: pointer; }
  .dropbox-tabs button.active { border-color: var(--color-brand); color: var(--color-text); }
  .dropbox-sync, .dropbox-settings { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; gap: .75rem; padding: 0 var(--panel-padding, calc(var(--spacing) * 4)); }
  .dropbox-sync { overflow: hidden; }
  .dropbox-settings { overflow-y: auto; }
  .dropbox-sync-context, .dropbox-folder-picker { display: flex; flex: none; align-items: center; min-width: 0; gap: .5rem; }
  .dropbox-folder-icon { display: inline-flex; flex: none; color: var(--panel-muted); }
  .dropbox-folder-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dropbox-sync-context time, .dropbox-never-synced { flex: none; margin-left: auto; color: var(--panel-muted); font-size: var(--text-xs); }
  .dropbox-account { overflow-wrap: anywhere; }
  .dropbox-disconnect { align-self: flex-start; color: var(--panel-muted); }
  .dropbox-picker { display: flex; flex-direction: column; gap: .5rem; min-height: 0; border-top: 1px solid var(--color-border); padding-top: .75rem; }
  .dropbox-picker-path { font-weight: 600; overflow-wrap: anywhere; }
  .dropbox-picker ul { display: flex; flex-direction: column; gap: .25rem; min-height: 0; margin: 0; padding: 0; overflow: auto; list-style: none; }
  .dropbox-picker li button { width: 100%; justify-content: flex-start; }
  .dropbox-stale-message { color: var(--color-warning-text); }
  .dropbox-error { color: var(--color-error-text); overflow-wrap: anywhere; }
  .dropbox-loading { color: var(--panel-muted); }
  .dropbox-empty { margin: auto; color: var(--panel-muted); text-align: center; }
  .dropbox-diff-shell { flex: 1 1 auto; min-height: 0; overflow: auto; border-top: 1px solid var(--color-border); padding-top: .6rem; }
  .dropbox-diff-shell h3 { margin: 0 0 .5rem; overflow-wrap: anywhere; font-size: var(--text-sm); }
  .dropbox-footer { display: flex; flex: none; flex-direction: column; gap: .5rem; border-top: 1px solid var(--color-border); padding-top: .65rem; }
  .dropbox-counts { display: flex; flex-wrap: wrap; gap: .25rem .75rem; color: var(--panel-muted); font-size: var(--text-xs); }
  .dropbox-apply { align-self: stretch; }
  .spin { animation: dropbox-spin 1s linear infinite; }
  @keyframes dropbox-spin { to { transform: rotate(360deg); } }
  @media (max-width: 767px) { .dropbox-sync, .dropbox-settings { padding-inline: calc(var(--spacing) * 3); } }
</style>
