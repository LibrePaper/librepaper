<script>
  // The Sync panel. Every project that can be edited has one.
  //
  // A web project cannot run git, so its panel shows the last push and, in the
  // desktop app, connects the project to a git repository kept on this computer
  // (git/GitWeb.svelte), which wears the tab strip. The state belongs to a controller in lib/reader; this
  // lays the panel out.
  import GitWeb from "./git/GitWeb.svelte";
  import Dropbox from "./Dropbox.svelte";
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
    // Opens a file's changes from the Incoming or Outgoing list in the main
    // area: `(path, side) => void`.
    onfile = null,
  } = $props();
  let selected = $state("");
  const hasDropbox = $derived(dropboxConfigured && !desktop);
  const provider = $derived(hasDropbox ? selected || "dropbox" : "git");
</script>

{#snippet picker()}
  <label class="sync-provider">
    <span>{m.sync_with()}</span>
    <select value={provider} onchange={(event) => selected = event.currentTarget.value}>
      <option value="git">{m.panels_git()}</option>
      <option value="dropbox">{m.dropbox_title()}</option>
    </select>
  </label>
{/snippet}

<section class="panel panel-tabbed git-panel" aria-label={m.gitweb_tab_sync()}>
  {#if hasDropbox}
    <div class="provider" hidden={provider !== "dropbox"}>
      <Dropbox {slug} {linkKey} {revision} {pending} {picker} />
    </div>
  {/if}
  {#if provider === "git"}
    {#if hasDropbox}<header>{@render picker()}</header>{/if}
    <GitWeb {web} {slug} {linkKey} {open} {desktop} {connection} {onhistory} {onconflict} {onfile} />
  {/if}
</section>

<style>
  header { padding: var(--panel-padding); }
  .provider:not([hidden]) {display:flex;flex:1;min-height:0;flex-direction:column;}
  .sync-provider { display: flex; align-items: center; gap: var(--spacing); flex: 1; min-width: 0; color: var(--panel-muted); font-size: var(--panel-meta-size); }
  .sync-provider select { min-width: 0; flex: 1; padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 2); border: 1px solid var(--color-border); color: var(--color-text); background: var(--color-raised); font: inherit; }
</style>
