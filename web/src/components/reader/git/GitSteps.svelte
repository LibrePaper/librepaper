<script>
  // The commands the last transfer ran, as the desktop app ran them, so a
  // person who knows git can see exactly what happened. They read as one
  // compact monospace block: a `$` line per command, its detail beneath, and
  // a failed command in error colour. Closed by default unless `plain`.
  import { m } from "../../../lib/paraglide/messages.js";
  import Icon from "../../Icon.svelte";

  // `plain` shows the block without the closed section around it, for a
  // place that is already an expandable row.
  let { steps = [], plain = false } = $props();
</script>

{#snippet block()}
  <div class="git-step-block">
    {#each steps as step, index (index)}
      <div class="git-step">
        <div class="git-step-line" class:git-step-failed={!step.ok} class:lp-text-error={!step.ok}>
          {#if !step.ok}<span class="git-step-mark" aria-hidden="true"><Icon name="triangle-alert" size={12} /></span>{/if}
          <span>{step.command}</span>
        </div>
        {#if step.detail}<div class="git-step-detail panel-meta">{step.detail}</div>{/if}
      </div>
    {/each}
  </div>
{/snippet}

{#if steps.length}
  {#if plain}
    {@render block()}
  {:else}
    <details class="git-steps">
      <summary><span class="git-chev" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>{m.gitsteps_heading({ count: steps.length })}</summary>
      {@render block()}
    </details>
  {/if}
{/if}

<style>
  .git-steps { margin-top: calc(var(--spacing) * 3); }
  .git-steps summary { display: flex; align-items: center; gap: calc(var(--spacing) * 1.5); cursor: pointer; list-style: none; color: var(--color-link); }
  .git-steps summary::-webkit-details-marker { display: none; }
  .git-chev { flex: none; display: inline-flex; transition: transform .15s; }
  @media (prefers-reduced-motion: reduce) { .git-chev { transition: none; } }
  details[open] > summary .git-chev { transform: rotate(90deg); }
  .git-step-block { max-height: 16rem; overflow-x: auto; overflow-y: auto; margin: calc(var(--spacing) * 1.5) 0 0; padding: calc(var(--spacing) * 2); border-radius: .25rem; background: var(--color-row-hover); font-family: var(--font-mono, monospace); font-size: var(--panel-meta-size); }
  .git-step + .git-step { margin-top: calc(var(--spacing) * 1.5); }
  .git-step-line { display: flex; align-items: baseline; gap: calc(var(--spacing) * 1.5); white-space: pre; }
  .git-step-line::before { content: "$"; flex: none; }
  .git-step-failed::before { content: none; }
  .git-step-mark { flex: none; display: inline-flex; transform: translateY(.1rem); }
  .git-step-detail { padding-inline-start: calc(var(--spacing) * 3); white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
