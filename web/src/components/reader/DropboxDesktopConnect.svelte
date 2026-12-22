<script>
  import Modal from "../Modal.svelte";
  import { beginDesktopConnect } from "../../lib/dropbox/api.js";
  import { m } from "../../lib/paraglide/messages.js";

  let { onconnect, oncancel } = $props();

  let authorization = $state.raw(null);
  let code = $state("");
  let loading = $state(false);
  let error = $state("");
  let closed = false;

  $effect(() => {
    void prepare();
    return () => {
      closed = true;
      code = "";
      authorization = null;
    };
  });

  async function prepare() {
    error = "";
    loading = true;
    try {
      const next = await beginDesktopConnect();
      if (!closed) authorization = next;
    } catch {
      if (!closed) error = m.dropbox_connect_failed();
    } finally {
      if (!closed) loading = false;
    }
  }

  function close() {
    closed = true;
    code = "";
    authorization = null;
    oncancel();
  }

  async function submit(event) {
    event.preventDefault();
    const attempt = authorization;
    const value = code.trim();
    if (!attempt || !value || loading) return;
    code = "";
    authorization = null;
    loading = true;
    try {
      const client = await attempt.finish(value);
      if (!closed) onconnect(client);
    } catch {
      if (!closed) error = m.dropbox_connect_failed();
    } finally {
      if (!closed) loading = false;
    }
  }
</script>

<Modal open title={m.dropbox_connect()} onclose={close}
  confirm={{ label: m.dropboxdesktopconnect_continue(), form: "dropbox-desktop-code", disabled: loading || !authorization || !code.trim() }}>
  <form id="dropbox-desktop-code" onsubmit={submit}>
    <p>{m.dropboxdesktopconnect_instructions()}</p>
    {#if error}<p class="lp-text-error" role="alert">{error}</p>{/if}
    {#if loading}<p class="panel-meta" role="status">{m.common_loading()}</p>{/if}
    {#if authorization}
      <button type="button" class="btn btn-sm lp-control-tonal-brand" onclick={() => window.open(authorization.url, "_blank")}>
        {m.dropboxdesktopconnect_open()}
      </button>
      <label for="dropbox-authorization-code">{m.dropboxdesktopconnect_code()}</label>
      <input id="dropbox-authorization-code" class="input" bind:value={code} autocomplete="off" spellcheck="false" />
    {:else if error}
      <button type="button" class="btn btn-sm lp-control-tonal-brand" onclick={prepare}>{m.common_retry()}</button>
    {/if}
  </form>
</Modal>

<style>
  form { display: flex; flex-direction: column; gap: calc(var(--spacing) * 2); }
  form > button { align-self: flex-start; }
</style>
