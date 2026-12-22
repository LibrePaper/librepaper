<script>
  // The first sync of a repository and a project that have never been synced.
  // It leads with the repository branch to compare and sync (origin's branches,
  // or the checked-out branch of a folder), then shows how the two compare, and
  // asks which version to keep only where a file differs. Nothing is deleted on
  // either side: a file on one side only is added to the other. When nothing
  // differs on both sides there is nothing to decide, so the first sync runs by
  // itself, and the choice shows again only if that run fails.
  import { untrack } from "svelte";
  import { m } from "../../../lib/paraglide/messages.js";
  import GitList from "./GitList.svelte";

  let { connection, link, check = null, local = false, finish = false } = $props();

  const busy = $derived(Boolean(link.busy));
  const checking = $derived(link.busy === "check");
  const refusal = $derived(link.refusal);
  const first = $derived(check?.first_sync ?? null);
  const preview = $derived(first?.preview ?? null);
  const blocked = $derived(preview?.blocked ?? []);
  const branches = $derived(local ? [] : (first?.branches ?? []));

  // No choice is made for the person: the button waits for one.
  let keep = $state("");
  let branch = $state("");
  let choiceKey = $state("");
  $effect(() => {
    const key = `${first?.branch ?? ""}:${check?.review_token ?? ""}`;
    if (choiceKey && key !== choiceKey) keep = "";
    choiceKey = key;
  });
  // The branch starts as the one that is checked out.
  $effect(() => {
    const current = first?.branch ?? "";
    untrack(() => { if (!branch) branch = current; });
  });

  // The comparison describes the clone's checked-out branch. Picking another
  // branch reads the check again for it, and the first sync waits until the
  // comparison on screen is the one for the branch picked.
  const settled = $derived(!branches.length || (!checking && branch === (first?.branch ?? "")));
  function pick(name) {
    branch = name;
    if (name && name !== first?.branch) void connection.check(name);
  }

  // The comparison is read once by the effect below when none is on screen and
  // nothing failed, and the automatic first sync starts once per mount.
  let tried = false;
  let autoStarted = false;

  // Nothing is left to decide when no file differs on both sides and no entry
  // is blocked, and there is at most one branch to sync. A first sync that
  // failed is not run again by itself: its own failure shows the choice.
  const autoSync = $derived(Boolean(first) && !finish && !busy && !checking && !refusal && Boolean(preview)
    && preview.different.length === 0 && blocked.length === 0 && branches.length <= 1
    && !(link.last && !link.last.ok && link.last.action === "first-sync"));

  $effect(() => {
    if (first || finish || link.busy || link.problem || link.signInHelp || link.check || tried) return;
    tried = true;
    untrack(() => { void connection.check(); });
  });

  $effect(() => {
    if (!autoSync || autoStarted) return;
    autoStarted = true;
    untrack(() => { void connection.firstSync("merge", branches.length ? (first.branch || branches[0]) : undefined); });
  });

  // The files that differ come first, the identical ones last: they are the
  // least to decide. Each label carries its own count.
  const groups = $derived(preview ? [
    { id: "different", label: m.gitfirstsync_different({ count: preview.different.length }), paths: preview.different },
    { id: "local", label: m.gitfirstsync_local_only({ count: preview.local_only.length }), paths: preview.local_only },
    { id: "project", label: m.gitfirstsync_project_only({ count: preview.project_only.length }), paths: preview.project_only },
    { id: "excluded", label: m.gitfirstsync_excluded({ count: preview.excluded.length }), paths: preview.excluded },
    { id: "equal", label: m.gitfirstsync_equal({ count: preview.equal.length }), paths: preview.equal },
  ].filter((group) => group.paths.length) : []);
  // The identical group is shown after the blocked entries, last of all.
  const equal = $derived(groups.find((group) => group.id === "equal") ?? null);
  const others = $derived(groups.filter((group) => group.id !== "equal"));
  // The keep choice only matters for files on both sides that differ.
  const differs = $derived((preview?.different.length ?? 0) > 0);

  const options = $derived([
    { id: "repository", label: m.gitfirstsync_keep_repository(), help: m.gitfirstsync_keep_repository_help({ count: preview?.different.length ?? 0 }) },
    { id: "project", label: m.gitfirstsync_keep_project(), help: m.gitfirstsync_keep_project_help({ count: preview?.different.length ?? 0 }) },
    { id: "merge", label: m.gitfirstsync_keep_merge(), help: m.gitfirstsync_keep_merge_help({ count: preview?.different.length ?? 0 }) },
  ]);
</script>

{#snippet refused()}
  {#if refusal?.reason === "dirty" || refusal?.reason === "changed"}
    <div class="git-refusal" role="alert">
      <p>{refusal.reason === "dirty" ? m.gitactions_dirty_refusal() : m.gitweb_changed_files()}</p>
      <ul class="git-paths">{#each refusal.paths ?? [] as path (path)}<li data-tip-wait="long" data-tip={path}>{path}</li>{/each}</ul>
    </div>
  {:else if refusal?.reason === "suggestion"}
    <p class="git-refusal lp-text-warning" role="alert">{m.gitweb_suggestion_refusal({ path: refusal.path || m.gitweb_a_file(), action: m.gitweb_action_push() })}</p>
  {/if}
{/snippet}

{#snippet head(label)}
  <p class="git-head">{label}</p>
{/snippet}

<div class="git-first">
  {#if first && !finish}
    {#if branches.length}
      <section class="git-pick">
        <label class="panel-meta git-label" for="git-first-branch">{m.gitfirstsync_branch()}</label>
        <select id="git-first-branch" class="select git-select" value={branch} disabled={busy} onchange={(event) => pick(event.currentTarget.value)}>
          {#each branches as name (name)}<option value={name}>{name}</option>{/each}
        </select>
        {#if checking}<p class="panel-muted git-checking" role="status">{m.gitfirstsync_checking()}</p>{/if}
      </section>
    {:else if local && first.branch}
      <p class="panel-muted git-plain">{m.gitfirstsync_local_branch({ branch: first.branch })}</p>
    {/if}
  {/if}

  {#if finish || (first && (differs || blocked.length > 0 || link.busy === "first-sync"))}
    <p class="panel-muted git-lead">{m.gitfirstsync_lead()}</p>
  {/if}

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
    {#if checking || busy || (!link.problem && !link.signInHelp && !link.check)}
      <p class="panel-muted" role="status">{m.gitfirstsync_checking()}</p>
    {:else}
      <p class="panel-muted" role="status">{m.gitfirstsync_unread()}</p>
      <div class="git-row">
        <button type="button" class="btn btn-sm lp-control-tonal-brand" onclick={() => connection.check()}>{m.gitfirstsync_check_again()}</button>
      </div>
    {/if}
  {:else if link.busy === "first-sync"}
    <p class="panel-muted git-checking" role="status">{m.gitfirstsync_busy()}</p>
  {:else}
    <div class="git-groups" aria-busy={checking}>
      {#each others as group (group.id)}
        <section class="git-group">
          {@render head(group.label)}
          <GitList files={group.paths} limit={5} />
        </section>
      {/each}
      {#if blocked.length}
        <section class="git-group">
          {@render head(m.gitfirstsync_blocked({ count: blocked.length }))}
          <ul class="git-blocked">
            {#each blocked as entry (entry.path)}
              <li><span data-tip-wait="long" data-tip={entry.reason}>{entry.path}</span></li>
            {/each}
          </ul>
        </section>
      {/if}
      {#if equal}
        <section class="git-group">
          {@render head(equal.label)}
          <GitList files={equal.paths} limit={5} />
        </section>
      {/if}
    </div>

    {#if differs}
      <fieldset class="git-choices" disabled={busy}>
        <legend class="panel-meta">{m.gitfirstsync_choose()}</legend>
        {#each options as option (option.id)}
          <label class="git-choice">
            <input type="radio" name="git-first-keep" value={option.id} bind:group={keep} />
            <span><span class="git-choice-label">{option.label}</span><span class="panel-meta git-choice-help">{option.help}</span></span>
          </label>
        {/each}
      </fieldset>
    {/if}

    <div class="git-row">
      <button type="button" class="btn btn-sm lp-control-brand git-confirm" disabled={busy || (differs && !keep) || !settled || (branches.length > 0 && !branch)}
              onclick={() => connection.firstSync(keep || "merge", branches.length ? branch : undefined)}>
        {m.gitfirstsync_confirm()}
      </button>
    </div>
  {/if}

  {@render refused()}
</div>

<style>
  .git-lead { margin: calc(var(--spacing) * 1.5) 0 0; overflow-wrap: anywhere; }
  .git-pick { margin-top: calc(var(--spacing) * 1.5); }
  .git-label { display: block; }
  .git-select { width: 100%; max-width: 100%; margin-top: calc(var(--spacing) * 1); }
  .git-plain { margin: calc(var(--spacing) * 1.5) 0 0; overflow-wrap: anywhere; }
  .git-groups { margin-top: calc(var(--spacing) * 2); }
  .git-group { padding-block: calc(var(--spacing) * 3); border-top: 1px solid var(--color-divider); }
  .git-head { display: flex; align-items: center; gap: calc(var(--spacing) * 1.5); min-width: 0; margin: 0 0 calc(var(--spacing) * 1); font-weight: 500; overflow-wrap: anywhere; }
  .git-blocked { margin: calc(var(--spacing) * 1) 0 0; padding: 0; list-style: none; font-size: var(--panel-meta-size); overflow-wrap: anywhere; }
  .git-blocked li { padding-block: calc(var(--spacing) * .5); }
  .git-choices { margin: calc(var(--spacing) * 3) 0 0; padding: 0; border: 0; min-width: 0; }
  .git-choice { display: flex; align-items: flex-start; gap: calc(var(--spacing) * 2); padding-block: calc(var(--spacing) * 1); cursor: pointer; }
  .git-choice input { margin-top: .3rem; flex: none; }
  .git-choice-label { display: block; font-weight: 500; }
  .git-choice-help { display: block; overflow-wrap: anywhere; }
  .git-row { display: flex; flex-wrap: wrap; align-items: center; gap: calc(var(--spacing) * 2); margin-top: calc(var(--spacing) * 3); }
  .git-checking { margin: calc(var(--spacing) * 2) 0 0; }
  .git-confirm { width: 100%; }
  .git-refusal { margin: calc(var(--spacing) * 3) 0 0; overflow-wrap: anywhere; }
  .git-refusal p { margin: 0 0 calc(var(--spacing) * 1.5); }
  .git-paths { margin: 0 0 calc(var(--spacing) * 2); padding: 0; list-style: none; font-size: var(--panel-meta-size); }
  .git-paths li { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-box { margin-top: calc(var(--spacing) * 3); padding: calc(var(--spacing) * 2); border-radius: var(--radius-base); background: var(--color-row-hover); overflow-wrap: anywhere; }
  .git-box p { margin: 0; }
  @media (max-width: 767px) {
    .git-select { font-size: 1rem; }
    .git-first .btn { min-height: 2.75rem; }
  }
</style>
