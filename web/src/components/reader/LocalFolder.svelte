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
  import {
    applyFolder, checkFolder, chooseFolder, disconnectFolder, folderStatus,
    readFolderFile, readFolderIgnore, retryFolder, saveFolderIgnore,
  } from "../../lib/desktop/folders.js";

  let { project, open = false, tab = "sync", active = true, revision = "", pending = false, connection = null, onfile = null } = $props();

  let status = $state.raw(null);
  let rows = $state([]);
  let review = $state("");
  let reviewedRevision = $state("");
  let emptyTarget = $state(false);
  let versionName = $state(m.localfolder_version());
  let loading = $state(false);
  let busy = $state(false);
  let error = $state("");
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
  const stale = $derived(Boolean(review) && (pending || reviewedRevision !== revision));
  const disabled = $derived(busy || loading || !review || !ready || stale || pending);
  const historyKey = $derived(`librepaper-folder-history:${JSON.stringify([project, root])}`);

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
    const key = historyKey;
    try { history = JSON.parse(localStorage.getItem(key) || "[]"); } catch { history = []; }
  });

  function clearReview() {
    review = "";
    rows = [];
    emptyTarget = false;
    diffGeneration++;
  }

  function showError(failure, fallback) {
    const reason = failure?.body?.reason;
    if (failure?.body?.pending || reason === "pending") {
      status = { ...status, pending: true };
      clearReview();
    }
    if (failure?.status === 401) {
      status = { ...status, signed_in: false };
      error = "";
    } else if (reason === "review-stale" || reason === "changed") {
      clearReview();
      error = m.dropbox_stale();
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
      status = await folderStatus(project);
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
    const previousRoot = root;
    error = "";
    busy = true;
    try {
      status = await chooseFolder(project);
      if (root !== previousRoot) clearReview();
    } catch (failure) {
      showError(failure, m.localfolder_choose_failed());
    } finally { busy = false; }
    if (!error && ready && (!review || root !== previousRoot)) {
      if (pending) refreshWhenSaved = true;
      else await loadPreview();
    }
  }

  async function disconnect() {
    if (busy || loading || recovery) return;
    confirmingDisconnect = false;
    busy = true;
    error = "";
    try {
      status = await disconnectFolder(project);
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
      const checked = await checkFolder(project);
      if (pending || revision !== sourceRevision) {
        error = m.dropbox_stale();
        return;
      }
      emptyTarget = checked.empty_target;
      rows = checked.rows.map((row) => {
        if (row.kind === "deletedRemote" && emptyTarget) {
          return { ...row, kind: "conflict", action: "skip", emptyTarget: true };
        }
        const actions = { import: "import", export: "export", deletedLocal: "deleteRemote", deletedRemote: "deleteLocal" };
        return { ...row, action: actions[row.kind] ?? "skip", emptyTarget: emptyTarget && !row.remote };
      });
      reviewedRevision = sourceRevision;
      review = checked.review_token;
      if (rows.some((row) => row.kind === "blocked")) error = m.dropbox_blocked_files();
    } catch (failure) {
      showError(failure, m.localfolder_preview_failed());
    } finally { loading = false; }
  }

  function showDiff(row) {
    if (!onfile || !active || disabled) return;
    const generation = ++diffGeneration;
    const token = review;
    const valid = () => generation === diffGeneration && review === token && active && !disabled;
    onfile({
      path: row.path,
      says: row.path,
      oldLabel: m.dropbox_diff_local(),
      newLabel: m.localfolder_diff(),
      valid,
      async read() {
        try {
          const result = await readFolderFile(project, row.path, token);
          if (result.tooLarge) return { too_large: true };
          if (result.binary) return { binary: true };
          return { old: result.oldText, new: result.newText };
        } catch (failure) {
          if (valid() && failure?.body?.reason === "review-stale") showError(failure, m.dropbox_diff_failed());
          return { problem: m.dropbox_diff_failed() };
        }
      },
    });
  }

  function record(direction, files, detail) {
    now = Date.now();
    history = [{
      at: new Date(now).toISOString(),
      action: direction === "pull" ? "to-project" : "to-repository",
      ok: true,
      summary: { files },
      detail,
    }, ...history].slice(0, 20);
    try { localStorage.setItem(historyKey, JSON.stringify(history)); } catch { /* history is optional */ }
  }

  async function apply(selected, direction, name) {
    if (disabled) return;
    const token = review;
    const paths = selected.map((row) => row.path);
    const deletions = selected.filter((row) => row.action === "deleteLocal" || row.action === "deleteRemote").map((row) => row.path);
    const leave = rows.filter((row) => row.kind === "conflict" && !paths.includes(row.path)).map((row) => row.path);
    busy = true;
    error = "";
    clearReview();
    try {
      const pull = direction === "pull";
      status = await applyFolder(project, paths, pull ? "toProject" : "toTarget", token, pull ? name : "", deletions, leave);
      record(direction, paths.length, direction === "pull" ? name : root);
      refreshWhenSaved = true;
    } catch (failure) {
      showError(failure, m.dropbox_sync_failed());
    } finally { busy = false; }
  }

  async function settle() {
    if (busy || loading || !recovery || !signedIn) return;
    busy = true;
    error = "";
    try {
      status = await retryFolder(project);
      clearReview();
      refreshWhenSaved = true;
    } catch (failure) {
      showError(failure, m.dropbox_failed());
    } finally { busy = false; }
  }
</script>

{#if active}
  <Tabs.Content value="sync">
    <section class="folder-panel" aria-label={m.localfolder_title()}>
      {#if connected}
        <div class="folder-header">
          <Menu positioning={{ placement: "bottom-start", gutter: 4, flip: true, fitViewport: true, overflowPadding: 8 }} onSelect={(item) => {
            if (item.value === "change") void choose();
            else if (item.value === "disconnect") confirmingDisconnect = true;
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
        {#if error}<p class="lp-text-error" role="alert">{error}</p>{/if}
        {#if !signedIn && connected}
          <p role="status">{m.web_connection_sign_in_again()}</p>
          <button type="button" class="btn btn-sm lp-control-brand" onclick={signIn} disabled={!connection || busy || loading}>{m.common_sign_in()}</button>
        {:else if recovery}
          <p role="alert">{missing ? m.localfolder_pending_missing() : m.localfolder_pending()}</p>
          <button type="button" class="btn btn-sm lp-control-tonal-brand" onclick={settle} disabled={loading || busy}>{m.common_retry()}</button>
        {:else if missing}
          <p role="alert">{m.dropbox_missing()}</p>
          <button type="button" class="btn btn-sm lp-control-tonal-brand" onclick={choose} disabled={loading || busy}>{m.dropbox_change_folder()}</button>
        {:else if error && !review && (connected || !status)}
          <button type="button" class="btn btn-sm lp-control-tonal-brand" onclick={() => refreshStatus()} disabled={loading || busy || pending}>{m.common_retry()}</button>
        {/if}
        {#if review && !rows.length && !loading && !stale}
          <div class="folder-empty"><Icon name="circle-check" size={16} /><p>{m.dropbox_preview_empty()}</p><p class="panel-meta">{m.changes_empty_none()}</p></div>
        {:else if review && rows.length}
          {#if emptyTarget}<p class="lp-text-warning" role="alert">{m.localfolder_empty_target()}</p>{/if}
          <SyncFolderReview localFolder bind:rows bind:versionName {emptyTarget} {disabled} onDiff={showDiff} onApply={apply} />
        {/if}
      </div>
      {#if connected}<p class="panel-meta manual">{m.sync_manual()}</p>{/if}
      <Modal bind:open={confirmingDisconnect} title={m.localfolder_disconnect_title()}
        confirm={{ label: m.localfolder_disconnect(), tone: "error", onclick: disconnect }}>
        <p>{root}</p>
      </Modal>
    </section>
  </Tabs.Content>
  <Tabs.Content value="history">
    <div class="folder-history"><GitActivity status={null} entries={history} {now} /></div>
  </Tabs.Content>
  <Tabs.Content value="ignore">
    <SyncIgnore active={tab === "ignore"} disabled={busy || loading || recovery}
      identity={historyKey} target={root} unavailable={!connected || missing ? m.syncignore_connect() : ""}
      read={() => readFolderIgnore(project)} save={(text, revision) => saveFolderIgnore(project, text, revision)}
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
