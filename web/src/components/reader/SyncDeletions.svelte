<script>
  // The dialog that lists the files a transfer deletes, before the person confirms it.
  import Modal from "../Modal.svelte";

  let { title, label, paths, onconfirm, onclose } = $props();
</script>

<Modal open {title} {onclose} confirm={{ label, tone: "error", onclick: onconfirm }}>
  <ul>{#each paths as path (path)}<li>{path}</li>{/each}</ul>
</Modal>

<style>
  ul { margin: 0 0 calc(var(--spacing) * 2); padding: 0; list-style: none; font-size: var(--panel-meta-size); }
  li { overflow-wrap: anywhere; }
</style>
