// The sign-in calls of the desktop app, using the production client and fake
// HTTP: which route each one reaches, with which method and body, and how a
// refusal arrives.
import assert from "node:assert/strict";
import * as client from "../../src/lib/desktop/client.js";
import { loginConnection, loginConnectionComplete } from "../../src/lib/desktop/connections.js";

globalThis.window = { __LIBREPAPER_DESKTOP__: { base: "lp-local://localhost/", version: "3.7.0", protocol: { oldest: 3, current: "3.7.0" } } };
client._testing.reset();

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, clone() { return response(status, body); } };
}
const calls = [];
let answer;
client._testing.inject({
  fetch: async (url, init = {}) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    return answer();
  },
});
const last = () => calls.at(-1);
const project = "https://app.example/docs/paper";

// Signing in is two calls: a code handed out at once, then the finish with the authorization.
answer = () => response(200, { authorization_id: "auth-1", user_code: "ABCD-EFGH" });
assert.deepEqual(await loginConnection(project), { authorization_id: "auth-1", user_code: "ABCD-EFGH" });
assert.ok(last().url.endsWith("librepaper/local/connections/login"));
assert.deepEqual(last().body, { project });
answer = () => response(200, { connected: false, signed_in: true });
await loginConnectionComplete(project, "auth-1");
assert.ok(last().url.endsWith("librepaper/local/connections/login/complete"));
assert.deepEqual(last().body, { project, authorization_id: "auth-1" });

// A code not yet approved is a 400 that the controller waits on.
answer = () => response(400, { error: "sign in and approve the code, then retry" });
await assert.rejects(loginConnectionComplete(project, "auth-1"), (error) => error.status === 400);

console.log("desktop-connections: sign-in routes, bodies and refusals");
