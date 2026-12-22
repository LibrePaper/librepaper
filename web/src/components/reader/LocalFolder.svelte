<script>
  import { untrack } from "svelte";
  import { Menu, Tabs } from "@skeletonlabs/skeleton-svelte";
  import ExplorerMenu from "../ExplorerMenu.svelte";
  import Icon from "../Icon.svelte";
  import IconButton from "../IconButton.svelte";
  import Modal from "../Modal.svelte";
  import GitActivity from "./git/GitActivity.svelte";
  import SyncFolderReview from "./SyncFolderReview.svelte";
  import SyncIgnore from "./SyncIgnore.svelte";
  import { m } from "../../lib/paraglide/messages.js";
  import { folderHistoryKey } from "../../lib/sync/folder.js";

  let {
    project, makeSync, labels, open = false, tab = "sync", active = true,
    revision = "", pending = false, connection = null, onfile = null,
  } = $props();

  const sync = $derived(makeSync({ project }));
  let status = $state.raw(null);
  let snapshot = $state.raw(null);
  let reviewedRevision = $state("");
  let versionName = $state(m.localfolder_version());
  let loading = $state(false);
  let busy = $state(false);
  let progress = $state.raw(null);
  let error = $state("");
  let errorPaths = $state.raw([]);
  let disconnectSelection = $state.raw(null);
  let unlink = $state(false);
  let confirmingDisconnect = $state(false);
  let refreshWhenSaved = $state(false);
  let now = $state(Date.now());
  let history = $state([]);
  let diffGeneration = 0;

  const connected = $derived(Boolean(status?.connected));
  const root = $derived(status?.root ?? "");
  const recovery = $derived(Boolean(status?.pending));
  const missing = $derived(Boolean(status?.missing));
  const signedIn = $derived(status?.signed_in !== false);
  const ready = $derived(connected && !recovery && !missing && signedIn);
  const stale = $derived(Boolean(snapshot) && (pending || reviewedRevision !== revision));
  const disabled = $derived(busy || loading || !snapshot || !ready || stale || pending);
  const historyKey = $derived(folderHistoryKey(project, root));

  $effect(() => {
    if (open && active) untrack(() => void refreshStatus());
  });

  $effect(() => {
    if (refreshWhenSaved && !pending && !busy && !loading && ready && active) {
      untrack(() => {
        refreshWhenSaved = false;
        void loadPreview();
      });
    }
  });

  $effect(() => {
    if (active && tab === "history") {
      const key = historyKey;
      untrack(() => void loadHistory(key));
    }
  });

  function clearReview() {
    sync.invalidate();
    snapshot = null;
    diffGeneration++;
  }

  async function loadHistory(key = historyKey) {
    const entries = await sync.history();
    if (key !== historyKey) return;
    history = entries;
    now = Date.now();
  }

  function showError(failure, fallback, statusUpdated = false) {
    errorPaths = [];
    const reason = failure?.body?.reason;
    if (!statusUpdated && (failure?.body?.pending || reason === "pending")) {
      status = { ...status, pending: true, pending_id: failure.body.pending_id };
      clearReview();
    }
    if (failure?.status === 401) {
      status = { ...status, signed_in: false };
      error = "";
    } else if (reason === "review-stale" || reason === "changed" || reason === "pending-stale") {
      clearReview();
      error = m.dropbox_stale();
      errorPaths = failure.body.paths ?? [];
    } else if (reason === "suggestion") {
      error = m.localfolder_suggestion({ path: failure.body.path });
    } else if (reason === "folder-conflicts") {
      error = m.localfolder_conflicts();
      errorPaths = failure.body.paths ?? [];
    } else if (reason === "folder-recovery") {
      error = m.localfolder_unlink_recovery();
    } else if (reason === "folder-empty") {
      error = m.localfolder_empty_target();
    } else if (reason === "missing") {
      status = { ...status, missing: true };
      clearReview();
      error = "";
    } else if (reason === "repository") {
      error = m.localfolder_repository();
    } else if (reason === "linked") {
      error = m.localfolder_already_linked();
    } else if (reason === "folder") {
      error = m.localfolder_choose_project_folder();
    } else if (reason === "busy") {
      error = m.localfolder_in_use();
    } else if (reason === "pending") {
      error = "";
    } else if (failure?.name === "DesktopFeatureOutdated" || failure?.name === "DesktopMismatch") {
      error = failure.message;
    } else {
      error = fallback;
    }
  }

  async function refreshStatus({ check = true } = {}) {
    if (busy || loading) return;
    loading = true;
    error = "";
    try {
      const previousRoot = root;
      status = await sync.status();
      if (root !== previousRoot || !ready) clearReview();
    } catch (failure) {
      showError(failure, m.localfolder_status_failed());
    } finally { loading = false; }
    if (check && ready && !error) {
      if (pending) refreshWhenSaved = true;
      else await loadPreview();
    }
  }

  async function choose() {
    if (busy || loading || recovery) return;
    error = "";
    busy = true;
    try {
      status = await sync.connect();
      clearReview();
    } catch (failure) {
      showError(failure, m.localfolder_choose_failed());
    } finally { busy = false; }
    if (!error && ready) {
      if (pending) refreshWhenSaved = true;
      else await loadPreview();
    }
  }

  function confirmDisconnect() {
    disconnectSelection = { root, project, token: status?.unlink_token };
    unlink = false;
    confirmingDisconnect = true;
  }

  async function disconnect() {
    if (busy || loading || recovery || !disconnectSelection) return;
    confirmingDisconnect = false;
    if (disconnectSelection.project !== project || disconnectSelection.root !== root
        || disconnectSelection.token !== status?.unlink_token) {
      error = m.dropbox_stale();
      errorPaths = [];
      return;
    }
    busy = true;
    error = "";
    try {
      status = await sync.disconnect(unlink ? disconnectSelection.token : undefined);
      clearReview();
    } catch (failure) {
      showError(failure, m.localfolder_disconnect_failed());
    } finally { busy = false; }
  }

  async function signIn() {
    if (!connection || busy || loading) return;
    busy = true;
    error = "";
    try {
      await connection.login();
    } finally { busy = false; }
    await refreshStatus();
    if (!signedIn && connection.state?.problem) error = connection.state.problem;
  }

  async function loadPreview() {
    if (!ready || busy || loading || pending) return;
    const sourceRevision = revision;
    loading = true;
    error = "";
    clearReview();
    try {
      const checked = await sync.refresh();
      if (pending || revision !== sourceRevision) {
        clearReview();
        error = m.dropbox_stale();
        return;
      }
      reviewedRevision = sourceRevision;
      snapshot = checked;
      if (checked.rows.some((row) => row.kind === "blocked")) {
        errorPaths = [];
        error = m.dropbox_blocked_files();
      }
    } catch (failure) {
      showError(failure, m.localfolder_preview_failed());
    } finally { loading = false; }
  }

  function showDiff(row) {
    if (!onfile || !active || disabled) return;
    const generation = ++diffGeneration;
    const reviewed = snapshot;
    const valid = () => generation === diffGeneration && snapshot === reviewed && active && !disabled;
    onfile({
      path: row.path,
      says: row.path,
      oldLabel: m.dropbox_diff_local(),
      newLabel: m.localfolder_diff(),
      valid,
      async read() {
        try {
          return await sync.read(row.path, reviewed.revision);
        } catch (failure) {
          if (valid() && failure?.body?.reason === "review-stale") showError(failure, m.dropbox_diff_failed());
          return { problem: m.dropbox_diff_failed() };
        }
      },
    });
  }

  async function apply(plan) {
    if (disabled) return;
    busy = true;
    error = "";
    snapshot = null;
    diffGeneration++;
    try {
      status = await sync.apply(plan, { onProgress });
      await loadHistory();
      refreshWhenSaved = true;
    } catch (failure) {
      showError(failure, m.dropbox_sync_failed());
    } finally {
      clearReview();
      progress = null;
      busy = false;
    }
  }

  function onProgress(value) {
    progress = value;
  }

  async function settle() {
    if (busy || loading || !recovery || !signedIn) return;
    busy = true;
    error = "";
    try {
      if (!status.pending_id) status = await sync.status();
      if (status.pending) status = await sync.retry(status.pending_id, { onProgress });
      clearReview();
      refreshWhenSaved = true;
    } catch (failure) {
      clearReview();
      refreshWhenSaved = false;
      try {
        status = await sync.status();
        showError(failure, m.dropbox_failed(), true);
      } catch (statusFailure) {
        showError(statusFailure, m.localfolder_status_failed());
      }
    } finally {
      progress = null;
      busy = false;
    }
  }
</script>

{#if active}
  <Tabs.Content value="sync">
    <section class="folder-panel" aria-label={m.localfolder_title()}>
      {#if connected}
        <div class="folder-header">
          <Menu positioning={{ placement: "bottom-start", gutter: 4, flip: true, fitViewport: true, overflowPadding: 8 }} onSelect={(item) => {
            if (item.value === "change") void choose();
            else if (item.value === "disconnect") confirmDisconnect();
          }}>
            <Menu.Trigger class="folder-trigger" aria-label={m.dropbox_manage()} data-tip={root} disabled={busy || loading || recovery}>
              <Icon name="folder" size={16} />
              <span class="folder-name">{root}</span>
              <Icon name="chevron-down" size={12} />
            </Menu.Trigger>
            <ExplorerMenu>
              <Menu.Item value="change" class="menuitem"><Icon name="folder" size={16} />{m.backupssettings_change_folder()}</Menu.Item>
              <Menu.Item value="disconnect" class="menuitem lp-text-error"><Icon name="link-off" size={16} />{m.localfolder_disconnect()}</Menu.Item>
            </ExplorerMenu>
          </Menu>
          <IconButton size="btn-icon-sm" tone="plain" icon="refresh-cw" label={m.dropbox_check()}
            onclick={() => refreshStatus()} disabled={loading || busy || pending || recovery} />
        </div>
      {:else if status}
        <p>{m.localfolder_intro()}</p>
        <button type="button" class="btn btn-sm lp-control-brand" onclick={choose} disabled={busy || loading}>{m.dropbox_choose_folder()}</button>
      {/if}
      <div class="folder-body">
        {#if pending}<p class="lp-text-warning" role="status">{m.readerb_edits_unsaved()}</p>
        {:else if stale}<p class="lp-text-warning" role="status">{m.dropbox_stale()}</p>{/if}
        {#if loading}<p class="panel-meta" role="status">{status ? m.dropbox_preview_loading() : m.common_loading()}</p>{/if}
        {#if error}
          <div class="lp-text-error" role="alert">
            <p>{error}</p>
            {#if errorPaths.length}
              <ul class="list-disc pl-5">
                {#each errorPaths as path}<li>{path}</li>{/each}
              </ul>
            {/if}
          </div>
        {/if}
        {#if !signedIn && connected}
          <p role="status">{m.web_connection_sign_in_again()}</p>
          <button type="button" class="btn btn-sm lp-control-brand" onclick={signIn} disabled={!connection || busy || loading}>{m.common_sign_in()}</button>
        {:else if recovery}
          <p role="alert">{missing ? m.localfolder_pending_missing() : m.localfolder_pending()}</p>
          <button type="button" class="btn btn-sm lp-control-tonal-brand" onclick={settle} disabled={loading || busy}>{m.common_retry()}</button>
        {:else if missing}
          <p role="alert">{m.dropbox_missing()}</p>
          <button type="button" class="btn btn-sm lp-control-tonal-brand" onclick={choose} disabled={loading || busy}>{m.dropbox_change_folder()}</button>
        {:else if error && !snapshot && (connected || !status)}
          <button type="button" class="btn btn-sm lp-control-tonal-brand" onclick={() => refreshStatus()} disabled={loading || busy || pending}>{m.common_retry()}</button>
        {/if}
        {#if snapshot && !snapshot.rows.length && !loading && !stale}
          <div class="folder-empty"><Icon name="circle-check" size={16} /><p>{m.dropbox_preview_empty()}</p><p class="panel-meta">{m.changes_empty_none()}</p></div>
        {:else if snapshot?.rows.length || progress}
          {#if snapshot?.emptyTarget}<p class="lp-text-warning" role="alert">{m.localfolder_empty_target()}</p>{/if}
          <SyncFolderReview {sync} {snapshot} {labels} bind:versionName {disabled} {progress}
            onCancel={sync.capabilities().cancel ? () => sync.cancel() : undefined} onDiff={showDiff} onApply={apply} />
        {/if}
      </div>
      {#if connected}<p class="panel-meta manual">{m.sync_manual()}</p>{/if}
      <Modal bind:open={confirmingDisconnect} title={m.localfolder_disconnect_title()}
        confirm={{ label: m.localfolder_disconnect(), tone: "error", onclick: disconnect }}>
        <p>{disconnectSelection?.root}</p>
        {#if disconnectSelection?.token}
          <label class="flex items-start gap-2">
            <input type="checkbox" class="checkbox" bind:checked={unlink} />
            {m.localfolder_unlink()}
          </label>
          <p class="panel-meta">{m.localfolder_unlink_detail()}</p>
        {/if}
      </Modal>
    </section>
  </Tabs.Content>
  <Tabs.Content value="history">
    <div class="folder-history"><GitActivity status={null} entries={history} {now} /></div>
  </Tabs.Content>
  <Tabs.Content value="ignore">
    <SyncIgnore active={tab === "ignore"} disabled={busy || loading || recovery}
      identity={historyKey} target={root} unavailable={!connected || missing ? m.syncignore_connect() : ""}
      read={() => sync.readIgnore()} save={(text, revision) => sync.saveIgnore(text, revision)}
      onsaved={() => {
        clearReview();
        refreshWhenSaved = true;
      }} />
  </Tabs.Content>
{/if}

<style>
  .folder-panel, .folder-body { display: flex; flex: 1 1 auto; flex-direction: column; align-items: stretch; gap: calc(var(--spacing) * 3); min-width: 0; min-height: 0; }
  .folder-panel { overflow: hidden; }
  .folder-panel > button, .folder-body > button { align-self: flex-start; }
  .folder-body, .folder-history { overflow: auto; overflow-wrap: anywhere; }
  .folder-header { display: flex; align-items: center; justify-content: space-between; gap: calc(var(--spacing) * 2); padding-bottom: calc(var(--spacing) * 2); border-bottom: 1px solid var(--color-divider); }
  .folder-header :global(.folder-trigger) { display: flex; align-items: center; gap: calc(var(--spacing) * 2); min-width: 0; padding-block: var(--spacing); cursor: pointer; }
  .folder-name { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .folder-header :global(.folder-trigger svg) { flex: none; color: var(--panel-muted); }
  .folder-empty { display: grid; justify-items: center; gap: var(--spacing); margin: auto; color: var(--panel-muted); text-align: center; }
  .folder-empty :global(svg) { color: var(--color-success-text); }
</style>
