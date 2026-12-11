<script>
  // A web project's Git panel. The project cannot run git, so this panel runs
  // nothing on the project itself. What the server knows (the last push) belongs
  // to the controller (lib/reader/web-git.svelte.js). In the desktop app the
  // panel also connects the project to a git repository, either a folder on this
  // computer that the person chose or a remote address. Push to repository, Pull
  // from repository and Sync with origin move changes one way each between the
  // project, the branch and origin. That state belongs to
  // lib/reader/web-connection.svelte.js; this draws it.
  //
  // A connection that can be used has three tabs: Changes (or, while a merge is
  // open, the conflicts), Activity and Repository. Every other state (the
  // browser, not connected, the first sync, and a connection that cannot be
  // used yet) is one view under a strip that only says Git.
  import { untrack } from "svelte";
  import { Tabs } from "@skeletonlabs/skeleton-svelte";
  import { since } from "../../../lib/dates.js";
  import { locale } from "../../../lib/locale.js";
  import { m } from "../../../lib/paraglide/messages.js";
  import { repositoryIdentity, repositoryInput } from "../../../lib/git-url.js";
  import { GIT_DOCS_URL as DOCS } from "../../../lib/site-links.js";
  import Icon from "../../Icon.svelte";
  import IconButton from "../../IconButton.svelte";
  import Modal from "../../Modal.svelte";
  import PanelTabs from "../../PanelTabs.svelte";
  import GitActivity from "./GitActivity.svelte";
  import GitConflicts from "./GitConflicts.svelte";
  import GitFirstSync from "./GitFirstSync.svelte";
  import GitRepository from "./GitRepository.svelte";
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
  const outdated = $derived(linked && status?.features !== 2);
  const firstSync = $derived(linked && status?.first_sync === true);
  const check = $derived(link?.check ?? null);
  // A connection that can be used: the folder is there, the app is signed in
  // and new enough.
  const usable = $derived(linked && !missing && Boolean(status?.signed_in) && !outdated);
  const ready = $derived(Boolean(open && desktop && usable));
  // After the last file of a first sync's merge is committed the first sync is
  // finished by a second call, which is offered in place of the choices.
  const finishFirst = $derived(firstSync && !merging && link?.last?.ok && ["merge", "resolve", "commit"].includes(link.last.action));
  // The first sync is one view; a merge it stopped on is settled in the tabs.
  const choosing = $derived(usable && firstSync && !merging);
  const tabbed = $derived(usable && !choosing);

  // The typed repository address or local path, and the problem with it.
  let address = $state("");
  let failure = $state("");
  let unlinking = $state(false);
  // What Connect last tried, for Unlink and connect here to try again.
  let attempt = $state(null);
  // The refusal for a repository linked to another project stands in for the
  // form's actions until the person unlinks, cancels, or picks another one.
  let linkedDismissed = $state(false);
  const linkedShown = $derived(Boolean(link?.linkedTo) && !linkedDismissed && Boolean(attempt));
  // Relative times ("just now") are read again every half minute while the panel is open.
  let now = $state(Date.now());
  let tab = $state("sync");
  // The sync target and the version name are kept here, so a visit to another
  // tab does not reset them. versionEdited says the person typed the name.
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
      if (document.visibilityState === "visible" && !link?.busy) void connection.check();
    }, every);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") { hiddenAt = Date.now(); return; }
      const away = hiddenAt ? Date.now() - hiddenAt : 0;
      hiddenAt = 0;
      if (away > every && !link?.busy) void connection.check();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  });

  // The activity log is read each time its tab opens.
  $effect(() => {
    if (!ready || !tabbed || tab !== "activity") return;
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

  const tabs = $derived([
    { id: "sync", label: m.gitweb_tab_changes(), dot: merging ? m.gitweb_tab_merge_open() : undefined },
    { id: "activity", label: m.gitweb_tab_activity() },
    { id: "repository", label: m.gitweb_tab_repository() },
  ]);

  // The latest transfer this session, in one sentence.
  const summary = $derived.by(() => {
    const last = link?.last;
    if (!last) return null;
    void now;
    const when = since(new Date(last.at).toISOString());
    if (!last.ok) {
      const text = last.action === "get" || last.action === "pull-project" ? m.gitweb_summary_get_failed()
        : last.action === "send" || last.action === "push-project" ? m.gitweb_summary_send_failed()
        : last.action === "sync-origin" ? m.gitweb_summary_sync_failed()
        : last.action === "first-sync" ? m.gitweb_summary_first_sync_failed()
        : m.gitweb_summary_failed();
      return { ok: false, text, detail: last.detail || "" };
    }
    let text;
    if (last.action === "get" || last.action === "pull-project") {
      text = last.nothing ? m.gitweb_summary_get_nothing({ when })
        : last.files ? m.gitweb_summary_get_files({ count: last.files, when })
        : m.gitweb_summary_get_pulled({ when });
    } else if (last.action === "send" || last.action === "push-project") {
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
      <p class="panel-meta git-connect-note">{m.gitweb_connect_note()}</p>
    {/if}
  </form>
{/snippet}

{#snippet signInHelp()}
  <GitSignInHelp remote={link.signInHelp.remote} detail={link.signInHelp.detail} {busy}
                 onretry={() => connection.retry()} ondismiss={() => connection.dismiss()} />
{/snippet}

<!-- What a transfer left behind, under the Sync tab: the result, a problem, or an interrupted send. -->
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
  {#if link.interrupted}
    <div class="git-box" role="alert">
      <p>{link.interrupted}</p>
      <p>{m.gitweb_interrupted_wait()}</p>
      <div class="git-row">
        <button type="button" class="btn btn-sm lp-control-brand" disabled={busy} onclick={() => connection.retryTransfer()}>
          {link.busy === "retry" ? m.gitweb_retry_busy() : m.gitweb_retry_transfer()}
        </button>
      </div>
    </div>
  {/if}
{/snippet}

{#snippet docsLink()}
  <footer class="git-foot">
    <a class="panel-meta" href={DOCS} target="_blank" rel="noopener noreferrer">{m.gitweb_git_documentation()}</a>
  </footer>
{/snippet}

<!-- The refresh button rides in the strip, on the Sync tab. -->
{#snippet refresh()}
  <!-- The wrapper has no box of its own, so the button stays where the strip put it. -->
  <span class="git-refresh" class:git-checking={link.busy === "check"}>
    <IconButton icon="refresh-cw" tone="plain" size="btn-icon-sm"
                label={link.busy === "check" ? m.gitstatus_checking() : m.gitstatus_refresh()}
                disabled={busy} onclick={() => { void connection.check(); if (tabbed && tab === "activity") void connection.loadActivity(); }} />
  </span>
  {#if !missing}
    <IconButton icon="folder-open" tone="plain" size="btn-icon-sm" label={m.gitweb_reveal()}
                disabled={busy} onclick={() => connection.reveal()} />
  {/if}
{/snippet}

<!-- Everything that is one view under a strip that only says Git. -->
{#snippet single()}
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
    {:else if !usable}
      <GitRepository {connection} {link} {status} {identity} {local} {missing} {outdated} />
    {:else if finishFirst}
      <GitFirstSync {connection} {link} {check} {local} finish />
      {@render notices()}
      {@render docsLink()}
    {:else}
      <GitFirstSync {connection} {link} {check} {local} />
      {@render notices()}
      {@render docsLink()}
    {/if}
  {/if}
{/snippet}

{#snippet syncTab()}
  <div class="git-body">
    {#if merging}
      <GitConflicts {connection} {link} {status} {onconflict} />
    {:else}
      <GitSync {connection} {link} {status} {check} {local} {now}
               bind:target bind:versionName bind:versionEdited />
    {/if}
    {@render notices()}
  </div>
{/snippet}

{#if tabbed}
  <PanelTabs id="git" label={m.panels_git()} {tabs} value={tab} onchange={(id) => (tab = id)}
             actions={refresh}>
    <Tabs.Content value="sync">{#if tab === "sync"}{@render syncTab()}{/if}</Tabs.Content>
    <Tabs.Content value="activity">
      {#if tab === "activity"}
        <div class="git-body">
          <GitActivity {status} entries={link.activity ?? []} {now} {onhistory} />
        </div>
      {/if}
    </Tabs.Content>
    <Tabs.Content value="repository">
      {#if tab === "repository"}
        <div class="git-body">
          <GitRepository {connection} {link} {status} {identity} {local} {missing} {outdated} />
          {@render docsLink()}
        </div>
      {/if}
    </Tabs.Content>
  </PanelTabs>
{:else}
  <PanelTabs id="git" title={m.panels_git()} actions={linked ? refresh : undefined}>
    <div class="git-body">{@render single()}</div>
  </PanelTabs>
{/if}

<Modal bind:open={unlinking}
       title={m.gitweb_unlink_title()}
       description={m.gitweb_unlink_body()}
       confirm={{ label: m.gitweb_unlink_connect(), onclick: () => { unlinking = false; void unlinkAndConnect(); } }} />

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
  .git-connect-note { margin: 0; overflow-wrap: anywhere; }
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
  .git-box { margin-top: calc(var(--spacing) * 3); padding: calc(var(--spacing) * 2); border-radius: var(--radius-base); background: var(--color-row-hover); overflow-wrap: anywhere; }
  .git-box p { margin: 0 0 calc(var(--spacing) * 1.5); }
  .git-box p:last-child { margin-bottom: 0; }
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
    .git-input { font-size: 1rem; }
    .git-action { min-height: 2.75rem; }
    .git-body .btn { min-height: 2.75rem; }
  }
</style>
