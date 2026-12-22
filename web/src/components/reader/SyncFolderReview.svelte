<script>
  import Modal from "../Modal.svelte";
  import SyncFolderChanges from "./SyncFolderChanges.svelte";
  import SyncProgress from "./SyncProgress.svelte";
  import { selection } from "../../lib/sync/orchestrator.js";
  import { m } from "../../lib/paraglide/messages.js";

  let {
    sync, snapshot = null, labels, disabled = false, failedPath = "", progress = null,
    versionName = $bindable(""), onDiff = undefined, onApply, onCancel = undefined, onRetry = undefined,
  } = $props();

  let updated = $state.raw(null);
  const choices = $derived(updated && updated.snapshot === snapshot && updated.sync === sync
    ? updated.choices : sync.conflictChoices(snapshot));
  let confirmed = $state.raw(null);
  let planError = $state("");
  const rows = $derived(snapshot?.rows.filter((row) => row.kind !== "same") ?? []);
  const incoming = $derived(selection(rows, "toProject", choices));
  const outgoing = $derived(selection(rows, "toTarget", choices));
  const name = $derived(versionName.trim());
  const capabilities = $derived(sync.capabilities());

  $effect(() => {
    void snapshot;
    confirmed = null;
    planError = "";
  });

  $effect(() => {
    if (confirmed && (disabled || (confirmed.direction === "toProject" && confirmed.message !== name))) {
      confirmed = null;
    }
  });

  function changeChoice(side, path = undefined) {
    updated = { snapshot, sync, choices: sync.chooseConflict(snapshot, side, path) };
    confirmed = null;
    planError = "";
  }

  function applyTransfer(reviewed) {
    if (!reviewed || disabled || reviewed.snapshot !== snapshot) return;
    if (reviewed.direction === "toProject" && reviewed.message !== name) return;
    let plan;
    try {
      plan = sync.plan(reviewed.direction, {
        message: reviewed.message, rows: reviewed.rows, reviewedDeletions: reviewed.deletions,
      });
    } catch {
      planError = m.dropbox_stale();
      return;
    }
    void onApply(plan);
  }

  function requestTransfer(direction) {
    if (disabled || !snapshot) return;
    const pull = direction === "toProject";
    if (pull && (snapshot.emptyTarget || !name || [...name].length > 200)) return;
    const selected = pull ? incoming : outgoing;
    if (!selected.rows.length) return;
    planError = "";
    const reviewed = { ...selected, direction, snapshot, message: pull ? name : "" };
    if (reviewed.deletions.length) confirmed = reviewed;
    else applyTransfer(reviewed);
  }
</script>

{#if rows.length}
  <SyncFolderChanges {rows} incoming={incoming.rows} outgoing={outgoing.rows} {labels} {choices}
    bind:versionName emptyTarget={snapshot.emptyTarget} {disabled} {onDiff}
    pullAllowed={capabilities.pull} pushAllowed={capabilities.push}
    failedPath={progress?.failedPath ?? failedPath} onChoose={changeChoice} onTransfer={requestTransfer} />
{/if}
{#if planError}<p class="lp-text-error" role="alert">{planError}</p>{/if}
<SyncProgress {progress} {onCancel} {onRetry} />

{#if confirmed}
  {@const count = confirmed.deletions.length}
  {@const total = confirmed.rows.length}
  {@const pull = confirmed.direction === "toProject"}
  <Modal open title={pull ? m.dropbox_delete_here({ count }) : labels.deleteThere({ count })}
    onclose={() => confirmed = null}
    confirm={{
      label: pull ? m.sync_pull_count({ count: total }) : labels.push({ count: total }),
      tone: "error", disabled: disabled || (pull && confirmed.message !== name),
      onclick: () => {
        const reviewed = confirmed;
        confirmed = null;
        applyTransfer(reviewed);
      },
    }}>
    {#each confirmed.deletions as path (path)}<p>{path}</p>{/each}
  </Modal>
{/if}
