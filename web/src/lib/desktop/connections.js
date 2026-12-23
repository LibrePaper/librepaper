// Signing the desktop app in to a web server, through the `connections/login`
// routes of its local service. A refusal is a `Refused` error carrying `status`
// and the parsed `body`.
import { send } from "./client.js";

/// What the desktop app answers to `login/complete` while the code it handed
/// out has not been approved yet. Any other 400 means the sign-in expired.
export const LOGIN_PENDING = "sign in and approve the code, then retry";

const route = (step) => `connections/${step}`;

/** Starts signing in to the web server. The desktop app answers at once with
 * a code to approve.
 * @param {string} project
 * @returns {Promise<{ authorization_id: string, user_code: string, verification_url?: string }>} */
export async function loginConnection(project) {
  const response = await send("POST", route("login"), { jsonBody: { project } });
  return response.json();
}

/** Finishes the sign-in once the code is approved. While the code is still
 * pending the desktop app refuses with a 400.
 * @param {string} project @param {string} authorizationId */
export async function loginConnectionComplete(project, authorizationId) {
  const response = await send("POST", route("login/complete"), { jsonBody: { project, authorization_id: authorizationId } });
  return response.json();
}
