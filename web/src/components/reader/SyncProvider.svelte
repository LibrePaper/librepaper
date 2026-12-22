<script>
  // The panel of every sync target but Git. It compares the project with the
  // target, moves what the person picks, and shows the history and the ignore
  // rules. What only one target has (its way in, its failures, its words) comes
  // from its entry in sync-provider-ui.js.
  import { untrack } from "svelte";
  import { Tabs } from "@skeletonlabs/skeleton-svelte";
  import { since } from "../../lib/dates.js";
  import { locale } from "../../lib/locale.js";
  import { m } from "../../lib/paraglide/messages.js";
  import Icon from "../Icon.svelte";
  import IconButton from "../IconButton.svelte";
  import GitActivity from "./git/GitActivity.svelte";
  import SyncFolderReview from "./SyncFolderReview.svelte";
  import SyncIgnore from "./SyncIgnore.svelte";

  let {
    active = true, open = false, tab = "sync", project, slug, linkKey, desktop = false, connection = null,
    revision = "", pending = false, onfile = null, onhistory = null, definition, labels, makeSync,
  } = $props();

  const sync = untrack(() => makeSync({ project, slug, linkKey }));
  const { capabilities } = sync;

  // The target's answer to status(), null until it is known.
  let status = $state.raw(null);
  // What is running: "status", "connect", "check", "transfer" or "ignore". One
  // thing runs at a time, so no answer can overwrite a newer one.
  let busy = $state("");
  let snapshot = $state.raw(null);
  // The document revision the snapshot was made for.
  let reviewedRevision = $state.raw(null);
  // The one way to ask for a comparison; it is made as soon as it can be.
  let checkWanted = $state(false);
  // After a pull: its files reach the editor a moment after the transfer answers.
  let settling = $state(false);
  let progress = $state.raw(null);
  let error = $state.raw(null);
  // Whether the last failure means the same transfer cannot be tried again.
  let refused = $state(false);
  let history = $state.raw([]);
  let now = $state(Date.now());
  let versionName = $state(untrack(() => labels.version()));

  const Connection = $derived(definition.connection);
  // The one thing that keeps the target from being used.
  const blocker = $derived(!status?.connected ? "disconnected"
    : status.signed_in === false ? "signed-out"
      : status.pending_id ? "pending"
        : status.missing ? "missing" : "");
  const stale = $derived(Boolean(snapshot) && (pending || reviewedRevision !== revision));
  const disabled = $derived(Boolean(busy || blocker || pending || stale || snapshot?.unavailable));
  // A target that recovers by itself offers its pending transfer instead.
  const canRetry = $derived(Boolean(progress) && capabilities.retry && !capabilities.recover && !refused && !disabled);
  // A failure left no comparison, and none is coming.
  const stopped = $derived(Boolean(error) && !busy
    && (!status || !(blocker || snapshot || checkWanted || canRetry)));
  const lastSync = $derived(history.find((entry) => entry.ok)?.at);

  // Opening the panel reads the target again. A transfer that is running, or that
  // stopped while the panel was away, keeps its place on screen.
  $effect(() => {
    if (open && active) untrack(() => {
      if (status && progress) checkWanted = true;
      else void refresh();
    });
  });

  // That arrival is the panel's own doing, so it compares again without being asked, once.
  $effect(() => {
    if (settling && stale && !busy && !pending) untrack(() => {
      settling = false;
      checkWanted = true;
    });
  });

  $effect(() => {
    if (checkWanted && open && active && !blocker && !busy && !pending) untrack(() => void check());
  });

  $effect(() => {
    if (!open || !active || !lastSync) return;
    now = Date.now();
    const timer = setInterval(() => { now = Date.now(); }, 60_000);
    return () => clearInterval(timer);
  });

  /** What a failure means here, in the target's own reading of it first.
   * @param {any} failure @param {string} fallback */
  function describe(failure, fallback) {
    const told = definition.explain?.(failure) ?? {};
    const outdated = Boolean(told.stale || failure?.stale === true || failure?.code === "stale");
    // The blocker and the progress line already say these.
    const said = (told.status && status?.connected) || failure?.name === "AbortError";
    const message = told.message ?? (outdated ? m.dropbox_stale()
      : said ? ""
        : failure?.status === 401 ? m.web_connection_sign_in_again()
          : failure?.status === 403 ? m.syncprovider_permission_denied() : fallback);
    return { message, paths: told.paths ?? [], change: told.status, outdated };
  }

  /** @param {ReturnType<typeof describe>} failure */
  function fail({ message, paths, change, outdated }) {
    if (change && status) status = { ...status, ...change };
    if (change || outdated) {
      snapshot = null;
      refused = true;
    }
    if (message) error = { message, paths };
  }

  // What the person does next starts from a clean panel and ends in a new comparison.
  function begin(name) {
    busy = name;
    checkWanted = true;
    snapshot = progress = error = null;
    refused = settling = false;
  }

  async function act(name, action, fallback = "") {
    if (busy) {
      // The panel was opened again, and what runs now may be about older files.
      checkWanted = true;
      return;
    }
    begin(name);
    try {
      return await action();
    } catch (failure) {
      fail(describe(failure, fallback));
    } finally {
      busy = "";
      void loadHistory();
    }
  }

  async function readStatus() {
    try {
      // A target with nothing to connect has no status.
      status = await sync.status() ?? { connected: true };
    } catch (failure) {
      status = null;
      fail(describe(failure, m.syncprovider_status_failed()));
    }
    return status;
  }

  let historyReads = 0;
  async function loadHistory() {
    const read = ++historyReads;
    let entries = [];
    try {
      if (status?.connected) entries = await sync.history();
    } catch { /* history is optional */ }
    if (read === historyReads) history = entries;
  }

  function refresh() {
    return act("status", readStatus);
  }

  /** Resolves to the new status, or to nothing after a failure. */
  function connect(...args) {
    return act("connect", async () => {
      await sync.connect(...args);
      return readStatus();
    }, m.syncprovider_connect_failed());
  }

  function disconnect(...args) {
    return act("connect", async () => {
      await sync.disconnect(...args);
      return readStatus();
    }, m.syncprovider_disconnect_failed());
  }

  function login() {
    return act("connect", async () => {
      await connection.login();
      await readStatus();
      const problem = connection.state?.problem;
      if (status?.signed_in === false && problem) error = { message: problem, paths: [] };
    }, m.syncprovider_connect_failed());
  }

  // A failure from the last action stays on screen: the person sees both what
  // failed and what is left.
  async function check() {
    const source = revision;
    busy = "check";
    checkWanted = false;
    snapshot = null;
    try {
      snapshot = await sync.refresh();
      reviewedRevision = source;
    } catch (failure) {
      fail(describe(failure, m.syncprovider_preview_failed()));
    } finally {
      busy = "";
    }
  }

  /** @param {(options: import("../../lib/sync/contract.js").SyncOperationOptions) => Promise<any>} move
   * @param {boolean} pull whether it changes the project */
  function transfer(move, pull) {
    return act("transfer", async () => {
      try {
        await move({ onProgress: (update) => { progress = update; } });
        progress = null;
        settling = pull;
      } finally {
        // The target knows whether the transfer is still pending.
        if (capabilities.recover) await readStatus();
      }
    }, m.dropbox_failed());
  }

  function retry(operationId) {
    return transfer((options) => sync.retry(operationId, options), true);
  }

  function showDiff(row) {
    const reviewed = snapshot;
    const valid = () => active && !disabled && snapshot === reviewed;
    onfile({
      path: row.path,
      says: row.path,
      oldLabel: m.dropbox_diff_local(),
      newLabel: labels.diff(),
      valid,
      async read() {
        try {
          return await sync.read(row.path, reviewed.revision);
        } catch (failure) {
          const told = describe(failure, m.dropbox_diff_failed());
          if (valid() && (told.outdated || told.change)) {
            fail(told);
            checkWanted = true;
          }
          return { problem: told.message || m.dropbox_diff_failed() };
        }
      },
    });
  }

  // Saved or refused, the comparison made before is over. The editor shows the failure.
  async function saveIgnore(text, rulesRevision) {
    begin("ignore");
    try {
      return await sync.saveIgnore(text, rulesRevision);
    } finally {
      busy = "";
    }
  }

  const stamp = (at) => new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(at));
</script>

{#snippet refreshButton()}
  {#if status?.connected}
    <IconButton size="btn-icon-sm" tone="plain" icon="refresh-cw" label={m.dropbox_check()}
      onclick={refresh} disabled={Boolean(busy) || blocker === "pending"} />
  {/if}
{/snippet}

{#if active}
  <Tabs.Content value="sync">
    <section class="sync-target" aria-label={labels.name()}>
      {#if status && Connection}
        <Connection {status} {blocker} busy={Boolean(busy)} {desktop} {connect} {disconnect}
          login={connection ? login : null} onfailure={(failure) => fail(describe(failure, m.syncprovider_connect_failed()))} {refreshButton} />
      {:else if status}
        <div class="sync-target-controls">
          {#if !status.connected}
            <button type="button" class="btn btn-sm lp-control-brand" disabled={Boolean(busy)} onclick={() => connect()}>{m.gitweb_connect()}</button>
          {:else}
            {@render refreshButton()}
            {#if capabilities.disconnect}
              <button type="button" class="btn btn-sm" disabled={Boolean(busy) || blocker === "pending"} onclick={() => disconnect()}>{m.gitweb_disconnect()}</button>
            {/if}
          {/if}
        </div>
        {#if blocker === "signed-out" || blocker === "missing"}<p class="lp-text-error" role="alert">{m.syncprovider_unavailable()}</p>{/if}
      {/if}
      <div class="sync-target-body">
        {#if !blocker && pending}<p class="lp-text-warning" role="status">{m.readerb_edits_unsaved()}</p>
        {:else if stale}<p class="lp-text-warning" role="status">{m.dropbox_stale()}</p>{/if}
        {#if busy && busy !== "transfer"}
          <p class="panel-meta sync-target-loading" role="status">{busy === "check" ? m.dropbox_preview_loading() : m.common_loading()}</p>
        {/if}
        {#if error}
          <div class="lp-text-error" role="alert">
            <p>{error.message}</p>
            {#if error.paths.length}
              <ul class="list-disc pl-5">
                {#each error.paths as path}<li>{path}</li>{/each}
              </ul>
            {/if}
          </div>
        {/if}
        {#if stopped}
          <button type="button" class="btn btn-sm lp-control-tonal-brand" onclick={refresh}>{m.common_retry()}</button>
        {/if}
        {#if blocker === "pending"}
          <p role="alert">{status.missing ? labels.pendingMissing() : m.localfolder_pending()}</p>
          <button type="button" class="btn btn-sm lp-control-tonal-brand" disabled={Boolean(busy)}
            onclick={() => retry(status.pending_id)}>{m.common_retry()}</button>
        {/if}
        {#if snapshot?.unavailable}
          <p class="lp-text-error" role="alert">{m.syncprovider_unavailable()}</p>
        {:else if snapshot && !snapshot.rows.length && !stale}
          <div class="sync-target-empty"><Icon name="circle-check" size={16} /><p>{m.dropbox_preview_empty()}</p><p class="panel-meta">{m.changes_empty_none()}</p></div>
        {:else if snapshot?.rows.length}
          {#if snapshot.rows.some((row) => row.kind === "blocked")}<p class="lp-text-error" role="alert">{m.dropbox_blocked_files()}</p>{/if}
          {#if snapshot.emptyTarget}<p class="lp-text-warning" role="alert">{labels.empty()}</p>{/if}
        {/if}
        <SyncFolderReview {sync} {snapshot} {labels} {disabled} {progress} bind:versionName
          onDiff={capabilities.read && onfile ? showDiff : undefined}
          onApply={(plan) => transfer((options) => sync.apply(plan, options), plan.direction === "toProject")}
          onCancel={capabilities.cancel ? () => sync.cancel() : undefined}
          onRetry={canRetry ? () => retry(progress.operationId) : undefined} />
      </div>
      {#if status?.connected}
        <div class="panel-meta">
          {#if lastSync}
            <time datetime={lastSync} data-tip={stamp(lastSync)}>{m.gitweb_last_synced({ when: since(lastSync, new Date(now)) })}</time>
          {/if}
          <p>{m.sync_manual()}</p>
        </div>
      {/if}
    </section>
  </Tabs.Content>
  <Tabs.Content value="history">
    <div class="sync-target-history">
      {#if capabilities.history}
        <GitActivity status={null} entries={history} {now} {onhistory} />
      {:else}
        <p>{m.syncprovider_history_unavailable()}</p>
      {/if}
    </div>
  </Tabs.Content>
  <Tabs.Content value="ignore">
    <SyncIgnore active={tab === "ignore"} disabled={Boolean(busy) || blocker === "pending"}
      identity={JSON.stringify([project, definition.id, status?.account, status?.root])} target={status?.root || labels.name()}
      unavailable={!status?.connected || status.missing ? m.syncignore_connect() : capabilities.ignore ? "" : m.syncprovider_ignore_unavailable()}
      read={() => sync.readIgnore()} save={saveIgnore} />
  </Tabs.Content>
{/if}

<style>
  .sync-target, .sync-target-body { display: flex; flex: 1 1 auto; flex-direction: column; gap: calc(var(--spacing) * 3); min-width: 0; min-height: 0; }
  .sync-target { overflow: hidden; }
  .sync-target-body, .sync-target-history { overflow: auto; overflow-wrap: anywhere; }
  .sync-target > :global(.btn), .sync-target-body > .btn { align-self: flex-start; }
  .sync-target-controls { display: flex; flex-wrap: wrap; align-items: center; gap: calc(var(--spacing) * 2); }
  .sync-target-empty { display: grid; justify-items: center; gap: var(--spacing); margin: auto; color: var(--panel-muted); text-align: center; }
  .sync-target-empty :global(svg) { color: var(--color-success-text); }
</style>
