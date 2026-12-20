<script>
  import { Menu } from "@skeletonlabs/skeleton-svelte";
  import ExplorerMenu from "./ExplorerMenu.svelte";
  import MenuIconButton from "./MenuIconButton.svelte";
  import Icon from "./Icon.svelte";
  import { menuKeys } from "../lib/commands.js";
  import { m } from "../lib/paraglide/messages.js";

  let {
    blockStyle = "paragraph",
    maxHeading = 6,
    oncommand,
    finalFocusEl = undefined,
    keys = "default",
    disabled = false,
    visual = false,
  } = $props();

  const styles = [
    { id: "paragraph", label: () => m.pm_paragraph(), icon: "pilcrow", command: "paragraph" },
    { id: "h1", label: () => m.pm_heading1(), icon: "heading-1", command: "heading-1" },
    { id: "h2", label: () => m.pm_heading2(), icon: "heading-2", command: "heading-2" },
    { id: "h3", label: () => m.pm_heading3(), icon: "heading-3", command: "heading-3" },
    { id: "h4", label: () => m.pm_heading4(), icon: "heading-4", command: "heading-4" },
    { id: "h5", label: () => m.pm_heading5(), icon: "heading-5", command: "heading-5" },
    { id: "h6", label: () => m.pm_heading6(), icon: "heading-6", command: "heading-6" },
  ];
  const shortcutKeys = $derived(menuKeys({ modalEditor: keys !== "default" }));
  const availableStyles = $derived(styles.filter((style) => style.id === "paragraph" || Number(style.id.slice(1)) <= maxHeading));
  const current = $derived(styles.find((style) => style.id === blockStyle) ?? styles[0]);

  function selected(choice) {
    const style = availableStyles.find((entry) => entry.id === choice.value);
    if (style && !disabled) oncommand?.(style.id);
  }
</script>

<Menu onSelect={selected} {finalFocusEl} positioning={{ placement: "bottom-start" }}>
  <MenuIconButton
    buttonSize="btn-icon-sm"
    chevron
    class="pm-heading-control"
    icon={current.icon}
    size="1rem"
    label={m.pm_heading_level()}
    aria-description={current.label()}
    data-tip={current.label()}
    data-block-style={blockStyle}
    disabled={disabled}
  />
  <ExplorerMenu>
    {#each availableStyles as style (style.id)}
      <Menu.Item value={style.id} class="menuitem" data-block-style={style.id} aria-current={blockStyle === style.id ? "true" : undefined}>
        <span class="menuitem-check" aria-hidden="true">{blockStyle === style.id ? "✓" : ""}</span>
        <Icon name={style.icon} size="1rem" />
        <span class="menuitem-label">{style.label()}</span>
        {#if !visual && style.id !== "paragraph" && shortcutKeys[style.command]}<span class="menuitem-keys">{shortcutKeys[style.command]}</span>{/if}
      </Menu.Item>
    {/each}
  </ExplorerMenu>
</Menu>
