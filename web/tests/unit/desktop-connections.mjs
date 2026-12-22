// The connection calls of a web project, using the production client and fake
// HTTP: which route each one reaches, with which method and body, and how a
// refusal arrives.
import assert from "node:assert/strict";
import * as client from "../../src/lib/desktop/client.js";
import { abortConnection, activityConnection, commitConnection, checkConnection, chooseLocalRepository, connectionStatus, connectLocalRepository, connectRepository, disconnectConnection, firstSyncConnection, loginConnection, loginConnectionComplete, pullConnection, pushConnection, readConnectionIgnore, saveConnectionIgnore, readConflictConnection, readFileConnection, resolveConnection, retryConnection, revealConnection, saveConflictConnection, switchBranchConnection, toProjectConnection, toRepositoryConnection, panelSupported } from "../../src/lib/desktop/connections.js";

globalThis.window = { __LIBREPAPER_DESKTOP__: { base: "lp-local://localhost/", version: "3.6.0", protocol: { oldest: 3, current: "3.6.0" } } };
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

const rules = { text: "build/\n", revision: "before" };
answer = () => response(200, rules);
assert.deepEqual(await readConnectionIgnore(project), rules);
assert.deepEqual(last(), { method: "POST", url: "lp-local://localhost/librepaper/local/connections/ignore/read", body: { project } });
const saved = { text: "*.aux\n", revision: "after" };
answer = () => response(200, saved);
assert.deepEqual(await saveConnectionIgnore(project, saved.text, rules.revision), saved);
assert.deepEqual(last(), { method: "POST", url: "lp-local://localhost/librepaper/local/connections/ignore/save", body: { project, text: saved.text, revision: rules.revision } });

// The status is read from the query, with the page address encoded.
const connected = { connected: true, signed_in: true, url: "https://github.com/you/paper.git", branch: "main", merging: null };
answer = () => response(200, connected);
assert.deepEqual(await connectionStatus(project), connected);
assert.equal(last().method, "GET");
assert.equal(last().url, `lp-local://localhost/librepaper/local/connections?project=${encodeURIComponent(project)}`);
assert.equal(last().body, undefined);

// Connecting sends the page address and the address, and answers the status.
answer = () => response(200, connected);
assert.deepEqual(await connectRepository(project, "https://github.com/you/paper.git"), connected);
assert.equal(last().method, "POST");
assert.ok(last().url.endsWith("librepaper/local/connections"));
assert.deepEqual(last().body, { project, url: "https://github.com/you/paper.git" });

// A repository already connected elsewhere is refused with its reason.
answer = () => response(409, { reason: "linked", error: "this repository is linked to another LibrePaper project" });
await assert.rejects(connectRepository(project, "https://github.com/you/paper.git"), (error) => error.status === 409 && error.body.reason === "linked");

// A local repository is chosen in the desktop app's dialog: only the project is sent.
const local = { connected: true, local: true, signed_in: true, path: "/home/me/paper", branch: "main", merging: null };
answer = () => response(200, local);
assert.deepEqual(await connectLocalRepository(project), local);
assert.equal(last().method, "POST");
assert.ok(last().url.endsWith("librepaper/local/connections/local"));
assert.deepEqual(last().body, { project });

// A cancelled dialog answers the status as it was.
answer = () => response(200, { connected: false, signed_in: true });
assert.deepEqual(await connectLocalRepository(project), { connected: false, signed_in: true });

// A folder that is not a repository is refused with its reason.
answer = () => response(400, { reason: "not-repository", error: "Choose the top folder of a git repository." });
await assert.rejects(connectLocalRepository(project), (error) => error.status === 400 && error.body.reason === "not-repository");

// A folder picked in the chooser is connected by its path, with the project.
answer = () => response(200, local);
assert.deepEqual(await connectLocalRepository(project, "/home/me/paper"), local);
assert.equal(last().method, "POST");
assert.ok(last().url.endsWith("librepaper/local/connections/local"));
assert.deepEqual(last().body, { project, path: "/home/me/paper" });

// Choosing a folder asks the desktop app's chooser and answers the path, or a cancel.
answer = () => response(200, { path: "/home/me/paper" });
assert.deepEqual(await chooseLocalRepository(project), { path: "/home/me/paper" });
assert.equal(last().method, "POST");
assert.ok(last().url.endsWith("librepaper/local/connections/local/choose"));
assert.deepEqual(last().body, { project });
answer = () => response(200, { cancelled: true });
assert.deepEqual(await chooseLocalRepository(project), { cancelled: true });

// Pull sends the project alone and answers what it wrote, or the conflicts it stopped at.
answer = () => response(200, { status: connected, pushed: { files: 3 } });
assert.deepEqual(await pullConnection(project), { status: connected, pushed: { files: 3 } });
assert.ok(last().url.endsWith("librepaper/local/connections/pull"));
assert.deepEqual(last().body, { project });
answer = () => response(200, { stopped: "conflicts", status: { ...connected, merging: { side: "repository", conflicts: ["a.tex"] } } });
assert.equal((await pullConnection(project)).stopped, "conflicts");

// A pull that changed files on the web is refused with the paths.
answer = () => response(409, { reason: "changed", paths: ["intro.tex"] });
await assert.rejects(pullConnection(project), (error) => error.status === 409 && error.body.reason === "changed" && error.body.paths[0] === "intro.tex");

// Push sends the project alone, and a repository that moved ahead is refused as behind.
answer = () => response(200, { status: connected, pushed: "pushed" });
assert.deepEqual(await pushConnection(project), { status: connected, pushed: "pushed" });
assert.ok(last().url.endsWith("librepaper/local/connections/push"));
assert.deepEqual(last().body, { project });
answer = () => response(409, { reason: "behind" });
await assert.rejects(pushConnection(project), (error) => error.status === 409 && error.body.reason === "behind");

// Resolving a file sends its path and the side to keep.
answer = () => response(200, connected);
await resolveConnection(project, "a.tex", "repository");
assert.ok(last().url.endsWith("librepaper/local/connections/resolve"));
assert.deepEqual(last().body, { project, path: "a.tex", keep: "repository" });

// Disconnecting sends the project and answers the status.
answer = () => response(200, { connected: false, signed_in: true });
assert.deepEqual(await disconnectConnection(project), { connected: false, signed_in: true });
assert.ok(last().url.endsWith("librepaper/local/connections/disconnect"));
assert.deepEqual(last().body, { project });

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


// An interrupted send is settled by its own route with the saved operation ID.
answer = () => response(409, { reason: "pending", error: "an earlier push was interrupted" });
await assert.rejects(pullConnection(project), (error) => error.status === 409 && error.body.reason === "pending");
answer = () => response(200, { status: connected, pushed: { files: 2 } });
assert.deepEqual(await retryConnection(project, "saved-operation"), { status: connected, pushed: { files: 2 } });
assert.equal(last().method, "POST");
assert.ok(last().url.endsWith("librepaper/local/connections/retry"));
assert.deepEqual(last().body, { project, pending_id: "saved-operation" });

// The Git panel's one-way routes each post the project and their own fields.
const ends = (suffix) => assert.ok(last().url.endsWith(`librepaper/local/connections/${suffix}`), last().url);

answer = () => response(200, { status: connected, review_token: "review-one", first_sync: null, project: null, branch: null, origin: null, steps: [] });
assert.equal((await checkConnection(project)).review_token, "review-one");
assert.equal(last().method, "POST");
ends("check");
assert.deepEqual(last().body, { project });

answer = () => response(200, { status: connected, pushed: { files: 2 }, origin: null, steps: [] });
await firstSyncConnection(project, "merge");
ends("first-sync");
assert.deepEqual(last().body, { project, keep: "merge" });
await firstSyncConnection(project, "project", "dev", "review-dev");
assert.deepEqual(last().body, { project, keep: "project", branch: "dev", review_token: "review-dev" });

answer = () => response(200, { status: connected, merged: "fast-forward", merged_project: true, steps: [] });
assert.equal((await toProjectConnection(project)).merged_project, true);
ends("to-project");
assert.deepEqual(last().body, { project, review_token: "", reviewed_deletions: [] });
await toProjectConnection(project, "Fix intro", "review-one", ["old.tex"]);
assert.deepEqual(last().body, { project, message: "Fix intro", review_token: "review-one", reviewed_deletions: ["old.tex"] });

answer = () => response(200, { status: connected, merged: "up-to-date", pushed: "pushed", target: "branch", compare_url: null, steps: [] });
await toRepositoryConnection(project);
ends("to-repository");
assert.deepEqual(last().body, { project, target: "branch", review_token: "", reviewed_deletions: [] });
await toRepositoryConnection(project, "review", "review-two", ["old.tex"]);
assert.deepEqual(last().body, { project, target: "review", review_token: "review-two", reviewed_deletions: ["old.tex"] });

answer = () => response(200, { path: "a.tex", side: "outgoing", old: "a", new: "b", binary: false, too_large: false });
assert.equal((await readFileConnection(project, "a.tex", "outgoing", "review-two")).side, "outgoing");
ends("file");
assert.deepEqual(last().body, { project, path: "a.tex", side: "outgoing", review_token: "review-two" });

answer = () => response(200, { status: connected });
await switchBranchConnection(project, "dev");
ends("branch");
assert.deepEqual(last().body, { project, branch: "dev" });

answer = () => response(200, connected);
await abortConnection(project, "merge-one");
ends("abort");
assert.deepEqual(last().body, { project, review_token: "merge-one" });

// Commit merge and the activity log are POSTs with the project.
answer = () => response(200, connected);
assert.deepEqual(await commitConnection(project, "merge-two"), connected);
ends("commit");
assert.deepEqual(last().body, { project, review_token: "merge-two" });
answer = () => response(409, { reason: "conflicts", paths: ["a.tex"], error: "conflicts left" });
await assert.rejects(commitConnection(project), (error) => error.status === 409 && error.body.paths[0] === "a.tex");

answer = () => response(200, { entries: [{ action: "commit", ok: true, at: "2026-12-10T10:00:00Z", summary: {}, steps: [] }] });
assert.equal((await activityConnection(project)).entries[0].action, "commit");
ends("activity");
assert.deepEqual(last().body, { project });

answer = () => response(200, { path: "a.tex", side: "repository", base: null, current: "a", incoming: "b", merged: "x", revision: "r1" });
assert.equal((await readConflictConnection(project, "a.tex")).path, "a.tex");
ends("conflict/read");
assert.deepEqual(last().body, { project, path: "a.tex" });
answer = () => response(400, { reason: "binary", error: "not text" });
await assert.rejects(readConflictConnection(project, "a.png"), (error) => error.status === 400 && error.body.reason === "binary");

answer = () => response(200, connected);
await saveConflictConnection(project, "a.tex", "merged text", "r1");
ends("conflict/save");
assert.deepEqual(last().body, { project, path: "a.tex", text: "merged text", revision: "r1" });
answer = () => response(400, { reason: "markers", error: "markers left" });
await assert.rejects(saveConflictConnection(project, "a.tex", "<<<<<<< x", "r1"), (error) => error.body.reason === "markers");

answer = () => response(200, { ok: true });
assert.deepEqual(await revealConnection(project), { ok: true });
ends("reveal");
assert.deepEqual(last().body, { project });

// The new choices of resolve, and unlink on connect, connect local and disconnect, go in the body.
answer = () => response(200, connected);
await resolveConnection(project, "a.tex", "incoming");
assert.deepEqual(last().body, { project, path: "a.tex", keep: "incoming" });
await resolveConnection(project, "a.tex", "incoming", "revision-1");
assert.deepEqual(last().body, { project, path: "a.tex", keep: "incoming", revision: "revision-1" });
await connectRepository(project, "https://github.com/you/paper.git", { unlink: true });
assert.deepEqual(last().body, { project, url: "https://github.com/you/paper.git", unlink: true });
await connectLocalRepository(project, "/home/me/paper", { unlink: true });
assert.deepEqual(last().body, { project, path: "/home/me/paper", unlink: true });
await disconnectConnection(project, { unlink: true });
assert.deepEqual(last().body, { project, unlink: true });
await disconnectConnection(project, { unlink: false });
assert.deepEqual(last().body, { project });

// A refusal because another project holds the link names it.
answer = () => response(409, { reason: "linked", linked_to: "https://app.example/docs/other", error: "linked" });
await assert.rejects(connectRepository(project, "https://github.com/you/paper.git"), (error) => error.body.linked_to === "https://app.example/docs/other");

// The panel's routes need a desktop app at 3.5.0; outside the app there is nothing to be older.
{
  assert.equal(panelSupported(), true);
  window.__LIBREPAPER_DESKTOP__ = { base: "lp-local://localhost/", version: "3.4.0", protocol: { oldest: 3, current: "3.4.0" } };
  assert.equal(panelSupported(), false);
  window.__LIBREPAPER_DESKTOP__ = { base: "lp-local://localhost/", version: "3.5.0", protocol: { oldest: 3, current: "3.5.0" } };
  assert.equal(panelSupported(), true);
  delete window.__LIBREPAPER_DESKTOP__;
  assert.equal(panelSupported(), true);
}

console.log("desktop-connections: connection routes, bodies and refusals");
