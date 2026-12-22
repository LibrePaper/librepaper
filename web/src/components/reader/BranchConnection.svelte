<script>
  // A Git branch's own part of the sync panel: the repository address or a folder
  // on this computer, the branch, and the way out. The desktop app keeps the
  // repository; the adapter lists its branches. A folder that was moved or
  // deleted is chosen again.
  import Modal from "../Modal.svelte";
  import SyncTargetMenu from "./SyncTargetMenu.svelte";
  import { remoteUrlProblem } from "../../lib/git-url.js";
  import { m } from "../../lib/paraglide/messages.js";

  let { status, blocker, busy, adapter, connect, disconnect, login, onfailure, refreshButton } = $props();
  let address = $state("");
  let problem = $state("");
  let sending = $state(false);
  let changing = $state(false);
  let switching = $state(false);
  let disconnecting = $state(false);
  let branches = $state.raw([]);
  let picked = $state("");

  const items = [
    { icon: "git-branch", label: m.gitweb_switch_menu(), run: openSwitch },
    { icon: "git-fork", label: m.branchsync_change_repository(), run: () => { address = ""; problem = ""; changing = true; } },
    { icon: "link-off", label: m.gitweb_disconnect_repository(), danger: true, run: () => { disconnecting = true; } },
  ];

  // A connected repository closes the form. A cancelled chooser answers the
  // current status, so it closes the form too while changing.
  function finish(next) {
    if (next?.connected) { address = ""; changing = false; }
  }

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    problem = remoteUrlProblem(address);
    if (problem) return;
    sending = true;
    try {
      finish(await connect({ url: address.trim() }));
    } finally {
      sending = false;
    }
  }

  async function chooseFolder() {
    finish(await connect({ folder: true }));
  }

  async function openSwitch() {
    picked = status.branch ?? "";
    branches = picked ? [picked] : [];
    switching = true;
    try {
      branches = (await adapter.branches()).branches;
    } catch (failure) {
      switching = false;
      onfailure(failure);
    }
  }

  function confirmSwitch() {
    switching = false;
    if (picked && picked !== status.branch) connect({ branch: picked });
  }
</script>

{#snippet signIn()}
  <p role="status">{m.web_connection_sign_in_again()}</p>
  <button type="button" class="btn btn-sm lp-control-brand" disabled={busy || !login} onclick={() => login()}>{m.common_sign_in()}</button>
{/snippet}

{#snippet repositoryForm()}
  <form class="grid gap-2" onsubmit={submit}>
    <label class="panel-meta" for="branch-address">{m.gitweb_repository_label()}</label>
    <input id="branch-address" class="input" type="text" placeholder={m.branchsync_address_placeholder()}
      autocomplete="off" spellcheck="false" bind:value={address} disabled={busy} oninput={() => { problem = ""; }} />
    {#if problem}<p class="lp-text-error" role="alert">{problem}</p>{/if}
    <div class="flex flex-wrap items-center gap-2">
      <button type="submit" class="btn btn-sm lp-control-brand" disabled={busy || !address.trim()}>{sending ? m.common_connecting() : m.gitweb_connect()}</button>
      <button type="button" class="btn btn-sm lp-control-tonal-brand" disabled={busy} onclick={chooseFolder}>{m.branchsync_choose_local()}</button>
      {#if changing}<button type="button" class="btn btn-sm" disabled={busy} onclick={() => { changing = false; }}>{m.common_cancel()}</button>{/if}
    </div>
  </form>
{/snippet}

{#if !status.connected}
  {#if status.signed_in === false}
    {@render signIn()}
  {:else}
    <p>{m.branchsync_intro()}</p>
    {@render repositoryForm()}
  {/if}
{:else}
  <SyncTargetMenu name={status.root} disabled={busy || blocker === "pending"} {items} {refreshButton} />
  {#if blocker === "signed-out"}
    {@render signIn()}
  {:else if blocker === "missing" && status.local}
    <p role="alert">{m.branchsync_folder_missing()}</p>
    <button type="button" class="btn btn-sm lp-control-tonal-brand" disabled={busy} onclick={chooseFolder}>{m.dropbox_choose_folder()}</button>
  {:else if blocker === "missing"}
    <p role="alert">{m.branchsync_missing()}</p>
    <button type="button" class="btn btn-sm lp-control-tonal-brand" disabled={busy}
      onclick={() => connect({ branch: status.branch })}>{m.gitweb_connect()}</button>
  {/if}
  {#if changing}{@render repositoryForm()}{/if}
  <Modal bind:open={disconnecting} title={m.gitweb_disconnect_title()}
    confirm={{ label: m.gitweb_disconnect(), tone: "error", disabled: busy, onclick: () => { disconnecting = false; disconnect(); } }}>
    <p>{status.root}</p>
    <p class="panel-meta">{m.branchsync_disconnect_body()}</p>
  </Modal>
  <Modal bind:open={switching} title={m.gitweb_switch_title()} description={m.gitweb_switch_body()}
    confirm={{ label: m.gitweb_switch_confirm(), disabled: busy, onclick: confirmSwitch }}>
    <label class="panel-meta" for="branch-switch">{m.gitweb_switch_label()}</label>
    <select id="branch-switch" class="select" bind:value={picked}>
      {#each branches as name (name)}<option value={name}>{name}</option>{/each}
    </select>
  </Modal>
{/if}
