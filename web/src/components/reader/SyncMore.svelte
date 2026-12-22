<script>
  // The button under a list that shows its first entries: it shows the rest, then folds them again.
  import { m } from "../../lib/paraglide/messages.js";

  let { total, limit, expanded = $bindable(false) } = $props();
</script>

{#if limit && total > limit}
  <button type="button" class="more-files" aria-expanded={expanded} onclick={() => (expanded = !expanded)}>
    {expanded ? m.changes_show_less() : m.gitlist_show_more({ count: total - limit })}
  </button>
{/if}

<style>
  .more-files { display: block; justify-self: start; margin-top: var(--spacing); padding: var(--spacing); border: 0; border-radius: .25rem; background: none; color: var(--color-link); font: inherit; font-size: var(--panel-meta-size); cursor: pointer; }
  .more-files:hover { background: var(--color-row-hover); }
  @media (max-width: 767px) {
    .more-files { min-height: 2.75rem; }
  }
</style>
