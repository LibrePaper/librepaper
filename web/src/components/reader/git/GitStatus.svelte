<script>
  // Where the branch stands against the project and against origin: the last
  // synced commit, what the project has that the branch lacks, what origin has
  // and has not got, and what a push to the project would send. Each count
  // opens to its list. The numbers come from `check`, read when the panel
  // opens and after each transfer.
  import { since } from "../../../lib/dates.js";
  import { m } from "../../../lib/paraglide/messages.js";
  import Icon from "../../Icon.svelte";
  import IconButton from "../../IconButton.svelte";
  import GitList from "./GitList.svelte";

  let { status, check = null, local = false, busy = "", now = Date.now(), onrefresh } = $props();

  const synced = $derived(status?.synced ?? null);
  const web = $derived(status?.remote_web || "");
  const changes = $derived(status?.local_changes ?? []);
  const project = $derived(check?.project ?? null);
  const origin = $derived(local ? null : (check?.origin ?? null));
  const branch = $derived(check?.branch ?? null);
  const when = $derived.by(() => {
    void now;
    return synced ? since(synced.when) : "";
  });
</script>

<div class="git-status-block">
  <div class="git-status-head">
    {#if synced}
      <p class="panel-meta git-status-line">
        <span>{m.gitstatus_synced({ when })}</span>
        {#if web}
          <a href="{web}/commit/{synced.commit}" target="_blank" rel="noopener noreferrer">{synced.short}</a>
        {:else}
          <span class="git-sha">{synced.short}</span>
        {/if}
        <span class="git-synced-subject" data-tip-wait="long" data-tip={synced.subject}>{synced.subject}</span>
      </p>
    {:else}
      <p class="panel-meta git-status-line">{m.gitstatus_never()}</p>
    {/if}
    <IconButton icon="refresh-cw" size="btn-icon-sm" label={busy === "check" ? m.gitstatus_checking() : m.gitstatus_refresh()}
                disabled={Boolean(busy)} onclick={onrefresh} />
  </div>

  {#if changes.length}
    <div class="git-warning lp-text-warning" role="alert">
      <p><Icon name="triangle-alert" size={14} /> <span>{m.gitstatus_local_changes({ count: changes.length })}</span></p>
      <GitList files={changes} />
    </div>
  {/if}

  {#if project}
    <details class="git-details">
      <summary>{project.versions_total || project.files.length ? m.gitstatus_project_ahead({ count: project.versions_total }) : m.gitstatus_project_clear()}</summary>
      <GitList commits={project.versions} total={project.versions_total} files={project.files} remoteWeb={web} />
    </details>
  {/if}

  {#if !local && origin}
    {#if origin.upstream}
      <details class="git-details">
        <summary>{m.gitstatus_origin({ incoming: origin.incoming_total, outgoing: origin.outgoing_total })}</summary>
        {#if origin.incoming.length}
          <p class="panel-meta git-sub">{m.gitstatus_incoming()}</p>
          <GitList commits={origin.incoming} total={origin.incoming_total} remoteWeb={web} />
        {/if}
        {#if origin.outgoing.length}
          <p class="panel-meta git-sub">{m.gitstatus_outgoing()}</p>
          <GitList commits={origin.outgoing} total={origin.outgoing_total} remoteWeb={web} />
        {/if}
      </details>
    {:else}
      <p class="panel-meta git-plain">{m.gitstatus_no_upstream()}</p>
    {/if}
  {/if}

  {#if branch}
    <details class="git-details">
      <summary>{branch.files.length ? m.gitstatus_branch_files({ count: branch.files.length }) : m.gitstatus_branch_clear()}</summary>
      <GitList files={branch.files} />
    </details>
  {/if}
</div>

<style>
  .git-status-block { margin-top: calc(var(--spacing) * 3); }
  .git-status-head { display: flex; align-items: flex-start; justify-content: space-between; gap: calc(var(--spacing) * 2); }
  .git-status-line { display: flex; flex-wrap: wrap; gap: calc(var(--spacing) * 1.5); min-width: 0; margin: 0; overflow-wrap: anywhere; }
  .git-synced-subject { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
  .git-sha { font-family: var(--font-mono, monospace); }
  .git-warning { margin-top: calc(var(--spacing) * 2); font-size: var(--panel-meta-size); }
  .git-warning p { margin: 0; display: flex; gap: calc(var(--spacing) * 1.5); align-items: flex-start; }
  .git-details { margin-top: calc(var(--spacing) * 2); }
  .git-details summary { cursor: pointer; }
  .git-sub { margin: calc(var(--spacing) * 1.5) 0 0; }
  .git-plain { margin: calc(var(--spacing) * 2) 0 0; }
  a { color: var(--color-link); }
</style>
