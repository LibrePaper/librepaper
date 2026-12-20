<script>
  import Icon from "../Icon.svelte";
  import { m } from "../../lib/paraglide/messages.js";

  let { layout = "split", tight = false, onlayout = undefined, editor = false, visual = false, onvisual = undefined } = $props();

  const layouts = [
    { value: "source", label: () => m.common_editor(), icon: "text-cursor-input" },
    { value: "split", label: () => m.reader_split(), icon: "columns-2" },
    { value: "document", label: () => m.common_preview(), icon: "file-text" },
  ];
</script>

{#if editor}
  <div class="editor-pane-head">
    <span class="pane-title">{m.common_editor()}</span>
    <div class="pane-picker editor-mode-picker" role="group" aria-label={m.common_editor()}>
      <button type="button" class="lp-control-neutral" data-mode="source" aria-pressed={!visual} onclick={() => onvisual?.(false)}>
        <span>{m.common_source()}</span>
      </button>
      <button type="button" class="lp-control-neutral" data-mode="visual" aria-pressed={visual} onclick={() => onvisual?.(true)}>
        <span>{m.common_visual()}</span>
      </button>
    </div>
  </div>
{:else}
  <div class="pane-picker layout-picker" role="group" aria-label={m.readerd_workspace_view()}>
    {#each layouts as item (item.value)}
      {#if item.value !== "split" || !tight}
        <button type="button" class="lp-control-neutral" data-layout={item.value} aria-pressed={layout === item.value}
                aria-label={item.label()} data-tip={item.label()} onclick={() => onlayout?.(item.value)}>
          <Icon name={item.icon} size={16} />
          <span>{item.label()}</span>
        </button>
      {/if}
    {/each}
  </div>
{/if}

<style>
  .pane-picker {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border: 1px solid var(--color-divider);
    border-radius: var(--radius-base);
    white-space: nowrap;
  }

  .pane-picker button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 0;
    min-height: 27px;
    padding: 3px 7px;
    border: 0;
    border-radius: calc(var(--radius-base) - 2px);
    font: inherit;
    font-size: var(--panel-meta-size);
    line-height: 1.2;
  }

  .pane-picker button:focus-visible { outline-offset: 1px; }
  .pane-picker button[aria-pressed="true"] { color: var(--color-link, var(--color-text)); font-weight: 600; }
  .layout-picker button > :global(svg) { display: none; }

  .editor-pane-head {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 2.5rem;
    padding-inline: calc(var(--spacing) * 2);
    border-bottom: 1px solid var(--color-divider);
    background: var(--color-shell);
    color: var(--color-text-secondary);
    justify-content: space-between;
  }
  .pane-title { min-width: 0; color: var(--color-text); font-size: var(--text-sm); font-weight: var(--panel-title-weight); }
  .editor-mode-picker { flex: none; }
  .editor-mode-picker button { max-width: 7rem; padding-inline: 8px; }
  .editor-mode-picker button > span { overflow: hidden; text-overflow: ellipsis; }

  @media (max-width: 980px) {
    .layout-picker button > :global(svg) { display: block; }
    .layout-picker button > span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .layout-picker button { width: 30px; padding-inline: 0; }
  }

  @media (max-width: 560px) {
    .pane-picker button { min-height: 32px; }
  }

  @media (pointer: coarse) {
    .pane-picker button { min-width: 44px; min-height: 44px; }
    .editor-mode-picker button { max-width: 6rem; }
  }
</style>
