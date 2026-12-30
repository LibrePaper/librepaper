<script>
  // The Sync panel. Every project that can be edited has one.
  //
  // SyncFiles draws the target picked here. The desktop-only targets are listed
  // in a browser too, but cannot be picked, and none of them is mounted there.
  import PanelTabs from "../PanelTabs.svelte";
  import SyncFiles from "./SyncFiles.svelte";
  import { syncTargets } from "./sync-targets.js";
  import { configured as dropboxConfigured } from "../../lib/dropbox/api.js";
  import { m } from "../../lib/paraglide/messages.js";

  let {
    open = false,
    slug = "",
    linkKey = "",
    // Whether this is the desktop app, and what signs it in to the server.
    desktop = false,
    connection = null,
    // Whether the server has a Dropbox app. It is known once its rules arrive.
    dropbox = dropboxConfigured(),
    revision = "",
    pending = false,
    // Opens the history panel.
    onhistory = null,
    // Opens a target's comparison in the main area.
    onfile = null,
    fileReviewOpen = false,
  } = $props();
  let selected = $state("");
  let tab = $state("sync");
  const project = $derived(`${globalThis.location?.origin ?? ""}/docs/${slug}`);
  const listed = $derived(syncTargets.filter((target) => target.available?.({ dropbox }) ?? true));
  const usable = $derived(listed.filter((target) => desktop || !target.desktopOnly));
  // What the person picked, else Git in the desktop app and Dropbox in a browser.
  const chosen = $derived((usable.find(({ id }) => id === selected)
    ?? usable.find(({ id }) => id === (desktop ? "branch" : "dropbox")))?.id);
</script>

{#snippet picker()}
  <label class="sync-provider">
    <span>{m.sync_with()}</span>
    <!-- With nothing to pick, it shows Git. -->
    <select value={chosen ?? "branch"} onchange={(event) => selected = event.currentTarget.value}>
      {#each listed as target (target.id)}
        <option value={target.id} disabled={!desktop && target.desktopOnly}>{target.name()}</option>
      {/each}
      {#if !desktop}<option value="" disabled>{m.sync_desktop_only()}</option>{/if}
    </select>
  </label>
{/snippet}

<section class={["panel git-panel", { "panel-tabbed": chosen }]} aria-label={m.gitweb_tab_sync()}>
  {#if chosen}
    <PanelTabs id="git" label={m.gitweb_tab_sync()} value={tab} onchange={(value) => tab = value}
               tabs={[{ id: "sync", label: m.gitweb_tab_sync() }, { id: "history", label: m.common_history() }, { id: "ignore", label: m.syncignore_tab() }]}>
      <header>{@render picker()}</header>
      {#each usable as target (target.id)}
        <!-- Every usable target stays mounted: a sign-in may live in memory only. -->
        {#key JSON.stringify([project, linkKey])}
          <SyncFiles {target} {project} {slug} {linkKey} {open} {desktop} {connection} {revision} {pending} {tab}
            {onhistory} {onfile} {fileReviewOpen} active={chosen === target.id} />
        {/key}
      {/each}
    </PanelTabs>
  {:else}
    {@render picker()}
    <p>{m.sync_desktop_only()}</p>
  {/if}
</section>

<style>
  header { padding: var(--panel-padding) var(--panel-padding) 0; }
  .sync-provider { display: flex; align-items: center; gap: var(--spacing); flex: 1; min-width: 0; color: var(--panel-muted); font-size: var(--panel-meta-size); }
  .sync-provider select { min-width: 0; flex: 1; padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 2); border: 1px solid var(--color-border); color: var(--color-text); background: var(--color-raised); font: inherit; }
</style>
