<script>
  // The Repository tab, and what a connection that cannot be used shows in its
  // place (the folder is gone, the app needs signing in or is too old). The
  // repository (address or path, copy, open on the host), the branch, the
  // connection's health with its sign-in help, then Reveal folder and Copy
  // path, then Disconnect behind a confirmation. Disconnect from a local
  // repository can also take the link out of the repository itself.
  import { m } from "../../../lib/paraglide/messages.js";
  import Icon from "../../Icon.svelte";
  import IconButton from "../../IconButton.svelte";
  import Modal from "../../Modal.svelte";
  import GitSignInHelp from "./GitSignInHelp.svelte";

  let { connection, link, status, identity, local = false, missing = false, outdated = false } = $props();

  const busy = $derived(Boolean(link.busy));
  const remoteWeb = $derived(status.remote_web || "");
  const folder = $derived(status.clone_path || status.path || "");

  let disconnecting = $state(false);
  let alsoUnlink = $state(false);
  // The copy buttons say so for a moment after they have copied.
  let copied = $state("");
  let copiedTimer = 0;
  $effect(() => () => clearTimeout(copiedTimer));

  async function copy(what, text) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // The browser refused the clipboard; the text is on screen to copy by hand.
      return;
    }
    copied = what;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => { copied = ""; }, 1500);
  }
</script>

<div class="git-repo">
  <section aria-labelledby="git-repo-repository">
    <h3 id="git-repo-repository" class="panel-section-title">{m.gitrepository_repository()}</h3>
    <div class="git-identity">
      <Icon name={identity.icon} size={18} />
      <div class="git-identity-text">
        <div class="git-name-row">
          {#if remoteWeb || identity.href}
            <a class="git-name" href={remoteWeb || identity.href} data-tip-wait="long" data-tip={identity.full} target="_blank" rel="noopener noreferrer">{identity.name}</a>
          {:else}
            <span class="git-name" data-tip-wait="long" data-tip={identity.full}>{identity.name}</span>
          {/if}
          <IconButton icon="copy" size="btn-icon-sm"
                      label={copied === "address" ? m.tokenreveal_copied() : local ? m.gitweb_copy_path() : m.gitweb_copy_address()}
                      onclick={() => copy("address", identity.full)} />
        </div>
        {#if local}<p class="panel-meta git-detail" data-tip-wait="long" data-tip={identity.full}>{identity.full}</p>{/if}
        {#if remoteWeb && !identity.href}
          <a class="git-open" href={remoteWeb} target="_blank" rel="noopener noreferrer">{m.gitweb_open_host()}</a>
        {/if}
      </div>
    </div>
  </section>

  {#if status.branch}
    <section aria-labelledby="git-repo-branch">
      <h3 id="git-repo-branch" class="panel-section-title">{m.gitconflicts_branch()}</h3>
      <p class="git-branch"><Icon name="git-branch" size={14} /><span class="git-branch-name" data-tip-wait="long" data-tip={status.branch}>{status.branch}</span></p>
      <p class="panel-meta git-note">{local ? m.gitrepository_branch_local() : m.gitrepository_branch_url()}</p>
    </section>
  {/if}

  <section aria-labelledby="git-repo-connection">
    <h3 id="git-repo-connection" class="panel-section-title">{m.gitrepository_connection()}</h3>
    {#if missing}
      <p class="git-health lp-text-warning" role="alert"><Icon name="triangle-alert" size={14} /><span>{m.gitweb_status_missing()}</span></p>
      <p class="git-note">{m.gitweb_folder_gone()}</p>
    {:else if !status.signed_in}
      <p class="git-health lp-text-warning" role="alert"><Icon name="triangle-alert" size={14} /><span>{m.gitweb_status_sign_in()}</span></p>
      <p class="git-note">{m.gitweb_signin_lead()}</p>
      <button type="button" class="btn btn-sm lp-control-brand git-signin" disabled={busy} onclick={() => connection.login()}>
        {link.busy === "login" ? m.gitweb_sign_in_busy() : m.common_sign_in()}
      </button>
    {:else if outdated}
      <p class="git-health lp-text-warning" role="alert"><Icon name="triangle-alert" size={14} /><span>{m.desktopmismatch_feature_outdated()}</span></p>
    {:else}
      <p class="git-health"><span class="git-ok"><Icon name="check" size={14} /></span><span>{m.remotesettings_status_connected()}</span></p>
    {/if}
    {#if link.problem}
      <p class="git-health lp-text-error" role="alert"><Icon name="triangle-alert" size={14} /><span>{link.problem}</span></p>
    {/if}
    {#if link.signInHelp}
      <GitSignInHelp remote={link.signInHelp.remote} detail={link.signInHelp.detail} {busy}
                     onretry={() => connection.retry()} ondismiss={() => connection.dismiss()} />
    {/if}
  </section>

  {#if !missing && !outdated}
    <div class="git-group">
      <button type="button" class="git-action" disabled={busy} onclick={() => connection.reveal()}>
        <Icon name="folder-open" size={14} />{m.gitweb_reveal()}
      </button>
      {#if folder}
        <button type="button" class="git-action" onclick={() => copy("path", folder)}>
          <Icon name="copy" size={14} />{copied === "path" ? m.tokenreveal_copied() : m.gitrepository_copy_folder()}
        </button>
      {/if}
    </div>
  {/if}

  <div class="git-group git-foot">
    <button type="button" class="git-action git-disconnect" disabled={busy} onclick={() => (disconnecting = true)}>
      <Icon name="link-off" size={14} />
      {link.busy === "disconnect" ? m.gitweb_disconnecting() : m.gitweb_disconnect()}
    </button>
  </div>
</div>

<Modal bind:open={disconnecting}
       title={m.gitweb_disconnect_title()}
       description={local ? m.gitweb_disconnect_local_body() : m.gitweb_disconnect_remote_body()}
       confirm={{ label: m.gitweb_disconnect(), tone: "error", onclick: () => { disconnecting = false; connection.disconnect({ unlink: local && alsoUnlink }); alsoUnlink = false; } }}>
  {#if local}
    <label class="git-check"><input type="checkbox" bind:checked={alsoUnlink} />{m.gitweb_disconnect_unlink()}</label>
  {/if}
</Modal>

<style>
  .git-repo { display: grid; grid-template-columns: minmax(0, 1fr); gap: calc(var(--spacing) * 4); }
  .git-identity { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: start; gap: calc(var(--spacing) * 3); margin-top: calc(var(--spacing) * 2); }
  .git-identity-text { min-width: 0; }
  .git-name-row { display: flex; align-items: center; gap: calc(var(--spacing) * 1); min-width: 0; }
  .git-name { min-width: 0; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-detail { margin: calc(var(--spacing) * .5) 0 0; overflow-wrap: anywhere; }
  .git-open { display: inline-block; margin-top: calc(var(--spacing) * .5); }
  .git-branch { display: flex; align-items: center; gap: calc(var(--spacing) * 1.5); min-width: 0; margin: calc(var(--spacing) * 1.5) 0 0; font-family: var(--font-mono, monospace); }
  .git-branch-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-note { margin: calc(var(--spacing) * 1) 0 0; overflow-wrap: anywhere; }
  .git-health { display: flex; align-items: flex-start; gap: calc(var(--spacing) * 1.5); margin: calc(var(--spacing) * 1.5) 0 0; overflow-wrap: anywhere; }
  .git-ok { color: var(--color-success-text); }
  .git-signin { margin-top: calc(var(--spacing) * 2); }
  .git-group { display: flex; flex-wrap: wrap; gap: calc(var(--spacing) * 1); padding-top: calc(var(--spacing) * 3); border-top: 1px solid var(--color-divider); margin-inline-start: 0; }
  .git-action { display: inline-flex; align-items: center; gap: calc(var(--spacing) * 1.5); padding: .15rem .35rem; border: 0; border-radius: .25rem; background: none; color: var(--color-link); font: inherit; cursor: pointer; }
  .git-action:hover:not(:disabled) { background: var(--color-row-hover); }
  .git-action:disabled { opacity: .5; cursor: default; }
  .git-disconnect { color: var(--color-error-text); font-size: var(--panel-meta-size); }
  .git-check { display: flex; align-items: center; gap: calc(var(--spacing) * 2); }
  .git-repo a { color: var(--color-link); }
  @media (max-width: 767px) {
    .git-action { min-height: 2.75rem; }
    .git-repo .btn { min-height: 2.75rem; }
  }
</style>
