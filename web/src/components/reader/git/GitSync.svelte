<script>
  // The Sync tab: the branch, then three groups that each move changes one way.
  // Project to branch (Push to repository), branch to project (Pull from repository)
  // and, for a repository with an origin, origin and the branch (Sync with
  // origin, a split button: to the branch, or to a review branch, after which
  // Open pull request appears). Each button opens its preview in place of the
  // tab. A button with nothing to move stays, disabled, with the reason under
  // it. A refused transfer is said under the action it belongs to, with the one
  // action that fixes it.
  import { since } from "../../../lib/dates.js";
  import { m } from "../../../lib/paraglide/messages.js";
  import Icon from "../../Icon.svelte";
  import IconButton from "../../IconButton.svelte";
  import GitList from "./GitList.svelte";
  import GitPreview from "./GitPreview.svelte";
  import GitSignInHelp from "./GitSignInHelp.svelte";

  let { connection, link, status, check = null, local = false, now = Date.now() } = $props();

  const running = $derived(link.busy);
  const busy = $derived(Boolean(running));
  const branch = $derived(status.branch || "");
  const reviewBranch = $derived(status.review_branch || "");
  const web = $derived(status.remote_web || "");
  const changes = $derived(status.local_changes ?? []);
  const dirty = $derived(local && changes.length > 0);
  const refusal = $derived(link.refusal);
  const project = $derived(check?.project ?? null);
  const plan = $derived(check?.branch ?? null);
  const rawOrigin = $derived(local ? null : (check?.origin ?? null));
  // Origin could not be reached after the first sync: the check then carries
  // an error in place of the comparison, and only Sync with origin is off.
  const originError = $derived(rawOrigin?.error ?? null);
  const origin = $derived(originError ? null : rawOrigin);
  const originMessage = $derived(originError ? String(originError.error || originError.message || originError.detail || m.common_desktop_app_failed()) : "");
  let signInDismissed = $state(false);
  $effect(() => { void originError; signInDismissed = false; });

  // Which preview is open, if one is.
  let previewing = $state("");
  let target = $state("branch");
  let menu = $state(false);

  // When the check last came in.
  let checkedAt = $state(0);
  $effect(() => { if (link.check) checkedAt = Date.now(); });
  const checked = $derived.by(() => {
    void now;
    return checkedAt ? since(new Date(checkedAt).toISOString()) : "";
  });

  // Why a button is off, or "" when it is on. It is said under the button.
  const reasons = $derived({
    pull: dirty ? m.gitactions_reason_dirty()
      : project && !project.versions_total && !project.files.length ? m.gitsync_up_to_date() : "",
    push: dirty ? m.gitactions_reason_dirty()
      : plan && !plan.files.length ? m.gitsync_up_to_date() : "",
    sync: originMessage ? originMessage : target === "branch" && origin?.upstream && !origin.incoming_total && !origin.outgoing_total ? m.gitsync_up_to_date() : "",
  });
  const syncTip = $derived(target === "review" ? m.gitactions_sync_review_tip() : m.gitactions_sync_tip());

  function confirmed(message) {
    const kind = previewing;
    previewing = "";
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
  const suggestionOn = (group) => refusal?.reason === "suggestion" && (group === "pull" ? ["pull", "pull-project"] : ["push", "push-project"]).includes(refusal.action);
</script>

{#snippet transfer(icon, label, busyLabel, name, tip, reason, onclick)}
  <button type="button" class="btn btn-sm git-transfer" disabled={busy || Boolean(reason)}
          data-tip={reason ? undefined : tip} onclick={onclick}>
    {#if running === name}<span class="spinner" aria-hidden="true"></span>{:else}<Icon name={icon} size={14} />{/if}
    <span>{running === name ? busyLabel : label}</span>
  </button>
  {#if reason && !dirty}<p class="panel-meta git-reason" role={name === "sync-origin" && originMessage ? "alert" : undefined}>{reason}</p>{/if}
{/snippet}

{#if previewing}
  <GitPreview kind={previewing} {check} {branch} {reviewBranch} {target} remoteWeb={web}
              onconfirm={confirmed} oncancel={() => (previewing = "")} />
{:else}
  <div class="git-sync">
    <p class="git-branch">
      <Icon name="git-branch" size={14} />
      <span class="git-branch-name" data-tip-wait="long" data-tip={branch}>{branch}</span>
    </p>

    {#if dirty}
      <div class="git-warning lp-text-warning" role="alert">
        <p><Icon name="triangle-alert" size={14} /> <span>{m.gitstatus_local_changes({ count: changes.length })}</span></p>
        <GitList files={changes} />
      </div>
    {/if}

    <section class="git-group" aria-label={m.gitactions_pull()}>
      {#if project && (project.versions_total || project.files.length)}
        <details class="git-details">
          <summary><span class="git-chev" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>{m.gitsync_project_ahead({ count: project.versions_total || project.files.length })}</summary>
          <GitList commits={project.versions} total={project.versions_total} sha={false} />
        </details>
      {/if}
      {@render transfer("arrow-down", m.gitactions_pull(), m.gitactions_pull_busy(), "pull-project", m.gitactions_pull_tip(), reasons.pull, () => (previewing = "pull"))}
      {#if suggestionOn("pull")}
        <p class="git-refusal lp-text-warning" role="alert">{m.gitweb_suggestion_refusal({ path: refusal.path || m.gitweb_a_file(), action: ACTION[refusal.action] })}</p>
      {/if}
    </section>

    <section class="git-group" aria-label={m.gitactions_push()}>
      {#if plan && plan.files.length}
        <details class="git-details">
          <summary><span class="git-chev" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>{m.gitsync_branch_files({ count: plan.files.length })}</summary>
          <GitList files={plan.files} />
        </details>
      {/if}
      {@render transfer("arrow-up", m.gitactions_push(), m.gitactions_push_busy(), "push-project", m.gitactions_push_tip(), reasons.push, () => (previewing = "push"))}
      {#if refusal?.reason === "changed"}
        <div class="git-refusal" role="alert">
          <p>{m.gitweb_changed_files()}</p>
          <ul class="git-paths">{#each refusal.paths as path (path)}<li data-tip-wait="long" data-tip={path}>{path}</li>{/each}</ul>
          <button type="button" class="btn btn-sm lp-control-brand" disabled={busy} onclick={() => (previewing = "pull")}>{m.gitsync_pull_first()}</button>
        </div>
      {:else if suggestionOn("push")}
        <p class="git-refusal lp-text-warning" role="alert">{m.gitweb_suggestion_refusal({ path: refusal.path || m.gitweb_a_file(), action: ACTION[refusal.action] })}</p>
      {/if}
    </section>

    {#if !local}
      <section class="git-group" aria-label={m.gitactions_sync()}>
        {#if origin?.upstream && (origin.incoming_total || origin.outgoing_total)}
          <details class="git-details">
            <summary><span class="git-chev" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>{m.gitsync_origin({ incoming: origin.incoming_total, outgoing: origin.outgoing_total })}</summary>
            {#if origin.incoming.length}
              <p class="panel-meta git-sub">{m.gitstatus_incoming()}</p>
              <GitList commits={origin.incoming} total={origin.incoming_total} remoteWeb={web} />
            {/if}
            {#if origin.outgoing.length}
              <p class="panel-meta git-sub">{m.gitstatus_outgoing()}</p>
              <GitList commits={origin.outgoing} total={origin.outgoing_total} remoteWeb={web} />
            {/if}
          </details>
        {:else if origin && !origin.upstream}
          <p class="panel-meta git-plain">{m.gitstatus_no_upstream()}</p>
        {/if}
        <div class="git-split">
          <div class="git-split-main">
            {@render transfer("arrow-up-down", m.gitactions_sync(), m.gitactions_sync_busy(), "sync-origin", syncTip, reasons.sync, () => (previewing = "sync"))}
          </div>
          <IconButton icon="chevron-down" size="btn-icon-sm" label={m.gitactions_sync_choose()} expanded={menu}
                      disabled={busy} onclick={() => (menu = !menu)} />
        </div>
        {#if originError?.reason === "auth" && !signInDismissed}
          <GitSignInHelp remote={status.url || ""} detail={originMessage} {busy}
                         onretry={() => connection.check()} ondismiss={() => (signInDismissed = true)} />
        {/if}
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
        {#if link.compareUrl}
          <a class="git-action git-pr" href={link.compareUrl} target="_blank" rel="noopener noreferrer">
            {m.gitactions_open_pull_request()}
          </a>
        {/if}
        {#if refusal?.reason === "review-moved"}
          <p class="git-refusal lp-text-warning" role="alert">{m.gitactions_review_moved({ review: reviewBranch })}</p>
        {/if}
      </section>
    {/if}

    {#if refusal?.reason === "dirty" && !dirty}
      <div class="git-refusal" role="alert">
        <p>{m.gitactions_dirty_refusal()}</p>
        <ul class="git-paths">{#each refusal.paths ?? [] as path (path)}<li data-tip-wait="long" data-tip={path}>{path}</li>{/each}</ul>
      </div>
    {:else if refusal?.reason === "first-sync"}
      <p class="git-refusal lp-text-warning" role="alert">{m.gitactions_first_sync_refusal()}</p>
    {/if}

    {#if checked}<p class="panel-meta git-checked">{link.busy === "check" ? m.gitstatus_checking() : m.gitsync_checked({ when: checked })}</p>{/if}
  </div>
{/if}

<style>
  .git-sync { display: grid; grid-template-columns: minmax(0, 1fr); }
  .git-branch { display: flex; align-items: center; gap: calc(var(--spacing) * 1.5); min-width: 0; margin: 0; font-family: var(--font-mono, monospace); }
  .git-branch-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-warning { margin-top: calc(var(--spacing) * 2); font-size: var(--panel-meta-size); }
  .git-warning p { margin: 0; display: flex; gap: calc(var(--spacing) * 1.5); align-items: flex-start; }
  .git-group { margin-top: calc(var(--spacing) * 3); padding-top: calc(var(--spacing) * 3); border-top: 1px solid var(--color-divider); }
  .git-details { margin-bottom: calc(var(--spacing) * 2); }
  .git-details summary { display: flex; align-items: center; gap: calc(var(--spacing) * 1.5); cursor: pointer; list-style: none; }
  .git-details summary::-webkit-details-marker { display: none; }
  .git-chev { flex: none; display: inline-flex; transition: transform .15s; }
  details[open] > summary .git-chev { transform: rotate(90deg); }
  .git-sub { margin: calc(var(--spacing) * 1.5) 0 0; }
  .git-plain { margin: 0 0 calc(var(--spacing) * 2); }
  .git-transfer { display: flex; align-items: center; justify-content: flex-start; gap: calc(var(--spacing) * 1.5); width: 100%; background: transparent; border: 1px solid var(--color-border); color: inherit; }
  .git-transfer:hover:not(:disabled) { background: var(--color-row-hover); }
  .git-transfer:disabled { opacity: .6; }
  .git-transfer .spinner { margin-right: 0; }
  .git-reason, .git-target { margin: calc(var(--spacing) * 1) 0 0; overflow-wrap: anywhere; }
  .git-checked { margin: calc(var(--spacing) * 4) 0 0; }
  .git-split { display: flex; align-items: flex-start; gap: calc(var(--spacing) * 1); }
  .git-split-main { flex: 1 1 0; min-width: 0; }
  .git-menu { display: grid; margin-top: calc(var(--spacing) * 1); padding: calc(var(--spacing) * 1); border-radius: var(--radius-base); background: var(--color-row-hover); }
  .git-action { display: inline-flex; align-items: center; gap: calc(var(--spacing) * 1.5); padding: .15rem .35rem; border: 0; border-radius: .25rem; background: none; color: var(--color-link); font: inherit; text-align: start; cursor: pointer; }
  .git-action:hover:not(:disabled) { background: var(--color-row-hover); }
  .git-pr { margin-top: calc(var(--spacing) * 2); justify-self: start; }
  .git-refusal { margin: calc(var(--spacing) * 2) 0 0; overflow-wrap: anywhere; }
  .git-refusal p { margin: 0 0 calc(var(--spacing) * 1.5); }
  .git-paths { margin: 0 0 calc(var(--spacing) * 2); padding: 0; list-style: none; font-size: var(--panel-meta-size); }
  .git-paths li { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  a { color: var(--color-link); }
  @media (max-width: 767px) {
    .git-action { min-height: 2.75rem; }
    .git-sync .btn { min-height: 2.75rem; }
  }
</style>
