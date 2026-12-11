<script>
  // The Repository tab, and what a connection that cannot be used shows in its
  // place (the folder is gone, the app needs signing in or is too old). Problems
  // come first, in one bordered callout with the fix for each: a missing folder
  // (Disconnect), a sign-in (Sign in), an outdated app, or a failed connection.
  // Nothing is shown about a healthy connection. Then one identity card: the
  // repository's name, its folder or address with the one copy button, the
  // branch (its tooltip says what a branch change means), the name linking to the
  // host for a remote. At the bottom, a quiet Disconnect behind a confirmation; disconnect
  // from a local repository can also take the link out of the repository itself.
  // Reveal folder is an icon in the panel's tab strip (GitWeb.svelte).
  import { m } from "../../../lib/paraglide/messages.js";
  import Icon from "../../Icon.svelte";
  import IconButton from "../../IconButton.svelte";
  import Modal from "../../Modal.svelte";
  import GitSignInHelp from "./GitSignInHelp.svelte";

  let { connection, link, status, identity, local = false, missing = false, outdated = false } = $props();

  const busy = $derived(Boolean(link.busy));
  const remoteWeb = $derived(status.remote_web || "");
  // A problem that has its own fix in the callout; the sign-in help and the link error follow it.
  const problem = $derived(missing || !status.signed_in || outdated || Boolean(link.problem));
  // A local path shows as ~/... when it is in the person's home folder (not the shared /Users/Shared). The full path stays in the tooltip and on the copy button.
  const shown = $derived(local ? identity.full.replace(/^\/(?:home\/[^/]+|Users\/(?!Shared\/)[^/]+)\//, "~/") : identity.full);
  // A folder that is gone has no link to remove from the repository itself.
  const canUnlink = $derived(local && !missing);

  let disconnecting = $state(false);
  let alsoUnlink = $state(false);
  // The copy button says so for a moment after it has copied.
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

<section class="git-repo" aria-label={m.gitrepository_repository()}>
  {#if problem}
    <div class="git-callout">
      {#if missing}
        <p class="git-health lp-text-warning" role="alert"><Icon name="triangle-alert" size={14} /><span>{m.gitweb_status_missing()}</span></p>
        <p class="git-note">{m.gitweb_folder_gone()}</p>
        <p class="git-note">{m.gitrepository_missing_help()}</p>
        <button type="button" class="btn btn-sm lp-control-tonal-brand git-fix" disabled={busy} onclick={() => (disconnecting = true)}>{m.gitweb_disconnect()}</button>
      {:else if !status.signed_in}
        <p class="git-health lp-text-warning" role="alert"><Icon name="triangle-alert" size={14} /><span>{m.gitweb_status_sign_in()}</span></p>
        <p class="git-note">{m.gitweb_signin_lead()}</p>
        <button type="button" class="btn btn-sm lp-control-brand git-fix" disabled={busy} onclick={() => connection.login()}>
          {link.busy === "login" ? m.gitweb_sign_in_busy() : m.common_sign_in()}
        </button>
      {:else if outdated}
        <p class="git-health lp-text-warning" role="alert"><Icon name="triangle-alert" size={14} /><span>{m.desktopmismatch_feature_outdated()}</span></p>
      {/if}
      {#if link.problem}
        <p class="git-health lp-text-error" role="alert"><Icon name="triangle-alert" size={14} /><span>{link.problem}</span></p>
      {/if}
    </div>
  {/if}
  {#if link.signInHelp}
    <GitSignInHelp remote={link.signInHelp.remote} detail={link.signInHelp.detail} {busy}
                   onretry={() => connection.retry()} ondismiss={() => connection.dismiss()} />
  {/if}

  <div class="git-identity">
    <Icon name={identity.icon} size={18} />
    <div class="git-identity-text">
      {#if remoteWeb || identity.href}
        <a class="git-name" href={remoteWeb || identity.href} target="_blank" rel="noopener noreferrer">{identity.name}</a>
      {:else}
        <span class="git-name">{identity.name}</span>
      {/if}
      <p class="panel-meta git-location">
        <span class="git-location-text" data-tip-wait="long" data-tip={identity.full}>{shown}</span>
        <IconButton icon="copy" tone="plain" size="btn-icon-sm"
                    label={copied === "address" ? m.tokenreveal_copied() : local ? m.gitweb_copy_path() : m.gitweb_copy_address()}
                    onclick={() => copy("address", identity.full)} />
      </p>
      {#if status.branch}
        <p class="git-branch" data-tip-wait="long" data-tip={local ? m.gitrepository_branch_local() : m.gitrepository_branch_url()}>
          <Icon name="git-branch" size={14} /><span class="git-branch-name">{status.branch}</span>
        </p>
      {/if}
    </div>
  </div>

  {#if !missing}
    <div class="git-foot">
      <button type="button" class="git-disconnect" disabled={busy} onclick={() => (disconnecting = true)}>
        {link.busy === "disconnect" ? m.gitweb_disconnecting() : m.gitweb_disconnect()}
      </button>
    </div>
  {/if}
</section>

<Modal bind:open={disconnecting}
       title={m.gitweb_disconnect_title()}
       description={local ? m.gitweb_disconnect_local_body() : m.gitweb_disconnect_remote_body()}
       confirm={{ label: m.gitweb_disconnect(), tone: "error", onclick: () => { disconnecting = false; connection.disconnect({ unlink: canUnlink && alsoUnlink }); alsoUnlink = false; } }}>
  {#if canUnlink}
    <label class="git-check"><input type="checkbox" bind:checked={alsoUnlink} />{m.gitweb_disconnect_unlink()}</label>
  {/if}
</Modal>

<style>
  .git-repo { display: grid; grid-template-columns: minmax(0, 1fr); gap: calc(var(--spacing) * 4); }
  .git-callout { display: grid; gap: calc(var(--spacing) * 2); padding: calc(var(--spacing) * 3); border: 1px solid var(--color-divider); border-radius: .375rem; background: var(--color-row-hover); }
  .git-health { display: flex; align-items: flex-start; gap: calc(var(--spacing) * 1.5); margin: 0; overflow-wrap: anywhere; }
  .git-note { margin: 0; overflow-wrap: anywhere; }
  .git-fix { justify-self: start; }
  .git-identity { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: start; gap: calc(var(--spacing) * 3); }
  .git-identity-text { display: flex; flex-direction: column; gap: calc(var(--spacing) * 1.5); min-width: 0; }
  .git-name { min-width: 0; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-location { display: flex; align-items: center; gap: calc(var(--spacing) * 1); min-width: 0; margin: 0; font-family: var(--font-mono, monospace); }
  .git-location-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-branch { display: flex; align-items: center; gap: calc(var(--spacing) * 1.5); min-width: 0; margin: 0; font-family: var(--font-mono, monospace); }
  .git-branch-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-foot { padding-top: calc(var(--spacing) * 3); border-top: 1px solid var(--color-divider); }
  .git-disconnect { padding: .15rem .35rem; border: 0; border-radius: .25rem; background: none; color: var(--color-error-text); font: inherit; font-size: var(--panel-meta-size); cursor: pointer; }
  .git-disconnect:hover:not(:disabled) { background: var(--color-row-hover); }
  .git-disconnect:disabled { opacity: .5; cursor: default; }
  .git-check { display: flex; align-items: center; gap: calc(var(--spacing) * 2); }
  .git-repo a { color: var(--color-link); }
  @media (max-width: 767px) {
    .git-disconnect { min-height: 2.75rem; }
    .git-repo .btn { min-height: 2.75rem; }
  }
</style>
