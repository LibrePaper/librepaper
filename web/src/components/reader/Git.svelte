<script>
  // The Sync panel. Every project that can be edited has one.
  //
  // Every target shares the tab strip. SyncProvider draws each one that has no
  // component of its own.
  import PanelTabs from "../PanelTabs.svelte";
  import SyncProvider from "./SyncProvider.svelte";
  import { availableSyncProviders, createProviderSync, selectSyncProvider } from "../../lib/sync/providers.js";
  import { providerLabels, providersWithUI } from "./sync-provider-ui.js";
  import { m } from "../../lib/paraglide/messages.js";

  let {
    open = false,
    providers = providersWithUI,
    // The controller, the project and what the reader may do.
    web = null,
    slug = "",
    linkKey = "",
    // The desktop app connects a repository: its connection.
    desktop = false,
    connection = null,
    revision = "",
    pending = false,
    // Opens the history panel.
    onhistory = null,
    // Opens a conflicted file in the main area: `(path) => void`.
    onconflict = null,
    // Opens either provider’s comparison in the main area.
    onfile = null,
    fileReviewOpen = false,
  } = $props();
  let selected = $state("");
  let tab = $state("sync");
  const project = $derived(`${globalThis.location?.origin ?? ""}/docs/${slug}`);
  const availability = $derived({ project, web, slug, linkKey, desktop, connection });
  const available = $derived(availableSyncProviders(providers, availability));
  const provider = $derived(selectSyncProvider(available, selected, availability)?.id);
</script>

{#snippet picker()}
  <label class="sync-provider">
    <span>{m.sync_with()}</span>
    <select value={provider} onchange={(event) => selected = event.currentTarget.value}>
      {#each available as entry (entry.id)}
        <option value={entry.id}>{providerLabels(entry).name()}</option>
      {/each}
    </select>
  </label>
{/snippet}

<section class="panel panel-tabbed git-panel" aria-label={m.gitweb_tab_sync()}>
  <PanelTabs id="git" label={m.gitweb_tab_sync()} value={tab} onchange={(value) => tab = value}
             tabs={[{ id: "sync", label: m.gitweb_tab_sync() }, { id: "history", label: m.common_history() }, { id: "ignore", label: m.syncignore_tab() }]}>
    {#if available.length > 1}<header>{@render picker()}</header>{/if}
    {#each available as entry (entry.id)}
      <!-- The shared panel stays mounted: a sign-in may live in memory only. -->
      {#if !entry.component || provider === entry.id}
        {#key JSON.stringify([project, linkKey])}
          {@const labels = providerLabels(entry)}
          {@const makeSync = (adapterContext) => createProviderSync(entry, adapterContext)}
          {@const Component = entry.component ?? /** @type {import("svelte").Component<any>} */ (SyncProvider)}
          <Component {project} {open} {web} {slug} {linkKey} {desktop} {connection} {revision} {pending}
            {onhistory} {onconflict} {onfile} {fileReviewOpen} {tab} {labels} {makeSync} definition={entry} active={provider === entry.id} />
        {/key}
      {/if}
    {/each}
  </PanelTabs>
</section>

<style>
  header { padding: var(--panel-padding) var(--panel-padding) 0; }
  .sync-provider { display: flex; align-items: center; gap: var(--spacing); flex: 1; min-width: 0; color: var(--panel-muted); font-size: var(--panel-meta-size); }
  .sync-provider select { min-width: 0; flex: 1; padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 2); border: 1px solid var(--color-border); color: var(--color-text); background: var(--color-raised); font: inherit; }
</style>
