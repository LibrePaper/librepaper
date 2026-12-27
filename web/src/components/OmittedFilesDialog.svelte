<script>
  // The dialog that lists the files an archive left out, once the rest of it has been read.
  import { m } from "../lib/paraglide/messages.js";
  import { belongsInRunDirectory } from "../lib/reader/run-directory.js";
  import Modal from "./Modal.svelte";

  let { open = $bindable(false), files = [] } = $props();
</script>

<Modal bind:open title={m.omittedfiles_title()} confirm={{ label: m.common_close(), cancel: false, onclick: () => (open = false) }}>
  <p>{m.omittedfiles_intro()}</p>
  <ul class="omitted-files">{#each files as path}<li>{path}</li>{/each}</ul>
  {#if files.some(belongsInRunDirectory)}<p class="lp-text-secondary text-sm">{m.common_scripts_stay_local()}</p>{/if}
</Modal>

<style>
  .omitted-files { max-height: 40vh; overflow-y: auto; margin: 0; padding-left: 1.25rem; font-size: var(--panel-meta-size); }
  li { overflow-wrap: anywhere; }
</style>
