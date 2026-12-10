<script>
  // The confirmation before a transfer: what it will move, read from the last
  // check. Pull from project lists the versions and files that will arrive,
  // Push to project lists the files and names the version, Sync with origin
  // lists what comes in and what goes out. Nothing runs until Confirm.
  import { m } from "../../../lib/paraglide/messages.js";
  import Modal from "../../Modal.svelte";
  import GitList from "./GitList.svelte";

  let {
    open = $bindable(false),
    // "pull" | "push" | "sync"
    kind = "pull",
    check = null,
    branch = "",
    reviewBranch = "",
    // "branch" | "review", for sync
    target = "branch",
    remoteWeb = "",
    onconfirm,
  } = $props();

  let message = $state("");
  // The version name starts as the commit summary each time the dialog opens.
  $effect(() => {
    if (open) message = check?.branch?.message ?? "";
  });

  const project = $derived(check?.project ?? null);
  const outgoing = $derived(check?.branch ?? null);
  const origin = $derived(check?.origin ?? null);
  const review = $derived(kind === "sync" && target === "review");

  const title = $derived(kind === "pull" ? m.gitpreview_pull_title()
    : kind === "push" ? m.gitpreview_push_title()
    : review ? m.gitpreview_review_title() : m.gitpreview_sync_title());
  const description = $derived(kind === "pull" ? m.gitpreview_pull_body({ branch })
    : kind === "push" ? m.gitpreview_push_body()
    : review ? m.gitpreview_review_body({ branch: reviewBranch })
    : m.gitpreview_sync_body({ branch }));
  // Nothing to move: the transfer is refused here rather than run for nothing.
  const empty = $derived.by(() => {
    if (!check) return false;
    if (kind === "pull") return !project || (!project.versions_total && !project.files.length);
    if (kind === "push") return !outgoing || !outgoing.files.length;
    return false;
  });
</script>

<Modal bind:open {title} {description}
       confirm={{ label: title, disabled: empty || (kind === "push" && !message.trim()), onclick: () => { open = false; onconfirm?.(kind === "push" ? message.trim() : undefined); } }}>
  {#if kind === "pull"}
    {#if empty}
      <p class="panel-meta">{m.gitpreview_pull_empty()}</p>
    {:else if project}
      <p class="panel-meta">{m.gitpreview_pull_versions({ count: project.versions_total })}</p>
      <GitList commits={project.versions} total={project.versions_total} {remoteWeb} />
      {#if project.files.length}
        <p class="panel-meta">{m.gitpreview_files({ count: project.files.length })}</p>
        <GitList files={project.files} />
      {/if}
    {/if}
  {:else if kind === "push"}
    {#if outgoing}
      <label class="panel-meta" for="git-preview-message">{m.gitpreview_version_name()}</label>
      <input id="git-preview-message" class="input" type="text" autocomplete="off" bind:value={message} />
      {#if outgoing.author}<p class="panel-meta">{m.gitpreview_author({ author: outgoing.author })}</p>{/if}
      {#if empty}
        <p class="panel-meta">{m.gitpreview_push_empty()}</p>
      {:else}
        <p class="panel-meta">{m.gitpreview_files({ count: outgoing.files.length })}</p>
        <GitList files={outgoing.files} />
      {/if}
    {/if}
  {:else if origin}
    <p class="panel-meta">{m.gitpreview_incoming({ count: origin.incoming_total })}</p>
    <GitList commits={origin.incoming} total={origin.incoming_total} {remoteWeb} />
    <p class="panel-meta">{m.gitpreview_outgoing({ count: origin.outgoing_total })}</p>
    <GitList commits={origin.outgoing} total={origin.outgoing_total} {remoteWeb} />
  {/if}
</Modal>
