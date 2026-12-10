<script>
  // The three transfers, each one way: Pull from project (project to branch),
  // Push to project (branch to project), and, for a repository with an origin,
  // Sync with origin (a split button: to the branch, or to a review branch,
  // after which Open pull request appears). Each opens its preview first. A
  // button that cannot run says why in its tooltip. A refused transfer is
  // said here with the one action that fixes it.
  import { m } from "../../../lib/paraglide/messages.js";
  import Icon from "../../Icon.svelte";
  import IconButton from "../../IconButton.svelte";
  import GitPreview from "./GitPreview.svelte";

  let { connection, link, status, check = null, local = false, merging = false } = $props();

  const busy = $derived(Boolean(link.busy));
  const branch = $derived(status.branch || "");
  const reviewBranch = $derived(status.review_branch || "");
  const dirty = $derived(local && (status.local_changes?.length ?? 0) > 0);
  const refusal = $derived(link.refusal);

  let previewing = $state(false);
  let kind = $state("pull");
  let target = $state("branch");
  let menu = $state(false);

  function preview(next) {
    kind = next;
    previewing = true;
  }

  // Why a button is off, or "" when it is on. The tooltip shows this in place
  // of the git equivalent.
  const reasons = $derived({
    pull: merging ? m.gitactions_reason_merging()
      : dirty ? m.gitactions_reason_dirty()
      : check?.project && !check.project.versions_total && !check.project.files.length ? m.gitactions_reason_pull_nothing() : "",
    push: merging ? m.gitactions_reason_merging()
      : dirty ? m.gitactions_reason_dirty()
      : check?.branch && !check.branch.files.length ? m.gitactions_reason_push_nothing() : "",
    sync: merging ? m.gitactions_reason_merging() : "",
  });

  const syncTip = $derived(target === "review" ? m.gitactions_sync_review_tip() : m.gitactions_sync_tip());

  function confirmed(message) {
    if (kind === "pull") return connection.pullProject();
    if (kind === "push") return connection.pushProject(message);
    return connection.syncOrigin(target);
  }

  // What a refused transfer is called in the sentence about a pending suggestion.
  const ACTION = {
    pull: m.gitweb_action_pull(), "pull-project": m.gitweb_action_pull(),
    push: m.gitweb_action_push(), "push-project": m.gitweb_action_push(),
    "sync-origin": m.gitweb_action_sync(),
  };
</script>

<div class="git-actions">
  <div class="git-row">
    <button type="button" class="btn btn-sm lp-control-tonal-brand git-transfer" disabled={busy || Boolean(reasons.pull)}
            data-tip={reasons.pull || m.gitactions_pull_tip()} onclick={() => preview("pull")}>
      <Icon name="arrow-down" size={14} />
      {link.busy === "pull-project" ? m.gitactions_pull_busy() : m.gitactions_pull()}
    </button>
    <button type="button" class="btn btn-sm lp-control-tonal-brand git-transfer" disabled={busy || Boolean(reasons.push)}
            data-tip={reasons.push || m.gitactions_push_tip()} onclick={() => preview("push")}>
      <Icon name="arrow-up" size={14} />
      {link.busy === "push-project" ? m.gitactions_push_busy() : m.gitactions_push()}
    </button>
  </div>

  {#if !local}
    <div class="git-row git-split">
      <button type="button" class="btn btn-sm lp-control-tonal-brand git-transfer" disabled={busy || Boolean(reasons.sync)}
              data-tip={reasons.sync || syncTip} onclick={() => preview("sync")}>
        <Icon name="arrow-up-down" size={14} />
        {link.busy === "sync-origin" ? m.gitactions_sync_busy() : m.gitactions_sync()}
      </button>
      <IconButton icon="chevron-down" size="btn-icon-sm" label={m.gitactions_sync_choose()} expanded={menu}
                  disabled={busy} onclick={() => (menu = !menu)} />
      {#if link.compareUrl}
        <a class="btn btn-sm lp-control-tonal-brand git-transfer" href={link.compareUrl} target="_blank" rel="noopener noreferrer">
          {m.gitactions_open_pull_request()}
        </a>
      {/if}
    </div>
    {#if menu}
      <div class="git-menu" role="menu">
        <button type="button" role="menuitemradio" aria-checked={target === "branch"} class="git-action"
                onclick={() => { target = "branch"; menu = false; }}>
          {#if target === "branch"}<Icon name="check" size={14} />{/if}{m.gitactions_to_branch({ branch })}
        </button>
        <button type="button" role="menuitemradio" aria-checked={target === "review"} class="git-action"
                data-tip={reviewBranch} onclick={() => { target = "review"; menu = false; }}>
          {#if target === "review"}<Icon name="check" size={14} />{/if}{m.gitactions_to_review()}
        </button>
      </div>
    {:else}
      <p class="panel-meta git-target">
        {target === "review" ? m.gitactions_target_review({ review: reviewBranch }) : m.gitactions_target_branch({ branch })}
      </p>
    {/if}
  {/if}

  {#if refusal?.reason === "changed"}
    <div class="git-box" role="alert">
      <p>{m.gitweb_changed_files()}</p>
      <ul class="git-list">{#each refusal.paths as path (path)}<li>{path}</li>{/each}</ul>
      <p>{m.gitactions_pull_first()}</p>
      <div class="git-row">
        <button type="button" class="btn btn-sm lp-control-brand" disabled={busy} onclick={() => preview("pull")}>{m.gitactions_pull()}</button>
      </div>
    </div>
  {:else if refusal?.reason === "dirty"}
    <div class="git-box" role="alert">
      <p>{m.gitactions_dirty_refusal()}</p>
      <ul class="git-list">{#each refusal.paths ?? [] as path (path)}<li>{path}</li>{/each}</ul>
    </div>
  {:else if refusal?.reason === "suggestion"}
    <div class="git-box" role="alert">
      <p>{m.gitweb_suggestion_refusal({ path: refusal.path || m.gitweb_a_file(), action: ACTION[refusal.action] ?? m.gitweb_action_push() })}</p>
    </div>
  {:else if refusal?.reason === "first-sync"}
    <div class="git-box" role="alert"><p>{m.gitactions_first_sync_refusal()}</p></div>
  {:else if refusal?.reason === "review-moved"}
    <div class="git-box" role="alert">
      <p>{m.gitactions_review_moved({ review: reviewBranch })}</p>
    </div>
  {/if}
</div>

<GitPreview bind:open={previewing} {kind} {check} {branch} {reviewBranch} {target} remoteWeb={status.remote_web || ""} onconfirm={confirmed} />

<style>
  .git-actions { display: grid; grid-template-columns: minmax(0, 1fr); }
  .git-row { display: flex; flex-wrap: wrap; align-items: center; gap: calc(var(--spacing) * 2); margin-top: calc(var(--spacing) * 2); }
  .git-split { gap: calc(var(--spacing) * 1); }
  .git-transfer { display: inline-flex; align-items: center; gap: calc(var(--spacing) * 1.5); }
  .git-target { margin: calc(var(--spacing) * 1) 0 0; overflow-wrap: anywhere; }
  .git-menu { display: grid; margin-top: calc(var(--spacing) * 1); padding: calc(var(--spacing) * 1); border-radius: var(--radius-base); background: var(--color-row-hover); }
  .git-action { display: inline-flex; align-items: center; gap: calc(var(--spacing) * 1.5); padding: .15rem .35rem; border: 0; border-radius: .25rem; background: none; color: var(--color-link); font: inherit; text-align: start; cursor: pointer; }
  .git-action:hover:not(:disabled) { background: var(--color-row-hover); }
  .git-box { margin-top: calc(var(--spacing) * 3); padding: calc(var(--spacing) * 2); border-radius: var(--radius-base); background: var(--color-row-hover); overflow-wrap: anywhere; }
  .git-box p { margin: 0 0 calc(var(--spacing) * 1.5); }
  .git-box p:last-child { margin-bottom: 0; }
  .git-list { margin: 0 0 calc(var(--spacing) * 1.5); padding-inline-start: calc(var(--spacing) * 4); font-size: var(--panel-meta-size); }
  @media (max-width: 767px) {
    .git-action { min-height: 2.75rem; }
    .git-actions .btn { min-height: 2.75rem; }
  }
</style>
