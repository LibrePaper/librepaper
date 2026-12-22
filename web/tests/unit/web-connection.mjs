// The desktop app's connection of a web project to a git repository, over a
// stand-in for the connections routes: what each action asks, what it says
// back, and the refusals the panel shows instead of failing.
import assert from "node:assert/strict";
import { loadRunes } from "../helpers/runes.mjs";

const { createWebConnection } = await loadRunes(new URL("../../src/lib/reader/web-connection.svelte.js", import.meta.url));

const refused = (status, body, message = body?.error || "The LibrePaper desktop app refused the request.") =>
  Object.assign(new Error(message), { name: "Refused", status, body });
const pending = () => refused(400, { error: "sign in and approve the code, then retry" });
const noWait = async () => {};
const project = "https://app.example/docs/paper";
const reviewChanged = "The comparison changed. Review the latest changes before syncing.";

// A stand-in for the routes. Each answer is a value, an Error to throw, or a
// function of the call. `calls` records what was asked, project first.
const reads = [];
function routes(answers) {
  reads.length = 0;
  const calls = [];
  const api = {};
  for (const name of ["connectionStatus", "connectRepository", "connectLocalRepository", "chooseLocalRepository", "checkConnection", "firstSyncConnection", "toRepositoryConnection", "toProjectConnection", "readFileConnection", "switchBranchConnection", "abortConnection", "commitConnection", "activityConnection", "readConflictConnection", "saveConflictConnection", "revealConnection", "resolveConnection", "retryConnection", "loginConnection", "loginConnectionComplete", "disconnectConnection"]) {
    api[name] = async (...args) => {
      // The activity log is read after most actions; it is counted apart so each test's calls stay about what it tests.
      if (name === "activityConnection") reads.push(args);
      else calls.push([name, ...args]);
      const answer = typeof answers[name] === "function" ? answers[name](...args) : answers[name];
      if (answer instanceof Error) throw answer;
      return answer;
    };
  }
  return { api, calls };
}

const connected = { connected: true, signed_in: true, url: "https://github.com/you/paper.git", branch: "main", merging: null };
const merging = { ...connected, merging: { side: "repository", conflicts: ["a.tex", "b.tex"] }, merge_review_token: "merge-one" };
const checked = { status: connected, review_token: "review-1", first_sync: null, project: { versions: [], versions_total: 0, files: [] }, branch: null, origin: null, steps: [] };
const firstChecked = { ...checked, first_sync: { preview: { local_only: [], project_only: ["a.tex"], different: [], blocked: [], equal: [], excluded: [] }, branches: [], branch: "main" } };
const withFile = { ...checked, branch: { files: [{ path: "a.tex", change: "modified" }], message: "", author: null } };

// A panel that has read its check, as the panel does before any transfer. The
// calls it made are forgotten, so a test sees only its own.
async function checkedWeb(answers, options = {}) {
  const { api, calls } = routes({ checkConnection: checked, ...answers });
  const web = createWebConnection({ api, project, ...options });
  await web.check();
  calls.length = 0;
  return { web, api, calls };
}
const names = (calls) => calls.map(([name]) => name);

// The last operation, for the summary line: everything but its time.
const summary = (/** @type {any} */ last) => {
  assert.equal(typeof last.at, "number");
  const { at, ...rest } = last;
  return rest;
};

// The first read fills the state, and says it has arrived.
{
  const { api, calls } = routes({ connectionStatus: { connected: false, signed_in: true } });
  const web = createWebConnection({ api, project });
  assert.equal(web.state.loaded, false);
  await web.refresh();
  assert.equal(web.state.loaded, true);
  assert.deepEqual(web.state.status, { connected: false, signed_in: true });
  assert.deepEqual(calls, [["connectionStatus", project]]);
}

// Connecting clones the address and shows the connected status.
{
  const { api, calls } = routes({ connectRepository: connected, checkConnection: checked });
  const web = createWebConnection({ api, project });
  await web.connect("  https://github.com/you/paper.git  ");
  assert.deepEqual(calls, [["connectRepository", project, "https://github.com/you/paper.git", { unlink: false }], ["checkConnection", project, ""]]);
  assert.deepEqual(web.state.status, connected);
  assert.equal(web.state.busy, "");
}

// A connection that is refused says why, and nothing is left busy.
{
  const { api } = routes({ connectRepository: refused(500, {}, "The clone failed.") });
  const web = createWebConnection({ api, project });
  await web.connect("https://github.com/you/paper.git");
  assert.equal(web.state.problem, "The clone failed.");
  assert.equal(web.state.busy, "");
}

// A repository linked to another project names it instead of failing, and
// connecting again with unlink goes through and forgets the name.
{
  const other = "https://app.example/docs/other";
  let linked = true;
  const { api, calls } = routes({
    connectRepository: () => { if (linked) throw refused(409, { reason: "linked", linked_to: other }, "linked"); return connected; },
    connectLocalRepository: () => { if (linked) throw refused(409, { reason: "linked", linked_to: other }, "linked"); return connected; },
    checkConnection: checked,
  });
  const web = createWebConnection({ api, project });
  await web.connect("https://github.com/you/paper.git");
  assert.equal(web.state.linkedTo, other);
  assert.equal(web.state.problem, "");
  linked = false;
  await web.connect("https://github.com/you/paper.git", { unlink: true });
  assert.deepEqual(calls.at(-2), ["connectRepository", project, "https://github.com/you/paper.git", { unlink: true }]);
  assert.equal(web.state.linkedTo, "");
  assert.deepEqual(web.state.status, connected);

  linked = true;
  const local = createWebConnection({ api, project });
  await local.connectLocal("/x");
  assert.equal(local.state.linkedTo, other);
  linked = false;
  await local.connectLocal("/x", { unlink: true });
  assert.deepEqual(calls.at(-2), ["connectLocalRepository", project, "/x", { unlink: true }]);
  assert.equal(local.state.linkedTo, "");
}

// Connecting a local repository asks for the folder dialog and shows the local status.
{
  const local = { connected: true, local: true, signed_in: true, path: "/home/me/paper", branch: "main", merging: null };
  const { api, calls } = routes({ connectLocalRepository: local, checkConnection: { ...checked, status: local } });
  const web = createWebConnection({ api, project });
  await web.connectLocal();
  assert.deepEqual(calls, [["connectLocalRepository", project, "", { unlink: false }], ["checkConnection", project, ""]]);
  assert.deepEqual(web.state.status, local);
  assert.equal(web.state.problem, "");
  assert.equal(web.state.busy, "");
}

// A folder chosen in the desktop app's chooser is connected at its path, which
// also names the remote in sign-in help.
{
  const local = { connected: true, local: true, signed_in: true, path: "/x", branch: "main", merging: null };
  const { api, calls } = routes({ connectLocalRepository: local, checkConnection: { ...checked, status: local } });
  const web = createWebConnection({ api, project });
  await web.connectLocal("/x");
  assert.deepEqual(calls, [["connectLocalRepository", project, "/x", { unlink: false }], ["checkConnection", project, ""]]);
  assert.deepEqual(web.state.status, local);
  assert.equal(web.state.busy, "");
}

// Choosing a folder answers the path while the panel is busy with "choose", and
// changes neither the status nor the refusal.
{
  let web;
  let busyDuringChoice = "";
  const { api } = routes({
    connectionStatus: connected,
    chooseLocalRepository: () => {
      busyDuringChoice = web.state.busy;
      return { path: "/home/me/My Papers" };
    },
  });
  web = createWebConnection({ api, project });
  await web.refresh();
  const before = web.state.status;
  assert.equal(await web.choose(), "/home/me/My Papers");
  assert.equal(busyDuringChoice, "choose");
  assert.equal(web.state.busy, "");
  assert.deepEqual(web.state.status, before);
  assert.equal(web.state.last, null);
  assert.equal(web.state.refusal, null);
  assert.equal(web.state.problem, "");
}

// A cancelled chooser answers "" and leaves the panel as it was.
{
  const { api } = routes({ chooseLocalRepository: { cancelled: true } });
  const web = createWebConnection({ api, project });
  assert.equal(await web.choose(), "");
  assert.equal(web.state.busy, "");
  assert.equal(web.state.problem, "");
  assert.equal(web.state.status, null);
}

// A chooser that fails says so through the panel, and answers "".
{
  const { api } = routes({ chooseLocalRepository: refused(500, {}, "The folder chooser could not open.") });
  const web = createWebConnection({ api, project });
  assert.equal(await web.choose(), "");
  assert.equal(web.state.problem, "The folder chooser could not open.");
  assert.equal(web.state.busy, "");
}

// A cancelled dialog leaves the panel as it was, with no error.
{
  const { api } = routes({ connectLocalRepository: { connected: false, signed_in: true } });
  const web = createWebConnection({ api, project });
  await web.connectLocal();
  assert.deepEqual(web.state.status, { connected: false, signed_in: true });
  assert.equal(web.state.problem, "");
  assert.equal(web.state.busy, "");
}

// A folder that is not a repository is refused with the desktop app's message.
{
  const { api } = routes({ connectLocalRepository: refused(400, { reason: "not-repository", error: "Choose the top folder of a git repository." }) });
  const web = createWebConnection({ api, project });
  await web.connectLocal();
  assert.equal(web.state.problem, "Choose the top folder of a git repository.");
  assert.equal(web.state.busy, "");
}

// A new connection reads the comparison once it is made, so the first sync has one to show.
{
  const { api, calls } = routes({ connectRepository: connected, checkConnection: checked });
  const web = createWebConnection({ api, project });
  await web.connect("https://github.com/you/paper.git");
  assert.equal(calls.filter(([name]) => name === "checkConnection").length, 1);
  assert.deepEqual(web.state.check, checked);
  assert.equal(web.state.busy, "");
}

// A local connection reads the comparison too.
{
  const local = { connected: true, local: true, signed_in: true, path: "/x", branch: "main", merging: null };
  const { api, calls } = routes({ connectLocalRepository: local, checkConnection: { ...checked, status: local } });
  const web = createWebConnection({ api, project });
  await web.connectLocal("/x");
  assert.equal(calls.filter(([name]) => name === "checkConnection").length, 1);
  assert.deepEqual(web.state.check.status, local);
  assert.equal(web.state.busy, "");
}

// A refused connect (the repository is linked to another project) reads no comparison.
{
  const other = "https://app.example/docs/other";
  const { api, calls } = routes({ connectRepository: refused(409, { reason: "linked", linked_to: other }, "linked"), checkConnection: checked });
  const web = createWebConnection({ api, project });
  await web.connect("https://github.com/you/paper.git");
  assert.equal(web.state.linkedTo, other);
  assert.equal(calls.some(([name]) => name === "checkConnection"), false);
}

// Check reads what the project, the branch and origin hold, and keeps the answer and its status.
{
  const { api, calls } = routes({ checkConnection: checked });
  const web = createWebConnection({ api, project });
  await web.check();
  assert.deepEqual(calls, [["checkConnection", project, ""]]);
  assert.deepEqual(web.state.check, checked);
  assert.deepEqual(web.state.status, connected);
  assert.equal(web.state.busy, "");
}

// Check with a branch asks the desktop app for that branch's first sync, and keeps its answer.
{
  const other = { ...firstChecked, first_sync: { preview: { local_only: [], project_only: [], different: [], blocked: [], equal: [], excluded: [] }, branches: ["main", "dev"], branch: "dev" } };
  const { api, calls } = routes({ checkConnection: (_project, branch) => (branch ? other : checked) });
  const web = createWebConnection({ api, project });
  await web.check("dev");
  assert.deepEqual(calls, [["checkConnection", project, "dev"]]);
  assert.equal(web.state.check.first_sync.branch, "dev");
  assert.equal(web.state.busy, "");
}

// A first sync that the repository refuses keeps the refusal for the first-sync view.
{
  const { web } = await checkedWeb({ checkConnection: firstChecked, firstSyncConnection: refused(409, { reason: "dirty", paths: ["a.tex"] }) });
  await web.firstSync("project", "dev");
  assert.deepEqual(web.state.refusal, { reason: "dirty", paths: ["a.tex"] });
  assert.equal(web.state.problem, "");
  assert.equal(web.state.busy, "");
}

// Push to repository settles the editor's edits first, sends the review it was started from, and checks again after it.
for (const merged of ["up-to-date", "fast-forward", "merged"]) {
  const order = [];
  const { web, calls } = await checkedWeb(
    { toRepositoryConnection: () => { order.push("push"); return { status: connected, merged, steps: [] }; } },
    { flush: async () => { order.push("flush"); } },
  );
  await web.pushRepository();
  assert.deepEqual(order, ["flush", "push"]);
  assert.deepEqual(calls, [["toRepositoryConnection", project, "branch", "review-1", []], ["checkConnection", project, ""]]);
  assert.deepEqual(summary(web.state.last), { action: "to-repository", ok: true, detail: "" });
  assert.deepEqual(web.state.check, checked, "the check is read again after the transfer");
  assert.equal(web.state.busy, "");
}

// A push to repository that stops on conflicts shows the merge, leaves no summary and does not check.
{
  const mergingAfterOne = { ...connected, merging: { side: "repository", conflicts: ["b.tex"] } };
  const { web, calls } = await checkedWeb({
    toRepositoryConnection: { stopped: "conflicts", status: merging, steps: [] },
    resolveConnection: (_project, path) => (path === "a.tex" ? mergingAfterOne : { ...connected, merging: null }),
  });
  await web.pushRepository();
  assert.deepEqual(web.state.status.merging.conflicts, ["a.tex", "b.tex"]);
  assert.equal(web.state.last, null);
  assert.deepEqual(names(calls), ["toRepositoryConnection"], "a stop reads no check");
  assert.equal(await web.resolve("a.tex", "incoming", "revision-1"), true);
  assert.deepEqual(web.state.status.merging.conflicts, ["b.tex"]);
  assert.equal(await web.resolve("b.tex", "current", "revision-2"), true);
  assert.equal(web.state.status.merging, null);
  assert.equal(web.state.last, null, "settling the last file does not announce the merge as done");
  assert.deepEqual(calls.slice(1), [["resolveConnection", project, "a.tex", "incoming", "revision-1"], ["resolveConnection", project, "b.tex", "current", "revision-2"]]);
}

// Pull from repository settles the edits first, sends the version name and the review, and checks again.
{
  const order = [];
  const { web, calls } = await checkedWeb(
    { toProjectConnection: () => { order.push("push"); return { status: connected, pushed: { files: 3 }, steps: [] }; } },
    { flush: async () => { order.push("flush"); } },
  );
  await web.pullRepository("Fix intro");
  assert.deepEqual(order, ["flush", "push"]);
  assert.deepEqual(calls, [["toProjectConnection", project, "Fix intro", "review-1", []], ["checkConnection", project, ""]]);
  assert.deepEqual(summary(web.state.last), { action: "to-project", ok: true, detail: "" });
}

// A pull from repository without a name sends an empty one, so the commit summary names the version.
{
  const { web, calls } = await checkedWeb({ toProjectConnection: { status: connected, pushed: { nothing: true }, steps: [] } });
  await web.pullRepository();
  assert.deepEqual(calls[0], ["toProjectConnection", project, "", "review-1", []]);
  assert.equal(web.state.last.action, "to-project");
}

// Push to repository passes the target, and keeps the pull request address of a review push.
{
  let flushed = false;
  const { web, calls } = await checkedWeb({
    toRepositoryConnection: (_project, target) => (target === "review"
      ? { status: connected, pushed: "pushed", compare_url: "https://github.com/you/paper/compare/main...librepaper/paper?expand=1", steps: [] }
      : { status: connected, pushed: "up-to-date", compare_url: null, steps: [] }),
  }, { flush: async () => { flushed = true; } });
  await web.pushRepository();
  assert.deepEqual(calls[0], ["toRepositoryConnection", project, "branch", "review-1", []]);
  assert.equal(web.state.compareUrl, "");
  await web.pushRepository("review");
  assert.deepEqual(calls.filter(([name]) => name === "toRepositoryConnection").at(-1), ["toRepositoryConnection", project, "review", "review-1", []]);
  assert.equal(web.state.compareUrl, "https://github.com/you/paper/compare/main...librepaper/paper?expand=1");
  assert.equal(web.state.last.action, "to-repository");
  assert.equal(flushed, true);
  await web.pushRepository();
  assert.equal(web.state.compareUrl, "", "the link goes with the next transfer");
}

// The first sync settles the edits, sends the choice, the branch and the review.
{
  const order = [];
  const { web, calls } = await checkedWeb(
    { checkConnection: firstChecked, firstSyncConnection: () => { order.push("first-sync"); return { status: connected, pushed: { files: 1 }, origin: "pushed", steps: [] }; } },
    { flush: async () => { order.push("flush"); } },
  );
  await web.firstSync("project", "dev");
  assert.deepEqual(order, ["flush", "first-sync"]);
  assert.deepEqual(calls[0], ["firstSyncConnection", project, "project", "dev", "review-1"]);
  assert.equal(web.state.last.action, "first-sync");
  assert.equal(calls.at(-1)[0], "checkConnection");
}

// A first sync that stops on conflicts shows the merge, and is finished with "merge" after the commit.
{
  const { web, calls } = await checkedWeb({
    checkConnection: firstChecked,
    firstSyncConnection: (_project, keep) => (keep === "merge" ? { status: connected, pushed: { nothing: true }, origin: null, steps: [] } : { stopped: "conflicts", status: { ...merging, first_sync: true }, steps: [] }),
    commitConnection: { ...connected, first_sync: true },
  });
  await web.firstSync("project");
  assert.equal(web.state.status.merging.conflicts.length, 2);
  assert.equal(web.state.last, null);
  await web.commitMerge();
  assert.deepEqual(names(calls), ["firstSyncConnection", "commitConnection", "checkConnection"], "the commit does not finish the first sync by itself");
  await web.firstSync("merge");
  assert.deepEqual(calls.at(-2), ["firstSyncConnection", project, "merge", "", "review-1"]);
  assert.equal(web.state.last.action, "first-sync");
}

// Abort asks the desktop app with the merge's token, shows the status, and checks again.
{
  const { web, calls } = await checkedWeb({ abortConnection: connected });
  await web.abortMerge("merge-one");
  assert.deepEqual(calls, [["abortConnection", project, "merge-one"], ["checkConnection", project, ""]]);
  assert.deepEqual(web.state.status, connected);
  assert.deepEqual(summary(web.state.last), { action: "abort", ok: true, detail: "" });
}

// Commit merge commits through the desktop app with the merge's token, checks again, and reads the log.
{
  let web;
  const busy = [];
  const { api, calls } = routes({ connectionStatus: merging, commitConnection: () => { busy.push(web.state.busy); return connected; }, checkConnection: checked, activityConnection: { entries: [] } });
  web = createWebConnection({ api, project });
  await web.refresh();
  calls.length = 0;
  await web.commitMerge();
  assert.deepEqual(busy, ["commit"]);
  assert.deepEqual(calls, [["commitConnection", project, "merge-one"], ["checkConnection", project, ""]]);
  assert.deepEqual(web.state.status, connected);
  assert.deepEqual(summary(web.state.last), { action: "merge", ok: true, detail: "" });
  assert.equal(reads.length, 1);
}

// A commit refused for conflicts left says so, keeps the merge, and still reads the log.
{
  const { api } = routes({ commitConnection: refused(409, { reason: "conflicts", paths: ["a.tex"], error: "Conflicts are left." }), activityConnection: { entries: [] } });
  const web = createWebConnection({ api, project });
  await web.commitMerge("merge-one");
  assert.equal(web.state.problem, "Conflicts are left.");
  assert.deepEqual(summary(web.state.last), { action: "merge", ok: false, detail: "Conflicts are left." });
  assert.equal(web.state.busy, "");
  assert.equal(reads.length, 1);
}

// The activity log is read on request without the busy guard; a failure leaves the list as it was.
{
  const entries = [{ action: "pull-project", ok: true, at: "2026-12-10T10:00:00Z", summary: { merged: "merged" }, steps: [] }];
  let answers = { entries };
  let web;
  const { api } = routes({ activityConnection: () => { if (answers instanceof Error) throw answers; return answers; }, toRepositoryConnection: () => { throw new Error("unused"); } });
  web = createWebConnection({ api, project });
  await web.loadActivity();
  assert.deepEqual(web.state.activity, entries);
  answers = new Error("down");
  await web.loadActivity();
  assert.deepEqual(web.state.activity, entries);
  assert.equal(web.state.problem, "");
  // Not under the guard: it reads while an action is busy.
  let release;
  const slow = routes({ connectRepository: () => new Promise((resolve) => { release = () => resolve(connected); }), checkConnection: checked, activityConnection: { entries } });
  const other = createWebConnection({ api: slow.api, project });
  const connecting = other.connect("https://github.com/you/paper.git");
  await other.loadActivity();
  assert.equal(other.state.busy, "connect");
  assert.deepEqual(other.state.activity, entries);
  release();
  await connecting;
  assert.equal(reads.length, 2, "connect reads the log when it finishes");
}

// Transfers and abort read the log after they finish, and a failed one does too.
{
  const { web } = await checkedWeb({ toRepositoryConnection: { status: connected, merged: "merged", steps: [] }, toProjectConnection: new Error("boom"), abortConnection: connected, activityConnection: { entries: [] } });
  await web.pushRepository();
  assert.equal(reads.length, 1);
  await web.pullRepository();
  assert.equal(reads.length, 2);
  await web.abortMerge("merge-one");
  assert.equal(reads.length, 3);
}

// A transfer that stops at conflicts shows the merge. Committing it runs no transfer by itself.
{
  let pushes = 0;
  const { web, calls } = await checkedWeb({
    toRepositoryConnection: () => { pushes += 1; return { stopped: "conflicts", status: merging, steps: [] }; },
    commitConnection: connected,
  });
  await web.pushRepository();
  assert.deepEqual(web.state.status.merging.conflicts, ["a.tex", "b.tex"]);
  assert.deepEqual(web.state.stopped.paths, ["a.tex", "b.tex"]);
  assert.equal(typeof web.state.stopped.at, "number");
  await web.commitMerge();
  assert.equal(web.state.stopped, null);
  assert.deepEqual(calls, [
    ["toRepositoryConnection", project, "branch", "review-1", []],
    ["commitConnection", project, "merge-one"],
    ["checkConnection", project, ""],
  ]);
  assert.equal(pushes, 1);
  assert.equal(web.state.busy, "");
}

// A commit that is refused leaves the merge open and starts nothing.
{
  let pushes = 0;
  const { web } = await checkedWeb({
    toRepositoryConnection: () => { pushes += 1; return { stopped: "conflicts", status: merging, steps: [] }; },
    commitConnection: refused(409, { reason: "conflicts", paths: ["a.tex"], error: "Conflicts are left." }),
    activityConnection: { entries: [] },
  });
  await web.pushRepository();
  await web.commitMerge();
  assert.equal(web.state.problem, "Conflicts are left.");
  assert.deepEqual(web.state.status.merging.conflicts, ["a.tex", "b.tex"]);
  assert.equal(pushes, 1);
}

// Reading and saving a conflicted file are busy with "conflict"; reading answers the file, saving answers whether it was saved.
{
  let web;
  const busy = [];
  const file = { path: "a.tex", side: "repository", base: null, current: "a", incoming: "b", merged: "<<<<<<<", revision: "r1" };
  const { api, calls } = routes({
    readConflictConnection: () => { busy.push(web.state.busy); return file; },
    saveConflictConnection: () => { busy.push(web.state.busy); return { ...connected, merging: null }; },
  });
  web = createWebConnection({ api, project });
  assert.equal(await web.readConflict("a.tex"), file);
  assert.equal(await web.saveConflict("a.tex", "ab", "r1"), true);
  assert.deepEqual(busy, ["conflict", "conflict"]);
  assert.deepEqual(calls, [["readConflictConnection", project, "a.tex"], ["saveConflictConnection", project, "a.tex", "ab", "r1"]]);
  assert.equal(web.state.status.merging, null);
  assert.equal(web.state.last, null, "saving the last file does not announce the merge as done");
}

// Whole-file refusals can be settled by side only when the server included a revision.
{
  const { api } = routes({
    readConflictConnection: refused(400, { reason: "binary", error: "The file is not text.", revision: "r2" }),
    saveConflictConnection: refused(400, { reason: "markers", error: "Conflict markers are still in the text." }),
  });
  const web = createWebConnection({ api, project });
  assert.deepEqual(await web.readConflict("a.png"), {
    path: "a.png", revision: "r2", wholeFile: true, explanation: "This file is not text, so its changes cannot be shown.",
  });
  assert.equal(web.state.problem, "");
  assert.equal(await web.saveConflict("a.tex", "<<<<<<< x", "r1"), false);
  assert.equal(web.state.problem, "Conflict markers are still in the text.");
  assert.equal(web.state.busy, "");
}

// Without a revision, or for another refusal reason, a conflict read stays an error.
for (const body of [
  { reason: "binary", error: "The file is not text." },
  { reason: "changed", error: "The file changed.", revision: "r2" },
]) {
  const { api } = routes({ readConflictConnection: refused(409, body) });
  const web = createWebConnection({ api, project });
  assert.equal(await web.readConflict("a.png"), null);
  assert.equal(web.state.problem, body.error);
}

for (const [reason, explanation] of [
  ["too-large", "This file is too large to show."],
  ["not-text", "This file is not text, so its changes cannot be shown."],
]) {
  const { api } = routes({ readConflictConnection: refused(400, { reason, error: "server detail", revision: "r3" }) });
  const web = createWebConnection({ api, project });
  assert.deepEqual(await web.readConflict("a.bin"), {
    path: "a.bin", revision: "r3", wholeFile: true, explanation,
  });
}

// A failed whole-file choice keeps the refusal visible and reports failure to its caller.
{
  const { api } = routes({ resolveConnection: refused(409, { reason: "changed", error: "The file changed." }) });
  const web = createWebConnection({ api, project });
  assert.equal(await web.resolve("a.bin", "incoming", "r2"), false);
  assert.equal(web.state.problem, "The file changed.");
}

// Reveal opens the folder while the panel is busy with "reveal".
{
  let web;
  let busy = "";
  const { api, calls } = routes({ revealConnection: () => { busy = web.state.busy; return { ok: true }; } });
  web = createWebConnection({ api, project });
  await web.reveal();
  assert.equal(busy, "reveal");
  assert.deepEqual(calls, [["revealConnection", project]]);
}

// The refusals are answers for the panel, not failures, and the transfer is not repeated.
for (const [action, call, body, refusal] of [
  ["pushRepository", "toRepositoryConnection", { reason: "dirty", paths: ["a.tex"] }, { reason: "dirty", paths: ["a.tex"] }],
  ["pushRepository", "toRepositoryConnection", { reason: "first-sync" }, { reason: "first-sync" }],
  ["pullRepository", "toProjectConnection", { reason: "changed", paths: ["intro.tex"] }, { reason: "changed", paths: ["intro.tex"] }],
  ["pullRepository", "toProjectConnection", { reason: "first-sync" }, { reason: "first-sync" }],
  ["pullRepository", "toProjectConnection", { reason: "suggestion", path: "intro.tex" }, { reason: "suggestion", path: "intro.tex", action: "push" }],
  ["pushRepository", "toRepositoryConnection", { reason: "suggestion", path: "intro.tex" }, { reason: "suggestion", path: "intro.tex", action: "pull" }],
  ["pushRepository", "toRepositoryConnection", { reason: "review-moved" }, { reason: "review-moved" }],
]) {
  const { web, calls } = await checkedWeb({ [call]: refused(409, body) });
  await web[action]();
  assert.equal(calls.filter(([name]) => name === call).length, 1);
  assert.deepEqual(web.state.refusal, refusal);
  assert.equal(web.state.problem, "");
  assert.equal(web.state.last, null);
  assert.equal(web.state.busy, "");
}

// A pull refused because the project changed reads the check again.
{
  const { web, calls } = await checkedWeb({ toProjectConnection: refused(409, { reason: "changed", paths: ["a.tex"] }) });
  await web.pullRepository();
  assert.equal(calls.filter(([name]) => name === "checkConnection").length, 1);
  assert.deepEqual(web.state.check, checked);
  assert.equal(web.state.refusal.reason, "changed");
}

// A refusal is cleared by the next transfer that goes through.
{
  const scene = { push: refused(409, { reason: "first-sync" }) };
  const { web } = await checkedWeb({ toRepositoryConnection: () => scene.push });
  await web.pushRepository();
  assert.deepEqual(web.state.refusal, { reason: "first-sync" });
  scene.push = { status: connected, merged: "up-to-date", steps: [] };
  await web.pushRepository();
  assert.equal(web.state.refusal, null);
}

// A transfer that fails keeps the desktop app's words in the summary line.
{
  const { web } = await checkedWeb({ toRepositoryConnection: refused(500, { reason: "push" }, "The push was rejected.") });
  await web.pushRepository();
  assert.equal(web.state.problem, "The push was rejected.");
  assert.deepEqual(summary(web.state.last), { action: "to-repository", ok: false, detail: "The push was rejected." });
}

// A transfer from no review is refused, and the check is read for the person to look at.
for (const [action, call] of [["pushRepository", "toRepositoryConnection"], ["pullRepository", "toProjectConnection"], ["firstSync", "firstSyncConnection"]]) {
  const { api, calls } = routes({ checkConnection: checked });
  const web = createWebConnection({ api, project });
  await web[action]("project");
  assert.deepEqual(web.state.refusal, { reason: "review-required", paths: [] });
  assert.equal(web.state.problem, "");
  assert.equal(web.state.last, null);
  assert.equal(calls.some(([name]) => name === call), false);
  assert.deepEqual(names(calls), ["checkConnection"]);
  assert.deepEqual(web.state.check, checked);
}

// A check the desktop app could not review (an open merge has no token) is not sent from.
{
  const { web, calls } = await checkedWeb({ checkConnection: { ...checked, review_token: undefined } });
  await web.pushRepository();
  assert.equal(web.state.refusal.reason, "review-required");
  assert.equal(calls.some(([name]) => name === "toRepositoryConnection"), false);
}

// A check that was replaced is not sent from again: the next transfer carries the newer review.
{
  let review = { ...checked, review_token: "review-one", branch: { files: [{ path: "deleted.tex", change: "deleted" }] } };
  let moved = true;
  const { api, calls } = routes({
    checkConnection: () => review,
    toProjectConnection: () => (moved ? refused(409, { reason: "review-stale", paths: ["unreviewed.tex"] }) : { status: connected, pushed: { files: 1 }, steps: [] }),
  });
  const web = createWebConnection({ api, project, flush: async () => {
    review = { ...checked, review_token: "review-two" };
  } });
  await web.check();
  await web.pullRepository("Update chapter", ["deleted.tex"]);
  assert.deepEqual(calls.find(([name]) => name === "toProjectConnection"),
    ["toProjectConnection", project, "Update chapter", "review-one", ["deleted.tex"]]);
  assert.equal(web.state.check.review_token, "review-two");
  assert.deepEqual(web.state.refusal, { reason: "review-stale", paths: ["unreviewed.tex"] });
  moved = false;
  await web.pullRepository("Update chapter");
  assert.deepEqual(calls.filter(([name]) => name === "toProjectConnection").at(-1),
    ["toProjectConnection", project, "Update chapter", "review-two", []]);
  assert.equal(web.state.refusal, null);
}

// Deletions the person did not review refuse the transfer before anything is sent.
{
  const deleted = { ...checked, branch: { files: [{ path: "deleted.tex", change: "deleted" }] } };
  const { web, calls } = await checkedWeb({ checkConnection: deleted, toProjectConnection: { status: connected, pushed: { files: 1 }, steps: [] } });
  await web.pullRepository("Update chapter");
  assert.equal(web.state.refusal.reason, "review-required");
  assert.equal(calls.some(([name]) => name === "toProjectConnection"), false);
  await web.pullRepository("Update chapter", ["deleted.tex"]);
  assert.deepEqual(calls.filter(([name]) => name === "toProjectConnection").at(-1),
    ["toProjectConnection", project, "Update chapter", "review-1", ["deleted.tex"]]);
}

// A check that fails after a transfer keeps the transfer's summary and exposes the stale comparison.
{
  let reads = 0;
  const { web } = await checkedWeb({
    toProjectConnection: { status: connected, pushed: { files: 1 }, steps: [] },
    checkConnection: () => (reads++ ? refused(500, {}, "no network") : checked),
  });
  await web.pullRepository();
  assert.equal(web.state.problem, "no network");
  assert.deepEqual(summary(web.state.last), { action: "to-project", ok: true, detail: "" });
  assert.equal(web.state.check, null);
  assert.equal(web.state.checkedAt, 0);
}

// A git failure to sign in fills the sign-in help, and Try again repeats the push.
{
  let attempts = 0;
  const { web } = await checkedWeb({
    connectionStatus: connected,
    toRepositoryConnection: () => {
      attempts += 1;
      if (attempts === 1) throw refused(502, { reason: "auth", detail: "Authentication failed" }, "Authentication failed");
      return { status: connected, merged: "merged", steps: [] };
    },
  });
  await web.refresh();
  await web.pushRepository();
  assert.deepEqual(web.state.signInHelp, { remote: "https://github.com/you/paper.git", detail: "Authentication failed" });
  assert.equal(web.state.problem, "");
  assert.deepEqual(summary(web.state.last), { action: "to-repository", ok: false, detail: "Authentication failed" });
  await web.retry();
  assert.equal(web.state.signInHelp, null);
  assert.equal(attempts, 2);
  assert.equal(web.state.last.ok, true);
  web.dismiss();
}

// A 401 means the sign-in is gone, so the status says so.
{
  const { web } = await checkedWeb({ connectionStatus: connected, toRepositoryConnection: refused(401, { error: "sign in" }, "sign in") }, { signedIn: () => false });
  await web.refresh();
  await web.pushRepository();
  assert.equal(web.state.status.signed_in, false);
  assert.equal(web.state.problem, "Sign in to continue.");
}

// Signed in, the page approves the code itself, then finishes the sign-in.
{
  const approved = [];
  const { api, calls } = routes({
    loginConnection: { authorization_id: "auth-1", user_code: "ABCD-EFGH" },
    loginConnectionComplete: { connected: false, signed_in: true },
  });
  const web = createWebConnection({ api, project, signedIn: () => true, approve: async (code) => { approved.push(code); }, wait: noWait });
  await web.login();
  assert.deepEqual(approved, ["ABCD-EFGH"]);
  assert.deepEqual(calls, [["loginConnection", project], ["loginConnectionComplete", project, "auth-1"]]);
  assert.deepEqual(web.state.status, { connected: false, signed_in: true });
}

// The finish is tried again while the code is still pending.
{
  let tries = 0;
  const { api } = routes({
    loginConnection: { authorization_id: "auth-1", user_code: "ABCD-EFGH" },
    loginConnectionComplete: () => { tries += 1; if (tries < 3) throw pending(); return { connected: false, signed_in: true }; },
  });
  const web = createWebConnection({ api, project, approve: async () => {}, wait: noWait });
  await web.login();
  assert.equal(tries, 3);
  assert.equal(web.state.problem, "");
}

// Without a session on the server the page opens the approval page and waits for the code.
{
  const opened = [];
  let polls = 0;
  const { api } = routes({
    loginConnection: { authorization_id: "auth-1", user_code: "ABCD-EFGH" },
    loginConnectionComplete: () => { polls += 1; if (polls < 2) throw pending(); return { connected: false, signed_in: true }; },
  });
  const web = createWebConnection({ api, project, signedIn: () => false, open: (url) => opened.push(url), origin: "https://app.example", wait: noWait });
  await web.login();
  assert.deepEqual(opened, ["https://app.example/auth/device?code=ABCD-EFGH"]);
  assert.equal(polls, 2);
  assert.deepEqual(web.state.status, { connected: false, signed_in: true });
}

// Disconnecting forgets the copy and answers the status.
{
  const { api, calls } = routes({ disconnectConnection: { connected: false, signed_in: true } });
  const web = createWebConnection({ api, project });
  await web.disconnect();
  assert.deepEqual(calls, [["disconnectConnection", project, { unlink: false }]]);
  assert.deepEqual(web.state.status, { connected: false, signed_in: true });
  await web.disconnect({ unlink: true });
  assert.deepEqual(calls.at(-1), ["disconnectConnection", project, { unlink: true }]);
}

// A status read that started before Disconnect and lands after it is dropped, and no
// read starts while an action runs.
{
  let land = () => {};
  let statusReads = 0;
  const { api } = routes({
    connectionStatus: () => { statusReads += 1; return new Promise((resolve) => { land = () => resolve(connected); }); },
    disconnectConnection: { connected: false, signed_in: true },
  });
  const web = createWebConnection({ api, project });
  const reading = web.refresh();
  await web.disconnect();
  land();
  await reading;
  assert.deepEqual(web.state.status, { connected: false, signed_in: true });
  assert.equal(statusReads, 1);
}

// An answer that lands after the panel is gone is dropped.
{
  let finish;
  const { api } = routes({ connectionStatus: () => new Promise((resolve) => { finish = resolve; }) });
  const web = createWebConnection({ api, project });
  const reading = web.refresh();
  web.dispose();
  finish(connected);
  await reading;
  assert.equal(web.state.loaded, false);
  assert.equal(web.state.status, null);
}

// An interrupted send to the project stops a push and a pull. The panel keeps
// the desktop app's words and the pending id, and offers one retry that settles
// the send alone, without starting the stopped transfer again.
{
  const words = "an earlier push was interrupted before its outcome was known; run `librepaper push` to settle it first";
  const stopped = refused(409, { reason: "pending", pending_id: "send-1", error: words });
  const scene = { push: stopped, pull: stopped };
  const { web, calls } = await checkedWeb({
    toRepositoryConnection: () => scene.push,
    toProjectConnection: () => scene.pull,
    retryConnection: { status: connected, pushed: { files: 2 } },
  });
  await web.pushRepository();
  assert.equal(web.state.interrupted, words);
  assert.equal(web.state.status.pending_id, "send-1");
  assert.equal(web.state.problem, "", "it is an answer for the panel, not a failure line");
  assert.equal(web.state.last, null);

  await web.pullRepository();
  assert.equal(web.state.interrupted, words);

  await web.retryTransfer();
  assert.deepEqual(calls.filter((call) => call[0] === "retryConnection"), [["retryConnection", project, "send-1"]]);
  assert.equal(calls.filter((call) => call[0] === "toRepositoryConnection").length, 1, "no push runs before or after the retry");
  assert.equal(calls.filter((call) => call[0] === "toProjectConnection").length, 1);
  assert.equal(web.state.interrupted, "");
  assert.equal(web.state.status.pending_id, undefined);
  assert.deepEqual(summary(web.state.last), { action: "retry", ok: true, detail: "" });
  assert.equal(web.state.busy, "");

  // A transfer that goes through afterwards leaves no notice.
  scene.push = { status: connected, merged: "up-to-date", steps: [] };
  await web.pushRepository();
  assert.equal(web.state.interrupted, "");
}

// A retry that cannot settle keeps the button and says why.
{
  const words = "the interrupted push was sent under a different sign-in";
  const stopped = refused(409, { reason: "pending", pending_id: "send-1", error: "an earlier push was interrupted" });
  const { web } = await checkedWeb({
    connectionStatus: { ...connected, pending_id: "send-1" },
    toRepositoryConnection: stopped,
    retryConnection: refused(409, { reason: "pending", error: words }),
  });
  await web.pushRepository();
  await web.retryTransfer();
  assert.equal(web.state.interrupted, words, "the interrupted notice stays");
  assert.equal(web.state.status.pending_id, "send-1");
  assert.match(web.state.problem, /different sign-in/);

  const nothing = await checkedWeb({ toRepositoryConnection: stopped, retryConnection: { status: connected, pushed: { nothing: true } } });
  await nothing.web.pushRepository();
  await nothing.web.retryTransfer();
  assert.equal(nothing.web.state.interrupted, "");
  assert.equal(nothing.web.state.last.action, "retry");
}

// A stale retry reports the refusal, shows what is true now, and needs a separate click for a newer send.
{
  let pendingId = "previous-send";
  const { api, calls } = routes({
    connectionStatus: () => pendingId ? { ...connected, pending_id: pendingId } : connected,
    retryConnection: () => refused(409, { reason: "pending-stale", error: "The interrupted send changed." }),
  });
  const web = createWebConnection({ api, project });
  await web.refresh();
  assert.ok(web.state.interrupted);

  pendingId = "next-send";
  await web.retryTransfer();
  assert.deepEqual(calls.filter(([name]) => name === "retryConnection"), [["retryConnection", project, "previous-send"]]);
  assert.equal(web.state.problem, "The interrupted send changed.");
  assert.equal(web.state.status.pending_id, "next-send");
  assert.ok(web.state.interrupted);

  pendingId = "";
  await web.retryTransfer();
  assert.deepEqual(calls.filter(([name]) => name === "retryConnection").at(-1), ["retryConnection", project, "next-send"]);
  assert.equal(web.state.interrupted, "");

  // With no id left there is nothing to settle: the status is read and the person told to look again.
  const before = calls.length;
  await web.retryTransfer();
  assert.deepEqual(calls.slice(before), [["connectionStatus", project]]);
  assert.equal(web.state.problem, reviewChanged);
}

// An interrupted send whose answer carries no id reads the status once to find it.
{
  const { web, calls } = await checkedWeb({
    connectionStatus: { ...connected, pending_id: "found-send" },
    toRepositoryConnection: refused(409, { reason: "pending", error: "The reply to the send was lost." }),
    retryConnection: { status: connected, pushed: { files: 1 } },
  });
  await web.pushRepository();
  assert.deepEqual(names(calls), ["toRepositoryConnection", "connectionStatus"]);
  assert.equal(web.state.interrupted, "The reply to the send was lost.");
  assert.equal(web.state.status.pending_id, "found-send");
  await web.retryTransfer();
  assert.deepEqual(calls.filter(([name]) => name === "retryConnection"), [["retryConnection", project, "found-send"]]);
  assert.equal(web.state.interrupted, "");
}

// When that read fails too the notice stays, a retry reads the status again, and a second click settles the send.
{
  let status = /** @type {any} */ (refused(502, {}, "Cannot read Git status."));
  const { web, calls } = await checkedWeb({
    connectionStatus: () => status,
    toRepositoryConnection: refused(409, { reason: "pending", error: "The reply to the send was lost." }),
    retryConnection: { status: connected, pushed: { files: 1 } },
  });
  await web.pushRepository();
  assert.equal(web.state.interrupted, "The reply to the send was lost.");

  status = { ...connected, pending_id: "recovered-send" };
  await web.retryTransfer();
  assert.equal(calls.filter(([name]) => name === "retryConnection").length, 0);
  assert.equal(web.state.status.pending_id, "recovered-send");
  await web.retryTransfer();
  assert.deepEqual(calls.filter(([name]) => name === "retryConnection"), [["retryConnection", project, "recovered-send"]]);
  assert.equal(web.state.interrupted, "");
}

// A busy transfer keeps the previous summary visible until its own answer comes.
{
  let web;
  let seenDuringPush = null;
  const { api } = routes({
    connectionStatus: connected,
    toProjectConnection: { status: connected, pushed: { files: 1 }, steps: [] },
    toRepositoryConnection: () => {
      seenDuringPush = web.state.last;
      return { status: connected, merged: "merged", steps: [] };
    },
    checkConnection: checked,
  });
  web = createWebConnection({ api, project });
  await web.refresh();
  await web.check();
  await web.pullRepository();
  await web.pushRepository();
  assert.equal(seenDuringPush.action, "to-project");
  assert.equal(web.state.last.action, "to-repository");
}

// Connecting forgets the last operation and the check, whatever repository it is, then reads the new one.
{
  const { web } = await checkedWeb({ connectionStatus: connected, toRepositoryConnection: { status: connected, merged: "merged", steps: [] }, connectRepository: connected });
  await web.refresh();
  await web.pushRepository();
  assert.notEqual(web.state.last, null);
  assert.notEqual(web.state.check, null);
  await web.connect("https://github.com/you/paper.git");
  assert.equal(web.state.last, null);
  assert.deepEqual(web.state.check, checked, "the comparison of the new connection is read");
}

// The background work a refresh or an action starts is done when no action is busy.
const idle = async (/** @type {any} */ web) => {
  while (web.state.busy) await new Promise((resolve) => setTimeout(resolve, 0));
};

const signedOut = { connected: true, signed_in: false, url: "https://github.com/you/paper.git", branch: "main", merging: null };
const quietSignIn = {
  loginConnection: { authorization_id: "auth-1", user_code: "ABCD-EFGH" },
  loginConnectionComplete: { connected: true, signed_in: true, url: "https://github.com/you/paper.git", branch: "main", merging: null },
};

// A signed-out desktop app with a session on the server is signed in quietly after a refresh, without opening a page.
{
  const approved = [];
  const opened = [];
  const { api, calls } = routes({ connectionStatus: signedOut, ...quietSignIn });
  const web = createWebConnection({ api, project, signedIn: () => true, approve: async (code) => { approved.push(code); }, open: (url) => opened.push(url), wait: noWait });
  await web.refresh();
  await idle(web);
  assert.deepEqual(calls, [["connectionStatus", project], ["loginConnection", project], ["loginConnectionComplete", project, "auth-1"]]);
  assert.deepEqual(approved, ["ABCD-EFGH"]);
  assert.deepEqual(opened, []);
  assert.equal(web.state.status.signed_in, true);
  assert.equal(web.state.problem, "");
}

// Without a session on the server nothing is asked of the desktop app, and the status stays signed out.
{
  const { api, calls } = routes({ connectionStatus: signedOut, ...quietSignIn });
  const web = createWebConnection({ api, project, signedIn: () => false, approve: async () => {}, wait: noWait });
  await web.refresh();
  await idle(web);
  assert.deepEqual(calls, [["connectionStatus", project]]);
  assert.equal(web.state.status.signed_in, false);
}

// Connecting while signed out signs the desktop app in before the connect route is called.
{
  let session = false;
  const { api, calls } = routes({ connectionStatus: signedOut, ...quietSignIn, connectRepository: connected, checkConnection: checked });
  const web = createWebConnection({ api, project, signedIn: () => session, approve: async () => {}, wait: noWait });
  await web.refresh();
  await idle(web);
  session = true;
  await web.connect("https://github.com/you/paper.git");
  assert.deepEqual(calls.slice(1), [["loginConnection", project], ["loginConnectionComplete", project, "auth-1"], ["connectRepository", project, "https://github.com/you/paper.git", { unlink: false }], ["checkConnection", project, ""]]);
  assert.equal(web.state.status.connected, true);
}

// A transfer that gets a 401 with a session on the server signs in quietly and runs again with the same review.
{
  let pushes = 0;
  const { web, calls } = await checkedWeb({
    connectionStatus: connected,
    ...quietSignIn,
    toRepositoryConnection: () => {
      pushes += 1;
      if (pushes === 1) throw refused(401, { error: "sign in" }, "sign in");
      return { status: connected, merged: "merged", steps: [] };
    },
  }, { signedIn: () => true, approve: async () => {}, wait: noWait });
  await web.refresh();
  calls.length = 0;
  await web.pushRepository("review");
  assert.equal(pushes, 2);
  assert.equal(calls.filter(([name]) => name === "loginConnection").length, 1);
  assert.deepEqual(calls.filter(([name]) => name === "toRepositoryConnection"), [
    ["toRepositoryConnection", project, "review", "review-1", []],
    ["toRepositoryConnection", project, "review", "review-1", []],
  ]);
  assert.equal(web.state.problem, "");
  assert.equal(web.state.status.signed_in, true);
  assert.equal(web.state.last.ok, true);
}

// A push to repository that stops at conflicts shows the merge, and a push that follows keeps its own target.
{
  const targets = [];
  const pr = "https://github.com/you/paper/compare/main...librepaper/paper?expand=1";
  const { web, calls } = await checkedWeb({
    toRepositoryConnection: (_project, target) => {
      targets.push(target);
      return targets.length === 1
        ? { stopped: "conflicts", status: merging, steps: [] }
        : { status: connected, merged: "merged", pushed: "pushed", target, compare_url: pr, steps: [] };
    },
    commitConnection: connected,
  });
  await web.pushRepository("review");
  await web.commitMerge();
  assert.deepEqual(targets, ["review"], "the commit does not push again");
  assert.equal(calls.filter(([name]) => name === "commitConnection").length, 1);
  await web.pushRepository("review");
  assert.deepEqual(targets, ["review", "review"]);
  assert.equal(web.state.compareUrl, pr);
}

// A quiet check failure is visible and clears the comparison it could not refresh.
{
  let offline = false;
  const { api } = routes({ checkConnection: () => {
    if (offline) throw refused(500, {}, "no network");
    return checked;
  } });
  const web = createWebConnection({ api, project });
  await web.check();
  assert.deepEqual(web.state.check, checked);
  assert.ok(web.state.checkedAt > 0);
  offline = true;
  await web.check("", { quiet: true });
  assert.equal(web.state.check, null);
  assert.equal(web.state.checkedAt, 0);
  assert.equal(web.state.problem, "no network");
  assert.equal(web.state.busy, "");
}

// A successful background check does not erase an unrelated transfer failure.
{
  const { web } = await checkedWeb({ toProjectConnection: refused(500, {}, "transfer failed") });
  await web.pullRepository();
  assert.equal(web.state.problem, "transfer failed");
  await web.check("", { quiet: true });
  assert.equal(web.state.problem, "transfer failed");
}

// A quiet check is a no-op while another action is busy.
{
  let release = () => {};
  const { api, calls } = routes({ checkConnection: () => new Promise((resolve) => { release = () => resolve(checked); }) });
  const web = createWebConnection({ api, project });
  const first = web.check();
  await web.check("", { quiet: true });
  assert.equal(calls.length, 1);
  assert.equal(web.state.busy, "check");
  release();
  await first;
  assert.deepEqual(web.state.check, checked);
  assert.equal(web.state.busy, "");
}

// Reading a file answers the file of the review on screen, and does not set busy.
{
  let web;
  const seen = [];
  const file = { path: "a.tex", side: "incoming", old: "a", new: "b", binary: false, too_large: false };
  const made = await checkedWeb({ checkConnection: withFile, readFileConnection: () => { seen.push(web.state.busy); return file; } });
  web = made.web;
  assert.deepEqual(await web.readFile("a.tex", "incoming", "review-1"), file);
  assert.deepEqual(await web.readFile("a.tex", "incoming"), file);
  assert.deepEqual(seen, ["", ""]);
  assert.deepEqual(made.calls, [["readFileConnection", project, "a.tex", "incoming", "review-1"], ["readFileConnection", project, "a.tex", "incoming", "review-1"]]);
}

// A file of another review, or one asked for while the check is read again, is not read.
{
  let release = () => {};
  let rereading = false;
  const { web, calls } = await checkedWeb({
    checkConnection: () => (rereading ? new Promise((resolve) => { release = () => resolve(withFile); }) : withFile),
    readFileConnection: { path: "a.tex" },
  });
  assert.deepEqual(await web.readFile("a.tex", "incoming", "review-0"), { problem: reviewChanged });
  rereading = true;
  const checking = web.check();
  assert.deepEqual(await web.readFile("a.tex", "incoming", "review-1"), { problem: reviewChanged });
  release();
  await checking;
  assert.equal(calls.some(([name]) => name === "readFileConnection"), false);
}

// A file that cannot be read answers its problem, and the panel is not busy.
{
  const { web } = await checkedWeb({ checkConnection: withFile, readFileConnection: refused(500, {}, "The file could not be read.") });
  assert.deepEqual(await web.readFile("a.tex", "incoming", "review-1"), { problem: "The file could not be read." });
  assert.equal(web.state.busy, "");
  assert.equal(web.state.problem, "");
}

// Switching the branch shows the status, forgets the old check, and reads the check again.
{
  const switched = { ...connected, branch: "dev" };
  // The check read after the switch is about the new branch, and says so in its status.
  const onDev = { ...checked, status: switched };
  const { api, calls } = routes({ switchBranchConnection: { status: switched }, checkConnection: (_project, branch) => (calls.some(([name]) => name === "switchBranchConnection") ? onDev : checked) });
  const web = createWebConnection({ api, project });
  await web.check();
  await web.switchBranch("dev");
  assert.deepEqual(calls.slice(-2), [["switchBranchConnection", project, "dev"], ["checkConnection", project, ""]]);
  assert.deepEqual(web.state.status, switched);
  assert.deepEqual(web.state.check, onDev);
  assert.equal(web.state.busy, "");
}

// A branch that cannot be switched shows the desktop app's words as a problem.
{
  const { api } = routes({ switchBranchConnection: refused(409, {}, "The branch has changes.") });
  const web = createWebConnection({ api, project });
  await web.switchBranch("dev");
  assert.equal(web.state.problem, "The branch has changes.");
  assert.equal(web.state.busy, "");
}

// The panel is supported unless the desktop app says it is not, and then a new connection reads no check.
{
  const { api, calls } = routes({ connectRepository: connected, checkConnection: checked });
  assert.equal(createWebConnection({ api, project }).supported, true);
  assert.equal(createWebConnection({ api: { ...api, panelSupported: () => true }, project }).supported, true);
  const old = createWebConnection({ api: { ...api, panelSupported: () => false }, project });
  assert.equal(old.supported, false);
  await old.connect("https://github.com/you/paper.git");
  assert.deepEqual(names(calls), ["connectRepository"]);
  assert.deepEqual(old.state.status, connected);
}

console.log("web-connection: connect, check, transfers from the review on screen, conflicts, refusals, interrupted sends, sign-in and disconnect");
