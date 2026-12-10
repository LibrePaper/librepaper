<script>
  import Nav from "./Nav.svelte";
  import Icon from "./Icon.svelte";
  import Logo from "./Logo.svelte";
  import LegalNotice from "./LegalNotice.svelte";
  import SwitchServerDialog from "./SwitchServerDialog.svelte";
  import { me as whoami, SHELL_HEADERS } from "../lib/api.js";
  import { INSTALL_URL, desktop } from "../lib/desktop/client.js";
  import { BACKUPS_URL } from "../lib/site-links.js";
  import { m } from "../lib/paraglide/messages.js";

  // The page the server shows when there is more than one way in. It is served
  // for /auth/login and for /auth/desktop/done, so the choice is made here and
  // every other page can link to the one address without knowing what this
  // deployment configured.
  /** @type {{providers?: {id: string, kind: string, label: string}[], legal?: {terms_url?: string | null, privacy_url?: string | null} | null}} */
  let me = $state({});
  $effect(() => {
    whoami().then((who) => (me = who ?? {}));
  });

  // Carried through from the query rather than read off location.pathname:
  // this page is not where the person was going.
  const query = new URLSearchParams(location.search);
  const next = query.get("next") || "/";
  const signedOut = query.has("signed_out");
  const handoffFailed = query.has("handoff_failed");
  const href = (provider) => `/auth/login/${provider.id}?next=${encodeURIComponent(next)}`;

  // After the browser signs in, the server sends the window to /auth/desktop/done
  // with a one-time code. The code is only shown or used when it is well formed.
  const HEX64 = /^[0-9a-f]{64}$/;
  // The attempt ties the code to this window's sign-in; without a well-formed one there is no hand-off.
  const codeParam = query.get("code") ?? "";
  const attemptParam = query.get("attempt") ?? "";
  const handoffCode = location.pathname === "/auth/desktop/done" && HEX64.test(codeParam) && HEX64.test(attemptParam) ? codeParam : "";
  const handoffAttempt = handoffCode ? attemptParam : "";
  const handoffHref = `librepaper://signin?origin=${encodeURIComponent(location.origin)}&code=${handoffCode}&attempt=${handoffAttempt}`;

  // Only the desktop app can switch the server it opens, so only it offers the choice.
  const inDesktop = Boolean(desktop());
  let changing = $state(false);

  // Desktop only: the provider the system browser is signing in with, while waiting.
  /** @type {{id: string, kind: string, label: string} | null} */
  let waiting = $state(null);
  let busy = $state(false);
  let message = $state("");
  let codeText = $state("");
  let copied = $state(false);

  // A plain browser with one way in has nothing to choose, so it goes straight there.
  // The desktop app never does this: the person clicks, so the browser never opens by surprise.
  let continued = false;
  $effect(() => {
    if (continued || inDesktop || location.pathname !== "/auth/login" || signedOut || handoffFailed) return;
    const providers = me.providers ?? [];
    if (providers.length !== 1) return;
    continued = true;
    location.replace(href(providers[0]));
  });

  // Hands the person to the browser in three steps: the shell records the pending
  // sign-in and returns its challenge, the server is told the challenge (so only this
  // window can finish it), and then the shell opens the system browser. When the shell
  // has no such route (an older app), the sign-in runs in this window instead.
  async function signInInBrowser(provider) {
    busy = true;
    message = "";
    const challenge = await startShellSignIn(provider);
    if (!challenge) {
      location.href = href(provider);
      return;
    }
    if (!(await registerAttempt(challenge))) {
      message = m.signin_could_not_reach_app();
      busy = false;
      return;
    }
    if ((await openSystemBrowser()) === 204) {
      waiting = provider;
    } else {
      message = m.signin_could_not_reach_app();
    }
    busy = false;
  }

  // Desktop only: asks the shell to begin a sign-in for this provider. Returns the
  // challenge, or "" when the shell is missing or did not answer with a valid one.
  async function startShellSignIn(provider) {
    try {
      const response = await fetch(`${desktop().base}shell/sign-in`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: provider.id, next }),
      });
      if (response.status !== 200) return "";
      const body = await response.json();
      return HEX64.test(body?.challenge ?? "") ? body.challenge : "";
    } catch {
      return "";
    }
  }

  // Tells the server which challenge this window holds. Only a 204 counts as success.
  async function registerAttempt(challenge) {
    try {
      const response = await fetch("/api/auth/desktop/attempt", {
        method: "POST",
        headers: { ...SHELL_HEADERS, "content-type": "application/json" },
        body: JSON.stringify({ challenge }),
      });
      return response.status === 204;
    } catch {
      return false;
    }
  }

  // Asks the shell to open the system browser for the pending sign-in. Returns the HTTP status
  // (0 when the request failed). Only 204 counts as success; 409 means the pending sign-in has expired.
  async function openSystemBrowser() {
    try {
      const response = await fetch(`${desktop().base}shell/sign-in/open`, { method: "POST" });
      return response.status;
    } catch {
      return 0;
    }
  }

  // The waiting state's "Open the browser again": same pending sign-in, so only the browser is reopened.
  async function openBrowserAgain() {
    busy = true;
    message = "";
    const status = await openSystemBrowser();
    if (status === 409) {
      waiting = null;
      codeText = "";
      message = m.signin_expired();
    } else if (status !== 204) {
      message = m.signin_could_not_reach_app();
    }
    busy = false;
  }

  function onProvider(event, provider) {
    if (!inDesktop) return;
    event.preventDefault();
    if (!busy) signInInBrowser(provider);
  }

  async function cancelSignIn() {
    busy = true;
    try {
      await fetch(`${desktop().base}shell/sign-in/cancel`, { method: "POST" });
    } catch {
      // Nothing to undo here: the pending sign-in expires on its own.
    }
    busy = false;
    waiting = null;
    codeText = "";
    message = "";
  }

  async function finishWithCode(event) {
    event.preventDefault();
    const value = codeText.trim().toLowerCase();
    if (!HEX64.test(value)) {
      message = m.signin_code_invalid();
      return;
    }
    busy = true;
    message = "";
    let finished = false;
    try {
      const response = await fetch(`${desktop().base}shell/sign-in/finish`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: value }),
      });
      // 204: the shell navigates this window, so the buttons stay disabled.
      finished = response.status === 204;
      if (!finished && response.status === 409) {
        waiting = null;
        codeText = "";
        message = m.signin_expired();
      } else if (!finished) {
        message = m.signin_could_not_reach_app();
      }
    } catch {
      message = m.signin_could_not_reach_app();
    }
    if (!finished) busy = false;
  }

  // The hand-off page opens the app once, by itself. The button is there if that did not work.
  $effect(() => {
    if (handoffCode) location.href = handoffHref;
  });

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(handoffCode);
      copied = true;
      setTimeout(() => (copied = false), 2000);
    } catch {
      // The code is in a readonly field, so it can still be selected by hand.
    }
  }
</script>

<Nav {me} signIn={false} />
<main id="main" tabindex="-1" class="signin-main">
  <section class="signin-form" aria-labelledby="signin-title">
    <div class="signin-head">
      <Logo size="signin" />
      <h1 id="signin-title">{m.signin_title()}</h1>
    </div>
    {#if signedOut}<p class="signin-signed-out" role="status">{m.signin_signed_out()}</p>{/if}
    {#if handoffFailed}<p class="signin-signed-out" role="status">{m.signin_handoff_failed()}</p>{/if}
    {#if !handoffCode}
      <!-- The service is young and may change under people, so a local copy kept
           by the desktop app is the safety net. -->
      <div class="signin-warning" role="note">
        <p><strong>{m.signin_experimental()}</strong> {m.signin_may_change()}</p>
        <p>{m.signin_recommend_before_app()} <a href={INSTALL_URL} target="_blank" rel="noreferrer">{m.signin_app_link()}</a> {m.signin_recommend_before_backups()} <a href={BACKUPS_URL} target="_blank" rel="noreferrer">{m.signin_backups_link()}</a> {m.signin_recommend_after()}</p>
      </div>
    {/if}
    {#if handoffCode}
      <div class="signin-handoff">
        <p class="signin-handoff-title" role="status">{m.signin_signed_in()}</p>
        <p class="signin-signed-out">{m.signin_return_to_app()}</p>
        <a class="signin-provider signin-provider-primary" href={handoffHref}>{m.signin_open_app()}</a>
        <label class="signin-field-label" for="signin-handoff-code">{m.signin_app_did_not_open()}</label>
        <div class="signin-code-row">
          <input id="signin-handoff-code" class="signin-code-input" type="text" readonly value={handoffCode} autocomplete="off" spellcheck="false" />
          <button class="signin-code-button" type="button" onclick={copyCode}>{copied ? m.tokenreveal_copied() : m.common_copy()}</button>
        </div>
        <p class="signin-field-label">{m.signin_code_private()}</p>
      </div>
    {:else}
      {#if message}<p class="signin-message" role="alert">{message}</p>{/if}
      {#if waiting}
        <div class="signin-waiting">
          <p class="signin-handoff-title">{m.signin_continue_in_browser()}</p>
          <p class="signin-signed-out">{m.signin_finish_in_browser({ label: waiting.label })}</p>
          <div class="signin-waiting-actions">
            <button class="signin-provider signin-provider-primary" type="button" disabled={busy} onclick={openBrowserAgain}>{m.signin_open_browser_again()}</button>
            <button class="signin-text-button" type="button" disabled={busy} onclick={cancelSignIn}>{m.common_cancel()}</button>
          </div>
          <form class="signin-code-form" onsubmit={finishWithCode}>
            <label class="signin-field-label" for="signin-finish-code">{m.signin_paste_code()}</label>
            <div class="signin-code-row">
              <input id="signin-finish-code" class="signin-code-input" type="text" autocomplete="off" spellcheck="false" disabled={busy} bind:value={codeText} />
              <button class="signin-code-button" type="submit" disabled={busy}>{m.common_sign_in()}</button>
            </div>
          </form>
        </div>
      {:else}
        <div class="signin-providers">
          {#each me.providers ?? [] as provider (provider.id)}
            <a class="signin-provider" href={href(provider)} aria-disabled={busy} onclick={(event) => onProvider(event, provider)}>
              <span class="signin-provider-content">
                <span class="signin-provider-icon" aria-hidden="true">
                  {#if provider.kind === "github"}
                    <Icon name="github" size={20} />
                  {:else if provider.kind === "google"}
                    <img src="/assets/google-g.svg" width="20" height="20" alt="" />
                  {:else if provider.kind === "orcid"}
                    <img src="/assets/orcid-id.svg" width="20" height="20" alt="" />
                  {:else}
                    <Icon name="key" size={20} />
                  {/if}
                </span>
                <span>{m.signin_continue({ label: provider.label })}</span>
              </span>
            </a>
          {/each}
        </div>
      {/if}
    {/if}
    {#if me.legal?.terms_url || me.legal?.privacy_url}
      <p class="signin-legal"><LegalNotice legal={me.legal} /></p>
    {/if}
  </section>
  {#if inDesktop}
    <!-- The Change button opens the same dialog the account menu uses, so the switch is made the same way everywhere. -->
    <footer class="signin-server">
      <span class="signin-server-host">{location.host}</span>
      <button class="signin-server-link signin-server-change" type="button" onclick={() => (changing = true)}>{m.signin_change_server()}</button>
    </footer>
    <SwitchServerDialog bind:open={changing} />
  {/if}
</main>

<style>
  .signin-main {
    min-height: calc(100dvh - var(--librepaper-bar));
    display: grid;
    grid-template-rows: 1fr auto;
    justify-items: center;
    padding: 2.5rem 1rem 1rem;
  }

  .signin-form {
    align-self: center;
    display: grid;
    gap: 1.5rem;
    width: min(100%, 26rem);
    color: var(--color-text);
  }

  .signin-head {
    display: grid;
    gap: 1.25rem;
  }

  h1 {
    margin: 0;
    color: var(--color-text);
    font-size: 1.5rem;
    font-weight: 650;
    line-height: 1.25;
    text-wrap: balance;
  }

  .signin-signed-out {
    margin: 0;
    color: var(--color-text-secondary);
  }

  .signin-handoff,
  .signin-waiting,
  .signin-code-form {
    display: grid;
    gap: 0.75rem;
  }

  .signin-handoff-title {
    margin: 0;
    color: var(--color-text);
    font-size: 1.0625rem;
    font-weight: 650;
  }

  .signin-message {
    margin: 0;
    color: var(--color-error-text);
    font-size: 0.9375rem;
  }

  .signin-field-label {
    color: var(--color-text-secondary);
    font-size: 0.875rem;
  }

  .signin-waiting-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem 1rem;
  }

  .signin-waiting-actions .signin-provider {
    flex: 1 1 14rem;
  }

  .signin-code-row {
    display: flex;
    gap: 0.5rem;
  }

  .signin-code-input {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 2.75rem;
    padding: 0.5rem 0.75rem;
    border: 1px solid var(--color-border);
    border-radius: 9px;
    background: var(--color-raised);
    color: var(--color-text);
    font: inherit;
    font-family: var(--font-mono, monospace);
    font-size: 0.9375rem;
  }

  .signin-code-input:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
  }

  .signin-code-button {
    min-height: 2.75rem;
    padding: 0.5rem 1rem;
    border: 1px solid var(--color-border);
    border-radius: 9px;
    background: var(--color-raised);
    color: var(--color-text);
    font: inherit;
    font-weight: 550;
    cursor: pointer;
  }

  .signin-code-button:hover:not(:disabled) {
    border-color: var(--color-border-strong);
    background: var(--color-row-hover);
  }

  .signin-code-button:disabled,
  .signin-provider[aria-disabled="true"],
  .signin-provider:disabled {
    opacity: 0.6;
    cursor: progress;
  }

  .signin-code-button:focus-visible,
  .signin-text-button:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
  }

  .signin-text-button {
    padding: 0;
    border: 0;
    background: none;
    color: var(--color-text-secondary);
    font: inherit;
    font-size: 0.9375rem;
    text-decoration: underline;
    cursor: pointer;
  }

  .signin-text-button:disabled {
    opacity: 0.6;
    cursor: progress;
  }

  .signin-providers {
    display: grid;
    gap: 0.75rem;
  }

  .signin-provider {
    display: flex;
    min-height: 3rem;
    align-items: center;
    justify-content: center;
    padding: 0.5rem 1rem;
    border: 1px solid var(--color-border);
    border-radius: 9px;
    background: var(--color-raised);
    color: var(--color-text);
    font: inherit;
    font-size: 0.9375rem;
    font-weight: 550;
    text-decoration: none;
    cursor: pointer;
    transition: background-color 120ms ease, border-color 120ms ease;
  }

  .signin-provider-primary {
    border-color: var(--color-brand);
    background: var(--color-brand);
    color: var(--color-on-brand);
  }

  .signin-provider-primary:hover:not(:disabled) {
    border-color: var(--color-brand-hover);
    background: var(--color-brand-hover);
  }

  .signin-provider:hover {
    border-color: var(--color-border-strong);
    background: var(--color-row-hover);
  }

  .signin-provider:active {
    background: var(--color-row-selected);
  }

  .signin-provider:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
  }

  .signin-provider-content {
    display: inline-flex;
    width: min(100%, 12rem);
    align-items: center;
    gap: 0.625rem;
  }

  .signin-provider-icon {
    display: grid;
    width: 20px;
    height: 20px;
    flex: 0 0 20px;
    place-items: center;
  }

  .signin-provider-icon :global(svg) {
    width: 20px;
    height: 20px;
  }

  .signin-legal {
    margin: 0;
  }

  .signin-warning {
    padding: 0.875rem 1rem;
    border: 1px solid var(--color-warning-border);
    border-left: 4px solid var(--color-warning-solid);
    border-radius: 9px;
    background: var(--color-warning-bg);
    color: var(--color-warning-text);
    font-size: 0.9375rem;
    line-height: 1.5;
  }

  .signin-warning p {
    margin: 0;
  }

  .signin-warning p + p {
    margin-top: 0.5rem;
  }

  .signin-warning a {
    color: inherit;
    text-decoration: underline;
    font-weight: 600;
  }

  .signin-server {
    width: 100%;
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: baseline;
    gap: 0.25rem 1rem;
    padding-top: 2rem;
    font-size: 0.8125rem;
    color: var(--color-text-secondary);
  }

  .signin-server-link {
    justify-self: start;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-decoration: underline;
    cursor: pointer;
  }

  .signin-server-link:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
  }

  @media (max-width: 36rem) {
    .signin-main {
      padding: 1.5rem 1rem 1rem;
    }
  }

  @media (max-height: 40rem) {
    .signin-form {
      align-self: start;
    }
  }
</style>
