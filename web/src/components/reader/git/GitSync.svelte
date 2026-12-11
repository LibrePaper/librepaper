<script>
  // The Sync tab: the branch, then the groups that have something to move, one
  // way each. Push to repository lists the project's versions and the files they
  // change, and brings them into the branch. Pull from repository lists the
  // branch's committed files under a version name, and sends them to the project.
  // For a repository with an origin, Sync with origin lists the incoming and
  // outgoing commits, and merges and pushes them (a split button: to the branch,
  // or to a review branch, after which Open pull request appears). A group with
  // nothing to move is not shown. When nothing in the comparison moves, the tab
  // says Up to date. A group stays while its comparison is missing, and when a
  // transfer is refused, the repository is dirty, or origin cannot be reached,
  // with the reason under its button. A refused transfer is said under the action
  // it belongs to, with the one action that fixes it.
  import { since } from "../../../lib/dates.js";
  import { m } from "../../../lib/paraglide/messages.js";
  import Icon from "../../Icon.svelte";
  import IconButton from "../../IconButton.svelte";
  import GitList from "./GitList.svelte";
  import GitSignInHelp from "./GitSignInHelp.svelte";

  // The sync target and the version name belong to GitWeb, so they survive a
  // tab switch. versionEdited is set once the person types in the name.
  let {
    connection, link, status, check = null, local = false, now = Date.now(),
    target = $bindable("branch"), versionName = $bindable(""), versionEdited = $bindable(false),
  } = $props();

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

  // The version name follows the branch's commit summary until the person types
  // their own. A check without a comparison leaves it as it is.
  $effect(() => {
    if (plan && !versionEdited) versionName = plan.message ?? "";
  });

  // A transfer that fails is not a success: the editor's run reports it in last.
  async function sendVersion() {
    await connection.pushProject(versionName.trim());
    if (link.last?.ok && link.last.action === "push-project") versionEdited = false;
  }

  let menu = $state(false);

  // When the comparison came in, kept by the connection. A failed run (a problem is set) is not shown as
  // the last check, so the line is left out until a check succeeds.
  const checked = $derived.by(() => {
    void now;
    return link.checkedAt ? since(new Date(link.checkedAt).toISOString()) : "";
  });
  const checkFailed = $derived(Boolean(link.problem) || Boolean(originError));

  // What a refused transfer is called in the sentence about a pending suggestion.
  const ACTION = {
    pull: m.gitweb_action_pull(), "pull-project": m.gitweb_action_pull(),
    push: m.gitweb_action_push(), "push-project": m.gitweb_action_push(),
    "sync-origin": m.gitweb_action_sync(),
  };
  const suggestionOn = (group) => refusal?.reason === "suggestion" && (group === "pull" ? ["pull", "pull-project"] : ["push", "push-project"]).includes(refusal.action);

  // What each direction has to move. A group is shown only when it has
  // something, or when it needs saying: the comparison is missing, the repository
  // is dirty, a transfer is refused, or origin is in a state to report.
  const projectMoves = $derived(Boolean(project && (project.versions_total || project.files.length)));
  const planMoves = $derived(Boolean(plan?.files.length));
  const originMoves = $derived(Boolean(origin && (origin.incoming_total || origin.outgoing_total)));
  // Before the first comparison every direction waits with its reason; once a
  // comparison is in, a direction with nothing to say is left out.
  const pullShown = $derived(dirty || !check || projectMoves || suggestionOn("pull"));
  const pullButton = $derived(dirty || !check || projectMoves);
  const pushButton = $derived(dirty || !check || planMoves);
  const pushShown = $derived(dirty || !check || planMoves || refusal?.reason === "changed" || suggestionOn("push"));
  const syncShown = $derived(!local && (!check || Boolean(originError) || (origin && !origin.upstream) || originMoves || refusal?.reason === "review-moved"));
  // Nothing moves and nothing needs saying: the tab shows one Up to date line.
  const upToDate = $derived(Boolean(check) && !dirty && !refusal && !pullShown && !pushShown && !syncShown);
  // The first check, with no comparison yet, shows only that it is running.
  const checkingFirst = $derived(!check && link.busy === "check");

  // Why a button is off, or "" when it is on. It is said under the button.
  // Nothing is sent or fetched without the comparison behind it.
  const waiting = $derived(link.busy === "check" ? m.gitstatus_checking() : m.gitsync_check_needed());
  const reasons = $derived({
    pull: dirty ? m.gitactions_reason_dirty() : !project ? waiting : "",
    push: dirty ? m.gitactions_reason_dirty()
      : !plan ? waiting
      : !versionName.trim() ? m.gitsync_name_needed() : "",
    sync: originMessage ? originMessage : !origin ? waiting : "",
  });
  const syncTip = $derived(target === "review" ? m.gitactions_sync_review_tip() : m.gitactions_sync_tip());

</script>

{#snippet head(icon, label, count)}
  <p class="git-head"><span class="git-head-icon"><Icon name={icon} size={14} /></span><span>{label}</span>{#if count !== undefined}<span class="panel-meta git-count">{count}</span>{/if}</p>
{/snippet}

{#snippet transfer(icon, label, busyLabel, name, tip, reason, onclick)}
  <button type="button" class="btn btn-sm lp-control-tonal-brand git-transfer" disabled={busy || Boolean(reason)}
          data-tip={reason ? undefined : tip} onclick={onclick}>
    {#if running === name}<span class="spinner" aria-hidden="true"></span>{:else}<Icon name={icon} size={14} />{/if}
    <span>{running === name ? busyLabel : label}</span>
  </button>
  {#if reason && !dirty}<p class="panel-meta git-reason" role={name === "sync-origin" && originMessage ? "alert" : undefined}>{reason}</p>{/if}
{/snippet}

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

  {#if checkingFirst}
    <p class="panel-meta git-plain">{m.gitsync_checking_changes()}</p>
  {:else}
    {#if pullShown}
      <section class="git-group" aria-label={m.gitactions_pull()}>
        {@render head("arrow-up", m.gitsync_outgoing(), project ? project.files.length : undefined)}
        {#if project}
          {#if project.versions_total}
            {#if project.versions_total > 1}<p class="panel-meta git-sub">{m.gitsync_versions_label({ count: project.versions_total })}</p>{/if}
            <GitList commits={project.versions} total={project.versions_total} sha={false} limit={5} />
          {/if}
          <GitList files={project.files} limit={5} />
        {/if}
        {#if pullButton}
          {@render transfer("arrow-up", m.gitactions_pull(), m.gitactions_pull_busy(), "pull-project", m.gitactions_pull_tip(), reasons.pull, () => connection.pullProject())}
        {/if}
        {#if suggestionOn("pull")}
          <p class="git-refusal lp-text-warning" role="alert">{m.gitweb_suggestion_refusal({ path: refusal.path || m.gitweb_a_file(), action: ACTION[refusal.action] })}</p>
        {/if}
      </section>
    {/if}

    {#if pushShown}
      <section class="git-group" aria-label={m.gitactions_push()}>
        {@render head("arrow-down", m.gitsync_incoming(), plan ? plan.files.length : undefined)}
        {#if plan?.files.length}
          <GitList files={plan.files} limit={5} />
          <input id="git-version-name" class="input git-version" type="text" autocomplete="off"
                 placeholder={m.gitsync_version_name()} aria-label={m.gitsync_version_name()}
                 bind:value={versionName} oninput={() => (versionEdited = true)} />
          {#if plan.author}<p class="panel-meta git-author">{m.gitpreview_author({ author: plan.author })}</p>{/if}
        {/if}
        {#if pushButton}
          {@render transfer("arrow-down", m.gitactions_push(), m.gitactions_push_busy(), "push-project", m.gitactions_push_tip(), reasons.push, sendVersion)}
        {/if}
        {#if refusal?.reason === "changed"}
          <div class="git-refusal" role="alert">
            <p>{m.gitweb_changed_files()}</p>
            <ul class="git-paths">{#each refusal.paths as path (path)}<li data-tip-wait="long" data-tip={path}>{path}</li>{/each}</ul>
            <button type="button" class="btn btn-sm lp-control-brand" disabled={busy || !project} onclick={() => connection.pullProject()}>{m.gitsync_pull_first()}</button>
          </div>
        {:else if suggestionOn("push")}
          <p class="git-refusal lp-text-warning" role="alert">{m.gitweb_suggestion_refusal({ path: refusal.path || m.gitweb_a_file(), action: ACTION[refusal.action] })}</p>
        {/if}
      </section>
    {/if}

    {#if syncShown}
      <section class="git-group" aria-label={m.gitactions_sync()}>
        {@render head("arrow-up-down", m.gitsync_origin_heading(), origin ? (origin.incoming_total ?? 0) + (origin.outgoing_total ?? 0) : undefined)}
        {#if origin && !origin.upstream}
          <p class="panel-meta git-plain">{m.gitstatus_no_upstream()}</p>
        {:else if origin?.upstream && (origin.incoming.length || origin.outgoing.length)}
          {#if origin.incoming.length}
            <p class="panel-meta git-sub">{m.gitstatus_incoming()}</p>
            <GitList commits={origin.incoming} total={origin.incoming_total} remoteWeb={web} limit={5} />
          {/if}
          {#if origin.outgoing.length}
            <p class="panel-meta git-sub">{m.gitstatus_outgoing()}</p>
            <GitList commits={origin.outgoing} total={origin.outgoing_total} remoteWeb={web} limit={5} />
          {/if}
        {/if}
        <div class="git-split">
          <div class="git-split-main">
            {@render transfer("arrow-up-down", m.gitactions_sync(), m.gitactions_sync_busy(), "sync-origin", syncTip, reasons.sync, () => connection.syncOrigin(target))}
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

    {#if upToDate}
      <div class="git-uptodate" role="status">
        <p><span class="git-ok"><Icon name="check" size={14} /></span><span>{m.gitsync_up_to_date()}</span></p>
      </div>
    {/if}
  {/if}

  {#if refusal?.reason === "dirty" && !dirty}
    <div class="git-refusal" role="alert">
      <p>{m.gitactions_dirty_refusal()}</p>
      <ul class="git-paths">{#each refusal.paths ?? [] as path (path)}<li data-tip-wait="long" data-tip={path}>{path}</li>{/each}</ul>
    </div>
  {:else if refusal?.reason === "first-sync"}
    <p class="git-refusal lp-text-warning" role="alert">{m.gitactions_first_sync_refusal()}</p>
  {/if}

  {#if checked && !checkFailed}<p class="panel-meta git-checked">{m.gitsync_last_checked({ when: checked })}</p>{/if}
</div>

<style>
  .git-sync { display: grid; grid-template-columns: minmax(0, 1fr); }
  .git-branch { display: flex; align-items: center; gap: calc(var(--spacing) * 1.5); min-width: 0; margin: 0; font-family: var(--font-mono, monospace); }
  .git-branch-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-warning { margin-top: calc(var(--spacing) * 2); font-size: var(--panel-meta-size); }
  .git-warning p { margin: 0; display: flex; gap: calc(var(--spacing) * 1.5); align-items: flex-start; }
  .git-group { padding-block: calc(var(--spacing) * 3); border-top: 1px solid var(--color-divider); }
  .git-head { display: flex; align-items: center; gap: calc(var(--spacing) * 1.5); min-width: 0; margin: 0 0 calc(var(--spacing) * 1); font-weight: 500; }
  .git-head-icon { display: inline-flex; flex: none; color: var(--panel-muted); }
  .git-count { margin-inline-start: auto; }
  .git-version { margin-top: calc(var(--spacing) * 2); }
  .git-author { margin: calc(var(--spacing) * 1.5) 0 0; overflow-wrap: anywhere; }
  .git-sub { margin: calc(var(--spacing) * 1.5) 0 0; }
  .git-plain { margin: calc(var(--spacing) * 2) 0 0; }
  .git-transfer { display: flex; align-items: center; justify-content: flex-start; gap: calc(var(--spacing) * 1.5); width: 100%; margin-top: calc(var(--spacing) * 2); }
  .git-transfer .spinner { margin-right: 0; }
  .git-reason, .git-target { margin: calc(var(--spacing) * 1) 0 0; overflow-wrap: anywhere; }
  .git-uptodate { display: flex; justify-content: center; padding-block: calc(var(--spacing) * 3); }
  .git-uptodate p { display: flex; align-items: center; gap: calc(var(--spacing) * 1.5); margin: 0; }
  .git-ok { display: inline-flex; color: var(--color-success-text); }
  .git-checked { margin: calc(var(--spacing) * 2) 0 0; }
  /* The top margin sits on the row, so the button and the chevron share it. */
  .git-split { display: flex; align-items: center; gap: calc(var(--spacing) * 1); margin-top: calc(var(--spacing) * 2); }
  .git-split-main { flex: 1 1 0; min-width: 0; }
  .git-split-main .git-transfer { margin-top: 0; }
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
    .git-version { min-height: 2.75rem; }
  }
</style>
