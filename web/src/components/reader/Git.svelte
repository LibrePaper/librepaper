<script>
  // The Sync panel. Every project that can be edited has one.
  //
  // Providers share one tab strip. Keep Dropbox mounted across provider
  // changes so it can finish an authorization already in progress.
  import GitWeb from "./git/GitWeb.svelte";
  import PanelTabs from "../PanelTabs.svelte";
  import Dropbox from "./Dropbox.svelte";
  import LocalFolder from "./LocalFolder.svelte";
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
    revision = "",
    pending = false,
    // Opens the history panel.
    onhistory = null,
    // Opens a conflicted file in the main area: `(path) => void`.
    onconflict = null,
    // Opens either provider’s comparison in the main area.
    onfile = null,
  } = $props();
  let selected = $state("");
  let tab = $state("sync");
  const hasDropbox = dropboxConfigured;
  const project = $derived(`${globalThis.location?.origin ?? ""}/docs/${slug}`);
  const provider = $derived(
    hasDropbox && (selected === "dropbox" || (!selected && !desktop)) ? "dropbox"
      : desktop && selected === "folder" ? "folder" : "git",
  );
</script>

{#snippet picker()}
  <label class="sync-provider">
    <span>{m.sync_with()}</span>
    <select value={provider} onchange={(event) => selected = event.currentTarget.value}>
      <option value="git">{m.panels_git()}</option>
      {#if desktop}<option value="folder">{m.localfolder_title()}</option>{/if}
      {#if hasDropbox}<option value="dropbox">{m.dropbox_title()}</option>{/if}
    </select>
  </label>
{/snippet}

<section class="panel panel-tabbed git-panel" aria-label={m.gitweb_tab_sync()}>
  <PanelTabs id="git" label={m.gitweb_tab_sync()} value={tab} onchange={(value) => tab = value}
             tabs={[{ id: "sync", label: m.gitweb_tab_sync() }, { id: "history", label: m.common_history() }, { id: "ignore", label: m.syncignore_tab() }]}>
    {#if hasDropbox || desktop}<header>{@render picker()}</header>{/if}
    {#if hasDropbox}
      <Dropbox {desktop} {slug} {linkKey} {revision} {pending} {tab} active={provider === "dropbox"} {onfile} />
    {/if}
    {#if desktop}
      {#key project}
        <LocalFolder {project} {open} {tab} {revision} {pending} {connection} active={provider === "folder"} {onfile} />
      {/key}
    {/if}
    {#if provider === "git"}
      <GitWeb {web} {slug} {linkKey} {open} {desktop} {connection} {onhistory} {onconflict} {onfile} {tab} />
    {/if}
  </PanelTabs>
</section>

<style>
  header { padding: var(--panel-padding) var(--panel-padding) 0; }
  .sync-provider { display: flex; align-items: center; gap: var(--spacing); flex: 1; min-width: 0; color: var(--panel-muted); font-size: var(--panel-meta-size); }
  .sync-provider select { min-width: 0; flex: 1; padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 2); border: 1px solid var(--color-border); color: var(--color-text); background: var(--color-raised); font: inherit; }
</style>
