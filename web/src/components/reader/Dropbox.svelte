<script>
  import { Menu, Tabs } from "@skeletonlabs/skeleton-svelte";
  import ExplorerMenu from "../ExplorerMenu.svelte";
  import Modal from "../Modal.svelte";

  import Icon from "../Icon.svelte";
  import IconButton from "../IconButton.svelte";
  import DropboxChanges from "./DropboxChanges.svelte";
  import DropboxFolderPicker from "./DropboxFolderPicker.svelte";
  import GitActivity from "./git/GitActivity.svelte";
  import SyncIgnore from "./SyncIgnore.svelte";
  import { readDropboxIgnore, saveDropboxIgnore } from "../../lib/dropbox/ignore.js";
  import { m } from "../../lib/paraglide/messages.js";
  import { configured as apiConfigured, connect } from "../../lib/dropbox/api.js";
  import { preview, differences, sync } from "../../lib/dropbox/transfer.js";
  import { locale } from "../../lib/locale.js";

  let {
    slug = "", tab = "sync", active = true, configured = apiConfigured, linkKey = "", revision = "", pending = false, onfile = null,
  } = $props();
  let confirmingDisconnect = $state(false);
  let confirmedRows = $state.raw(null);
  let transferDirection = $state("pull");
  let versionName = $state(m.sync_default_version());
  let client = $state(null);
  let account = $state("");
  let accountName = $state("");
  let folder = $state("");
  let hasFolder = $state(false);
  let choosing = $state(false);
  let rows = $state([]);
  let loading = $state(false);
  let busy = $state(false);
  let error = $state("");
  let completedBeforeFailure = $state(0);
  let failedPath = $state("");
  let diffGeneration = $state(0);
  let lastSync = $state("");
  let previewedRevision = $state(null);
  let previewed = $state(false);
  let timeNow = $state(Date.now());
  let history = $state([]);

  $effect(() => {
    const key = cacheKey(`history:${folder}`, account);
    if (!client || !hasFolder) { history = []; return; }
    try { history = JSON.parse(localStorage.getItem(key) || "[]"); } catch { history = []; }
  });

  const storageKey = () => `librepaper-dropbox:${slug}`;
  const cacheKey = (key, accountId = account) => `${storageKey()}:${accountId}:${key}`;
  const stale = $derived(previewed && (pending || previewedRevision !== revision));
  let emptyTarget = $state(false);
  const activeRows = $derived(rows.filter((row) => transferDirection === "pull"
    ? ["import", "deleteLocal"].includes(row.action)
    : ["export", "deleteRemote"].includes(row.action)));
  const deletionRows = $derived(confirmedRows?.filter((row) => ["deleteLocal", "deleteRemote"].includes(row.action)) ?? []);
  const canTransfer = $derived(client && previewed && !busy && !loading && !stale && !pending && activeRows.length > 0
    && (transferDirection !== "pull" || (!emptyTarget && versionName.trim() && [...versionName.trim()].length <= 200)));

  $effect(() => {
    if (confirmedRows && (!canTransfer || confirmedRows.some((row, index) => activeRows[index] !== row)
        || confirmedRows.length !== activeRows.length)) confirmedRows = null;
  });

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

  async function connectAccount() {
    error = ""; completedBeforeFailure = 0; failedPath = ""; busy = true;
    try {
      client = await connect();
      account = client.accountId || "";
      accountName = client.displayName || "";
      choosing = false; rows = []; previewed = false;
      try {
        const remembered = localStorage.getItem(cacheKey("folder", account));
        hasFolder = remembered !== null;
        folder = remembered ?? "";
        lastSync = localStorage.getItem(cacheKey(`last-sync:${folder}`, account)) || "";
      } catch { hasFolder = false; folder = ""; lastSync = ""; }
      busy = false;
      if (hasFolder) await loadPreview();
      else choosing = true;
    } catch (failure) {
      client = null; account = ""; accountName = "";
      error = failure?.tag === "expired" ? m.dropbox_expired() : m.dropbox_connect_failed();
    } finally { busy = false; }
  }

  function openPicker() {
    if (!client || loading || busy) return;
    choosing = true;
  }

  function folderExpired() {
    choosing = false;
    rows = [];
    previewed = false;
    previewedRevision = null;
    error = m.dropbox_expired();
  }

  async function chooseFolder(path) {
    hasFolder = true; folder = path; choosing = false; rows = []; previewed = false;
    try {
      localStorage.setItem(cacheKey("folder", account), folder);
      lastSync = localStorage.getItem(cacheKey(`last-sync:${folder}`, account)) || "";
    } catch { lastSync = ""; }
    error = "";
    await loadPreview();
  }

  async function disconnectAccount() {
    confirmingDisconnect = false;
    busy = true;
    try { await client?.disconnect(); } catch { /* the remote session may already be gone */ }
    busy = false; client = null; account = ""; accountName = ""; rows = []; choosing = false;
    error = ""; completedBeforeFailure = 0; failedPath = ""; loading = false;
    previewed = false; previewedRevision = null;
  }

  function identicalVersions(left, right) {
    return left.kind === right.kind && left.local?.hash === right.local?.hash && left.local?.rev === right.local?.rev
      && left.remote?.hash === right.remote?.hash && left.remote?.rev === right.remote?.rev
      && left.remote?.id === right.remote?.id && left.ignoreRevision === right.ignoreRevision;
  }

  async function loadPreview({ allowBusy = false, allowPending = false } = {}) {
    if (!client || loading || (busy && !allowBusy) || !hasFolder || (pending && !allowPending)) {
      if (pending) error = m.readerb_edits_unsaved();
      return;
    }
    const checkedRevision = revision;
    loading = true; error = ""; completedBeforeFailure = 0; failedPath = ""; previewed = false;
    diffGeneration++;
    rows = [];
    try {
      const fresh = await preview(slug, client, folder, linkKey);
      if (revision !== checkedRevision || (pending && !allowPending)) {
        error = m.dropbox_stale();
        rows = [];
        previewed = false;
        previewedRevision = null;
        return;
      }
      emptyTarget = fresh.some((row) => "emptyTarget" in row && row.emptyTarget);
      rows = fresh.filter((row) => row.kind !== "same").map((row) => {
        if ("emptyTarget" in row && row.emptyTarget) return { ...row, kind: "conflict", action: "skip" };
        if (row.kind === "conflict") return { ...row, action: "skip" };
        if (row.kind === "deletedLocal") return { ...row, action: "deleteRemote" };
        if (row.kind === "deletedRemote") return { ...row, action: "deleteLocal" };
        return { ...row, action: row.action ?? "skip" };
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
    } finally { loading = false; }
  }

  function showDiff(row) {
    if (!onfile || !active || !previewed || stale || pending || busy || loading) return;
    const generation = ++diffGeneration;
    const target = { slug, client, account, folder, linkKey, revision };
    const valid = () => generation === diffGeneration && active && previewed && !stale && !pending && !busy
      && target.slug === slug && target.client === client && target.account === account && target.folder === folder
      && target.linkKey === linkKey && target.revision === revision
      && rows.some((current) => current.path === row.path && identicalVersions(row, current));
    onfile({
      path: row.path,
      says: row.path,
      oldLabel: m.dropbox_diff_local(),
      newLabel: m.dropbox_diff_remote(),
      valid,
      async read() {
        try {
          const result = await differences(target.slug, target.client, target.folder, row, target.linkKey);
          if (result && "local" in result) return { old: result.local, new: result.remote };
          return result?.too_large ? { too_large: true } : { binary: true };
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

  function requestTransfer(direction) {
    transferDirection = direction;
    if (!canTransfer) return;
    const selected = [...activeRows];
    if (selected.some((row) => ["deleteLocal", "deleteRemote"].includes(row.action))) confirmedRows = selected;
    else void applySync(selected);
  }

  function confirmTransfer() {
    const selected = confirmedRows;
    confirmedRows = null;
    if (selected && selected.length === activeRows.length && selected.every((row, index) => row === activeRows[index])) {
      void applySync(selected);
    }
  }

  async function applySync(rowsToTransfer) {
    if (!canTransfer) return;
    const selected = [...rowsToTransfer].sort((a, b) => Number(a.action === "deleteRemote") - Number(b.action === "deleteRemote"));
    busy = true; error = ""; completedBeforeFailure = 0; failedPath = "";

    try {
      await sync(slug, client, folder, selected, linkKey, transferDirection === "pull" ? versionName.trim() : undefined);
      lastSync = new Date().toISOString();
      timeNow = Date.now();
      const entry = {
        at: lastSync,
        action: transferDirection === "pull" ? "to-project" : "to-repository",
        ok: true,
        summary: { files: selected.length },
        detail: transferDirection === "pull" ? versionName.trim() : folder || m.dropbox_folder_root(),
      };
      history = [entry, ...history].slice(0, 20);
      try { localStorage.setItem(cacheKey(`history:${folder}`, account), JSON.stringify(history)); } catch { /* history is optional */ }
      try { localStorage.setItem(cacheKey(`last-sync:${folder}`, account), lastSync); } catch { /* timestamp is optional */ }
      await loadPreview({ allowBusy: true, allowPending: true });
    } catch (failure) {
      rows = [];
      previewed = false;
      previewedRevision = null;
      failedPath = failure?.failedPath || "";
      if (failure?.tag === "missing_scope") error = m.dropbox_folder_scope_error({ scope: failure.requiredScope || "files.metadata.read" });
      else if (failure?.tag === "not_found") error = m.dropbox_missing();
      else if (failure?.tag === "expired") error = m.dropbox_expired();
      else if (failure?.stale || failure?.completed > 0) {
        const notice = failure.stale ? m.dropbox_stale() : m.dropbox_failed();
        const lastFailedPath = failedPath;
        await loadPreview({ allowBusy: true, allowPending: true });
        if (previewed) error = notice;
        failedPath = lastFailedPath;
      } else {
        error = m.dropbox_sync_failed();
      }
      completedBeforeFailure = failure?.completed || 0;
    } finally { busy = false; }
  }
</script>

{#if active}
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
      {#if completedBeforeFailure}<p role="status">{m.dropbox_partial({ count: completedBeforeFailure })}</p>{/if}
      {#if error}<p class="dropbox-error" role="alert">{failedPath ? `${error} ${failedPath}` : error}</p>{/if}
      {#if error === m.dropbox_expired()}
        <button class="btn btn-sm lp-control-tonal-brand" onclick={connectAccount} disabled={busy}>{m.dropbox_reconnect()}</button>
      {:else if error === m.dropbox_missing()}
        <button class="btn btn-sm lp-control-tonal-brand" onclick={openPicker} disabled={loading || busy}>{m.dropbox_change_folder()}</button>
      {:else if error && !previewed}
        <button class="btn btn-sm lp-control-tonal-brand" onclick={() => loadPreview()} disabled={loading || pending || !hasFolder}>{m.common_retry()}</button>
      {/if}
      {#if previewed && !rows.length && !loading && !stale}
        <div class="dropbox-empty"><Icon name="circle-check" /><p>{m.dropbox_preview_empty()}</p><p class="panel-meta">{m.changes_empty_none()}</p></div>
      {/if}
      {#if previewed && rows.length}
        {#if emptyTarget}<p class="dropbox-stale-message" role="alert">{m.sync_empty_target()}</p>{/if}
        <DropboxChanges {emptyTarget} bind:rows bind:versionName onTransfer={requestTransfer} disabled={busy || loading || stale || pending} onDiff={showDiff} {failedPath} />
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
    {#if confirmedRows}
      <Modal open title={transferDirection === "pull" ? m.dropbox_delete_here({count: deletionRows.length}) : m.dropbox_delete_there({count: deletionRows.length})}
        onclose={() => confirmedRows = null}
        confirm={{ label: transferDirection === "pull" ? m.sync_pull_count({count: confirmedRows.length}) : m.sync_push_dropbox({count: confirmedRows.length}), tone: "error", disabled: !canTransfer, onclick: confirmTransfer }}>
        {#each deletionRows as row (row.path)}<p>{row.path}</p>{/each}
      </Modal>
    {/if}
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
    read={() => readDropboxIgnore(client, folder)}
    save={(text, revision) => saveDropboxIgnore(client, folder, text, revision)}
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
