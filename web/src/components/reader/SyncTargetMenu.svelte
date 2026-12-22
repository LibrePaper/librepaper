<script>
  // The row that names the connected place: its menu, and the panel's refresh button.
  import { Menu } from "@skeletonlabs/skeleton-svelte";
  import ExplorerMenu from "../ExplorerMenu.svelte";
  import Icon from "../Icon.svelte";
  import { m } from "../../lib/paraglide/messages.js";

  /** @type {{ name: string, note?: string, disabled?: boolean, items: { icon: string, label: string, danger?: boolean, run: () => void }[], refreshButton: import("svelte").Snippet }} */
  let { name, note = "", disabled = false, items, refreshButton } = $props();
</script>

<div class="sync-target-menu">
  <Menu positioning={{ placement: "bottom-start", gutter: 4, flip: true, fitViewport: true, overflowPadding: 8 }}
    onSelect={({ value }) => items[Number(value)].run()}>
    <Menu.Trigger class="sync-target-trigger" aria-label={m.dropbox_manage()} data-tip={name} {disabled}>
      <Icon name="folder" size={16} />
      <span class="sync-target-name">{name}</span>
      <Icon name="chevron-down" size={12} />
    </Menu.Trigger>
    <ExplorerMenu>
      {#if note}<div class="sync-target-note">{note}</div>{/if}
      {#each items as item, index (item.label)}
        <Menu.Item value={String(index)} class={item.danger ? "menuitem lp-text-error" : "menuitem"}><Icon name={item.icon} size={16} />{item.label}</Menu.Item>
      {/each}
    </ExplorerMenu>
  </Menu>
  {@render refreshButton()}
</div>

<style>
  .sync-target-menu { display: flex; flex: none; align-items: center; justify-content: space-between; gap: calc(var(--spacing) * 2); padding-bottom: calc(var(--spacing) * 2); border-bottom: 1px solid var(--color-divider); }
  .sync-target-menu :global(.sync-target-trigger) { display: flex; align-items: center; gap: calc(var(--spacing) * 2); min-width: 0; padding-block: var(--spacing); cursor: pointer; }
  .sync-target-menu :global(.sync-target-trigger svg) { flex: none; color: var(--panel-muted); }
  .sync-target-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sync-target-note { padding: calc(var(--spacing) * 2); color: var(--panel-muted); font-size: var(--panel-meta-size); }
</style>
