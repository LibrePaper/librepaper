// Signing the desktop app in to this server, for the sync panel's Sign in
// button.
//
// It is two calls to the desktop app with the page between them. When the page
// has a session on the server, `approve` approves the code there. Otherwise the
// page opens the server's approval page in a new tab and asks the second call
// every few seconds until the code is approved.
import * as routes from "../desktop/connections.js";
import { LOGIN_PENDING } from "../desktop/connections.js";
import { m } from "../paraglide/messages.js";

// How often the second call is repeated while the desktop app has not yet seen
// the approval, and how long to wait between.
const COMPLETE_ATTEMPTS = 5;
const COMPLETE_DELAY_MS = 800;

// The same call while the person approves the code in another tab: how often
// it is asked, and how many times before the sign-in is given up on.
const APPROVAL_POLL_MS = 3000;
const APPROVAL_ATTEMPTS = 200;

const realWait = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));
const realOpen = (/** @type {string} */ url) => { globalThis.open?.(url, "_blank", "noopener"); };

/// Whether the desktop app refused `login/complete` only because the code has
/// not been approved yet.
const isPending = (/** @type {any} */ error) => error?.status === 400 && error?.body?.error === LOGIN_PENDING;

/** `signedIn` is asked each time Sign in is pressed: whether this page has a
 * session on the server, so the code can be approved here. `open` shows a page
 * in a new tab, and `origin` is the server the approval page is found under
 * when the desktop app does not name it.
 * @param {{ api?: typeof routes, project: string, signedIn?: () => boolean | Promise<boolean>, approve?: (userCode: string) => Promise<void>, open?: (url: string) => void, origin?: string, wait?: (ms: number) => Promise<void> }} options */
export function createDesktopSignIn({ api = routes, project, signedIn = () => true, approve = async () => {}, open = realOpen, origin = globalThis.location?.origin ?? "", wait = realWait }) {
  // Why the last sign-in failed.
  let problem = $state("");
  let busy = false;
  let closed = false;

  /// Asks the desktop app to finish the sign-in. It refuses while the approval
  /// has not reached it yet, so that refusal is tried again a few times.
  async function complete(/** @type {string} */ authorizationId) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await api.loginConnectionComplete(project, authorizationId);
      } catch (error) {
        if (!isPending(error) || closed || attempt === COMPLETE_ATTEMPTS) throw error;
        await wait(COMPLETE_DELAY_MS);
      }
    }
  }

  /// Asks the desktop app to finish the sign-in every few seconds while the
  /// person approves the code in another tab. It stops when disposed, and
  /// throws when the code is not approved within the limit.
  async function awaitApproval(/** @type {string} */ authorizationId) {
    for (let attempt = 1; attempt <= APPROVAL_ATTEMPTS; attempt += 1) {
      await wait(APPROVAL_POLL_MS);
      if (closed) return;
      try {
        await api.loginConnectionComplete(project, authorizationId);
        return;
      } catch (error) {
        if (!isPending(error)) throw error;
      }
    }
    throw new Error(m.web_connection_code_not_approved());
  }

  /// Where the server asks the person to approve a code, when the desktop app
  /// did not say.
  const verificationUrl = (/** @type {string} */ userCode) => `${origin.replace(/\/+$/, "")}/auth/device?code=${encodeURIComponent(userCode)}`;

  /// Signs the desktop app in. The page approves the code itself when it has a
  /// session on the server; otherwise it waits for the approval in another tab.
  /// A failure is kept in `state.problem`.
  async function login() {
    if (busy || closed) return;
    busy = true;
    problem = "";
    try {
      const here = await signedIn();
      const started = await api.loginConnection(project);
      if (here) {
        await approve(started.user_code);
        await complete(started.authorization_id);
      } else {
        // No session here to approve with, so the server's own page does it.
        open(started.verification_url || verificationUrl(started.user_code));
        await awaitApproval(started.authorization_id);
      }
    } catch (error) {
      if (!closed) problem = error?.status === 401 ? m.web_connection_sign_in_again() : error?.message || m.common_desktop_app_failed();
    } finally {
      busy = false;
    }
  }

  return {
    get state() { return { problem }; },
    login,
    dispose() { closed = true; },
  };
}
