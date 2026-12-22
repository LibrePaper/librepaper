<script>
  import { m } from "../../lib/paraglide/messages.js";
  import Icon from "../Icon.svelte";

  let { label, versionName = $bindable(""), disabled = false, tip = undefined, onedit = () => {}, onclick } = $props();
  let versionOpen = $state(false);
  const valid = $derived(Boolean(versionName.trim()));
</script>

<div class="sync-pull">
  <div class="split">
    <button type="button" class="btn btn-sm lp-control-tonal-brand main" disabled={disabled || !valid} data-tip={tip} onclick={() => { versionOpen = false; onclick(); }}>
      <Icon name="arrow-down" size={14} /><span>{label}</span>
    </button>
    <button type="button" class="btn btn-sm lp-control-tonal-brand more" aria-label={m.sync_version()} aria-expanded={versionOpen} disabled={disabled} onclick={() => versionOpen = !versionOpen}>
      <Icon name="chevron-down" size={14} />
    </button>
  </div>
  {#if versionOpen}
    <div class="popover"><label>{m.sync_version()}<input class="input" bind:value={versionName} oninput={() => onedit()} maxlength="200" disabled={disabled} /></label></div>
  {/if}
</div>

<style>
  .sync-pull { position:relative; display:flex; flex-direction:column; align-items:flex-end; color:var(--color-text); font-size:var(--panel-meta-size); }
  .split { display:flex; justify-content:flex-end; gap:1px; }
  .split .btn { display:inline-flex; align-items:center; gap:var(--spacing); }
  .main { border-radius:var(--radius-md) 0 0 var(--radius-md); }
  .more { border-radius:0 var(--radius-md) var(--radius-md) 0; padding-inline:calc(var(--spacing) * 2); }
  .more[aria-expanded="true"] { background:var(--color-brand); color:var(--color-on-brand); }
  .popover { margin-top:var(--spacing); width:min(15rem,100%); padding:calc(var(--spacing) * 2); border:1px solid var(--color-divider); border-radius:var(--radius-md); background:var(--color-raised); box-shadow:var(--shadow-md); }
  .popover label { display:grid; gap:var(--spacing); color:var(--color-text); }
  .split {max-width:100%;}
  .main {white-space:normal; min-width:0; height:auto;}
</style>
