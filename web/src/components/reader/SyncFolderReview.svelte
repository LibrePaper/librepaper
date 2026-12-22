<script>
  import Modal from "../Modal.svelte";
  import SyncFolderChanges from "./SyncFolderChanges.svelte";
  import { m } from "../../lib/paraglide/messages.js";

  let {
    rows = $bindable([]), localFolder = false, emptyTarget = false, disabled = false, failedPath = "",
    versionName = $bindable(""), onDiff, onApply,
  } = $props();

  let confirmedRows = $state.raw(null);
  let direction = $state("pull");
  const activeRows = $derived(rows.filter((row) => direction === "pull"
    ? row.action === "import" || row.action === "deleteLocal"
    : row.action === "export" || row.action === "deleteRemote"));
  const deletionRows = $derived(confirmedRows?.filter((row) => row.action === "deleteLocal" || row.action === "deleteRemote") ?? []);
  const name = $derived(versionName.trim());
  const canApply = $derived(!disabled && activeRows.length > 0
    && (direction === "push" || (!emptyTarget && name && [...name].length <= 200)));
  const stillReviewed = $derived(confirmedRows && canApply && confirmedRows.length === activeRows.length
    && confirmedRows.every((row, index) => row === activeRows[index]));

  $effect(() => {
    if (confirmedRows && !stillReviewed) confirmedRows = null;
  });

  function requestTransfer(requestedDirection) {
    direction = requestedDirection;
    if (!canApply) return;
    const selected = [...activeRows];
    if (selected.some(({ action }) => action === "deleteLocal" || action === "deleteRemote")) confirmedRows = selected;
    else void onApply(selected, direction, name);
  }

  function confirmTransfer() {
    const selected = confirmedRows;
    const approved = stillReviewed;
    confirmedRows = null;
    if (approved) void onApply(selected, direction, name);
  }
</script>

<SyncFolderChanges bind:rows bind:versionName {localFolder} {emptyTarget} {disabled} {onDiff} {failedPath}
  onTransfer={requestTransfer} />

{#if confirmedRows}
  {@const count = deletionRows.length}
  {@const total = confirmedRows.length}
  <Modal open title={direction === "pull" ? m.dropbox_delete_here({ count })
      : localFolder ? m.syncfolderreview_delete({ count }) : m.dropbox_delete_there({ count })}
    onclose={() => confirmedRows = null}
    confirm={{
      label: direction === "pull" ? m.sync_pull_count({ count: total })
        : localFolder ? m.syncfolderchanges_push({ count: total }) : m.sync_push_dropbox({ count: total }),
      tone: "error", disabled: !stillReviewed, onclick: confirmTransfer,
    }}>
    {#each deletionRows as row (row.path)}<p>{row.path}</p>{/each}
  </Modal>
{/if}
