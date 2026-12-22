<script>
  // The work area of the Git panel: two sections, Incoming changes first, then Outgoing changes.
  // Incoming is what the project would receive: Pull brings it in as one named
  // version. Outgoing is what the repository would receive: Push sends the
  // project's versions to it. Each section’s button follows the files, and
  // a disabled reason is said under the section's list. For a remote, the
  // comparison already includes origin's commits and files, and Push goes all
  // the way to the host. Its chevron pushes to a review branch instead, after
  // which Open pull request appears. A section shows only when it has something,
  // or when it needs saying. When nothing moves in either, the tab says Up to
  // date, with both buttons disabled. A refused transfer is said under the
  // section it belongs to, with the one action that fixes it. A file row shows
  // its changes in the editor area, through onfile.
  import { onDestroy } from "svelte";
  import { m } from "../../../lib/paraglide/messages.js";
  import { repositoryIdentity } from "../../../lib/git-url.js";
  import { gitMoves } from "../../../lib/reader/git-moves.js";
  import Icon from "../../Icon.svelte";
  import IconButton from "../../IconButton.svelte";
  import SyncPull from "../SyncPull.svelte";
  import GitList from "./GitList.svelte";
  import GitSignInHelp from "./GitSignInHelp.svelte";
  import Modal from "../../Modal.svelte";

  // The sync target and the version name belong to GitWeb, so they survive a
  // tab switch. versionEdited is set once the person types in the name.
  let {
    connection, link, status, check = null, local = false, now = Date.now(), onfile = null,
    target = $bindable("branch"), versionName = $bindable(""), versionEdited = $bindable(false),
    pendingTransfer = $bindable(null),
  } = $props();

  const busy = $derived(Boolean(link.busy));
  const reviewBranch = $derived(status.review_branch || "");
  const repository = $derived(repositoryIdentity(status).name);
  const branch = $derived(status.branch || "");
  const web = $derived(status.remote_web || "");
  const changes = $derived(status.local_changes ?? []);
  const dirty = $derived(local && changes.length > 0);
  const refusal = $derived(link.refusal);
  const project = $derived(check?.project ?? null);
  const plan = $derived(check?.branch ?? null);
  const reviewed = $derived(Boolean(check?.review_token));
  const rawOrigin = $derived(local ? null : (check?.origin ?? null));
  // Origin could not be reached after the first sync: the check then carries
  // an error in place of the comparison, and both buttons say why.
  const originError = $derived(rawOrigin?.error ?? null);
  const origin = $derived(originError ? null : rawOrigin);
  const originMessage = $derived(originError ? String(originError.error || originError.message || originError.detail || m.common_desktop_app_failed()) : "");
  const moves = $derived(check ? connection.review?.moves ?? gitMoves(check, local) : { known: false, incoming: [], outgoing: [] });
  let signInDismissed = $state(false);
  $effect(() => { void originError; signInDismissed = false; });

  // The version name follows the commit summary until the person types their own:
  // the branch's summary, else the subject of origin's newest incoming commit. A
  // check without a comparison leaves it as it is.
  $effect(() => {
    if ((plan || origin) && !versionEdited) versionName = plan?.message || origin?.incoming?.[0]?.subject || "";
  });

  // A transfer that fails is not a success: the editor's run reports it in last.
  async function pullFromRepository(deletionPaths) {
    await connection.pullRepository(versionName.trim(), deletionPaths);
    if (link.last?.ok && link.last.action === "to-project") versionEdited = false;
  }

  // A local folder always pushes to its branch; a remote takes the target the menu picked.
  const pushTarget = $derived(local ? "branch" : target);
  const pushToRepository = (deletionPaths) => connection.pushRepository(pushTarget, deletionPaths);
  // Each tooltip names the repository and branch the changes go between.
  const pullTip = $derived(m.gitsync_pull_tip({ repository, branch }));
  const pushTip = $derived(pushTarget === "review"
    ? m.gitsync_push_review_tip({ review: reviewBranch, repository })
    : m.gitsync_push_tip({ repository, branch }));

  let showCommits = $state(false);
  let menu = $state(false);
  onDestroy(() => { pendingTransfer = null; });
  const repositoryKey = $derived(JSON.stringify([status.path, status.clone_path, status.url, status.branch]));

  function validReview(review, key, destination) {
    return check === review && repositoryKey === key && pushTarget === destination && !busy && !status.merging;
  }

  /** @param {string} path @param {"incoming" | "outgoing"} side */
  function openFile(path, side) {
    if (!reviewed || busy) return;
    const review = check;
    const key = repositoryKey;
    const destination = pushTarget;
    const incoming = side === "incoming";
    onfile?.({
      path,
      says: incoming ? m.gitfileworkspace_says_incoming({ path }) : m.gitfileworkspace_says_outgoing({ path }),
      oldLabel: incoming ? m.gitfileworkspace_project() : m.gitfileworkspace_repository(),
      newLabel: incoming ? m.gitfileworkspace_repository() : m.gitfileworkspace_project(),
      valid: () => validReview(review, key, destination),
      read: () => connection.readFile(path, side, review.review_token),
    });
  }

  $effect(() => {
    if (pendingTransfer && !validReview(pendingTransfer.review, pendingTransfer.key, pendingTransfer.destination)) {
      pendingTransfer = null;
    }
  });

  /** @param {"incoming" | "outgoing"} side */
  function requestTransfer(side) {
    if (!reviewed || busy || reasons[side]) return;
    const deletionPaths = moves[side].filter((file) => file.change === "deleted").map((file) => file.path);
    const transfer = { side, deletionPaths, review: check, key: repositoryKey, destination: pushTarget };
    if (deletionPaths.length) pendingTransfer = transfer;
    else confirmTransfer(transfer);
  }

  function confirmTransfer(transfer) {
    pendingTransfer = null;
    if (!validReview(transfer.review, transfer.key, transfer.destination) || reasons[transfer.side]) return;
    if (transfer.side === "incoming") void pullFromRepository(transfer.deletionPaths);
    else void pushToRepository(transfer.deletionPaths);
  }

  // What a refused transfer is called in the sentence about a pending suggestion.
  const ACTION = {
    "to-repository": m.gitweb_action_pull(), "to-project": m.gitweb_action_push(),
    pull: m.gitweb_action_pull(), "pull-project": m.gitweb_action_pull(),
    push: m.gitweb_action_push(), "push-project": m.gitweb_action_push(),
  };
  // Incoming is a pull into the project; outgoing is a push to the repository.
  const suggestionOn = (side) => refusal?.reason === "suggestion"
    && (side === "incoming" ? ["push", "push-project", "to-project"] : ["pull", "pull-project", "to-repository"]).includes(refusal.action);

  // Each section is shown when it has something, or when it needs saying: the
  // comparison is missing, the repository is dirty, origin cannot be reached, or
  // a transfer is refused. Before the first comparison both wait with their reason.
  const incomingShown = $derived(dirty || !check || moves.incoming.length > 0 || Boolean(origin?.incoming_total) || Boolean(originError)
    || refusal?.reason === "changed" || suggestionOn("incoming"));
  const outgoingShown = $derived(dirty || !check || moves.outgoing.length > 0 || Boolean(origin?.outgoing_total) || Boolean(originError)
    || suggestionOn("outgoing") || refusal?.reason === "review-moved" || Boolean(link.compareUrl) || Boolean(origin && !origin.upstream));
  // A local folder's button shows only when there is something to move, or the comparison is missing.
  const incomingButton = $derived(dirty || !check || moves.incoming.length > 0 || Boolean(originError));
  const outgoingButton = $derived(!local || dirty || !check || moves.outgoing.length > 0);
  // Nothing moves and nothing needs saying: the tab shows one Up to date status, with both buttons off.
  const upToDate = $derived(moves.known && !originError && !dirty && !refusal && !incomingShown && !outgoingShown);
  // The first check, with no comparison yet, shows only that it is running.
  const checkingFirst = $derived(!check && link.busy === "check");

  // Why a button is off, or "" when it is on. It is said under the section's list.
  // Nothing is sent or fetched without the comparison behind it.
  const waiting = $derived(link.busy === "check" ? m.gitstatus_checking() : m.gitsync_check_needed());
  const reasons = $derived({
    incoming: dirty ? m.gitactions_reason_dirty()
      : originMessage ? originMessage
      : !reviewed || !plan ? waiting
      : !versionName.trim() ? m.gitsync_name_needed() : "",
    outgoing: dirty ? m.gitactions_reason_dirty()
      : originMessage ? originMessage
      : !reviewed || !project ? waiting : "",
  });
</script>

{#snippet head(label, count)}
  <span>{label}</span>{#if count !== undefined}<span class="panel-meta git-count">{count}</span>{/if}
{/snippet}

{#snippet transfer(icon, label, busyLabel, name, tip, reason, onclick)}
  <button type="button" class="btn btn-sm lp-control-tonal-brand" disabled={busy || Boolean(reason)}
          data-tip={reason ? undefined : tip} onclick={onclick}>
    {#if link.busy === name}<span class="spinner" aria-hidden="true"></span>{:else}<Icon name={icon} size={14} />{/if}
    <span>{link.busy === name ? busyLabel : label}</span>
  </button>
{/snippet}

{#snippet reasonLine(reason)}
  {#if reason && !dirty && reason !== originMessage}<p class="panel-meta git-reason">{reason}</p>{/if}
{/snippet}

<div class="git-sync">
  {#if dirty}
    <div class="git-warning lp-text-warning" role="alert">
      <p><Icon name="triangle-alert" size={14} /> <span>{m.gitstatus_local_changes({ count: changes.length })}</span></p>
      <GitList files={changes} />
    </div>
  {/if}

  {#if originMessage}
    <div class="git-refusal" role="alert">
      <p>{originMessage}</p>
    </div>
    {#if originError?.reason === "auth" && !signInDismissed}
      <GitSignInHelp remote={status.url || ""} detail={originMessage} {busy}
                     onretry={() => connection.check()} ondismiss={() => (signInDismissed = true)} />
    {/if}
  {/if}

  {#if checkingFirst}
    <p class="panel-meta git-plain">{m.gitsync_checking_changes()}</p>
  {:else}
    {#if incomingShown}
      <section class="git-group" aria-label={m.sync_changed_git()}>
        <div class="git-head">
          {@render head(m.sync_changed_git(), moves.known ? moves.incoming.length : undefined)}
          {#if origin?.upstream && origin.incoming.length}
            <button class="git-action panel-meta" aria-expanded={showCommits} onclick={() => showCommits = !showCommits}>
              {origin.incoming[0].short}<Icon name={showCommits ? "chevron-up" : "chevron-down"} size={14} />
            </button>
          {/if}
        </div>
        {#if showCommits && origin?.upstream && origin.incoming.length}
          <GitList commits={origin.incoming} total={origin.incoming_total} remoteWeb={web} limit={3} />
        {/if}
        <GitList files={moves.incoming} limit={5} onopen={onfile && reviewed && !busy ? (path) => openFile(path, "incoming") : null} />
        {#if incomingButton}
          <SyncPull label={moves.incoming.length ? m.sync_pull_count({count:moves.incoming.length}) : m.gitsync_pull()}
            tip={pullTip} bind:versionName onedit={() => versionEdited = true}
            disabled={busy || Boolean(reasons.incoming)} onclick={() => requestTransfer("incoming")} />
        {/if}
        {@render reasonLine(reasons.incoming)}
        {#if refusal?.reason === "changed"}
          <div class="git-refusal" role="alert">
            <p>{m.gitweb_changed_files()}</p>
            <ul class="git-paths">{#each refusal.paths as path (path)}<li data-tip-wait="long" data-tip={path}>{path}</li>{/each}</ul>
            <button type="button" class="btn btn-sm lp-control-brand" disabled={busy || Boolean(reasons.outgoing)} data-tip={reasons.outgoing || undefined} onclick={() => requestTransfer("outgoing")}>{m.gitsync_pull_first()}</button>
          </div>
        {:else if suggestionOn("incoming")}
          <p class="git-refusal lp-text-warning" role="alert">{m.gitweb_suggestion_refusal({ path: refusal.path || m.gitweb_a_file(), action: ACTION[refusal.action] })}</p>
        {/if}
      </section>
    {/if}

    {#if outgoingShown}
      <section class="git-group" aria-label={m.sync_changed_project()}>
        <div class="git-head">
          {@render head(m.sync_changed_project(), moves.known ? moves.outgoing.length : undefined)}
        </div>
        {#if project?.versions_total}
          {#if project.versions_total > 1}<p class="panel-meta git-sub">{m.gitsync_versions_label({ count: project.versions_total })}</p>{/if}
          <GitList commits={project.versions} total={project.versions_total} sha={false} limit={5} />
        {/if}
        {#if origin?.upstream && origin.outgoing.length}
          <GitList commits={origin.outgoing} total={origin.outgoing_total} remoteWeb={web} limit={5} />
        {/if}
        <GitList files={moves.outgoing} limit={5} onopen={onfile && reviewed && !busy ? (path) => openFile(path, "outgoing") : null} />
        {#if origin && !origin.upstream}
          <p class="panel-meta git-plain">{m.gitstatus_no_upstream()}</p>
        {/if}
          {#if local}
            {#if outgoingButton}
              <div class="git-actions">
                {@render transfer("arrow-up", moves.outgoing.length ? m.sync_push_git({count: moves.outgoing.length}) : m.gitsync_push(), m.gitactions_pull_busy(), "to-repository", pushTip, reasons.outgoing, () => requestTransfer("outgoing"))}
              </div>
            {/if}
          {:else}
            <div class="git-actions">
              {@render transfer("arrow-up", moves.outgoing.length ? m.sync_push_git({count: moves.outgoing.length}) : m.gitsync_push(), m.gitactions_pull_busy(), "to-repository", pushTip, reasons.outgoing, () => requestTransfer("outgoing"))}
              <IconButton icon="chevron-down" size="btn-icon-sm" label={m.gitactions_sync_choose()} expanded={menu}
                          disabled={busy} onclick={() => (menu = !menu)} />
            </div>
          {/if}
        {@render reasonLine(reasons.outgoing)}
        {#if !local}
          {#if menu}
            <div class="git-menu" role="menu">
              <button type="button" role="menuitemradio" aria-checked={target === "branch"} class="git-action"
                      onclick={() => { target = "branch"; menu = false; }}>
                {#if target === "branch"}<Icon name="check" size={14} />{/if}{m.gitactions_to_branch({ branch: status.branch || "" })}
              </button>
              <button type="button" role="menuitemradio" aria-checked={target === "review"} class="git-action"
                      data-tip={reviewBranch} onclick={() => { target = "review"; menu = false; }}>
                {#if target === "review"}<Icon name="check" size={14} />{/if}{m.gitactions_to_review()}
              </button>
            </div>
          {:else}
            <p class="panel-meta git-target">
              {target === "review" ? m.gitactions_target_review({ review: reviewBranch }) : m.gitactions_target_branch({ branch: status.branch || "" })}
            </p>
          {/if}
          {#if link.compareUrl}
            <a class="git-action git-pr" href={link.compareUrl} target="_blank" rel="noopener noreferrer">
              {m.gitactions_open_pull_request()}
            </a>
          {/if}
        {/if}
        {#if refusal?.reason === "review-moved"}
          <p class="git-refusal lp-text-warning" role="alert">{m.gitactions_review_moved({ review: reviewBranch })}</p>
        {:else if suggestionOn("outgoing")}
          <p class="git-refusal lp-text-warning" role="alert">{m.gitweb_suggestion_refusal({ path: refusal.path || m.gitweb_a_file(), action: ACTION[refusal.action] })}</p>
        {/if}
      </section>
    {/if}

    {#if upToDate}
      <div class="git-uptodate" role="status">
        <p class="git-uptodate-title"><span class="git-ok"><Icon name="check" size={14} /></span><span>{m.gitsync_up_to_date()}</span></p>
        <p class="panel-meta git-uptodate-note">{m.gitsync_nothing_to_move()}</p>
        <div class="git-actions">
          <button type="button" class="btn btn-sm lp-control-tonal-brand" disabled data-tip={pullTip}><Icon name="arrow-down" size={14} /><span>{m.gitsync_pull()}</span></button>
          <button type="button" class="btn btn-sm lp-control-tonal-brand" disabled data-tip={pushTip}><Icon name="arrow-up" size={14} /><span>{m.gitsync_push()}</span></button>
        </div>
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

  {#if pendingTransfer}
    {@const transfer = pendingTransfer}
    <Modal open title={transfer.side === "incoming" ? m.gitsync_delete_project() : m.gitsync_delete_repository()}
      onclose={() => pendingTransfer = null}
      confirm={{ label: transfer.side === "incoming" ? m.gitsync_pull() : m.gitsync_push(), tone: "error", onclick: () => confirmTransfer(transfer) }}>
      <ul class="git-paths git-deletion-paths">{#each transfer.deletionPaths as path (path)}<li>{path}</li>{/each}</ul>
    </Modal>
  {/if}
</div>

<style>
  .git-sync { display: grid; grid-template-columns: minmax(0, 1fr); }
  .git-warning { margin-top: calc(var(--spacing) * 2); font-size: var(--panel-meta-size); }
  .git-warning p { margin: 0; display: flex; gap: calc(var(--spacing) * 1.5); align-items: flex-start; }
  .git-group { padding-block: calc(var(--spacing) * 2); border-top: 1px solid var(--color-divider); }
  .git-head { display: flex; flex-wrap: wrap; align-items: center; gap: calc(var(--spacing) * 2); min-width: 0; margin: 0; font-weight: 500; }
  .git-actions { display: flex; align-items: center; gap: calc(var(--spacing) * 1); margin-inline-start: auto; }
  .git-sub { margin: calc(var(--spacing) * 1.5) 0 0; }
  .git-plain { margin: calc(var(--spacing) * 2) 0 0; }
  .git-sync .btn { display: inline-flex; align-items: center; gap: calc(var(--spacing) * 1.5); }
  .git-sync .btn .spinner { margin-right: 0; }
  .git-reason, .git-target { margin: calc(var(--spacing) * 1) 0 0; overflow-wrap: anywhere; }
  .git-uptodate { padding-block: calc(var(--spacing) * 2); }
  .git-uptodate-title { display: flex; align-items: center; gap: calc(var(--spacing) * 1.5); margin: 0; }
  .git-uptodate-note { margin: calc(var(--spacing) * 1) 0 0; }
  .git-uptodate .git-actions { margin: calc(var(--spacing) * 2) 0 0; }
  .git-ok { display: inline-flex; color: var(--color-success-text); }
  .git-menu { display: grid; margin-top: calc(var(--spacing) * 1); padding: calc(var(--spacing) * 1); border-radius: var(--radius-base); background: var(--color-row-hover); }
  .git-action { display: inline-flex; align-items: center; gap: calc(var(--spacing) * 1.5); padding: .15rem .35rem; border: 0; border-radius: .25rem; background: none; color: var(--color-link); font: inherit; text-align: start; cursor: pointer; }
  .git-action:hover:not(:disabled) { background: var(--color-row-hover); }
  .git-pr { margin-top: calc(var(--spacing) * 2); justify-self: start; }
  .git-refusal { margin: calc(var(--spacing) * 2) 0 0; overflow-wrap: anywhere; }
  .git-refusal p { margin: 0 0 calc(var(--spacing) * 1.5); }
  .git-paths { margin: 0 0 calc(var(--spacing) * 2); padding: 0; list-style: none; font-size: var(--panel-meta-size); }
  .git-paths li { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-deletion-paths li { overflow-wrap: anywhere; white-space: normal; }
  a { color: var(--color-link); }
  @media (max-width: 767px) {
    .git-action { min-height: 2.75rem; }
    .git-sync .btn { min-height: 2.75rem; }
  }
</style>
