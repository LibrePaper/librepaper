<script>
  // The first sync of a repository and a project that have never been synced.
  // It shows how the two compare, asks for a branch when origin has several,
  // and asks which version to keep where a file differs. Nothing is deleted on
  // either side: a file on one side only is added to the other.
  import { untrack } from "svelte";
  import { m } from "../../../lib/paraglide/messages.js";
  import Icon from "../../Icon.svelte";
  import GitList from "./GitList.svelte";

  let { connection, link, check = null, local = false, finish = false } = $props();

  const busy = $derived(Boolean(link.busy));
  const first = $derived(check?.first_sync ?? null);
  const preview = $derived(first?.preview ?? null);
  const branches = $derived(local ? [] : (first?.branches ?? []));

  // No choice is made for the person: the button waits for one.
  let keep = $state("");
  let branch = $state("");
  // The branch starts as the one that is checked out.
  $effect(() => {
    const current = first?.branch ?? "";
    untrack(() => { if (!branch) branch = current; });
  });

  const groups = $derived(preview ? [
    { id: "equal", label: m.gitfirstsync_equal({ count: preview.equal.length }), paths: preview.equal },
    { id: "local", label: m.gitfirstsync_local_only({ count: preview.local_only.length }), paths: preview.local_only },
    { id: "project", label: m.gitfirstsync_project_only({ count: preview.project_only.length }), paths: preview.project_only },
    { id: "different", label: m.gitfirstsync_different({ count: preview.different.length }), paths: preview.different },
    { id: "excluded", label: m.gitfirstsync_excluded({ count: preview.excluded.length }), paths: preview.excluded },
  ].filter((group) => group.paths.length) : []);
  const blocked = $derived(preview?.blocked ?? []);

  const options = $derived([
    { id: "repository", label: m.gitfirstsync_keep_repository(), help: m.gitfirstsync_keep_repository_help({ count: preview?.different.length ?? 0 }) },
    { id: "project", label: m.gitfirstsync_keep_project(), help: m.gitfirstsync_keep_project_help({ count: preview?.different.length ?? 0 }) },
    { id: "merge", label: m.gitfirstsync_keep_merge(), help: m.gitfirstsync_keep_merge_help({ count: preview?.different.length ?? 0 }) },
  ]);
</script>

<div class="git-first">
  <p class="git-lead">{m.gitfirstsync_lead()}</p>

  {#if finish}
    <div class="git-box" role="status">
      <p>{m.gitfirstsync_finish_lead()}</p>
      <div class="git-row">
        <button type="button" class="btn btn-sm lp-control-brand" disabled={busy} onclick={() => connection.firstSync("merge")}>
          {link.busy === "first-sync" ? m.gitfirstsync_busy() : m.gitfirstsync_finish()}
        </button>
      </div>
    </div>
  {:else if !first}
    <p class="panel-muted" role="status">{link.busy === "check" ? m.gitfirstsync_checking() : m.gitfirstsync_unread()}</p>
    {#if link.busy !== "check"}
      <div class="git-row">
        <button type="button" class="btn btn-sm lp-control-tonal-brand" disabled={busy} onclick={() => connection.check()}>{m.gitfirstsync_check_again()}</button>
      </div>
    {/if}
  {:else}
    {#if branches.length}
      <label class="panel-meta git-label" for="git-first-branch">{m.gitfirstsync_branch()}</label>
      <select id="git-first-branch" class="select git-select" bind:value={branch} disabled={busy}>
        {#each branches as name (name)}<option value={name}>{name}</option>{/each}
      </select>
    {/if}

    <div class="git-groups">
      {#each groups as group (group.id)}
        <details class="git-details">
          <summary><span class="git-chev" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>{group.label}</summary>
          <GitList files={group.paths} />
        </details>
      {/each}
      {#if blocked.length}
        <details class="git-details">
          <summary><span class="git-chev" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>{m.gitfirstsync_blocked({ count: blocked.length })}</summary>
          <ul class="git-blocked">
            {#each blocked as entry (entry.path)}
              <li><span data-tip-wait="long" data-tip={entry.reason}>{entry.path}</span></li>
            {/each}
          </ul>
        </details>
      {/if}
    </div>

    <fieldset class="git-choices" disabled={busy}>
      <legend class="panel-meta">{m.gitfirstsync_choose()}</legend>
      {#each options as option (option.id)}
        <label class="git-choice">
          <input type="radio" name="git-first-keep" value={option.id} bind:group={keep} />
          <span><span class="git-choice-label">{option.label}</span><span class="panel-meta git-choice-help">{option.help}</span></span>
        </label>
      {/each}
    </fieldset>

    <div class="git-row">
      <button type="button" class="btn btn-sm lp-control-brand" disabled={busy || !keep || (branches.length > 0 && !branch)}
              onclick={() => connection.firstSync(keep, branches.length ? branch : undefined)}>
        {link.busy === "first-sync" ? m.gitfirstsync_busy() : m.gitfirstsync_confirm()}
      </button>
    </div>
  {/if}
</div>

<style>
  .git-lead { margin: calc(var(--spacing) * 1.5) 0 0; overflow-wrap: anywhere; }
  .git-label { display: block; margin-top: calc(var(--spacing) * 3); }
  .git-select { width: 100%; max-width: 100%; margin-top: calc(var(--spacing) * 1); }
  .git-groups { margin-top: calc(var(--spacing) * 2); }
  .git-details { margin-top: calc(var(--spacing) * 1.5); }
  .git-details summary { display: flex; align-items: center; gap: calc(var(--spacing) * 1.5); cursor: pointer; list-style: none; }
  .git-details summary::-webkit-details-marker { display: none; }
  .git-chev { flex: none; display: inline-flex; transition: transform .15s; }
  details[open] > summary .git-chev { transform: rotate(90deg); }
  .git-blocked { margin: calc(var(--spacing) * 1) 0 0; padding: 0; list-style: none; font-size: var(--panel-meta-size); overflow-wrap: anywhere; }
  .git-choices { margin: calc(var(--spacing) * 3) 0 0; padding: 0; border: 0; min-width: 0; }
  .git-choice { display: flex; align-items: flex-start; gap: calc(var(--spacing) * 2); padding-block: calc(var(--spacing) * 1); cursor: pointer; }
  .git-choice input { margin-top: .3rem; flex: none; }
  .git-choice-label { display: block; font-weight: 500; }
  .git-choice-help { display: block; overflow-wrap: anywhere; }
  .git-row { display: flex; flex-wrap: wrap; align-items: center; gap: calc(var(--spacing) * 2); margin-top: calc(var(--spacing) * 3); }
  .git-box { margin-top: calc(var(--spacing) * 3); padding: calc(var(--spacing) * 2); border-radius: var(--radius-base); background: var(--color-row-hover); overflow-wrap: anywhere; }
  .git-box p { margin: 0; }
  @media (max-width: 767px) {
    .git-select { font-size: 1rem; }
    .git-first .btn { min-height: 2.75rem; }
  }
</style>
