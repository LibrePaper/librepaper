<script>
  import Modal from "../Modal.svelte";
  import SyncFolderChanges from "./SyncFolderChanges.svelte";
  import SyncProgress from "./SyncProgress.svelte";
  import { selection } from "../../lib/sync/orchestrator.js";
  import { m } from "../../lib/paraglide/messages.js";

  let {
    sync, snapshot = null, labels, disabled = false, progress = null,
    versionName = $bindable(""), onDiff = undefined, onApply, onCancel = undefined, onRetry = undefined,
  } = $props();

  // A new snapshot brings the choices that still hold for it.
  let choices = $derived(sync.conflictChoices(snapshot));
  // The direction whose deletions the person is confirming.
  let confirming = $state("");
  let planError = $state("");
  const rows = $derived(snapshot?.rows ?? []);
  const selected = $derived({
    toProject: selection(rows, "toProject", choices),
    toTarget: selection(rows, "toTarget", choices),
  });

  $effect(() => {
    void snapshot;
    confirming = "";
    planError = "";
  });

  $effect(() => {
    if (disabled) confirming = "";
  });

  function changeChoice(side, path = undefined) {
    choices = sync.chooseConflict(snapshot, side, path);
    planError = "";
  }

  function requestTransfer(direction) {
    planError = "";
    if (selected[direction].deletions.length) confirming = direction;
    else applyTransfer(direction);
  }

  function applyTransfer(direction) {
    const { rows: moving, deletions } = selected[direction];
    confirming = "";
    let plan;
    try {
      plan = sync.plan(direction, {
        rows: moving, reviewedDeletions: deletions, message: direction === "toProject" ? versionName : "",
      });
    } catch {
      planError = m.dropbox_stale();
      return;
    }
    void onApply(plan);
  }
</script>

{#if rows.length}
  <SyncFolderChanges {rows} incoming={selected.toProject.rows} outgoing={selected.toTarget.rows} {labels} {choices}
    bind:versionName emptyTarget={snapshot.emptyTarget} {disabled} {onDiff}
    failedPath={progress?.failedPath} onChoose={changeChoice} onTransfer={requestTransfer} />
{/if}
{#if planError}<p class="lp-text-error" role="alert">{planError}</p>{/if}
<SyncProgress {progress} {onCancel} {onRetry} />

{#if confirming}
  {@const { rows: moving, deletions } = selected[confirming]}
  {@const pull = confirming === "toProject"}
  <Modal open title={pull ? m.dropbox_delete_here({ count: deletions.length }) : labels.deleteThere({ count: deletions.length })}
    onclose={() => confirming = ""}
    confirm={{
      label: pull ? m.sync_pull_count({ count: moving.length }) : labels.push({ count: moving.length }),
      tone: "error", onclick: () => applyTransfer(confirming),
    }}>
    {#each deletions as path (path)}<p>{path}</p>{/each}
  </Modal>
{/if}
