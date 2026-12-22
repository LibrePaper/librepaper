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
const merging = { ...connected, merging: { side: "repository", conflicts: ["a.tex", "b.tex"] } };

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
  const { api, calls } = routes({ connectRepository: connected });
  const web = createWebConnection({ api, project });
  await web.connect("  https://github.com/you/paper.git  ");
  assert.deepEqual(calls, [["connectRepository", project, "https://github.com/you/paper.git", { unlink: false }], ["checkConnection", project]]);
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
  const { api, calls } = routes({ connectLocalRepository: local });
  const web = createWebConnection({ api, project });
  await web.connectLocal();
  assert.deepEqual(calls, [["connectLocalRepository", project, "", { unlink: false }], ["checkConnection", project]]);
  assert.deepEqual(web.state.status, local);
  assert.equal(web.state.problem, "");
  assert.equal(web.state.busy, "");
}

// A folder chosen in the desktop app's chooser is connected at its path, which
// also names the remote in sign-in help.
{
  const local = { connected: true, local: true, signed_in: true, path: "/x", branch: "main", merging: null };
  const { api, calls } = routes({ connectLocalRepository: local });
  const web = createWebConnection({ api, project });
  await web.connectLocal("/x");
  assert.deepEqual(calls, [["connectLocalRepository", project, "/x", { unlink: false }], ["checkConnection", project]]);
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
  assert.equal(web.state.status, before);
  assert.equal(web.state.result, null);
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

// The last operation, for the summary line: everything but its time.
const summary = (/** @type {any} */ last) => {
  assert.equal(typeof last.at, "number");
  const { at, ...rest } = last;
  return rest;
};

// A folder that is not a repository is refused with the desktop app's message.
{
  const { api } = routes({ connectLocalRepository: refused(400, { reason: "not-repository", error: "Choose the top folder of a git repository." }) });
  const web = createWebConnection({ api, project });
  await web.connectLocal();
  assert.equal(web.state.problem, "Choose the top folder of a git repository.");
  assert.equal(web.state.busy, "");
}

const checked = { status: connected, first_sync: null, project: { versions: [], versions_total: 0, files: [] }, branch: null, origin: null, steps: [] };
const step = (command, ok = true, detail) => ({ command, ok, ...(detail ? { detail } : {}) });

// A new connection reads the comparison once it is made, so the first sync has one to show.
{
  const { api, calls } = routes({ connectRepository: connected, checkConnection: checked });
  const web = createWebConnection({ api, project });
  await web.connect("https://github.com/you/paper.git");
  assert.equal(calls.filter(([name]) => name === "checkConnection").length, 1);
  assert.equal(web.state.check, checked);
  assert.equal(web.state.busy, "");
}

// A local connection reads the comparison too.
{
  const local = { connected: true, local: true, signed_in: true, path: "/x", branch: "main", merging: null };
  const { api, calls } = routes({ connectLocalRepository: local, checkConnection: checked });
  const web = createWebConnection({ api, project });
  await web.connectLocal("/x");
  assert.equal(calls.filter(([name]) => name === "checkConnection").length, 1);
  assert.equal(web.state.check, checked);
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
  assert.deepEqual(calls, [["checkConnection", project]]);
  assert.equal(web.state.check, checked);
  assert.deepEqual(web.state.status, connected);
  assert.equal(web.state.busy, "");
}

// Check with a branch asks the desktop app for that branch's first sync, and keeps its answer.
{
  const other = { ...checked, first_sync: { preview: null, branches: ["main", "dev"], branch: "dev" } };
  const { api, calls } = routes({ checkConnection: (_project, branch) => (branch ? other : checked) });
  const web = createWebConnection({ api, project });
  await web.check("dev");
  assert.deepEqual(calls, [["checkConnection", project, "dev"]]);
  assert.equal(web.state.check.first_sync.branch, "dev");
  assert.equal(web.state.busy, "");
}

// A first sync that the repository refuses keeps the refusal for the first-sync view.
{
  const { api } = routes({ firstSyncConnection: refused(409, { reason: "dirty", paths: ["a.tex"] }) });
  const web = createWebConnection({ api, project });
  await web.firstSync("project", "dev");
  assert.deepEqual(web.state.refusal, { reason: "dirty", paths: ["a.tex"] });
  assert.equal(web.state.problem, "");
  assert.equal(web.state.busy, "");
}

// Push to repository says how the branch moved, keeps the commands, and checks again after it.
for (const [merged, line] of [["up-to-date", "The repository is up to date."], ["fast-forward", "Pushed to repository: the branch moved forward to the project's latest version."], ["merged", "Pushed to repository: the project's versions were merged into the branch."]]) {
  const order = [];
  const steps = [step("librepaper fetch project versions into refs/librepaper/main")];
  const { api, calls } = routes({ toRepositoryConnection: { status: connected, merged, steps }, checkConnection: checked });
  const web = createWebConnection({
    api: { ...api, toRepositoryConnection: async (...args) => { order.push("pull"); return api.toRepositoryConnection(...args); } },
    project,
    flush: async () => { order.push("flush"); },
  });
  await web.pushRepository();
  assert.deepEqual(order, ["flush", "pull"]);
  assert.equal(web.state.result, line);
  assert.deepEqual(web.state.steps, steps);
  assert.equal(web.state.check, checked, "the check is read again after the transfer");
  assert.deepEqual(calls.map(([name]) => name), ["toRepositoryConnection", "checkConnection"]);
  assert.deepEqual(summary(web.state.last), { action: "to-repository", ok: true, files: 0, nothing: merged === "up-to-date", branch: "main", detail: "" });
}

// A push to repository that stops on conflicts shows the merge and does not check.
{
  const { api, calls } = routes({
    toRepositoryConnection: { stopped: "conflicts", status: merging, steps: [step("git merge --no-edit refs/librepaper/main", false, "CONFLICT")] },
    resolveConnection: (_project, path) => (path === "a.tex" ? mergingAfterOne : { ...connected, merging: null }),
  });
  const mergingAfterOne = { ...connected, merging: { side: "repository", conflicts: ["b.tex"] } };
  const web = createWebConnection({ api, project });
  await web.pushRepository();
  assert.deepEqual(web.state.status.merging.conflicts, ["a.tex", "b.tex"]);
  assert.equal(web.state.result, null);
  assert.equal(web.state.steps.length, 1);
  assert.equal(calls.some(([name]) => name === "checkConnection"), false);
  assert.equal(await web.resolve("a.tex", "incoming", "revision-1"), true);
  assert.deepEqual(web.state.status.merging.conflicts, ["b.tex"]);
  assert.equal(web.state.result, null, "the merge is not done while a file is left");
  assert.equal(await web.resolve("b.tex", "current"), true);
  assert.equal(web.state.status.merging, null);
  assert.equal(web.state.result, null, "settling the last file does not announce the merge as done");
  assert.deepEqual(calls.slice(1), [["resolveConnection", project, "a.tex", "incoming", "revision-1"], ["resolveConnection", project, "b.tex", "current"]]);
}

// Pull from repository flushes first, sends the version name, and says what it sent.
{
  const order = [];
  const { api, calls } = routes({ toProjectConnection: { status: connected, pushed: { files: 3 }, steps: [] }, checkConnection: checked });
  const web = createWebConnection({
    api: { ...api, toProjectConnection: async (...args) => { order.push("push"); return api.toProjectConnection(...args); } },
    project,
    flush: async () => { order.push("flush"); },
  });
  await web.pullRepository("Fix intro");
  assert.deepEqual(order, ["flush", "push"]);
  assert.deepEqual(calls[0], ["toProjectConnection", project, "Fix intro"]);
  assert.equal(web.state.result, "Pulled from repository: 3 files were sent to the project.");
  assert.deepEqual(summary(web.state.last), { action: "to-project", ok: true, files: 3, nothing: false, branch: "main", detail: "" });
  assert.equal(calls.at(-1)[0], "checkConnection");
}

// A pull from repository with nothing to send says so.
{
  const { api, calls } = routes({ toProjectConnection: { status: connected, pushed: { nothing: true }, steps: [] }, checkConnection: checked });
  const web = createWebConnection({ api, project });
  await web.pullRepository();
  assert.deepEqual(calls[0], ["toProjectConnection", project, ""]);
  assert.equal(web.state.result, "The project is already up to date with the repository.");
  assert.equal(web.state.last.nothing, true);
}

// Push to repository flushes first, passes the target, and keeps the pull request address of a review push.
{
  let flushed = false;
  const { api, calls } = routes({
    toRepositoryConnection: (_project, target) => (target === "review"
      ? { status: connected, pushed: "pushed", compare_url: "https://github.com/you/paper/compare/main...librepaper/paper?expand=1", steps: [step("git push -- origin HEAD:refs/heads/librepaper/paper")] }
      : { status: connected, pushed: "up-to-date", compare_url: null, steps: [] }),
    checkConnection: checked,
  });
  const web = createWebConnection({ api, project, flush: async () => { flushed = true; } });
  await web.pushRepository();
  assert.deepEqual(calls[0], ["toRepositoryConnection", project, "branch"]);
  assert.equal(web.state.result, "The repository is up to date.");
  assert.equal(web.state.compareUrl, "");
  await web.pushRepository("review");
  assert.deepEqual(calls.filter(([name]) => name === "toRepositoryConnection").at(-1), ["toRepositoryConnection", project, "review"]);
  assert.equal(web.state.result, "Synced with origin: the review branch was pushed.");
  assert.equal(web.state.compareUrl, "https://github.com/you/paper/compare/main...librepaper/paper?expand=1");
  assert.equal(web.state.steps[0].command, "git push -- origin HEAD:refs/heads/librepaper/paper");
  assert.equal(web.state.last.action, "to-repository");
  assert.equal(flushed, true);
  await web.pushRepository();
  assert.equal(web.state.compareUrl, "", "the link goes with the next transfer");
}

// The first sync flushes, sends the choice and the branch, and says what it sent.
{
  const order = [];
  const { api, calls } = routes({ firstSyncConnection: { status: connected, pushed: { files: 1 }, origin: "pushed", steps: [] }, checkConnection: checked });
  const web = createWebConnection({ api, project, flush: async () => { order.push("flush"); } });
  await web.firstSync("project", "dev");
  assert.deepEqual(order, ["flush"]);
  assert.deepEqual(calls[0], ["firstSyncConnection", project, "project", "dev"]);
  assert.equal(web.state.result, "The first sync is done: 1 file was sent to the project.");
  assert.equal(web.state.last.action, "first-sync");
  assert.equal(calls.at(-1)[0], "checkConnection");
}

// A first sync that stops on conflicts shows the merge, and is finished with "merge".
{
  const { api, calls } = routes({
    firstSyncConnection: (_project, keep) => (keep === "merge" ? { status: connected, pushed: { nothing: true }, origin: null, steps: [] } : { stopped: "conflicts", status: { ...merging, first_sync: true }, steps: [] }),
    checkConnection: checked,
  });
  const web = createWebConnection({ api, project });
  await web.firstSync("project");
  assert.equal(web.state.status.merging.conflicts.length, 2);
  assert.equal(web.state.result, null);
  await web.firstSync("merge");
  assert.equal(calls.filter(([name]) => name === "firstSyncConnection").length, 2);
}

// Abort asks the desktop app, shows the status, and checks again.
{
  const { api, calls } = routes({ abortConnection: connected, checkConnection: checked });
  const web = createWebConnection({ api, project });
  await web.abortMerge();
  assert.deepEqual(calls.map(([name]) => name), ["abortConnection", "checkConnection"]);
  assert.deepEqual(web.state.status, connected);
  assert.equal(web.state.result, "The merge was aborted. The branch is as it was before.");
  assert.equal(web.state.last.action, "abort");
}

// Commit merge commits through the desktop app, says the merge is done, checks again, and reads the log.
{
  let web;
  const busy = [];
  const { api, calls } = routes({ commitConnection: () => { busy.push(web.state.busy); return connected; }, checkConnection: checked, activityConnection: { entries: [] } });
  web = createWebConnection({ api, project });
  await web.commitMerge();
  assert.deepEqual(busy, ["commit"]);
  assert.deepEqual(calls, [["commitConnection", project], ["checkConnection", project]]);
  assert.deepEqual(web.state.status, connected);
  assert.equal(web.state.result, "The merge is committed.");
  assert.equal(web.state.last.action, "merge");
  assert.equal(reads.length, 1);
}

// A commit refused for conflicts left says so, keeps the merge, and still reads the log.
{
  const { api } = routes({ commitConnection: refused(409, { reason: "conflicts", paths: ["a.tex"], error: "Conflicts are left." }), activityConnection: { entries: [] } });
  const web = createWebConnection({ api, project });
  await web.commitMerge();
  assert.equal(web.state.problem, "Conflicts are left.");
  assert.equal(web.state.result, null);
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
  const slow = routes({ connectRepository: () => new Promise((resolve) => { release = () => resolve(connected); }), activityConnection: { entries } });
  const other = createWebConnection({ api: slow.api, project });
  const connecting = other.connect("https://github.com/you/paper.git");
  await other.loadActivity();
  assert.equal(other.state.busy, "connect");
  assert.deepEqual(other.state.activity, entries);
  release();
  await connecting;
  assert.equal(reads.length, 2, "connect reads the log when it finishes");
}

// Transfers and abort read the log after they finish, and a refused or failed one does too.
{
  const { api } = routes({ toRepositoryConnection: { status: connected, merged: "merged", steps: [] }, toProjectConnection: new Error("boom"), abortConnection: connected, checkConnection: checked, activityConnection: { entries: [] } });
  const web = createWebConnection({ api, project });
  await web.pushRepository();
  assert.equal(reads.length, 1);
  await web.pullRepository();
  assert.equal(reads.length, 2);
  await web.abortMerge();
  assert.equal(reads.length, 3);
}

// A transfer that stops at conflicts keeps the paths and the transfer to resume; committing runs that transfer once.
{
  let pulls = 0;
  const { api, calls } = routes({
    toRepositoryConnection: () => {
      pulls += 1;
      return pulls === 1 ? { stopped: "conflicts", status: merging, steps: [] } : { status: connected, merged: "merged", steps: [] };
    },
    commitConnection: connected,
    checkConnection: checked,
  });
  const web = createWebConnection({ api, project });
  await web.pushRepository();
  assert.deepEqual(web.state.stopped.paths, ["a.tex", "b.tex"]);
  assert.equal(typeof web.state.stopped.at, "number");
  assert.equal(web.state.resume, "to-repository");
  assert.equal(calls.some(([name]) => name === "checkConnection"), false, "a stop reads no check");
  await web.commitMerge();
  assert.deepEqual(calls.map(([name]) => name), ["toRepositoryConnection", "commitConnection", "checkConnection", "toRepositoryConnection", "checkConnection"]);
  assert.equal(pulls, 2, "the kept transfer runs once after the commit");
  assert.equal(web.state.stopped, null);
  assert.equal(web.state.resume, null);
  assert.equal(web.state.busy, "");
}

// Committing a merge that a first sync stopped finishes the first sync with "merge".
{
  const { api, calls } = routes({
    firstSyncConnection: (_project, keep) => (keep === "merge" ? { status: connected, pushed: { nothing: true }, origin: null, steps: [] } : { stopped: "conflicts", status: { ...merging, first_sync: true }, steps: [] }),
    commitConnection: { ...connected, first_sync: true },
    checkConnection: checked,
  });
  const web = createWebConnection({ api, project });
  await web.firstSync("project");
  assert.equal(web.state.resume, "first-sync");
  await web.commitMerge();
  assert.deepEqual(calls.map(([name]) => name), ["firstSyncConnection", "commitConnection", "checkConnection", "firstSyncConnection", "checkConnection"]);
  assert.deepEqual(calls[3], ["firstSyncConnection", project, "merge", ""]);
  assert.equal(web.state.resume, null);
  assert.equal(web.state.stopped, null);
}

// Aborting clears the stop and the transfer to resume, so a later commit runs nothing.
{
  let pulls = 0;
  const { api } = routes({
    toRepositoryConnection: () => {
      pulls += 1;
      return { stopped: "conflicts", status: merging, steps: [] };
    },
    abortConnection: connected,
    commitConnection: connected,
    checkConnection: checked,
  });
  const web = createWebConnection({ api, project });
  await web.pushRepository();
  assert.notEqual(web.state.stopped, null);
  await web.abortMerge();
  assert.equal(web.state.stopped, null);
  assert.equal(web.state.resume, null);
  await web.commitMerge();
  assert.equal(pulls, 1, "nothing is resumed after an abort");
}

// A commit that is refused keeps the stop and the transfer to resume.
{
  let pulls = 0;
  const { api } = routes({
    toRepositoryConnection: () => {
      pulls += 1;
      return { stopped: "conflicts", status: merging, steps: [] };
    },
    commitConnection: refused(409, { reason: "conflicts", paths: ["a.tex"], error: "Conflicts are left." }),
    checkConnection: checked,
    activityConnection: { entries: [] },
  });
  const web = createWebConnection({ api, project });
  await web.pushRepository();
  await web.commitMerge();
  assert.equal(web.state.problem, "Conflicts are left.");
  assert.equal(web.state.resume, "to-repository");
  assert.deepEqual(web.state.stopped.paths, ["a.tex", "b.tex"]);
  assert.equal(pulls, 1, "the kept transfer waits for the commit");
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
  assert.equal(web.state.result, null, "saving the last file does not announce the merge as done");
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
  ["pushRepository", "toRepositoryConnection", { reason: "first-sync" }, { reason: "first-sync" }],
]) {
  const { api, calls } = routes({ [call]: refused(409, body) });
  const web = createWebConnection({ api, project });
  await web[action]();
  assert.equal(calls.filter(([name]) => name === call).length, 1);
  assert.deepEqual(web.state.refusal, refusal);
  assert.equal(web.state.problem, "");
  assert.equal(web.state.last, null);
  assert.equal(web.state.busy, "");
}

// A push refused because the project changed reads the check again.
{
  const { api, calls } = routes({
    toProjectConnection: refused(409, { reason: "changed", paths: ["a.tex"] }),
    checkConnection: checked,
  });
  const web = createWebConnection({ api, project });
  await web.pullRepository();
  assert.equal(calls.filter(([name]) => name === "checkConnection").length, 1);
  assert.equal(web.state.check, checked);
  assert.equal(web.state.refusal.reason, "changed");
}

// A refusal is cleared by the next transfer that goes through.
{
  const scene = { pull: refused(409, { reason: "first-sync" }) };
  const { api } = routes({ toRepositoryConnection: () => scene.pull, checkConnection: checked });
  const web = createWebConnection({ api, project });
  await web.pushRepository();
  assert.deepEqual(web.state.refusal, { reason: "first-sync" });
  scene.pull = { status: connected, merged: "up-to-date", steps: [] };
  await web.pushRepository();
  assert.equal(web.state.refusal, null);
}

// The commands of a transfer that failed are kept, with the failure.
{
  const steps = [step("git fetch origin"), step("git push -- origin main", false, "rejected")];
  const { api } = routes({ toRepositoryConnection: refused(500, { reason: "push", steps }, "The push was rejected.") });
  const web = createWebConnection({ api, project });
  await web.pushRepository();
  assert.deepEqual(web.state.steps, steps);
  assert.equal(web.state.problem, "The push was rejected.");
  assert.deepEqual(summary(web.state.last), { action: "to-repository", ok: false, files: 0, nothing: false, branch: "", detail: "The push was rejected." });
}

// The commands of a refused transfer are kept too.
{
  const steps = [step("librepaper fetch project versions into refs/librepaper/main")];
  const { api } = routes({ toProjectConnection: refused(409, { reason: "changed", paths: ["a.tex"], steps }) });
  const web = createWebConnection({ api, project });
  await web.pullRepository();
  assert.deepEqual(web.state.steps, steps);
}

// A check that fails after a transfer keeps the transfer result and exposes the stale comparison.
{
  const { api } = routes({ toProjectConnection: { status: connected, pushed: { files: 1 }, steps: [] }, checkConnection: refused(500, {}, "no network") });
  const web = createWebConnection({ api, project });
  await web.pullRepository();
  assert.equal(web.state.result, "Pulled from repository: 1 file was sent to the project.");
  assert.equal(web.state.problem, "no network");
  assert.deepEqual(summary(web.state.last), { action: "to-project", ok: true, files: 1, nothing: false, branch: "main", detail: "" });
  assert.equal(web.state.check, null);
  assert.equal(web.state.checkedAt, 0);
}

// A git failure to sign in fills the sign-in help, and Try again repeats the pull.
{
  let attempts = 0;
  const { api } = routes({
    connectionStatus: connected,
    toRepositoryConnection: () => {
      attempts += 1;
      if (attempts === 1) throw refused(502, { reason: "auth", detail: "Authentication failed" }, "Authentication failed");
      return { status: connected, merged: "merged", steps: [] };
    },
  });
  const web = createWebConnection({ api, project });
  await web.refresh();
  await web.pushRepository();
  assert.deepEqual(web.state.signInHelp, { remote: "https://github.com/you/paper.git", detail: "Authentication failed" });
  assert.equal(web.state.problem, "");
  await web.retry();
  assert.equal(web.state.signInHelp, null);
  assert.equal(web.state.result, "Pushed to repository: the project's versions were merged into the branch.");
  web.dismiss();
}

// A 401 means the sign-in is gone, so the status says so.
{
  const { api } = routes({ connectionStatus: connected, toRepositoryConnection: refused(401, { error: "sign in" }, "sign in") });
  const web = createWebConnection({ api, project, signedIn: () => false });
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
  let reads = 0;
  const { api } = routes({
    connectionStatus: () => { reads += 1; return new Promise((resolve) => { land = () => resolve(connected); }); },
    disconnectConnection: { connected: false, signed_in: true },
  });
  const web = createWebConnection({ api, project });
  const reading = web.refresh();
  await web.disconnect();
  land();
  await reading;
  assert.deepEqual(web.state.status, { connected: false, signed_in: true });
  assert.equal(reads, 1);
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

// An interrupted send to the project stops a pull and a push. The panel keeps
// the desktop app's words and offers one retry that runs the send alone, and
// does not start the stopped transfer again.
{
  const words = "an earlier push was interrupted before its outcome was known; run `librepaper push` to settle it first";
  const stopped = refused(409, { reason: "pending", error: words });
  const scene = { pull: stopped, push: stopped };
  const { api, calls } = routes({
    toRepositoryConnection: () => scene.pull,
    toProjectConnection: () => scene.push,
    retryConnection: { status: connected, pushed: { files: 2 } },
    checkConnection: checked,
  });
  const web = createWebConnection({ api, project });
  await web.pushRepository();
  assert.equal(web.state.interrupted, words);
  assert.equal(web.state.problem, "", "it is an answer for the panel, not a failure line");
  assert.equal(web.state.result, null);

  await web.pullRepository();
  assert.equal(web.state.interrupted, words);

  await web.retryTransfer();
  assert.deepEqual(calls.filter((call) => call[0] === "retryConnection"), [["retryConnection", project]]);
  assert.equal(calls.filter((call) => call[0] === "toRepositoryConnection").length, 1, "no pull runs before or after the retry");
  assert.equal(calls.filter((call) => call[0] === "toProjectConnection").length, 1);
  assert.equal(web.state.interrupted, "");
  assert.match(web.state.result, /^The interrupted send finished: 2 files reached the project\. /);
  assert.equal(web.state.busy, "");

  // A transfer that goes through afterwards forgets the notice.
  scene.pull = { status: connected, merged: "up-to-date", steps: [] };
  await web.pushRepository();
  assert.equal(web.state.interrupted, "");
}

// A retry that cannot settle keeps the button and says why.
{
  const stopped = refused(409, { reason: "pending", error: "the interrupted push was sent under a different sign-in" });
  const { api } = routes({
    toRepositoryConnection: stopped,
    retryConnection: refused(409, { reason: "pending", error: "the interrupted push was sent under a different sign-in" }),
  });
  const web = createWebConnection({ api, project });
  await web.pushRepository();
  await web.retryTransfer();
  assert.equal(web.state.interrupted !== "", true, "the interrupted notice stays");
  assert.match(web.state.problem, /different sign-in/);

  const nothing = routes({ toRepositoryConnection: stopped, retryConnection: { status: connected, pushed: { nothing: true } } });
  const clean = createWebConnection({ api: nothing.api, project });
  await clean.pushRepository();
  await clean.retryTransfer();
  assert.match(clean.state.result, /nothing was left to send to the project/);
}

// A stale retry reports the refusal and needs a separate click for a newer send.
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
  assert.ok(web.state.interrupted);

  pendingId = "";
  await web.retryTransfer();
  assert.equal(web.state.interrupted, "");
  await web.retryTransfer();
  assert.deepEqual(calls.filter(([name]) => name === "retryConnection"), [
    ["retryConnection", project, "previous-send"], ["retryConnection", project, "next-send"],
  ]);
}

{
  let status = /** @type {any} */ (refused(502, {}, "Cannot read Git status."));
  const { api, calls } = routes({
    connectionStatus: () => status,
    toRepositoryConnection: refused(502, { pending: true, error: "The reply to the send was lost." }),
    retryConnection: { status: connected, pushed: { files: 1 } },
    checkConnection: checked,
  });
  const web = createWebConnection({ api, project });
  await web.pushRepository();
  assert.equal(web.state.interrupted, "The reply to the send was lost.");

  status = { ...connected, pending_id: "recovered-send" };
  await web.retryTransfer();
  assert.equal(calls.filter(([name]) => name === "retryConnection").length, 0);
  await web.retryTransfer();
  assert.deepEqual(calls.filter(([name]) => name === "retryConnection"), [["retryConnection", project, "recovered-send"]]);
  assert.equal(web.state.interrupted, "");
}

// A busy transfer keeps the previous summary visible until its own answer comes.
{
  let web;
  let seenDuringPull = null;
  const { api } = routes({
    connectionStatus: connected,
    toProjectConnection: { status: connected, pushed: { files: 1 }, steps: [] },
    toRepositoryConnection: () => {
      seenDuringPull = web.state.last;
      return { status: connected, merged: "merged", steps: [] };
    },
    checkConnection: checked,
  });
  web = createWebConnection({ api, project });
  await web.refresh();
  await web.pullRepository();
  await web.pushRepository();
  assert.equal(seenDuringPull.action, "to-project");
  assert.equal(web.state.last.action, "to-repository");
}

// Connecting forgets the last operation, the check and the steps, whatever repository it is.
{
  const { api } = routes({ connectionStatus: connected, toRepositoryConnection: { status: connected, merged: "merged", steps: [step("git merge")] }, checkConnection: checked, connectRepository: connected });
  const web = createWebConnection({ api, project });
  await web.refresh();
  await web.pushRepository();
  assert.notEqual(web.state.last, null);
  assert.notEqual(web.state.check, null);
  await web.connect("https://github.com/you/paper.git");
  assert.equal(web.state.last, null);
  assert.deepEqual(web.state.steps, []);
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
  const { api, calls } = routes({ connectionStatus: signedOut, ...quietSignIn, connectRepository: connected });
  const web = createWebConnection({ api, project, signedIn: () => session, approve: async () => {}, wait: noWait });
  await web.refresh();
  await idle(web);
  session = true;
  await web.connect("https://github.com/you/paper.git");
  assert.deepEqual(calls.slice(1), [["loginConnection", project], ["loginConnectionComplete", project, "auth-1"], ["connectRepository", project, "https://github.com/you/paper.git", { unlink: false }], ["checkConnection", project]]);
  assert.equal(web.state.status.connected, true);
}

// A transfer that gets a 401 with a session on the server signs in quietly and runs once more.
{
  let pulls = 0;
  const { api, calls } = routes({
    connectionStatus: connected,
    ...quietSignIn,
    toRepositoryConnection: () => {
      pulls += 1;
      if (pulls === 1) throw refused(401, { error: "sign in" }, "sign in");
      return { status: connected, merged: "merged", steps: [] };
    },
  });
  const web = createWebConnection({ api, project, signedIn: () => true, approve: async () => {}, wait: noWait });
  await web.refresh();
  await web.pushRepository();
  assert.equal(pulls, 2);
  assert.equal(calls.filter(([name]) => name === "loginConnection").length, 1);
  assert.equal(web.state.problem, "");
  assert.equal(web.state.status.signed_in, true);
  assert.equal(web.state.result, "Pushed to repository: the project's versions were merged into the branch.");
}

// A push to repository that stops at conflicts keeps its target, and the commit resumes it with the same target.
{
  const targets = [];
  const pr = "https://github.com/you/paper/compare/main...librepaper/paper?expand=1";
  const { api, calls } = routes({
    toRepositoryConnection: (_project, target) => {
      targets.push(target);
      return targets.length === 1
        ? { stopped: "conflicts", status: merging, steps: [] }
        : { status: connected, merged: "merged", pushed: "pushed", target, compare_url: pr, steps: [] };
    },
    commitConnection: connected,
    checkConnection: checked,
  });
  const web = createWebConnection({ api, project });
  await web.pushRepository("review");
  assert.equal(web.state.resume, "to-repository");
  await web.commitMerge();
  assert.deepEqual(targets, ["review", "review"]);
  assert.equal(calls.filter(([name]) => name === "commitConnection").length, 1);
  assert.equal(web.state.compareUrl, pr);
  assert.equal(web.state.result, "Synced with origin: the review branch was pushed.");
  assert.equal(web.state.resume, null);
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
  assert.equal(web.state.check, checked);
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
  const { api } = routes({ toProjectConnection: refused(500, {}, "transfer failed"), checkConnection: checked });
  const web = createWebConnection({ api, project });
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
  assert.equal(web.state.check, checked);
  assert.equal(web.state.busy, "");
}

// Reading a file answers the file while a check is busy, and does not set busy.
{
  let web;
  const seen = [];
  let release = () => {};
  const file = { path: "a.tex", side: "incoming", old: "a", new: "b", binary: false, too_large: false };
  const { api, calls } = routes({
    checkConnection: () => new Promise((resolve) => { release = () => resolve(checked); }),
    readFileConnection: () => { seen.push(web.state.busy); return file; },
  });
  web = createWebConnection({ api, project });
  const checking = web.check();
  assert.deepEqual(await web.readFile("a.tex", "incoming"), file);
  assert.deepEqual(seen, ["check"]);
  assert.deepEqual(calls.at(-1), ["readFileConnection", project, "a.tex", "incoming"]);
  release();
  await checking;
  assert.equal(web.state.busy, "");
}

// A file that cannot be read answers its problem, and the panel is not busy.
{
  const { api } = routes({ readFileConnection: refused(500, {}, "The file could not be read.") });
  const web = createWebConnection({ api, project });
  assert.deepEqual(await web.readFile("a.tex", "outgoing"), { problem: "The file could not be read." });
  assert.equal(web.state.busy, "");
  assert.equal(web.state.problem, "");
}

// Switching the branch shows the status, forgets the old check, and reads the check again.
{
  const switched = { ...connected, branch: "dev" };
  // The check read after the switch is about the new branch, and says so in its status.
  const onDev = { ...checked, status: switched };
  const { api, calls } = routes({ switchBranchConnection: { status: switched }, checkConnection: onDev });
  const web = createWebConnection({ api, project });
  await web.check();
  await web.switchBranch("dev");
  assert.deepEqual(calls.slice(-2), [["switchBranchConnection", project, "dev"], ["checkConnection", project]]);
  assert.deepEqual(web.state.status, switched);
  assert.equal(web.state.result, "Now on dev.");
  assert.equal(web.state.check, onDev);
  assert.equal(web.state.busy, "");
}

// A branch that cannot be switched shows the desktop app's words as a problem.
{
  const { api } = routes({ switchBranchConnection: refused(409, {}, "The branch has changes.") });
  const web = createWebConnection({ api, project });
  await web.switchBranch("dev");
  assert.equal(web.state.problem, "The branch has changes.");
  assert.equal(web.state.result, null);
  assert.equal(web.state.busy, "");
}

// The panel is supported unless the desktop app says it is not.
{
  const { api } = routes({});
  assert.equal(createWebConnection({ api, project }).supported, true);
  assert.equal(createWebConnection({ api: { ...api, panelSupported: () => false }, project }).supported, false);
  assert.equal(createWebConnection({ api: { ...api, panelSupported: () => true }, project }).supported, true);
}

{
  let review = { ...checked, review_token: "review-one", branch: { files: [{ path: "deleted.tex", change: "deleted" }] } };
  const { api, calls } = routes({
    checkConnection: () => review,
    toProjectConnection: refused(409, { reason: "review-stale", paths: ["unreviewed.tex"] }),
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
  assert.equal(calls.filter(([name]) => name === "toProjectConnection").length, 1);
}

{
  const status = { ...connected, features: 3 };
  const { api, calls } = routes({
    checkConnection: { ...checked, status, review_token: "review-one" },
    toRepositoryConnection: { stopped: "conflicts", status: { ...merging, features: 3, merge_review_token: "merge-one" }, steps: [] },
    commitConnection: status,
  });
  const web = createWebConnection({ api, project });
  await web.check();
  await web.pushRepository("review");
  await web.commitMerge();
  assert.deepEqual(calls.find(([name]) => name === "commitConnection"), ["commitConnection", project, "merge-one"]);
  assert.equal(calls.filter(([name]) => name === "toRepositoryConnection").length, 1);
  assert.equal(web.state.resume, null);
  assert.equal(web.state.stopped, null);
}

console.log("web-connection: connect, check, two-party transfers, conflicts, stopped transfers resumed after a commit, refusals, interrupted sends, sign-in and disconnect");
