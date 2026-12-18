<script>
  import SettingRow from "./SettingRow.svelte";
  import { signOutEverywhere } from "../../lib/api.js";
  import { m } from "../../lib/paraglide/messages.js";

  let asking = $state(false);
  let busy = $state(false);
  let failed = $state(false);

  async function confirmSignOut() {
    if (!asking || busy) return;
    busy = true;
    failed = false;
    try {
      await signOutEverywhere();
    } catch {
      failed = true;
      busy = false;
    }
  }
</script>

<SettingRow id="account-sessions" title={m.sessionsettings_title()} stacked>
  <div class="flex flex-col gap-2">
    {#if asking}
      <p>{m.sessionsettings_warning()}</p>
      {#if failed}<p role="alert">{m.sessionsettings_failed()}</p>{/if}
      <div class="flex flex-wrap gap-2">
        <button type="button" class="btn btn-sm lp-control-tonal-brand" disabled={busy}
                onclick={() => { asking = false; failed = false; }}>{m.common_cancel()}</button>
        <button type="button" class="btn btn-sm lp-control-danger" disabled={busy}
                onclick={confirmSignOut}>{m.sessionsettings_everywhere()}</button>
      </div>
    {:else}
      <button type="button" class="btn btn-sm lp-control-tonal-brand self-start"
              onclick={() => (asking = true)}>{m.sessionsettings_everywhere()}</button>
    {/if}
  </div>
</SettingRow>
