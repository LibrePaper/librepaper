<script>
  import { Menu, Tabs } from "@skeletonlabs/skeleton-svelte";
  import ExplorerMenu from "../ExplorerMenu.svelte";
  import Modal from "../Modal.svelte";

  import Icon from "../Icon.svelte";
  import IconButton from "../IconButton.svelte";
  import SyncFolderReview from "./SyncFolderReview.svelte";
  import DropboxDesktopConnect from "./DropboxDesktopConnect.svelte";
  import DropboxFolderPicker from "./DropboxFolderPicker.svelte";
  import GitActivity from "./git/GitActivity.svelte";
  import SyncIgnore from "./SyncIgnore.svelte";
  import { m } from "../../lib/paraglide/messages.js";
  import { configured as apiConfigured } from "../../lib/dropbox/api.js";
  import { locale } from "../../lib/locale.js";

  let {
    slug = "", tab = "sync", active = true, desktop = false, configured = apiConfigured, linkKey = "", revision = "", pending = false, onfile = null,
    makeSync, labels,
  } = $props();
  let versionName = $state(m.sync_default_version());
  let desktopConnecting = $state(false);
  let confirmingDisconnect = $state(false);
  let client = $state.raw(null);
  let syncSession = $state.raw(null);
  let account = $state("");
  let accountName = $state("");
  let folder = $state("");
  let hasFolder = $state(false);
  let choosing = $state(false);
  let snapshot = $state.raw(null);
  let loading = $state(false);
  let busy = $state(false);
  let error = $state("");
  let progress = $state.raw(null);
  let retryId = $state("");
  let failedPath = $state("");
  let diffGeneration = $state(0);
  let lastSync = $state("");
  let previewedRevision = $state(null);
  const previewed = $derived(snapshot !== null);
  const hasChanges = $derived(snapshot?.rows.some((row) => row.kind !== "same") ?? false);
  let timeNow = $state(Date.now());
  let history = $state([]);

  $effect(() => {
    if (!active) desktopConnecting = false;
  });

  const storageKey = () => `librepaper-dropbox:${slug}`;
  const cacheKey = (key, accountId = account) => `${storageKey()}:${accountId}:${key}`;
  const stale = $derived(previewed && (pending || previewedRevision !== revision));
  $effect(() => {
    if (!client || !lastSync) return;
    timeNow = Date.now();
    const timer = setInterval(() => { timeNow = Date.now(); }, 60_000);
    return () => clearInterval(timer);
  });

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

  async function readHistory() {
    history = await syncSession.history();
    const latest = history.find((entry) => entry.ok)?.at;
    try { lastSync = latest || localStorage.getItem(cacheKey(`last-sync:${folder}`)) || ""; }
    catch { lastSync = latest || ""; }
  }

  function resetReview() {
    snapshot = null;
    previewedRevision = null;
    progress = null;
    retryId = "";
    diffGeneration++;
  }

  function useFolder() {
    syncSession = makeSync({ slug, linkKey, client, folder });
    resetReview();
  }

  async function rememberAccount(connectedClient) {
    client = connectedClient;
    account = client.accountId || "";
    accountName = client.displayName || "";
    choosing = false;
    try {
      const remembered = localStorage.getItem(cacheKey("folder", account));
      hasFolder = remembered !== null;
      folder = remembered ?? "";
    } catch { hasFolder = false; folder = ""; lastSync = ""; }
    useFolder();
    if (hasFolder) {
      await readHistory();
      await loadPreview({ allowBusy: true });
    } else {
      history = [];
      lastSync = "";
      choosing = true;
    }
  }

  async function connectAccount() {
    if (desktop) {
      desktopConnecting = true;
      return;
    }
    error = ""; failedPath = ""; busy = true;
    try {
      await rememberAccount(await makeSync({ slug, linkKey }).connect());
    } catch (failure) {
      client = null; syncSession = null; account = ""; accountName = ""; history = [];
      error = failure?.tag === "expired" ? m.dropbox_expired() : m.dropbox_connect_failed();
    } finally { busy = false; }
  }

  async function finishDesktopConnection(connectedClient) {
    desktopConnecting = false;
    error = ""; failedPath = ""; busy = true;
    try {
      await rememberAccount(await makeSync({ slug, linkKey }).connect(connectedClient));
    } catch {
      error = m.dropbox_connect_failed();
    } finally { busy = false; }
  }

  function openPicker() {
    if (!client || loading || busy) return;
    choosing = true;
  }

  function folderExpired() {
    choosing = false;
    resetReview();
    error = m.dropbox_expired();
  }

  async function chooseFolder(path) {
    hasFolder = true; folder = path; choosing = false;
    useFolder();
    try { localStorage.setItem(cacheKey("folder"), folder); } catch { /* folder memory is optional */ }
    error = "";
    await readHistory();
    await loadPreview();
  }

  async function disconnectAccount() {
    confirmingDisconnect = false;
    busy = true;
    try { await syncSession.disconnect(); } catch { /* the remote session may already be gone */ }
    busy = false; client = null; syncSession = null; account = ""; accountName = ""; choosing = false;
    error = ""; failedPath = ""; loading = false; history = []; lastSync = "";
    resetReview();
  }

  async function loadPreview({ allowBusy = false, allowPending = false, keepProgress = false } = {}) {
    if (!syncSession || loading || (busy && !allowBusy) || !hasFolder || (pending && !allowPending)) {
      if (pending) error = m.readerb_edits_unsaved();
      return;
    }
    const checkedRevision = revision;
    loading = true; error = ""; failedPath = "";
    if (!keepProgress) { progress = null; retryId = ""; }
    diffGeneration++;
    snapshot = null;
    try {
      const fresh = await syncSession.refresh();
      if (revision !== checkedRevision || (pending && !allowPending)) {
        error = m.dropbox_stale();
        previewedRevision = null;
        return;
      }
      snapshot = fresh;
      previewedRevision = checkedRevision;
      if (fresh.rows.some((row) => row.kind === "blocked")) error = m.dropbox_blocked_files();
    } catch (failure) {
      failedPath = failure?.failedPath || "";
      if (failure?.tag === "missing_scope") error = m.dropbox_folder_scope_error({ scope: failure.requiredScope || "files.metadata.read" });
      else if (failure?.tag === "not_found") error = m.dropbox_missing();
      else if (failure?.tag === "expired") error = m.dropbox_expired();
      else if (failure?.stale) error = m.dropbox_stale();
      else error = m.dropbox_preview_failed();
    } finally { loading = false; }
  }

  function showDiff(row) {
    if (!onfile || !active || !previewed || stale || pending || busy || loading) return;
    const generation = ++diffGeneration;
    const target = { slug, syncSession, linkKey, revision, snapshot };
    const valid = () => generation === diffGeneration && active && previewed && !stale && !pending && !busy
      && target.slug === slug && target.syncSession === syncSession && target.linkKey === linkKey && target.revision === revision
      && target.snapshot === snapshot;
    onfile({
      path: row.path,
      says: row.path,
      oldLabel: m.dropbox_diff_local(),
      newLabel: m.dropbox_diff_remote(),
      valid,
      async read() {
        try {
          return await target.syncSession.read(row.path, target.snapshot.revision);
        } catch (failure) {
          if (!valid()) return {};
          if (failure?.stale) {
            await loadPreview();
            if (previewed) error = m.dropbox_stale();
          }
          return { problem: failure?.tag === "expired" ? m.dropbox_expired() : m.dropbox_diff_failed() };
        }
      },
    });
  }

  async function runTransfer(run) {
    busy = true; error = ""; failedPath = "";
    const options = { onProgress: (update) => { progress = update; } };
    try {
      await run(options);
      await readHistory();
      await loadPreview({ allowBusy: true, allowPending: true });
    } catch (failure) {
      snapshot = null;
      previewedRevision = null;
      retryId = failure?.stale || failure?.tag === "expired" || failure?.tag === "missing_scope" || failure?.tag === "not_found"
        ? "" : progress?.operationId || "";
      failedPath = failure?.failedPath || "";
      if (failure?.tag === "missing_scope") error = m.dropbox_folder_scope_error({ scope: failure.requiredScope || "files.metadata.read" });
      else if (failure?.tag === "not_found") error = m.dropbox_missing();
      else if (failure?.tag === "expired") error = m.dropbox_expired();
      else if (failure?.stale || failure?.completed > 0 || failure?.name === "AbortError") {
        const notice = failure.stale ? m.dropbox_stale() : failure.name === "AbortError" ? "" : m.dropbox_failed();
        const lastFailedPath = failedPath;
        await loadPreview({ allowBusy: true, allowPending: true, keepProgress: true });
        if (previewed && notice) error = notice;
        failedPath = lastFailedPath;
      } else {
        error = m.dropbox_sync_failed();
      }
    } finally { busy = false; }
  }

  function applySync(plan) {
    if (stale || pending || busy || loading) return;
    retryId = "";
    return runTransfer((options) => syncSession.apply(plan, options));
  }

  function retrySync() {
    if (!retryId || pending || stale || busy || loading) return;
    return runTransfer((options) => syncSession.retry(retryId, options));
  }
</script>

{#if active}
{#if desktopConnecting}
  <DropboxDesktopConnect onconnect={finishDesktopConnection} oncancel={() => desktopConnecting = false} />
{/if}
<Tabs.Content value="sync">
<section class="dropbox-panel" aria-label={m.dropbox_title()}>
  {#if !client}
    <div class="dropbox-disconnected">
      {#if configured}<p>{m.dropbox_intro()}</p>{/if}
      {#if error}<p class="dropbox-error" role="alert">{error}</p>{/if}
      {#if configured}<button class="btn btn-sm lp-control-brand" onclick={connectAccount} disabled={busy}>{busy ? m.dropbox_busy() : m.dropbox_connect()}</button>{/if}
    </div>
  {:else}
    <div class="dropbox-sync-context">
      <div class="dropbox-header">
      <Menu positioning={{ placement: "bottom-start", gutter: 4, flip: true, fitViewport: true, overflowPadding: 8 }} onSelect={(item) => {
          if (item.value === "folder") openPicker();
          else if (item.value === "reconnect") connectAccount();
          else if (item.value === "disconnect") confirmingDisconnect = true;
        }}>
          <Menu.Trigger class="dropbox-folder-line" aria-label={m.dropbox_manage()} data-tip={hasFolder ? (folder || m.dropbox_folder_root()) : m.dropbox_manage()} disabled={busy || loading}>
            <span class="dropbox-folder-icon" aria-hidden="true"><Icon name="folder" /></span>
            <span class="dropbox-folder-name">{hasFolder ? folder || m.dropbox_folder_root() : m.dropbox_manage()}</span>
            <Icon name="chevron-down" size="calc(var(--spacing) * 3)" />
          </Menu.Trigger>
          <ExplorerMenu>
            <div class="dropbox-menu-account">{accountName || account}</div>
            {#if error === m.dropbox_expired()}
              <Menu.Item value="reconnect" class="menuitem"><Icon name="refresh-cw" size="calc(var(--spacing) * 4)" />{m.dropbox_reconnect()}</Menu.Item>
            {:else if hasFolder}
              <Menu.Item value="folder" class="menuitem" disabled={loading}><Icon name="folder" size="calc(var(--spacing) * 4)" />{m.backupssettings_change_folder()}</Menu.Item>
            {/if}
            <Menu.Separator class="hr my-1" />
            <Menu.Item value="disconnect" class="menuitem lp-text-error" disabled={loading}><Icon name="link-off" size="calc(var(--spacing) * 4)" />{m.dropbox_disconnect()}</Menu.Item>
          </ExplorerMenu>
        </Menu>
      {#if client && hasFolder}<IconButton size="btn-icon-sm" tone="plain" icon="refresh-cw" label={m.dropbox_check()} onclick={() => loadPreview()} disabled={loading || busy || pending} />{/if}
      </div>
      {#if !hasFolder && error !== m.dropbox_expired()}<button class="btn btn-sm lp-control-tonal-brand" onclick={openPicker} disabled={busy || loading}>{m.dropbox_choose_folder()}</button>{/if}
    </div>
    <div class="dropbox-sync-body">
      {#if pending}<p class="dropbox-stale-message" role="status">{m.readerb_edits_unsaved()}</p>
      {:else if stale}<p class="dropbox-stale-message" role="status">{m.dropbox_stale()}</p>{/if}
      {#if loading}<p class="dropbox-loading" aria-live="polite">{m.dropbox_preview_loading()}</p>{/if}
      {#if error}<p class="dropbox-error" role="alert">{failedPath ? `${error} ${failedPath}` : error}</p>{/if}
      {#if error === m.dropbox_expired()}
        <button class="btn btn-sm lp-control-tonal-brand" onclick={connectAccount} disabled={busy}>{m.dropbox_reconnect()}</button>
      {:else if error === m.dropbox_missing()}
        <button class="btn btn-sm lp-control-tonal-brand" onclick={openPicker} disabled={loading || busy}>{m.dropbox_change_folder()}</button>
      {:else if error && !previewed && !retryId}
        <button class="btn btn-sm lp-control-tonal-brand" onclick={() => loadPreview()} disabled={loading || pending || !hasFolder}>{m.common_retry()}</button>
      {/if}
      {#if previewed && !hasChanges && !loading && !stale}
        <div class="dropbox-empty"><Icon name="circle-check" /><p>{m.dropbox_preview_empty()}</p><p class="panel-meta">{m.changes_empty_none()}</p></div>
      {/if}
      {#if (previewed && hasChanges) || progress}
        {#if snapshot?.emptyTarget}<p class="dropbox-stale-message" role="alert">{m.sync_empty_target()}</p>{/if}
        <SyncFolderReview sync={syncSession} {snapshot} {labels} bind:versionName onApply={applySync}
          disabled={busy || loading || stale || pending} onDiff={showDiff} {failedPath} {progress}
          onCancel={() => syncSession.cancel()} onRetry={retryId && !pending && !stale && !loading ? retrySync : undefined} />
      {/if}
    </div>
    {#if hasFolder}
      <div class="panel-meta manual">
        {#if lastSync && Number.isFinite(Date.parse(lastSync))}
          <time datetime={lastSync} data-tip={fullSyncTime(lastSync)}>{m.dropbox_last_sync({ time: syncTime(lastSync) })}</time>
        {/if}
        <p>{m.sync_manual()}</p>
      </div>
    {/if}
    {#if choosing}
      <DropboxFolderPicker {client} initial={hasFolder && error !== m.dropbox_missing() ? folder : ""}
        onchoose={chooseFolder} oncancel={() => choosing = false} onexpired={folderExpired} />
    {/if}
    <Modal bind:open={confirmingDisconnect} title={m.dropbox_disconnect_title()}
      confirm={{ label: m.dropbox_disconnect(), tone: "error", onclick: disconnectAccount }}>
      <p>{m.dropbox_disconnect_body()}</p>
    </Modal>
  {/if}
</section>
</Tabs.Content>
<Tabs.Content value="history">
  <div class="sync-history">
    <GitActivity status={null} entries={history} now={timeNow} />
  </div>
</Tabs.Content>
<Tabs.Content value="ignore">
  <SyncIgnore active={tab === "ignore"} disabled={busy || loading}
    identity={JSON.stringify(["dropbox", slug, account, folder])} target={folder || m.dropbox_folder_root()}
    unavailable={!client || !hasFolder ? m.syncignore_connect() : ""}
    read={() => syncSession.readIgnore()}
    save={(text, revision) => syncSession.saveIgnore(text, revision)}
    onsaved={() => loadPreview()} />
</Tabs.Content>
{/if}

<style>
  .sync-history { overflow: auto; overflow-wrap: anywhere; }
  .dropbox-panel { display: flex; flex: 1 1 auto; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; }
  .dropbox-disconnected { display: flex; flex-direction: column; align-items: flex-start; gap: calc(var(--spacing) * 3); }
  .dropbox-header { display: flex; width: 100%; flex: none; align-items: center; justify-content: space-between; gap: calc(var(--spacing) * 2); }
  .dropbox-menu-account { color:var(--panel-muted); padding:calc(var(--spacing) * 2); font-size:var(--panel-meta-size); }
  .dropbox-sync-context { display: flex; flex: none; flex-direction: column; align-items: stretch; min-width: 0; gap: var(--spacing); padding-bottom: calc(var(--spacing) * 2); border-bottom: 1px solid var(--color-divider); }
  .dropbox-sync-context :global(.dropbox-folder-line) { padding-block:var(--spacing); cursor:pointer; display: flex; align-items: center; min-width: 0; gap: calc(var(--spacing) * 2); }
  .dropbox-sync-body { padding-top: calc(var(--spacing) * 2); display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; gap: calc(var(--spacing) * 3); overflow: auto; }
  .dropbox-folder-icon { display: inline-flex; flex: none; color: var(--panel-muted); }
  .dropbox-folder-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dropbox-folder-icon :global(svg), .dropbox-empty :global(svg) { width: calc(var(--spacing) * 4); height: calc(var(--spacing) * 4); }
  .dropbox-stale-message { color: var(--color-warning-text); }
  .dropbox-error { color: var(--color-error-text); overflow-wrap: anywhere; }
  .dropbox-loading { color: var(--panel-muted); }
  .dropbox-empty { display: flex; flex-direction: column; align-items: center; gap: var(--spacing); margin: auto; color: var(--panel-muted); text-align: center; }
  .dropbox-empty :global(svg) { color: var(--color-success-text); }
  .manual { padding-top: var(--panel-padding); }
</style>
