<script>
  // The Sync panel. Every project that can be edited has one.
  //
  // Every target shares the tab strip. SyncFiles draws the two file targets;
  // Git has a component of its own.
  import PanelTabs from "../PanelTabs.svelte";
  import SyncFiles from "./SyncFiles.svelte";
  import { syncTargets } from "./sync-targets.js";
  import { configured as dropboxConfigured } from "../../lib/dropbox/api.js";
  import { m } from "../../lib/paraglide/messages.js";

  let {
    open = false,
    // The controller, the project and what the reader may do.
    web = null,
    slug = "",
    linkKey = "",
    // The desktop app connects a repository: its connection.
    desktop = false,
    connection = null,
    // Whether the server has a Dropbox app. It is known once its rules arrive.
    dropbox = dropboxConfigured(),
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
  // Whether the project is connected with the older Git. Until that is known its
  // own panel stays, because that panel is what reads the answer.
  const linked = $derived(Boolean(connection && (!connection.state.loaded || connection.state.status?.connected)));
  const available = $derived(syncTargets.filter((target) => target.available({ desktop, dropbox, linked })));
  // What the person picked, else Dropbox on the website when it is there, else the first.
  const chosen = $derived((available.find(({ id }) => id === selected)
    ?? (desktop ? undefined : available.find(({ id }) => id === "dropbox")) ?? available[0])?.id);
</script>

{#snippet picker()}
  <label class="sync-provider">
    <span>{m.sync_with()}</span>
    <select value={chosen} onchange={(event) => selected = event.currentTarget.value}>
      {#each available as target (target.id)}
        <option value={target.id}>{target.name()}</option>
      {/each}
    </select>
  </label>
{/snippet}

<section class="panel panel-tabbed git-panel" aria-label={m.gitweb_tab_sync()}>
  <PanelTabs id="git" label={m.gitweb_tab_sync()} value={tab} onchange={(value) => tab = value}
             tabs={[{ id: "sync", label: m.gitweb_tab_sync() }, { id: "history", label: m.common_history() }, { id: "ignore", label: m.syncignore_tab() }]}>
    {#if available.length > 1}<header>{@render picker()}</header>{/if}
    {#each available as target (target.id)}
      <!-- The file targets stay mounted: a sign-in may live in memory only. -->
      {#if "component" in target}
        {#if chosen === target.id}
          {#key JSON.stringify([project, linkKey])}
            {@const Component = target.component}
            <Component {web} {slug} {linkKey} {open} {desktop} {connection} {tab}
              {onhistory} {onconflict} {onfile} {fileReviewOpen} />
          {/key}
        {/if}
      {:else}
        {#key JSON.stringify([project, linkKey])}
          <SyncFiles {target} {project} {slug} {linkKey} {open} {desktop} {connection} {revision} {pending} {tab}
            {onhistory} {onfile} {fileReviewOpen} active={chosen === target.id} />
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
