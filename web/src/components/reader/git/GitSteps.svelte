<script>
  // The commands the last transfer ran, as the desktop app ran them, so a
  // person who knows git can see exactly what happened. Closed by default.
  import { m } from "../../../lib/paraglide/messages.js";
  import Icon from "../../Icon.svelte";

  // `plain` lists the commands without the closed section around them, for a
  // place that is already an expandable row.
  let { steps = [], plain = false } = $props();
</script>

{#snippet list()}
    <ol class="git-step-list">
      {#each steps as step, index (index)}
        <li>
          <span class="git-step-mark" class:git-ok={step.ok} class:lp-text-error={!step.ok}>
            <Icon name={step.ok ? "check" : "triangle-alert"} size={12} />
          </span>
          <div class="git-step-text">
            <code>{step.command}</code>
            {#if step.detail}<p class="panel-meta">{step.detail}</p>{/if}
          </div>
        </li>
      {/each}
    </ol>
{/snippet}

{#if steps.length}
  {#if plain}
    {@render list()}
  {:else}
    <details class="git-steps">
      <summary><span class="git-chev" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>{m.gitsteps_heading({ count: steps.length })}</summary>
      {@render list()}
    </details>
  {/if}
{/if}

<style>
  .git-steps { margin-top: calc(var(--spacing) * 3); }
  .git-steps summary { display: flex; align-items: center; gap: calc(var(--spacing) * 1.5); cursor: pointer; list-style: none; color: var(--color-link); }
  .git-steps summary::-webkit-details-marker { display: none; }
  .git-chev { flex: none; display: inline-flex; transition: transform .15s; }
  details[open] > summary .git-chev { transform: rotate(90deg); }
  .git-step-list { margin: calc(var(--spacing) * 1.5) 0 0; padding: 0; list-style: none; font-size: var(--panel-meta-size); }
  .git-step-list li { display: flex; align-items: flex-start; gap: calc(var(--spacing) * 1.5); padding-block: calc(var(--spacing) * .5); }
  .git-step-mark { flex: none; padding-top: .15rem; }
  .git-ok { color: var(--color-success-text); }
  .git-step-text { min-width: 0; }
  code { overflow-wrap: anywhere; }
  .git-step-text p { margin: 0; overflow-wrap: anywhere; }
</style>
