<script>
  // A web project's Git panel. The project cannot run git, so this panel runs
  // nothing on the project itself. What the server knows (the last push) belongs
  // to the controller (lib/reader/web-git.svelte.js). In the desktop app the
  // panel also connects the project to a git repository, either a folder on this
  // computer that the person chose or a remote address. The panel talks about
  // two parties only, the project and the repository: Pull from repository and
  // Push to repository move changes one way each between them (for a remote, the
  // repository is the host, and the app keeps its copy in between). That state
  // belongs to lib/reader/web-connection.svelte.js; this draws it.
  //
  // The panel is one scrolling view under a strip that says Git. A connection
  // that can be used shows its identity, then what blocks it (if anything), the
  // sync (or the conflicts while a merge is open), and the recent activity. The
  // header holds refresh, reveal folder, and a menu with Open on the host, Copy,
  // Switch branch (for a remote with more than one branch) and Disconnect. The
  // browser, not connected, and loading states are as before.
  import { untrack } from "svelte";
  import { Menu } from "@skeletonlabs/skeleton-svelte";
  import { since } from "../../../lib/dates.js";
  import { locale } from "../../../lib/locale.js";
  import { m } from "../../../lib/paraglide/messages.js";
  import { repositoryIdentity, repositoryInput } from "../../../lib/git-url.js";
  import { GIT_DOCS_URL as DOCS } from "../../../lib/site-links.js";
  import Icon from "../../Icon.svelte";
  import ExplorerMenu from "../../ExplorerMenu.svelte";
  import IconButton from "../../IconButton.svelte";
  import MenuIconButton from "../../MenuIconButton.svelte";
  import Modal from "../../Modal.svelte";
  import PanelTabs from "../../PanelTabs.svelte";
  import GitActivity from "./GitActivity.svelte";
  import GitConflicts from "./GitConflicts.svelte";
  import GitFirstSync from "./GitFirstSync.svelte";
  import GitSignInHelp from "./GitSignInHelp.svelte";
  import GitSync from "./GitSync.svelte";

  let {
    web,
    slug,
    linkKey = "",
    open = false,
    desktop = false,
    // The desktop app's connection to a repository. An editor in the desktop app has one.
    connection = null,
    // Opens the history panel, from the project's last change.
    onhistory = null,
    // Opens a conflicted file in the main area: `(path) => void`.
    onconflict = null,
    // Shows the changes to a file the panel lists: `(path, side) => void`, side
    // being "incoming" or "outgoing".
    onfile = null,
  } = $props();

  const view = $derived(web.state);
  const link = $derived(connection?.state);
  const status = $derived(link?.status ?? null);
  const busy = $derived(Boolean(link?.busy));
  // A merge is open from its first conflict until it is committed.
  const merging = $derived(Boolean(status?.merging));

  // A local repository is a folder on this computer; the status names its path.
  const local = $derived(Boolean(status?.local));
  const missing = $derived(Boolean(status?.missing));
  // The repository is shown only once the connection is read and the project is linked to one.
  const linked = $derived(Boolean(connection && link?.loaded && status?.connected));
  const identity = $derived(linked ? repositoryIdentity(status) : null);
  // The panel is for the app that speaks the Git panel's routes.
  // The app is too old for this panel when its status is an older shape, or when
  // the controller reports that the app does not support the panel.
  const outdated = $derived(linked && (status?.features !== 2 || connection?.supported === false));
  const firstSync = $derived(linked && status?.first_sync === true);
  const check = $derived(link?.check ?? null);
  // A connection that can be used: the folder is there, the app is signed in
  // and new enough.
  const usable = $derived(linked && !missing && Boolean(status?.signed_in) && !outdated);
  const ready = $derived(Boolean(open && desktop && usable));
  // After the last file of a first sync's merge is committed the first sync is
  // finished by a second call, which is offered in place of the choices.
  const finishFirst = $derived(firstSync && !merging && link?.last?.ok && ["merge", "resolve", "commit"].includes(link.last.action));
  // The one card that says what blocks the connection, in this order. A card
  // for a connection that cannot be used stands alone, with no sections below.
  const blocker = $derived.by(() => {
    if (!linked) return null;
    if (outdated) return "outdated";
    if (!status.signed_in) return "sign-in";
    if (missing) return "missing";
    if (link.interrupted) return "interrupted";
    return null;
  });
  // The repository's name links to the host, from the status or the identity.
  const hostLink = $derived(identity ? (status.remote_web || identity.href || "") : "");
  // A local path shows as ~/... when it is in the person's home folder (not the shared /Users/Shared). The full path stays in the tooltip and in the menu's copy.
  const shown = $derived(!identity ? "" : local ? identity.full.replace(/^\/(?:home\/[^/]+|Users\/(?!Shared\/)[^/]+)\//, "~/") : identity.full);
  // A folder that is gone has no link to remove from the repository itself.
  const canUnlink = $derived(local && !missing);

  // The typed repository address or local path, and the problem with it.
  let address = $state("");
  let failure = $state("");
  let unlinking = $state(false);
  let disconnecting = $state(false);
  let alsoUnlink = $state(false);
  // The branch picked in the Switch branch dialog, which starts on the current one.
  let switching = $state(false);
  let picked = $state("");
  // What Connect last tried, for Unlink and connect here to try again.
  let attempt = $state(null);
  // The refusal for a repository linked to another project stands in for the
  // form's actions until the person unlinks, cancels, or picks another one.
  let linkedDismissed = $state(false);
  const linkedShown = $derived(Boolean(link?.linkedTo) && !linkedDismissed && Boolean(attempt));
  // Relative times ("just now") are read again every half minute while the panel is open.
  let now = $state(Date.now());
  // The sync target and the version name are kept here, so a transfer does not
  // reset them. versionEdited says the person typed the name.
  let target = $state("branch");
  let versionName = $state("");
  let versionEdited = $state(false);

  $effect(() => {
    if (!open) return;
    const project = slug;
    const options = { key: linkKey };
    untrack(() => { void web.refresh(project, options); });
    const timer = setInterval(() => {
      now = Date.now();
      if (document.visibilityState !== "hidden") void web.refresh(project, options);
    }, 30_000);
    return () => clearInterval(timer);
  });

  // The connection is read when the panel opens and then again every half
  // minute while it stays open and the window is showing, because the repository
  // and the project change under it.
  $effect(() => {
    if (!open || !desktop || !connection) return;
    untrack(() => { void connection.refresh(); });
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") void connection.refresh();
    }, 30_000);
    return () => clearInterval(timer);
  });

  // The check is read when the panel opens and the connection can be used. The
  // store runs it again after each transfer.
  $effect(() => {
    if (!ready) return;
    untrack(() => { void connection.check(); });
  });

  // While the panel is open and the connection can be used, the repository is
  // checked every five minutes, so incoming changes appear without a click. A
  // check only reads and never applies anything. Nothing runs while a transfer
  // is busy or a merge is open. When the window comes back after more than five
  // minutes away, one check runs at once.
  $effect(() => {
    if (!open || !usable || merging) return;
    const every = 5 * 60_000;
    let hiddenAt = 0;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible" && !link?.busy) void connection.check("", { quiet: true });
    }, every);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") { hiddenAt = Date.now(); return; }
      const away = hiddenAt ? Date.now() - hiddenAt : 0;
      hiddenAt = 0;
      if (away > every && !link?.busy) void connection.check("", { quiet: true });
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  });

  // The activity log is read when the connection can be used and is past the
  // first sync, and again whenever a transfer finishes.
  // The time is read through a derived value: the state object is replaced on
  // every change, the log's own included, and an effect that read it would
  // run again each time it loaded.
  const lastAt = $derived(link?.last?.at ?? 0);
  $effect(() => {
    if (!ready || firstSync) return;
    void lastAt;
    untrack(() => { void connection.loadActivity(); });
  });

  const pushTitle = $derived(view.push?.at ? new Date(view.push.at).toLocaleString(locale()) : "");

  // The project's last change from a repository, which the server records as a
  // push. The sync crate writes it as "subject and N more" when several commits
  // came in together.
  const received = $derived.by(() => {
    const push = view.push;
    if (!push) return null;
    const label = push.label ?? "";
    const match = /^(.*) and (\d+) more$/s.exec(label);
    const subject = (match ? match[1] : label).trim() || m.gitweb_activity_untitled();
    const more = match ? Number(match[2]) : 0;
    const parts = [];
    if (push.by) parts.push({ text: push.by });
    const when = since(push.at);
    if (when) parts.push({ text: when, title: pushTitle });
    if (more) parts.push({ text: m.gitweb_activity_more_commits({ count: more }) });
    return { subject, label, parts };
  });
  const showReceived = $derived(Boolean(view.pushProblem || received));

  // Never the fragment: a share link's key would pass through the system's link handler.
  const openLink = $derived(`librepaper://open?url=${encodeURIComponent(globalThis.location ? location.origin + location.pathname + location.search : "")}`);

  // The latest transfer this session, in one sentence.
  const summary = $derived.by(() => {
    const last = link?.last;
    if (!last) return null;
    void now;
    const when = since(new Date(last.at).toISOString());
    if (!last.ok) {
      const text = last.action === "to-repository" || last.action === "get" || last.action === "pull-project" ? m.gitweb_summary_get_failed()
        : last.action === "to-project" || last.action === "send" || last.action === "push-project" ? m.gitweb_summary_send_failed()
        : last.action === "sync-origin" ? m.gitweb_summary_sync_failed()
        : last.action === "first-sync" ? m.gitweb_summary_first_sync_failed()
        : m.gitweb_summary_failed();
      return { ok: false, text, detail: last.detail || "" };
    }
    let text;
    if (last.action === "to-repository" || last.action === "get" || last.action === "pull-project") {
      text = last.nothing ? m.gitweb_summary_get_nothing({ when })
        : last.files ? m.gitweb_summary_get_files({ count: last.files, when })
        : m.gitweb_summary_get_pulled({ when });
    } else if (last.action === "to-project" || last.action === "send" || last.action === "push-project") {
      if (last.nothing) text = m.gitweb_summary_send_nothing({ when });
      else text = last.branch ? m.gitweb_summary_send({ branch: last.branch, when }) : m.gitweb_summary_send_plain({ when });
    } else if (last.action === "sync-origin") {
      text = m.gitweb_summary_sync({ when });
    } else if (last.action === "first-sync") {
      text = m.gitweb_summary_first_sync({ when });
    } else if (last.action === "abort") {
      text = m.gitweb_summary_abort({ when });
    } else if (last.action === "retry") {
      text = m.gitweb_summary_retry({ when });
    } else {
      // A settled merge says what to do next rather than when it happened.
      text = m.web_connection_merged();
    }
    return { ok: true, text, detail: "" };
  });

  async function connect(event) {
    event.preventDefault();
    if (busy) return;
    const input = repositoryInput(address);
    failure = input.problem;
    if (failure) return;
    attempt = input;
    linkedDismissed = false;
    if (input.kind === "local") await connection.connectLocal(input.value);
    else await connection.connect(input.value);
    if (connection.state.status?.connected) address = "";
  }

  // The repository is linked to another project; the person has confirmed
  // that the link should go, so the same connect is tried again.
  async function unlinkAndConnect() {
    if (!attempt) return;
    if (attempt.kind === "local") await connection.connectLocal(attempt.value, { unlink: true });
    else await connection.connect(attempt.value, { unlink: true });
    if (connection.state.status?.connected) address = "";
  }

  // The folder chooser fills the field; the person still presses Connect.
  async function browse() {
    if (busy) return;
    failure = "";
    const path = await connection.choose();
    if (path) { address = path; linkedDismissed = true; }
  }

  // The header's menu. Copy puts the full address or path on the clipboard.
  function menuPick(value) {
    if (value === "host") window.open(hostLink, "_blank", "noopener,noreferrer");
    else if (value === "copy") void copyAddress();
    else if (value === "branch") { picked = status?.branch ?? ""; switching = true; }
    else if (value === "disconnect") disconnecting = true;
  }

  async function copyAddress() {
    if (!identity) return;
    try {
      await navigator.clipboard.writeText(identity.full);
    } catch {
      // The browser refused the clipboard; there is nothing else to show.
    }
  }
</script>

{#snippet errorLine(text)}
  <p class="git-error lp-text-error" role="alert"><Icon name="triangle-alert" size={14} /><span>{text}</span></p>
{/snippet}

{#snippet signIn()}
  <p class="git-lead">{m.gitweb_signin_lead()}</p>
  <div class="git-row">
    <button type="button" class="btn btn-sm lp-control-brand" disabled={busy} onclick={() => connection.login()}>
      {link.busy === "login" ? m.gitweb_sign_in_busy() : m.common_sign_in()}
    </button>
  </div>
{/snippet}

{#snippet connectForm()}
  <form class="git-form" onsubmit={connect}>
    <h3 class="git-connect-title">{m.gitweb_connect_title()}</h3>
    <label class="panel-meta" for="git-web-address">{m.gitweb_repository_label()}</label>
    <div class="git-field-row">
      <input id="git-web-address" class="input git-input" type="text" placeholder={m.gitweb_address_placeholder()} autocomplete="off" spellcheck="false"
             bind:value={address} disabled={busy} oninput={() => { failure = ""; linkedDismissed = true; }} />
      <IconButton icon="folder-open" tone="tonal" label={link.busy === "choose" ? m.common_choosing() : m.gitweb_browse()}
                  disabled={busy} onclick={browse} />
    </div>
    {#if linkedShown}
      <p class="git-lead" role="alert">
        {m.gitweb_linked_lead()}
        <a href={link.linkedTo} target="_blank" rel="noopener noreferrer">{link.linkedTo}</a>
      </p>
      <div class="git-row">
        <button type="button" class="btn btn-sm lp-control-brand" disabled={busy} onclick={() => (unlinking = true)}>{m.gitweb_unlink_connect()}</button>
        <button type="button" class="btn btn-sm" disabled={busy} onclick={() => (linkedDismissed = true)}>{m.common_cancel()}</button>
      </div>
    {:else}
      {#if failure || (link.problem && !link.linkedTo)}{@render errorLine(failure || link.problem)}{/if}
      <button type="submit" class="btn btn-sm lp-control-brand git-connect" disabled={busy || !address.trim()}>
        {link.busy === "connect" || link.busy === "connect-local" ? m.common_connecting() : m.gitweb_connect()}
      </button>
    {/if}
  </form>
{/snippet}

{#snippet signInHelp()}
  <GitSignInHelp remote={link.signInHelp.remote} detail={link.signInHelp.detail} {busy}
                 onretry={() => connection.retry()} ondismiss={() => connection.dismiss()} />
{/snippet}

<!-- What a transfer left behind, under the work area: the result, or a problem. -->
{#snippet notices()}
  {#if summary}
    <div class="git-summary-block">
      <p class="panel-meta git-summary" class:lp-text-error={!summary.ok} role="status">
        <span class="git-mark" class:git-ok={summary.ok}>
          <Icon name={summary.ok ? "check" : "triangle-alert"} size={14} />
        </span>
        <span>{summary.text}</span>
      </p>
      {#if summary.detail}
        <details class="git-details">
          <summary>{m.common_details()}</summary>
          <p>{summary.detail}</p>
        </details>
      {/if}
    </div>
  {/if}
  {#if link.problem && !(link.last && !link.last.ok)}{@render errorLine(link.problem)}{/if}
{/snippet}

{#snippet docsLink()}
  <footer class="git-foot">
    <a class="panel-meta" href={DOCS} target="_blank" rel="noopener noreferrer">{m.gitweb_git_documentation()}</a>
  </footer>
{/snippet}

<!-- The header's trailing controls: refresh, reveal the folder, and the menu. -->
{#snippet stripActions()}
  <!-- The wrapper has no box of its own, so the button stays where the strip put it. -->
  <span class="git-refresh" class:git-checking={link.busy === "check"}>
    <IconButton icon="refresh-cw" tone="plain" size="btn-icon-sm"
                label={link.busy === "check" ? m.gitstatus_checking() : m.gitstatus_refresh()}
                disabled={busy} onclick={() => { void connection.check(); if (usable) void connection.loadActivity(); }} />
  </span>
  {#if !missing}
    <IconButton icon="folder-open" tone="plain" size="btn-icon-sm" label={m.gitweb_reveal()}
                disabled={busy} onclick={() => connection.reveal()} />
  {/if}
  <Menu onSelect={(chosen) => menuPick(chosen.value)}
        positioning={{ placement: "bottom-end", gutter: 4, flip: true, fitViewport: true, overflowPadding: 8 }}>
    <MenuIconButton icon="ellipsis" size="1rem" class="git-more" label={m.gitweb_more()} />
    <ExplorerMenu>
      {#if hostLink}
        <Menu.Item value="host" class="menuitem"><span class="menuitem-label">{m.gitweb_open_host()}</span></Menu.Item>
      {/if}
      <Menu.Item value="copy" class="menuitem"><span class="menuitem-label">{local ? m.gitweb_copy_path() : m.gitweb_copy_address()}</span></Menu.Item>
      {#if !local && usable && !firstSync && !merging && (check?.branches?.length ?? 0) > 1}
        <Menu.Item value="branch" class="menuitem" disabled={busy}><span class="menuitem-label">{m.gitweb_switch_menu()}</span></Menu.Item>
      {/if}
      <hr class="hr my-1" />
      <Menu.Item value="disconnect" class="menuitem" disabled={busy}><span class="menuitem-label">{m.gitweb_disconnect_menu()}</span></Menu.Item>
    </ExplorerMenu>
  </Menu>
{/snippet}

<!-- The repository's name, its folder or address, and its branch. -->
{#snippet identityLine()}
  <section class="git-identity" aria-label={m.gitrepository_repository()}>
    <Icon name={identity.icon} size={18} />
    <div class="git-identity-text">
      {#if hostLink}
        <a class="git-name" href={hostLink} target="_blank" rel="noopener noreferrer">{identity.name}</a>
      {:else}
        <span class="git-name">{identity.name}</span>
      {/if}
      <p class="panel-meta git-location">
        <span class="git-location-text" data-tip-wait="long" data-tip={identity.full}>{shown}</span>
        {#if status.branch}
          <span class="git-branch" data-tip-wait="long" data-tip={local ? m.gitrepository_branch_local() : m.gitrepository_branch_url()}>
            <Icon name="git-branch" size={14} /><span class="git-branch-name">{status.branch}</span>
          </span>
        {/if}
      </p>
    </div>
  </section>
{/snippet}

<!-- The one card for what blocks the connection, with the fix for it. -->
{#snippet blockerCard()}
  <div class="git-callout">
    {#if blocker === "outdated"}
      <p class="git-health lp-text-warning" role="alert"><Icon name="triangle-alert" size={14} /><span>{m.desktopmismatch_feature_outdated()}</span></p>
    {:else if blocker === "sign-in"}
      <p class="git-health lp-text-warning" role="alert"><Icon name="triangle-alert" size={14} /><span>{m.gitweb_status_sign_in()}</span></p>
      <p class="git-note">{m.gitweb_signin_lead()}</p>
      <button type="button" class="btn btn-sm lp-control-brand git-fix" disabled={busy} onclick={() => connection.login()}>
        {link.busy === "login" ? m.gitweb_sign_in_busy() : m.common_sign_in()}
      </button>
    {:else if blocker === "missing"}
      <p class="git-health lp-text-warning" role="alert"><Icon name="triangle-alert" size={14} /><span>{m.gitweb_status_missing()}</span></p>
      <p class="git-note">{m.gitweb_folder_gone()}</p>
      <p class="git-note">{m.gitrepository_missing_help()}</p>
      <button type="button" class="btn btn-sm lp-control-tonal-brand git-fix" disabled={busy} onclick={() => (disconnecting = true)}>{m.gitweb_disconnect()}</button>
    {:else}
      <p class="git-health lp-text-warning" role="alert"><Icon name="triangle-alert" size={14} /><span>{link.interrupted}</span></p>
      <p class="git-note">{m.gitweb_interrupted_wait()}</p>
      <button type="button" class="btn btn-sm lp-control-brand git-fix" disabled={busy} onclick={() => connection.retryTransfer()}>
        {link.busy === "retry" ? m.gitweb_retry_busy() : m.gitweb_retry_transfer()}
      </button>
    {/if}
    {#if link.problem && blocker !== "interrupted"}
      <p class="git-health lp-text-error" role="alert"><Icon name="triangle-alert" size={14} /><span>{link.problem}</span></p>
    {/if}
  </div>
{/snippet}

<!-- The panel's one view: the browser, a connection to connect, and a linked project. -->
{#snippet body()}
  {#if !desktop}
    <p class="git-lead">{m.gitweb_open_desktop()}</p>
    <div class="git-row">
      <a class="btn btn-sm lp-control-brand" href={openLink}>{m.desktoponly_open_app()}</a>
    </div>
    {#if showReceived}
      <section class="git-section" aria-labelledby="git-web-activity">
        <div class="git-heading">
          <h3 id="git-web-activity" class="panel-section-title">{m.gitweb_last_activity()}</h3>
          {#if received && onhistory}
            <button type="button" class="git-action" onclick={onhistory}>{m.gitweb_view_history()}</button>
          {/if}
        </div>
        {#if view.pushProblem}
          <p class="panel-meta git-received-meta">{m.gitweb_push_problem()}</p>
        {:else}
          <p class="git-received-subject" data-tip-wait="long" data-tip={received.label}>{received.subject}</p>
          <p class="panel-meta git-received-meta">
            {#each received.parts as part, index (index)}{#if index > 0}{" · "}{/if}<span data-tip-wait="long" data-tip={part.title}>{part.text}</span>{/each}
          </p>
        {/if}
      </section>
    {/if}
    {@render docsLink()}
  {:else if connection}
    {#if !link.loaded}
      <p class="panel-muted" role="status">{m.common_loading()}</p>
    {:else if !status?.connected}
      {#if status}
        {#if !status.signed_in}{@render signIn()}{/if}
        {@render connectForm()}
      {:else if failure || link.problem}
        {@render errorLine(failure || link.problem)}
      {/if}
      {#if link.signInHelp}{@render signInHelp()}{/if}
      {@render docsLink()}
    {:else}
      {@render identityLine()}
      {#if blocker}{@render blockerCard()}{/if}
      {#if link.signInHelp}{@render signInHelp()}{/if}
      {#if usable}
        {#if merging}
          <GitConflicts {connection} {link} {status} {onconflict} />
        {:else if firstSync}
          <GitFirstSync {connection} {link} {check} {local} finish={finishFirst} />
        {:else}
          <GitSync {connection} {link} {status} {check} {local} {now} {onfile}
                   bind:target bind:versionName bind:versionEdited />
        {/if}
        {@render notices()}
        {#if !firstSync}
          <section class="git-section" aria-labelledby="git-web-recent">
            <h3 id="git-web-recent" class="panel-section-title">{m.gitactivity_recent_heading()}</h3>
            <GitActivity {status} entries={link.activity ?? []} {now} {onhistory} recent={3} />
          </section>
        {/if}
        {@render docsLink()}
      {/if}
    {/if}
  {/if}
{/snippet}

<PanelTabs id="git" title={m.panels_git()} actions={linked ? stripActions : undefined}>
  <div class="git-body">{@render body()}</div>
</PanelTabs>

<Modal bind:open={unlinking}
       title={m.gitweb_unlink_title()}
       description={m.gitweb_unlink_body()}
       confirm={{ label: m.gitweb_unlink_connect(), onclick: () => { unlinking = false; void unlinkAndConnect(); } }} />

<Modal bind:open={disconnecting}
       title={m.gitweb_disconnect_title()}
       description={local ? m.gitweb_disconnect_local_body() : m.gitweb_disconnect_remote_body()}
       confirm={{ label: m.gitweb_disconnect(), tone: "error", onclick: () => { disconnecting = false; connection.disconnect({ unlink: canUnlink && alsoUnlink }); alsoUnlink = false; } }}>
  {#if canUnlink}
    <label class="git-check"><input type="checkbox" bind:checked={alsoUnlink} />{m.gitweb_disconnect_unlink()}</label>
  {/if}
</Modal>

<Modal bind:open={switching}
       title={m.gitweb_switch_title()}
       description={m.gitweb_switch_body()}
       confirm={{ label: m.gitweb_switch_confirm(), onclick: () => { switching = false; if (picked && picked !== status.branch) void connection.switchBranch(picked); } }}>
  <label class="panel-meta git-label" for="git-switch-branch">{m.gitweb_switch_label()}</label>
  <select id="git-switch-branch" class="select git-select" bind:value={picked}>
    {#each check?.branches ?? [] as name (name)}<option value={name}>{name}</option>{/each}
  </select>
</Modal>

<style>
  /* The pane does not scroll; this body does. */
  .git-body { flex: 1 1 0; min-height: 0; overflow-y: auto; }
  .git-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: calc(var(--spacing) * 2); }
  .git-ok { color: var(--color-success-text); }
  .git-lead { margin: calc(var(--spacing) * 1.5) 0 0; overflow-wrap: anywhere; }
  .git-form { display: grid; grid-template-columns: minmax(0, 1fr); gap: calc(var(--spacing) * 2); margin-top: calc(var(--spacing) * 2); }
  .git-field-row { display: flex; gap: calc(var(--spacing) * 2); align-items: center; }
  .git-row { display: flex; flex-wrap: wrap; align-items: center; gap: calc(var(--spacing) * 2); margin-top: calc(var(--spacing) * 2); }
  .git-input { flex: 1 1 auto; min-width: 0; }
  .git-connect-title { margin: 0; font-size: inherit; font-weight: 500; }
  .git-connect { width: 100%; }
  .git-refresh { display: contents; }
  .git-refresh.git-checking :global(svg) { transform-origin: 50% 50%; }
  @media (prefers-reduced-motion: no-preference) {
    .git-refresh.git-checking :global(svg) { animation: git-spin 1s linear infinite; }
  }
  @keyframes git-spin { to { transform: rotate(360deg); } }
  .git-error { display: flex; align-items: flex-start; gap: calc(var(--spacing) * 1.5); margin: calc(var(--spacing) * 2) 0 0; font-size: var(--panel-meta-size); overflow-wrap: anywhere; }
  .git-summary-block { margin-top: calc(var(--spacing) * 3); }
  .git-summary { display: flex; align-items: flex-start; gap: calc(var(--spacing) * 1.5); margin: 0; overflow-wrap: anywhere; }
  .git-mark { flex: none; }
  .git-details { margin-top: calc(var(--spacing) * 1); }
  .git-details summary { cursor: pointer; color: var(--color-link); }
  .git-details p { margin: calc(var(--spacing) * 1) 0 0; overflow-wrap: anywhere; }
  .git-callout { display: grid; gap: calc(var(--spacing) * 2); margin-top: calc(var(--spacing) * 3); padding: calc(var(--spacing) * 3); border: 1px solid var(--color-divider); border-radius: .375rem; background: var(--color-row-hover); }
  .git-health { display: flex; align-items: flex-start; gap: calc(var(--spacing) * 1.5); margin: 0; overflow-wrap: anywhere; }
  .git-note { margin: 0; overflow-wrap: anywhere; }
  .git-fix { justify-self: start; }
  .git-identity { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: start; gap: calc(var(--spacing) * 3); margin-top: calc(var(--spacing) * 2); margin-bottom: calc(var(--spacing) * 3); }
  .git-identity-text { display: flex; flex-direction: column; gap: calc(var(--spacing) * 1); min-width: 0; }
  .git-name { min-width: 0; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-location { display: flex; align-items: center; flex-wrap: wrap; column-gap: calc(var(--spacing) * 3); row-gap: 0; min-width: 0; margin: 0; font-family: var(--font-mono, monospace); }
  .git-location-text { min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-branch { display: inline-flex; align-items: center; gap: calc(var(--spacing) * 1); flex: none; max-width: 100%; }
  .git-branch-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-check { display: flex; align-items: center; gap: calc(var(--spacing) * 2); }
  .git-label { display: block; }
  .git-select { width: 100%; max-width: 100%; margin-top: calc(var(--spacing) * 1); }
  .git-action { display: inline-flex; align-items: center; gap: calc(var(--spacing) * 1.5); padding: .15rem .35rem; border: 0; border-radius: .25rem; background: none; color: var(--color-link); font: inherit; cursor: pointer; }
  .git-action:hover:not(:disabled) { background: var(--color-row-hover); }
  .git-section { margin-top: calc(var(--spacing) * 4); padding-top: calc(var(--spacing) * 3); border-top: 1px solid var(--color-divider); }
  .git-foot { margin-top: calc(var(--spacing) * 4); padding-top: calc(var(--spacing) * 3); border-top: 1px solid var(--color-divider); }
  .git-received-subject { margin: calc(var(--spacing) * 1.5) 0 0; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-received-meta { margin: calc(var(--spacing) * 1) 0 0; overflow-wrap: anywhere; }
  .git-body a:not(.btn) { color: var(--color-link); }
  /* Phones: the connect field keeps 16px so iOS does not zoom, and the text
     actions and buttons are finger-sized. */
  @media (max-width: 767px) {
    .git-input, .git-select { font-size: 1rem; }
    .git-action { min-height: 2.75rem; }
    .git-body .btn { min-height: 2.75rem; }
  }
</style>
