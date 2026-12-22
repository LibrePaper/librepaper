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
  let loading = $state(false);
  let transferring = $state(false);
  let snapshot = $state.raw(null);
  let progress = $state.raw(null);
  let history = $state.raw([]);
  let reviewedRevision = $state("");
  let error = $state("");
  let versionName = $state(untrack(() => m.syncprovider_version({ target: labels.name() })));

  const stale = $derived(snapshot && (reviewedRevision !== revision || pending));
  const disabled = $derived(loading || transferring || pending || Boolean(stale));
  const busy = $derived(loading || transferring);
  const hasChanges = $derived(snapshot?.rows.some((row) => row.kind !== "same"));
  const reviewDisabled = $derived(disabled || Boolean(snapshot?.unavailable));
  const Controls = $derived(definition.controls);
  const Setup = $derived(definition.setup);

  $effect(() => {
    if (active && open && connected) untrack(() => void refresh());
  });

  $effect(() => {
    if (active && tab === "history" && connected && capabilities.history) untrack(() => void loadHistory());
  });

  async function loadHistory() {
    try {
      history = await sync.history();
    } catch {
      history = [];
    }
  }

  async function connect(...args) {
    if (busy) return;
    loading = true;
    error = "";
    try {
      await sync.connect(...args);
      connected = true;
    } catch {
      error = m.syncprovider_connect_failed();
    } finally {
      loading = false;
    }
  }

  async function disconnect() {
    if (busy) return;
    loading = true;
    error = "";
    try {
      await sync.disconnect();
      connected = false;
      snapshot = null;
      history = [];
      progress = null;
    } catch {
      error = m.syncprovider_disconnect_failed();
    } finally {
      loading = false;
    }
  }

  async function refresh() {
    if (busy || pending || !connected) return;
    loading = true;
    snapshot = null;
    progress = null;
    error = "";
    const sourceRevision = revision;
    try {
      snapshot = await sync.refresh();
      reviewedRevision = sourceRevision;
    } catch {
      error = m.syncprovider_preview_failed();
    } finally {
      loading = false;
    }
  }

  function showDiff(row) {
    if (!onfile || !capabilities.read || disabled || !snapshot) return;
    const reviewed = snapshot;
    onfile({
      path: row.path,
      says: row.path,
      oldLabel: m.dropbox_diff_local(),
      newLabel: labels.name(),
      valid: () => active && !disabled && snapshot === reviewed,
      async read() {
        try {
          return await sync.read(row.path, reviewed.revision);
        } catch {
          return { problem: m.dropbox_diff_failed() };
        }
      },
    });
  }

  function report(event) {
    progress = event;
  }

  async function transfer(operation) {
    if (disabled) return;
    transferring = true;
    snapshot = null;
    error = "";
    try {
      await operation();
    } catch {
      if (progress?.phase !== "cancelled") error = m.dropbox_failed();
    } finally {
      transferring = false;
    }
    if (progress?.phase === "complete") await refresh();
  }
</script>

{#if active}
  <Tabs.Content value="sync">
    <section class="provider-body" aria-label={labels.name()}>
      {#if !connected}
        {#if Setup}
          <Setup {connect} {busy} />
        {:else}
          <button type="button" class="btn btn-sm lp-control-brand" disabled={busy} onclick={() => connect()}>{m.gitweb_connect()}</button>
        {/if}
      {:else}
        <div class="provider-controls">
          {#if Controls}<Controls {sync} {busy} {refresh} />{/if}
          <button type="button" class="btn btn-sm lp-control-tonal-brand" disabled={busy || pending} onclick={refresh}>{m.dropbox_check()}</button>
          {#if capabilities.disconnect}
            <button type="button" class="btn btn-sm" disabled={busy} onclick={disconnect}>{m.gitweb_disconnect()}</button>
          {/if}
        </div>
      {/if}
      {#if loading}<p class="panel-meta" role="status">{m.common_loading()}</p>{/if}
      {#if pending}<p class="lp-text-warning" role="status">{m.readerb_edits_unsaved()}</p>
      {:else if stale}<p class="lp-text-warning" role="status">{m.dropbox_stale()}</p>{/if}
      {#if error}<p class="lp-text-error" role="alert">{error}</p>{/if}
      {#if connected}
        {#if snapshot?.unavailable}<p class="lp-text-error" role="alert">{m.syncprovider_unavailable()}</p>
        {:else if snapshot && !hasChanges && !stale}<p>{m.dropbox_preview_empty()}</p>{/if}
        <SyncFolderReview {sync} {snapshot} {labels} disabled={reviewDisabled} {progress} bind:versionName
          onDiff={capabilities.read && onfile ? showDiff : undefined}
          onApply={(plan) => transfer(() => sync.apply(plan, { onProgress: report }))}
          onCancel={capabilities.cancel ? () => sync.cancel() : undefined}
          onRetry={capabilities.retry ? () => transfer(() => sync.retry(progress.operationId, { onProgress: report })) : undefined} />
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
    <SyncIgnore active={tab === "ignore"} disabled={busy} identity={JSON.stringify([project, definition.id])}
      target={labels.name()} unavailable={connected && capabilities.ignore ? "" : connected ? m.syncprovider_ignore_unavailable() : m.syncignore_connect()}
      read={() => sync.readIgnore()} save={(text, revision) => sync.saveIgnore(text, revision)} onsaved={refresh} />
  </Tabs.Content>
{/if}

<style>
  .provider-body { display: flex; flex-direction: column; gap: calc(var(--spacing) * 3); min-height: 0; overflow: auto; }
  .provider-body > button { align-self: flex-start; }
  .provider-controls { display: flex; gap: calc(var(--spacing) * 2); flex-wrap: wrap; }
</style>
