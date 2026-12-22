<script>
  import { untrack } from "svelte";
  import { Tabs } from "@skeletonlabs/skeleton-svelte";
  import { m } from "../../lib/paraglide/messages.js";
  import GitActivity from "./git/GitActivity.svelte";
  import SyncFolderReview from "./SyncFolderReview.svelte";
  import SyncIgnore from "./SyncIgnore.svelte";

  let {
    active = true, open = false, tab = "sync", project, slug, linkKey, desktop, connection,
    revision = "", pending = false, onfile = null, onhistory = null, definition, labels, makeSync,
  } = $props();

  const sync = untrack(() => makeSync({ project, slug, linkKey, desktop, connection }));
  const capabilities = sync.capabilities();
  let connected = $state(!capabilities.connect);
  let statusReady = $state(false);
  let statusError = $state("");
  let targetUnavailable = $state(false);
  let pendingId = $state("");
  let stalePendingId = $state("");
  let loading = $state(false);
  let transferring = $state(false);
  let snapshot = $state.raw(null);
  let progress = $state.raw(null);
  let history = $state.raw([]);
  let reviewedRevision = $state("");
  let error = $state("");
  let versionName = $state(untrack(() => m.syncprovider_version({ target: labels.name() })));

  const stale = $derived(snapshot && (reviewedRevision !== revision || pending));
  const busy = $derived(loading || transferring);
  const disabled = $derived(!statusReady || busy || pending || targetUnavailable || Boolean(stale));
  const hasChanges = $derived(snapshot?.rows.some((row) => row.kind !== "same"));
  const reviewDisabled = $derived(disabled || Boolean(pendingId || snapshot?.unavailable));
  const Controls = $derived(definition.controls);
  const Setup = $derived(definition.setup);

  $effect(() => {
    if (active) untrack(() => void restoreStatus());
  });

  $effect(() => {
    if (active && open && statusReady && connected) untrack(() => void refresh());
  });

  $effect(() => {
    if (active && tab === "history" && statusReady && connected && capabilities.history) untrack(() => void loadHistory());
  });

  /** @param {any} failure */
  function staleFailure(failure) {
    return failure?.stale === true || failure?.code === "stale"
      || ["review-stale", "pending-stale", "changed"].includes(failure?.body?.reason);
  }

  /** @param {any} failure @param {string} fallback */
  function failureMessage(failure, fallback) {
    if (staleFailure(failure)) return m.dropbox_stale();
    if (failure?.status === 401) return m.web_connection_sign_in_again();
    if (failure?.status === 403) return m.syncprovider_permission_denied();
    return fallback;
  }

  async function readStatus() {
    try {
      const status = await sync.status();
      if (typeof status?.connected === "boolean") connected = status.connected;
      targetUnavailable = status?.missing === true || status?.signed_in === false;
      pendingId = capabilities.recover && capabilities.retry && typeof status?.pending_id === "string"
        ? status.pending_id : "";
      if (!connected || targetUnavailable || pendingId) snapshot = null;
      if (!connected) {
        history = [];
        progress = null;
      }
      statusError = "";
      return true;
    } catch (failure) {
      statusError = failureMessage(failure, m.syncprovider_status_failed());
      return false;
    }
  }

  async function restoreStatus() {
    if (busy) return;
    statusReady = false;
    loading = true;
    const restored = await readStatus();
    loading = false;
    statusReady = restored;
  }

  async function loadHistory() {
    try {
      history = await sync.history();
    } catch {
      history = [];
    }
  }

  async function connect(...args) {
    if (busy || !statusReady) return;
    loading = true;
    error = "";
    try {
      await sync.connect(...args);
      connected = true;
      statusReady = await readStatus();
    } catch (failure) {
      error = failureMessage(failure, m.syncprovider_connect_failed());
    } finally {
      loading = false;
    }
    if (open) await refresh();
  }

  async function disconnect() {
    if (busy || !statusReady || pendingId) return;
    loading = true;
    error = "";
    try {
      await sync.disconnect();
      connected = false;
      targetUnavailable = false;
      snapshot = null;
      history = [];
      progress = null;
    } catch (failure) {
      error = failureMessage(failure, m.syncprovider_disconnect_failed());
    } finally {
      loading = false;
    }
  }

  async function refresh() {
    if (busy || pending || !statusReady || !connected || pendingId || targetUnavailable) return;
    loading = true;
    snapshot = null;
    progress = null;
    error = "";
    const sourceRevision = revision;
    try {
      snapshot = await sync.refresh();
      reviewedRevision = sourceRevision;
    } catch (failure) {
      error = failureMessage(failure, m.syncprovider_preview_failed());
    } finally {
      loading = false;
    }
  }

  function showDiff(row) {
    if (!onfile || !capabilities.read || reviewDisabled || !snapshot) return;
    const reviewed = snapshot;
    onfile({
      path: row.path,
      says: row.path,
      oldLabel: m.dropbox_diff_local(),
      newLabel: labels.name(),
      valid: () => active && !reviewDisabled && snapshot === reviewed,
      async read() {
        try {
          return await sync.read(row.path, reviewed.revision);
        } catch (failure) {
          return { problem: failureMessage(failure, m.dropbox_diff_failed()) };
        }
      },
    });
  }

  function report(event) {
    progress = event;
  }

  async function transfer(operation, recovering = false) {
    if (disabled || (pendingId && !recovering)) return;
    transferring = true;
    snapshot = null;
    error = "";
    try {
      await operation();
    } catch (failure) {
      if (progress?.phase !== "cancelled") error = failureMessage(failure, m.dropbox_failed());
      if (staleFailure(failure)) {
        progress = null;
        if (recovering) stalePendingId = pendingId;
      }
    } finally {
      if (capabilities.recover) statusReady = await readStatus();
      transferring = false;
    }
    if (progress?.phase === "complete") await refresh();
  }
</script>

{#if active}
  <Tabs.Content value="sync">
    <section class="provider-body" aria-label={labels.name()}>
      {#if statusError}
        <p class="lp-text-error" role="alert">{statusError}</p>
        <button type="button" class="btn btn-sm" disabled={busy} onclick={restoreStatus}>{m.common_retry()}</button>
      {:else if statusReady && !connected}
        {#if Setup}
          <Setup {connect} {busy} />
        {:else}
          <button type="button" class="btn btn-sm lp-control-brand" disabled={busy} onclick={() => connect()}>{m.gitweb_connect()}</button>
        {/if}
      {:else if statusReady}
        <div class="provider-controls">
          {#if Controls}<Controls {sync} busy={busy || Boolean(pendingId)} {refresh} />{/if}
          <button type="button" class="btn btn-sm lp-control-tonal-brand" disabled={busy || pending || Boolean(pendingId) || targetUnavailable} onclick={refresh}>{m.dropbox_check()}</button>
          {#if capabilities.disconnect}
            <button type="button" class="btn btn-sm" disabled={busy || Boolean(pendingId)} onclick={disconnect}>{m.gitweb_disconnect()}</button>
          {/if}
        </div>
      {/if}
      {#if loading}<p class="panel-meta" role="status">{m.common_loading()}</p>{/if}
      {#if pending}<p class="lp-text-warning" role="status">{m.readerb_edits_unsaved()}</p>
      {:else if stale}<p class="lp-text-warning" role="status">{m.dropbox_stale()}</p>{/if}
      {#if error}<p class="lp-text-error" role="alert">{error}</p>{/if}
      {#if statusReady && connected}
        {#if targetUnavailable || snapshot?.unavailable}<p class="lp-text-error" role="alert">{m.syncprovider_unavailable()}</p>
        {:else if snapshot && !hasChanges && !stale}<p>{m.dropbox_preview_empty()}</p>{/if}
        {#if pendingId && pendingId !== stalePendingId}
          <button type="button" class="btn btn-sm lp-control-brand" disabled={disabled}
            onclick={() => transfer(() => sync.retry(pendingId, { onProgress: report }), true)}>{m.gitweb_retry_transfer()}</button>
        {/if}
        <SyncFolderReview {sync} {snapshot} {labels} disabled={reviewDisabled} {progress} bind:versionName
          onDiff={capabilities.read && onfile ? showDiff : undefined}
          onApply={(plan) => transfer(() => sync.apply(plan, { onProgress: report }))}
          onCancel={capabilities.cancel ? () => sync.cancel() : undefined}
          onRetry={capabilities.retry && !pendingId ? () => transfer(() => sync.retry(progress.operationId, { onProgress: report })) : undefined} />
      {/if}
    </section>
  </Tabs.Content>
  <Tabs.Content value="history">
    <div class="provider-body">
      {#if capabilities.history}
        <GitActivity status={null} entries={history} {onhistory} />
      {:else}
        <p>{m.syncprovider_history_unavailable()}</p>
      {/if}
    </div>
  </Tabs.Content>
  <Tabs.Content value="ignore">
    <SyncIgnore active={tab === "ignore"} disabled={busy || !statusReady || Boolean(pendingId) || targetUnavailable} identity={JSON.stringify([project, definition.id])}
      target={labels.name()} unavailable={statusReady && connected && capabilities.ignore ? "" : connected ? m.syncprovider_ignore_unavailable() : m.syncignore_connect()}
      read={() => sync.readIgnore()} save={(text, revision) => sync.saveIgnore(text, revision)} onsaved={refresh} />
  </Tabs.Content>
{/if}

<style>
  .provider-body { display: flex; flex-direction: column; gap: calc(var(--spacing) * 3); min-height: 0; overflow: auto; }
  .provider-body > button { align-self: flex-start; }
  .provider-controls { display: flex; gap: calc(var(--spacing) * 2); flex-wrap: wrap; }
</style>
