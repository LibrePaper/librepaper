<script>
  import { Tabs } from "@skeletonlabs/skeleton-svelte";
  import PanelTabs from "../PanelTabs.svelte";
  import Modal from "../Modal.svelte";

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
  let confirmingDisconnect = $state(false);
  let confirmingDelete = $state(false);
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
  let completedBeforeFailure = $state(0);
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

  $effect(() => {
    if (!client || !lastSync) return;
    timeNow = Date.now();
    const timer = setInterval(() => { timeNow = Date.now(); }, 60_000);
    return () => clearInterval(timer);
  });

  function selectTab(tab) {
    selectedTab = tab;
  }

  function syncTime(value) {
    const date = new Date(value);
    const seconds = Math.min(0, Math.round((date.getTime() - timeNow) / 1000));
    /** @type {[number, Intl.RelativeTimeFormatUnit][]} */
    const units = [[31536000, "year"], [2592000, "month"], [604800, "week"], [86400, "day"], [3600, "hour"], [60, "minute"], [1, "second"]];
    const [size, unit] = units.find(([size]) => Math.abs(seconds) >= size) || units[units.length - 1];
    return new Intl.RelativeTimeFormat(locale(), { numeric: "auto" }).format(Math.round(seconds / size), unit);
  }

  function fullSyncTime(value) {
    return new Intl.DateTimeFormat(locale(), { dateStyle: "full", timeStyle: "short" }).format(new Date(value));
  }

  async function connectAccount() {
    error = ""; completedBeforeFailure = 0; failedPath = ""; busy = true;
    try {
      client = await connect();
      account = client.accountId || "";
      accountName = client.displayName || "";
      choosing = false; folderError = null; rows = []; previewed = false;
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
      error = failure?.tag === "expired" ? m.dropbox_expired() : m.dropbox_connect_failed();
    } finally { busy = false; }
  }

  async function openPicker() {
    if (!client || loading || busy || diffBusy) return;
    choosing = true; loading = true; folderError = null;
    draftFolder = hasFolder && error !== m.dropbox_missing() ? folder : "";
    await browse(draftFolder);
  }

  async function browse(path) {
    draftFolder = path;
    folderError = null; loading = true;
    try { folders = await client.listFolders(path); }
    catch (failure) {
      folderError = failure; folders = [];
      if (failure?.tag === "expired") {
        previewed = false;
        error = m.dropbox_expired();
        if (hasFolder) selectTab("sync");
      }
    }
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
    confirmingDisconnect = false;
    busy = true;
    try { await client?.disconnect(); } catch { /* the remote session may already be gone */ }
    busy = false; client = null; account = ""; accountName = ""; rows = []; choosing = false;
    folders = []; folderError = null; error = ""; completedBeforeFailure = 0; failedPath = ""; loading = false;
    diff = null; previewed = false; previewedRevision = null;
  }

  function identicalVersions(left, right) {
    return left.kind === right.kind && left.local?.hash === right.local?.hash && left.local?.rev === right.local?.rev
      && left.remote?.hash === right.remote?.hash && left.remote?.rev === right.remote?.rev;
  }

  async function loadPreview({ preserveSkips = false, skipRows = rows, allowBusy = false, allowPending = false } = {}) {
    if (!client || loading || (busy && !allowBusy) || !hasFolder || (pending && !allowPending)) {
      if (pending) error = m.readerb_edits_unsaved();
      return;
    }
    const checkedRevision = revision;
    const previous = new Map(preserveSkips ? skipRows.filter((row) => row.action === "skip" && row.kind !== "blocked").map((row) => [row.path, row]) : []);
    loading = true; error = ""; completedBeforeFailure = 0; failedPath = ""; previewed = false;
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
        const oldSkip = previous.has(row.path) && identicalVersions(previous.get(row.path), row);
        return { ...row, recommended: row.action, ...(oldSkip ? { action: "skip" } : {}) };
      });
      previewedRevision = checkedRevision;
      previewed = true;
      if (fresh.some((row) => row.kind === "blocked")) error = m.dropbox_blocked_files();
    } catch (failure) {
      rows = [];
      failedPath = failure?.failedPath || "";
      if (failure?.tag === "missing_scope") error = m.dropbox_folder_scope_error({ scope: failure.requiredScope || "files.metadata.read" });
      else if (failure?.tag === "not_found") error = m.dropbox_missing();
      else if (failure?.tag === "expired") error = m.dropbox_expired();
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
      if (failure?.tag === "expired") {
        previewed = false;
        error = m.dropbox_expired();
      } else error = failure?.stale ? m.dropbox_stale() : m.dropbox_diff_failed();
      if (failure?.stale) await loadPreview({ preserveSkips: true });
    } finally { diffBusy = false; }
  }

  async function applySync() {
    confirmingDelete = false;
    if (!client || !previewed || busy || diffBusy || loading || stale || pending || unresolved || !activeCount) return;
    busy = true; error = ""; completedBeforeFailure = 0; failedPath = "";
    const priorRows = rows;
    try {
      await sync(slug, client, folder, rows, linkKey);
      lastSync = new Date().toISOString();
      timeNow = Date.now();
      try { localStorage.setItem(cacheKey(`last-sync:${folder}`, account), lastSync); } catch { /* timestamp is optional */ }
      rows = priorRows.filter((row) => row.action === "skip");
      await loadPreview({ preserveSkips: true, skipRows: priorRows, allowBusy: true, allowPending: true });
    } catch (failure) {
      rows = [];
      previewed = false;
      previewedRevision = null;
      diff = null;
      failedPath = failure?.failedPath || "";
      if (failure?.tag === "missing_scope") error = m.dropbox_folder_scope_error({ scope: failure.requiredScope || "files.metadata.read" });
      else if (failure?.tag === "not_found") error = m.dropbox_missing();
      else if (failure?.tag === "expired") error = m.dropbox_expired();
      else if (failure?.stale || failure?.completed > 0) {
        const notice = failure.stale ? m.dropbox_stale() : m.dropbox_failed();
        const lastFailedPath = failedPath;
        await loadPreview({ preserveSkips: true, skipRows: priorRows, allowBusy: true, allowPending: true });
        if (previewed) error = notice;
        failedPath = lastFailedPath;
      } else {
        error = m.dropbox_sync_failed();
      }
      completedBeforeFailure = failure?.completed || 0;
    } finally { busy = false; }
  }

  function folderName(item) { return item.name || item.path.split("/").filter(Boolean).at(-1) || item.path; }
  function parentPath(path) { const parts = path.split("/").filter(Boolean).slice(0, -1); return parts.length ? `/${parts.join("/")}` : ""; }
</script>


<section class="panel panel-tabbed dropbox-panel" aria-label={m.dropbox_title()}>
  <header class="dropbox-header">
    <h2>{m.dropbox_title()}</h2>
    {#if client && selectedTab === "sync" && hasFolder}<IconButton icon="refresh-cw" label={m.dropbox_check()} onclick={() => loadPreview({ preserveSkips: true })}
      disabled={loading || diffBusy || busy || pending} />{/if}
  </header>
  {#if !client}
    <div class="dropbox-disconnected">
      <p>{configured ? m.dropbox_intro() : m.dropbox_connect_failed()}</p>
      {#if error}<p class="dropbox-error" role="alert">{error}</p>{/if}
      {#if configured}<button class="btn btn-sm lp-control-brand" onclick={connectAccount} disabled={busy}>{busy ? m.dropbox_busy() : m.dropbox_connect()}</button>{/if}
    </div>
  {:else}
    <PanelTabs id="dropbox" label={m.dropbox_title()}
      tabs={[{ id: "sync", label: m.gitweb_tab_sync() }, { id: "settings", label: m.common_settings() }]}
      value={selectedTab} onchange={selectTab}>
      <Tabs.Content value="sync">
        <section class="dropbox-sync" aria-label={m.gitweb_tab_sync()}>
          <div class="dropbox-sync-body">
            {#if !hasFolder}
              <button class="btn btn-sm lp-control-brand" onclick={() => selectTab("settings")}>{m.common_settings()}</button>
            {:else}
            <div class="dropbox-sync-context">
              <span class="dropbox-folder-icon" aria-hidden="true"><Icon name="folder" /></span>
              <div class="dropbox-sync-details">
                <span class="dropbox-folder-name" title={folder || m.dropbox_folder_root()}>{folder || m.dropbox_folder_root()}</span>
                {#if lastSync}<span class="dropbox-last-sync" title={fullSyncTime(lastSync)}>{m.dropbox_last_sync({ time: syncTime(lastSync) })}</span>{:else}<span class="dropbox-never-synced">{m.dropbox_never_synced()}</span>{/if}
              </div>
            </div>
            {#if pending}<p class="dropbox-stale-message" role="status">{m.readerb_edits_unsaved()}</p>
            {:else if stale}<p class="dropbox-stale-message" role="status">{m.dropbox_stale()}</p>{/if}
            {#if loading}<p class="dropbox-loading" aria-live="polite">{m.dropbox_preview_loading()}</p>{/if}
            {#if completedBeforeFailure}<p role="status">{m.dropbox_partial({ count: completedBeforeFailure })}</p>{/if}
            {#if error}<p class="dropbox-error" role="alert">{failedPath ? `${error} ${failedPath}` : error}</p>{/if}
            {#if error === m.dropbox_expired()}
              <button class="btn btn-sm lp-control-tonal-brand" onclick={connectAccount} disabled={busy}>{m.dropbox_reconnect()}</button>
            {:else if error && !previewed}
              <button class="btn btn-sm lp-control-tonal-brand" onclick={() => loadPreview({ preserveSkips: true })} disabled={loading || pending}>{m.common_retry()}</button>
              {#if error === m.dropbox_missing()}<button class="btn btn-sm lp-control-tonal-brand" onclick={() => selectTab("settings")}>{m.dropbox_change_folder()}</button>{/if}
            {/if}
            {#if previewed && !rows.length && !loading && !stale}<p class="dropbox-empty">{m.dropbox_preview_empty()}</p>{/if}
            {#if previewed && rows.length}
              <DropboxChanges bind:rows disabled={busy || diffBusy || loading || stale || pending} onDiff={showDiff} {failedPath} />
              <footer class="dropbox-footer">
                <div class="dropbox-counts" aria-live="polite">
                  {#if planned.uploads}<span>{m.dropbox_uploads({ count: planned.uploads })}</span>{/if}
                  {#if planned.downloads}<span>{m.dropbox_downloads({ count: planned.downloads })}</span>{/if}
                  {#if planned.skipped}<span>{m.dropbox_skipped({ count: planned.skipped })}</span>{/if}
                  {#if deletionCount}<span>{m.dropbox_deletions({ count: deletionCount })}</span>{/if}
                  {#if unresolved}<span>{m.dropbox_unresolved({ count: rows.filter((row) => row.action == null).length })}</span>{/if}
                </div>
                <button class="btn btn-sm lp-control-brand dropbox-apply" onclick={() => deletionCount ? confirmingDelete = true : applySync()} disabled={busy || diffBusy || loading || stale || pending || unresolved || activeCount === 0}>
                  {#if busy}<span class="animate-spin"><Icon name="loader-circle" /></span>{m.dropbox_busy()}{:else if activeCount}{m.dropbox_sync_files({ count: activeCount })}{:else}{m.gitweb_tab_sync()}{/if}
                </button>
              </footer>
            {/if}
            {/if}
          </div>
        </section>
      </Tabs.Content>
      <Tabs.Content value="settings">
        <section class="dropbox-settings" aria-label={m.common_settings()}>
          {#if accountName}<p class="dropbox-account"><strong>{accountName}</strong></p>{/if}
          <p>{error === m.dropbox_expired() ? error : m.dropbox_connected()}</p>
          <h3 class="panel-section-title">{m.dropbox_folder_label()}</h3>
          {#if !choosing}
          <div class="dropbox-folder-picker">
            <span class="dropbox-folder-icon" aria-hidden="true"><Icon name="folder" /></span>
            <span class="dropbox-folder-name" title={folder || m.dropbox_folder_root()}>{folder || m.dropbox_folder_root()}</span>
            <button class="btn btn-sm lp-control-tonal-brand" onclick={openPicker} disabled={busy || loading}>{hasFolder ? m.dropbox_change_folder() : m.dropbox_choose_folder()}</button>
          </div>
          {:else}
            <section class="dropbox-picker" aria-label={m.dropbox_choose_folder()}>
              <p class="dropbox-picker-path">{draftFolder || m.dropbox_folder_root()}</p>
              {#if draftFolder}<button class="btn btn-sm lp-control-tonal-brand" onclick={() => browse(parentPath(draftFolder))} disabled={loading}>{m.dropbox_folder_up()}</button>{/if}
              {#if loading}<p aria-live="polite">{m.dropbox_preview_loading()}</p>
              {:else if folderError}
                <p role="alert">{folderError?.tag === "missing_scope" ? m.dropbox_folder_scope_error({ scope: folderError.requiredScope || "files.metadata.read" }) : folderError?.status === 401 ? m.dropbox_expired() : m.dropbox_folder_failed()}</p>
                {#if folderError?.tag === "expired"}
                  <button class="btn btn-sm lp-control-brand" onclick={connectAccount} disabled={busy}>{m.dropbox_reconnect()}</button>
                {:else}
                  <button class="btn btn-sm lp-control-brand" onclick={() => browse(draftFolder)}>{m.common_retry()}</button>
                {/if}
              {:else if folders.length}
                <ul>{#each folders as item (item.path)}<li><button class="btn btn-sm lp-control-tonal-brand" onclick={() => browse(item.path)}>{folderName(item)}</button></li>{/each}</ul>
              {:else}<p>{m.dropbox_folder_empty()}</p>{/if}
              <button class="btn btn-sm lp-control-brand" disabled={loading || Boolean(folderError)} onclick={() => chooseFolder(draftFolder)}>{m.dropbox_choose_folder()}</button>
              {#if hasFolder}<button class="btn btn-sm lp-control-tonal-brand" onclick={() => choosing = false} disabled={loading}>{m.common_cancel()}</button>{/if}
            </section>
          {/if}
          <button class="btn btn-sm dropbox-disconnect" onclick={() => confirmingDisconnect = true} disabled={busy || loading}>{m.dropbox_disconnect()}</button>
        </section>
      </Tabs.Content>
    </PanelTabs>
    <Modal bind:open={confirmingDisconnect} title={m.dropbox_disconnect_title()}
      confirm={{ label: m.dropbox_disconnect(), tone: "error", onclick: disconnectAccount }}>
      <p>{m.dropbox_disconnect_body()}</p>
    </Modal>
    <Modal bind:open={confirmingDelete} title={m.dropbox_confirm_title()}
      confirm={{ label: m.dropbox_confirm(), tone: "error", disabled: stale || pending, onclick: applySync }}>
      {#if planned.here}<p>{m.dropbox_delete_here({ count: planned.here })}</p>{/if}
      {#if planned.there}<p>{m.dropbox_delete_there({ count: planned.there })}</p>{/if}
    </Modal>
    {#if diff}
      <Modal open wide title={diff.path} onclose={() => diff = null}
        confirm={{ label: m.dropbox_close_diff(), cancel: false, onclick: () => diff = null }}>
        {#if diff.binary}<p>{m.dropbox_diff_binary()}</p>{:else}<DropboxDiff local={diff.local} remote={diff.remote} />{/if}
      </Modal>
    {/if}
  {/if}
</section>

<style>
  .dropbox-disconnected { display: flex; flex-direction: column; align-items: flex-start; gap: calc(var(--spacing) * 3); padding: var(--panel-padding); }
  .dropbox-header { display: flex; flex: none; align-items: center; justify-content: space-between; gap: calc(var(--spacing) * 2); padding: var(--panel-padding); }
  .dropbox-header h2 { min-width: 0; margin: 0; font: inherit; font-weight: var(--panel-title-weight); }
  .dropbox-sync, .dropbox-settings { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; gap: calc(var(--spacing) * 3); }
  .dropbox-sync { overflow: hidden; }
  .dropbox-settings { overflow-y: auto; }
  .dropbox-sync-body { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; gap: calc(var(--spacing) * 3); }
  .dropbox-sync-context, .dropbox-folder-picker { display: flex; flex: none; align-items: center; min-width: 0; gap: calc(var(--spacing) * 2); }
  .dropbox-sync-details { display: flex; min-width: 0; flex-direction: column; gap: var(--spacing); }
  .dropbox-folder-icon :global(svg), .dropbox-apply :global(svg) { width: calc(var(--spacing) * 4); height: calc(var(--spacing) * 4); }
  .dropbox-folder-icon { display: inline-flex; flex: none; color: var(--panel-muted); }
  .dropbox-folder-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dropbox-last-sync, .dropbox-never-synced { color: var(--panel-muted); font-size: var(--panel-meta-size); }
  .dropbox-account { overflow-wrap: anywhere; }
  .dropbox-disconnect { align-self: flex-start; margin-top: auto; color: var(--color-error-text); }
  .dropbox-picker { display: flex; flex-direction: column; gap: calc(var(--spacing) * 2); min-height: 0; border-top: 1px solid var(--color-divider); padding-top: calc(var(--spacing) * 3); }
  .dropbox-picker-path { font-weight: var(--panel-title-weight); overflow-wrap: anywhere; }
  .dropbox-picker ul { display: flex; flex-direction: column; gap: var(--spacing); min-height: 0; margin: 0; padding: 0; overflow: auto; list-style: none; }
  .dropbox-picker li button { width: 100%; justify-content: flex-start; }
  .dropbox-stale-message { color: var(--color-warning-text); }
  .dropbox-error { color: var(--color-error-text); overflow-wrap: anywhere; }
  .dropbox-loading { color: var(--panel-muted); }
  .dropbox-empty { margin: auto; color: var(--panel-muted); text-align: center; }
  .dropbox-footer { display: flex; flex: none; flex-direction: column; gap: calc(var(--spacing) * 2); border-top: 1px solid var(--color-divider); padding-top: calc(var(--spacing) * 2.5); }
  .dropbox-counts { display: flex; flex-wrap: wrap; gap: var(--spacing) calc(var(--spacing) * 3); color: var(--panel-muted); font-size: var(--panel-meta-size); }
  .dropbox-apply { align-self: stretch; }
</style>
