<script>
  // Dropbox's own part of the sync panel: the sign-in (a popup, or a pasted
  // code in the desktop app) and the folder picker. The account and its folder
  // are the adapter's; its status says which.
  import { onDestroy } from "svelte";
  import Modal from "../Modal.svelte";
  import DropboxDesktopConnect from "./DropboxDesktopConnect.svelte";
  import DropboxFolderPicker from "./DropboxFolderPicker.svelte";
  import SyncTargetMenu from "./SyncTargetMenu.svelte";
  import { m } from "../../lib/paraglide/messages.js";

  let { status, blocker, busy, desktop, connect, disconnect, onfailure, refreshButton } = $props();
  let pasting = $state(false);
  let picking = $state(false);
  let disconnecting = $state(false);
  // The browser popup cannot be seen to close, so the person ends the wait.
  let waiting = $state.raw(null);
  onDestroy(() => waiting?.abort());

  const chosen = $derived(status.root !== null);
  const signedOut = $derived(status.signed_in === false);
  const items = $derived([
    ...(chosen && !signedOut ? [{ icon: "folder", label: m.backupssettings_change_folder(), run: () => { picking = true; } }] : []),
    { icon: "link-off", label: m.dropbox_disconnect(), danger: true, run: () => { disconnecting = true; } },
  ]);

  /** @param {any} [client] the client the desktop dialog signed in */
  async function connectAccount(client) {
    pasting = false;
    const popup = client ? null : new AbortController();
    waiting = popup;
    const next = await connect({ client, signal: popup?.signal });
    waiting = null;
    // This account has no remembered folder for the project yet.
    picking = Boolean(next?.client) && next.root === null;
  }

  function signIn() {
    if (desktop) pasting = true;
    else void connectAccount();
  }
</script>

{#if !status.client}
  <p>{m.dropbox_intro()}</p>
  <button type="button" class="btn btn-sm lp-control-brand" disabled={busy} onclick={signIn}>{m.dropbox_connect()}</button>
{:else}
  <SyncTargetMenu name={chosen ? status.root : m.dropbox_manage()}
    note={status.accountName || status.account} disabled={busy} {items} {refreshButton} />
  {#if signedOut}
    <p class="lp-text-error" role="alert">{m.dropbox_expired()}</p>
    <button type="button" class="btn btn-sm lp-control-tonal-brand" disabled={busy} onclick={signIn}>{m.dropbox_reconnect()}</button>
  {:else if blocker === "missing"}
    <p class="lp-text-error" role="alert">{m.dropbox_missing()}</p>
    <button type="button" class="btn btn-sm lp-control-tonal-brand" disabled={busy} onclick={() => { picking = true; }}>{m.dropbox_change_folder()}</button>
  {:else if !chosen}
    <button type="button" class="btn btn-sm lp-control-tonal-brand" disabled={busy} onclick={() => { picking = true; }}>{m.dropbox_choose_folder()}</button>
  {/if}
  <Modal bind:open={disconnecting} title={m.dropbox_disconnect_title()}
    confirm={{ label: m.dropbox_disconnect(), tone: "error", disabled: busy, onclick: () => { disconnecting = false; disconnect(); } }}>
    <p>{m.dropbox_disconnect_body()}</p>
  </Modal>
{/if}

{#if waiting}
  <button type="button" class="btn btn-sm lp-control-tonal" onclick={() => waiting.abort()}>{m.common_cancel()}</button>
{/if}

{#if pasting}
  <DropboxDesktopConnect onconnect={connectAccount} oncancel={() => { pasting = false; }} />
{/if}
{#if picking}
  <DropboxFolderPicker client={status.client} initial={blocker === "missing" ? "" : status.root ?? ""} {busy}
    onchoose={(folder) => { picking = false; connect({ folder }); }} oncancel={() => { picking = false; }}
    onexpired={(failure) => { picking = false; onfailure(failure); }} />
{/if}
