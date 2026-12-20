<script>
  import IconButton from "./IconButton.svelte";
  import ToolBand from "./ToolBand.svelte";
  import BlockStyleMenu from "./BlockStyleMenu.svelte";
  import PaneControls from "./reader/PaneControls.svelte";
  import { COMMANDS, bindings } from "../lib/commands.js";
  import { m } from "../lib/paraglide/messages.js";

  let {
    visual = false,
    onvisual = undefined,
    blockStyle = "paragraph",
    maxHeading = 6,
    activeMarks = [],
    mixedMarks = [],
    canCopyNativeSource = false,
    oncommand,
    finalFocusEl = undefined,
    keys = "default",
    canList = true,
    disabled = false,
  } = $props();

  const marks = {
    bold: "strong",
    italic: "em",
    superscript: "superscript",
    subscript: "subscript",
  };
  const commandById = new Map(COMMANDS.map((command) => [command.id, command]));
  function shortcut(id) {
    if (keys !== "default") return null;
    const commandId = id === "bullet" ? (!visual ? "bulleted-list" : null)
      : id === "ordered" ? (!visual ? "numbered-list" : null)
      : id;
    const command = commandId ? commandById.get(commandId) : null;
    return command ? bindings(command)[0] ?? null : null;
  }

  const items = $derived.by(() => {
    const result = [
      ...(maxHeading > 0 ? [{ id: "heading", group: "block", label: m.pm_heading_level(), pinned: true }] : []),
      { id: "bold", group: "inline", icon: "bold", label: m.pm_bold() },
      { id: "italic", group: "inline", icon: "italic", label: m.pm_italic() },
    ];
    if (visual) result.push(
      { id: "superscript", group: "inline", icon: "superscript", label: m.pm_superscript() },
      { id: "subscript", group: "inline", icon: "subscript", label: m.pm_subscript() },
    );
    if (canList) result.push(
      { id: "bullet", group: "list", icon: "list", label: m.pm_bullet() },
      { id: "ordered", group: "list", icon: "list-ordered", label: m.pm_ordered() },
    );
    if (visual) result.push(
      { id: "displayMath", group: "insert", icon: "sigma", label: m.pm_math() },
      { id: "citation", group: "insert", icon: "quote", label: m.pm_insert_citation() },
      { id: "copy-native", group: "insert", icon: "copy", label: m.pm_copy_native_source() },
    );
    return result.map((entry) => ({
      ...entry,
      onselect: () => oncommand(entry.id),
      pressed: visual ? pressed(entry.id) : null,
      disabled: disabled || (entry.id === "copy-native" && !canCopyNativeSource),
    }));
  });

  function pressed(id) {
    const mark = marks[id];
    if (mark) return mixedMarks.includes(mark) ? "mixed" : activeMarks.includes(mark);
    return null;
  }
</script>

<ToolBand {items} label={m.pm_formatting()} {finalFocusEl}>
  {#snippet item(entry)}
    {#if entry.id === "heading"}
      <BlockStyleMenu {blockStyle} {maxHeading} {oncommand} {finalFocusEl} {keys} {disabled} {visual} />
    {:else}
      <IconButton icon={entry.icon} label={entry.label} tone="plain" size="btn-icon-sm"
                  shortcut={shortcut(entry.id)}
                  pressed={entry.pressed} disabled={entry.disabled} onclick={entry.onselect} />
    {/if}
  {/snippet}
  {#snippet end()}
    {#if onvisual}
      <PaneControls editor {visual} {onvisual} />
    {/if}
  {/snippet}
</ToolBand>

<style>
  :global(.pm-app-toolbar button[aria-pressed="mixed"]) {
    border: 1px dashed var(--color-brand);
  }
</style>
