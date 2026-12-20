<script>
  import { Menu } from "@skeletonlabs/skeleton-svelte";
  import Icon from "./Icon.svelte";

  // `pressed` marks a trigger whose menu lists the current place, the way a
  // rail place is marked; the rail's styling keys on aria-pressed.
  let {
    icon,
    label,
    projectSlug = undefined,
    size = "1.25rem",
    buttonSize = null,
    chevron = false,
    pressed = null,
    class: className = "",
    ...rest
  } = $props();
</script>

<!-- The menu primitive owns the trigger's ARIA, keyboard, and open-state
     behavior; keep its icon-button styling and project label in one wrapper. -->
<Menu.Trigger
  class={`btn-icon icon-control ${buttonSize ?? "icon-standard"} icon-plain ${chevron ? "menu-icon-chevron" : ""} ${className}`}
  data-project-slug={projectSlug}
  aria-label={label}
  aria-pressed={pressed === null ? undefined : pressed}
  {...rest}
>
  <Icon name={icon} {size} />
  {#if chevron}<Icon name="chevron-down" size="0.75rem" />{/if}
</Menu.Trigger>

<style>
  :global(.menu-icon-chevron) {
    box-sizing: border-box;
    inline-size: max-content;
    gap: calc(var(--spacing) * 1);
    padding-inline: calc(var(--spacing) * 1.5);
  }
  :global(.menu-icon-chevron svg:last-child) {
    flex: none;
    width: calc(var(--spacing) * 3);
    height: calc(var(--spacing) * 3);
  }
</style>
