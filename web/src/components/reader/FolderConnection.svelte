<script>
  // A local folder's own part of the sync panel. The desktop app owns the
  // selection and opens the system folder chooser.
  import Modal from "../Modal.svelte";
  import SyncTargetMenu from "./SyncTargetMenu.svelte";
  import { m } from "../../lib/paraglide/messages.js";

  let { status, blocker, busy, connect, disconnect, login, refreshButton } = $props();
  let disconnecting = $state(false);
  let unlink = $state(false);

  const items = [
    { icon: "folder", label: m.backupssettings_change_folder(), run: () => connect() },
    { icon: "link-off", label: m.localfolder_disconnect(), danger: true, run: () => { unlink = false; disconnecting = true; } },
  ];

  function confirmDisconnect() {
    disconnecting = false;
    // The app refuses a token whose folder has changed since.
    disconnect(unlink ? status.unlink_token : undefined);
  }
</script>

{#if !status.connected}
  <p>{m.localfolder_intro()}</p>
  <button type="button" class="btn btn-sm lp-control-brand" disabled={busy} onclick={() => connect()}>{m.dropbox_choose_folder()}</button>
{:else}
  <SyncTargetMenu name={status.root} disabled={busy || blocker === "pending"} {items} {refreshButton} />
  {#if blocker === "signed-out"}
    <p role="status">{m.web_connection_sign_in_again()}</p>
    <button type="button" class="btn btn-sm lp-control-brand" disabled={busy || !login} onclick={() => login()}>{m.common_sign_in()}</button>
  {:else if blocker === "missing"}
    <p role="alert">{m.dropbox_missing()}</p>
    <button type="button" class="btn btn-sm lp-control-tonal-brand" disabled={busy} onclick={() => connect()}>{m.dropbox_change_folder()}</button>
  {/if}
  <Modal bind:open={disconnecting} title={m.localfolder_disconnect_title()}
    confirm={{ label: m.localfolder_disconnect(), tone: "error", disabled: busy, onclick: confirmDisconnect }}>
    <p>{status.root}</p>
    {#if status.unlink_token}
      <label class="flex items-start gap-2">
        <input type="checkbox" class="checkbox" bind:checked={unlink} />
        {m.localfolder_unlink()}
      </label>
      <p class="panel-meta">{m.localfolder_unlink_detail()}</p>
    {/if}
  </Modal>
{/if}
