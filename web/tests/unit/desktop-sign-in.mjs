// Signing the desktop app in, over a stand-in for the two login routes.
import assert from "node:assert/strict";
import { loadRunes } from "../helpers/runes.mjs";

const { createDesktopSignIn } = await loadRunes(new URL("../../src/lib/reader/desktop-sign-in.svelte.js", import.meta.url));

const refused = (status, body, message = body?.error || "The LibrePaper desktop app refused the request.") =>
  Object.assign(new Error(message), { name: "Refused", status, body });
const pending = () => refused(400, { error: "sign in and approve the code, then retry" });
const noWait = async () => {};
const project = "https://app.example/docs/paper";

// A stand-in for the routes. `calls` records what was asked, project first.
function routes(complete = () => ({ signed_in: true })) {
  const calls = [];
  const api = {
    async loginConnection(...args) {
      calls.push(["loginConnection", ...args]);
      return { authorization_id: "auth-1", user_code: "ABCD-EFGH" };
    },
    async loginConnectionComplete(...args) {
      calls.push(["loginConnectionComplete", ...args]);
      return complete();
    },
  };
  return { api, calls };
}

// Signed in, the page approves the code itself, then finishes the sign-in.
{
  const approved = [];
  const { api, calls } = routes();
  const signIn = createDesktopSignIn({ api, project, signedIn: () => true, approve: async (code) => { approved.push(code); }, wait: noWait });
  await signIn.login();
  assert.deepEqual(approved, ["ABCD-EFGH"]);
  assert.deepEqual(calls, [["loginConnection", project], ["loginConnectionComplete", project, "auth-1"]]);
  assert.equal(signIn.state.problem, "");
}

// The finish is tried again while the code is still pending.
{
  let tries = 0;
  const { api } = routes(() => { tries += 1; if (tries < 3) throw pending(); return { signed_in: true }; });
  const signIn = createDesktopSignIn({ api, project, approve: async () => {}, wait: noWait });
  await signIn.login();
  assert.equal(tries, 3);
  assert.equal(signIn.state.problem, "");
}

// Without a session on the server the page opens the approval page and waits for the code.
{
  const opened = [];
  let polls = 0;
  const { api } = routes(() => { polls += 1; if (polls < 2) throw pending(); return { signed_in: true }; });
  const signIn = createDesktopSignIn({ api, project, signedIn: () => false, open: (url) => opened.push(url), origin: "https://app.example", wait: noWait });
  await signIn.login();
  assert.deepEqual(opened, ["https://app.example/auth/device?code=ABCD-EFGH"]);
  assert.equal(polls, 2);
  assert.equal(signIn.state.problem, "");
}

// A sign-in that fails says why.
{
  const { api } = routes(() => { throw refused(400, { error: "The sign-in expired." }); });
  const signIn = createDesktopSignIn({ api, project, approve: async () => {}, wait: noWait });
  await signIn.login();
  assert.equal(signIn.state.problem, "The sign-in expired.");
}

// Disposing ends the wait for an approval in another tab.
{
  const { api, calls } = routes(() => { throw pending(); });
  let signIn;
  signIn = createDesktopSignIn({ api, project, signedIn: () => false, open: () => {}, wait: async () => { signIn.dispose(); } });
  await signIn.login();
  assert.deepEqual(calls, [["loginConnection", project]]);
  assert.equal(signIn.state.problem, "");
}

console.log("desktop-sign-in: approval here or in another tab, pending retries, failures and disposal");
