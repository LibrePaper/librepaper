import assert from "node:assert/strict";
import { test } from "node:test";
import { createBranchAdapter } from "../../src/lib/sync/branch.js";
import { createDropboxAdapter } from "../../src/lib/sync/dropbox.js";
import { createFolderAdapter } from "../../src/lib/sync/folder.js";
import { createGitAdapter } from "../../src/lib/sync/git.js";
import { createSync } from "../../src/lib/sync/orchestrator.js";
import { syncTransportFixtures } from "../helpers/sync-transports.mjs";

const adapters = { dropbox: createDropboxAdapter, folder: createFolderAdapter, git: createGitAdapter };
const stale = (error) => error?.stale === true || error?.code === "stale" || error?.body?.reason === "review-stale";
const progress = (events, phase) => {
  assert.ok(events.length >= 2, "reports before and after the transfer");
  assert.equal(events.at(-1).phase, phase);
  assert.ok(events.every((event) => event.operationId === events[0].operationId));
  assert.ok(events.every((event, index) => event.completed >= (events[index - 1]?.completed ?? 0)));
  if (phase === "complete") assert.equal(events.at(-1).completed, events.at(-1).total);
};
const text = (entry) => entry == null ? null : new TextDecoder().decode(entry.bytes);

async function sandbox(t, name) {
  const { state, context, connectArgs, whole, firstDirection, firstOptions, renameDeletions, retryId } = syncTransportFixtures[name](t);
  const sync = createSync(adapters[name](context));
  const plan = (direction, options) => sync.plan(direction, options);
  const id = (side, path) => state.file(side, path)?.id;
  const content = (side, path) => text(state.file(side, path));
  const apply = (direction, options, callbacks) => sync.apply(plan(direction, options), callbacks);

  await sync.connect(...connectArgs);
  state.put("project", "paper.md", "original\n");
  state.put("target", "paper.md", "original\n");
  state.put("project", "first.md", "first version\n");

  async function firstSync() {
    const reviewed = await sync.refresh();
    assert.ok(reviewed.rows.some((row) => row.path === "first.md"));
    const events = [];
    const approved = plan(firstDirection, firstOptions);
    assert.deepEqual(approved.rows.map(({ path, action }) => [path, action]), [["first.md", "export"]]);
    await sync.apply(approved, { onProgress: (event) => events.push(event) });
    progress(events, "complete");
    assert.equal(events[0].phase, "applying");
    assert.equal(content("target", "first.md"), "first version\n");
    assert.deepEqual(state.writes.map(({ side, path }) => [side, path]), [["target", "first.md"]]);
  }

  return { sync, plan, apply, state, id, content, firstSync, context, connectArgs, renameDeletions, retryId, whole };
}

for (const name of Object.keys(adapters)) {
  test(`${name} sync adapter contract`, async (t) => {
    await t.test("first transfer, then a named update preserves content, identity and binary data", async (t) => {
      const { sync, apply, state, id, content, firstSync } = await sandbox(t, name);
      await firstSync();
      const original = id("project", "paper.md");
      const changed = "A résumé with λ and 漢字.\n";
      const asset = Uint8Array.of(0, 255, 228, 0, 13, 10);
      state.put("target", "paper.md", changed);
      state.put("target", "chart.png", asset);
      const reviewed = await sync.refresh();
      assert.ok(reviewed.rows.some(({ path, action }) => path === "paper.md" && action === "import"));
      const diff = await sync.read("paper.md", reviewed.revision);
      assert.equal(diff.old, "original\n");
      assert.equal(diff.new, changed);
      assert.equal((await sync.read("chart.png", reviewed.revision)).binary, true);
      await apply("toProject", { message: "Update the paper" });
      assert.equal(content("project", "paper.md"), changed);
      assert.equal(id("project", "paper.md"), original);
      assert.deepEqual(state.file("project", "chart.png").bytes, asset);
      assert.equal((await sync.history())[0].action, "to-project");
      await sync.disconnect();
      assert.equal(content("project", "paper.md"), changed);
      assert.equal(content("target", "paper.md"), changed);
    });

    await t.test("refresh, foreign controllers and concurrent or duplicate approvals cannot write", async (t) => {
      const { sync, plan, state, content, firstSync, context, connectArgs } = await sandbox(t, name);
      await firstSync();
      state.put("target", "paper.md", "reviewed\n");
      await sync.refresh();
      const old = plan("toProject");
      await sync.refresh();
      const other = createSync(adapters[name](context));
      await other.connect(...connectArgs);
      await other.refresh();
      const current = plan("toProject");
      const attempts = state.calls.length;
      await assert.rejects(async () => sync.apply(old), stale);
      await assert.rejects(async () => other.apply(current), stale);
      assert.equal(state.calls.length, attempts);

      const competing = plan("toProject");
      const gate = state.holdWrite();
      const application = sync.apply(current);
      await Promise.race([gate.entered, application.then(() => assert.fail("transfer ended before reaching its transport"))]);
      try {
        await assert.rejects(async () => sync.apply(competing), { code: "busy" });
        assert.equal(content("project", "paper.md"), "original\n");
      } finally {
        gate.release(false);
      }
      await application;
      await assert.rejects(async () => sync.apply(current), stale);
      assert.equal(content("project", "paper.md"), "reviewed\n");
      assert.equal(state.calls.length, attempts + 1);
    });

    await t.test("a replaced reviewed file refuses before mutating either side", async (t) => {
      const { sync, plan, state, id, content, firstSync } = await sandbox(t, name);
      await firstSync();
      const target = state.put("target", "paper.md", "reviewed\n");
      await sync.refresh();
      const approved = plan("toProject");
      state.remove("target", "paper.md");
      state.put("target", "paper.md", "reviewed\n");
      assert.notEqual(id("target", "paper.md"), target.id);
      const before = state.writes.length;
      await assert.rejects(async () => sync.apply(approved), stale);
      assert.equal(state.writes.length, before);
      assert.equal(content("project", "paper.md"), "original\n");
      assert.equal(content("target", "paper.md"), "reviewed\n");
    });

    await t.test("conflict review keeps both versions until a deliberate resolution", async (t) => {
      const { sync, plan, state, id, content, firstSync, whole } = await sandbox(t, name);
      await firstSync();
      const local = state.put("project", "paper.md", "project edit\n");
      const remote = state.put("target", "paper.md", "target edit\n");
      const reviewed = await sync.refresh();
      assert.equal(reviewed.rows.find(({ path }) => path === "paper.md")?.kind, "conflict");
      const diff = await sync.read("paper.md", reviewed.revision);
      assert.equal(diff.old, "project edit\n");
      assert.equal(diff.new, "target edit\n");
      const untouched = state.writes.length;
      // A conflict is skipped until someone picks a side. A whole-transfer target has no sides to pick.
      if (!whole) assert.throws(() => sync.plan("toProject"), { code: "selection" });
      assert.equal(state.writes.length, untouched);
      assert.equal(content("project", "paper.md"), "project edit\n");
      assert.equal(content("target", "paper.md"), "target edit\n");
      assert.equal(id("project", "paper.md"), local.id);
      assert.equal(id("target", "paper.md"), remote.id);

      if (!whole) sync.chooseConflict(reviewed, "remote", "paper.md");
      const resolved = plan("toProject");
      const outcome = await sync.apply(resolved);
      if (outcome?.stopped === "conflicts") {
        assert.equal(content("project", "paper.md"), "project edit\n");
        assert.equal(state.writes.length, untouched);
      } else {
        assert.equal(content("project", "paper.md"), "target edit\n");
      }
      assert.equal(content("target", "paper.md"), "target edit\n");
      assert.equal(id("project", "paper.md"), local.id);
      assert.equal(id("target", "paper.md"), remote.id);
    });

    await t.test("deletions require approval of all and only the reviewed paths in either direction", async (t) => {
      const { sync, plan, state, content, firstSync } = await sandbox(t, name);
      state.put("project", "gone-in-target.md", "removed from target");
      state.put("target", "gone-in-target.md", "removed from target");
      state.put("project", "gone-in-project.md", "removed from project");
      state.put("target", "gone-in-project.md", "removed from project");
      await firstSync();
      state.remove("target", "gone-in-target.md");
      state.remove("project", "gone-in-project.md");

      for (const [direction, path, side] of [
        ["toProject", "gone-in-target.md", "project"],
        ["toTarget", "gone-in-project.md", "target"],
      ]) {
        await sync.refresh();
        const before = state.writes.length;
        assert.throws(() => plan(direction), { code: "deletions" });
        assert.throws(() => plan(direction, { reviewedDeletions: [path, "paper.md"] }), { code: "deletions" });
        assert.throws(() => plan(direction, { reviewedDeletions: [path, path] }), { code: "deletions" });
        assert.equal(state.writes.length, before);
        const approved = plan(direction, { reviewedDeletions: [path] });
        assert.deepEqual(approved.deletions, [path]);
        await sync.apply(approved);
        assert.equal(content(side, path), null);
        assert.equal(content(side, "paper.md"), "original\n");
      }
    });

    await t.test("a rename moves the reviewed bytes and preserves identity in both trees", async (t) => {
      const { sync, apply, state, id, content, firstSync, renameDeletions } = await sandbox(t, name);
      const original = "Keep this file's identity and its contents.\n";
      const projectFile = state.put("project", "old.md", original);
      const targetFile = state.put("target", "old.md", original);
      await firstSync();
      state.rename("target", "old.md", "new.md");
      const reviewed = await sync.refresh();
      assert.ok(reviewed.rows.some(({ path, action }) => path === "new.md" && action === "import"));
      await apply("toProject", { reviewedDeletions: renameDeletions });
      assert.equal(content("project", "old.md"), null);
      assert.equal(content("target", "old.md"), null);
      assert.equal(content("project", "new.md"), original);
      assert.equal(content("target", "new.md"), original);
      assert.equal(id("project", "new.md"), projectFile.id);
      assert.equal(id("target", "new.md"), targetFile.id);
      assert.equal(state.writes.at(-1).from, "old.md");
    });

    await t.test("versioned ignore rules exclude changes on both sides", async (t) => {
      const { sync, plan, state, content, firstSync } = await sandbox(t, name);
      await firstSync();
      state.put("project", "cache/private.md", "private project cache");
      state.put("target", "cache/target.md", "private target cache");
      await sync.refresh();
      const candidate = plan("toTarget");
      const rules = await sync.readIgnore();
      const saved = await sync.saveIgnore("cache/\n", rules.revision);
      assert.equal(saved.text, "cache/\n");
      assert.notEqual(saved.revision, rules.revision);
      await assert.rejects(async () => sync.saveIgnore("elsewhere/\n", rules.revision));
      await assert.rejects(async () => sync.apply(candidate), stale);
      const reviewed = await sync.refresh();
      assert.equal((await sync.readIgnore()).text, "cache/\n");
      assert.ok(reviewed.rows.every(({ path }) => !path.startsWith("cache/")));
      assert.equal(content("project", "cache/private.md"), "private project cache");
      assert.equal(content("target", "cache/target.md"), "private target cache");
      assert.equal(content("target", "cache/private.md"), null);
      assert.equal(content("project", "cache/target.md"), null);
    });

    await t.test("empty or unavailable targets never turn into implicit project deletions", async (t) => {
      const { sync, plan, state, content, firstSync } = await sandbox(t, name);
      await firstSync();
      state.put("target", "paper.md", "reviewed before target loss\n");
      await sync.refresh();
      const prior = plan("toProject");
      state.missing = true;
      const unavailable = await sync.refresh().catch((error) => ({ unavailable: Boolean(error.message) }));
      assert.equal(unavailable.unavailable, true);
      const writes = state.writes.length;
      await assert.rejects(async () => sync.apply(prior), stale);
      state.missing = false;
      state.remove("target", "paper.md");
      state.remove("target", "first.md");
      await sync.refresh();
      try {
        const noDeletions = plan("toProject");
        assert.deepEqual(noDeletions.deletions, []);
      } catch (error) {
        assert.ok(["deletions", "selection", "unavailable"].includes(error.code));
      }
      assert.equal(state.writes.length, writes);
      assert.equal(content("project", "paper.md"), "original\n");
      assert.equal(content("project", "first.md"), "first version\n");
    });

    await t.test("an interrupted transfer can recover the reviewed writes exactly once and reports progress", async (t) => {
      const { sync, plan, state, content, firstSync, retryId } = await sandbox(t, name);
      await firstSync();
      state.put("target", "paper.md", "updated\n");
      state.put("target", "appendix.md", "new appendix\n");
      await sync.refresh();
      const approved = plan("toProject");
      const events = [];
      const onProgress = (event) => events.push(event);
      const gate = state.holdWrite();
      const application = sync.apply(approved, { onProgress });
      const rejected = application.then(() => assert.fail("expected interruption"), (error) => error);
      await Promise.race([gate.entered, rejected.then(() => assert.fail("interrupted before dispatch"))]);
      gate.release(true);
      const failure = await rejected;
      progress(events, "failed");
      assert.equal(content("project", "paper.md"), "original\n");
      assert.equal(content("project", "appendix.md"), null);
      const retry = retryId(failure, approved);
      await assert.rejects(async () => sync.retry("an-unrelated-operation"));
      assert.equal(content("project", "paper.md"), "original\n");
      await sync.retry(retry, { onProgress });
      progress(events.slice(events.findIndex(({ phase }) => phase === "retrying")), "complete");
      assert.equal(content("project", "paper.md"), "updated\n");
      assert.equal(content("project", "appendix.md"), "new appendix\n");
      assert.equal(state.writes.filter(({ side, path }) => side === "project" && path === "paper.md").length, 1);
      assert.equal(state.writes.filter(({ side, path }) => side === "project" && path === "appendix.md").length, 1);
      await assert.rejects(async () => sync.retry(retry));
    });

    await t.test("cancellation honors provider capability and cannot replay a settled approval", async (t) => {
      const { sync, plan, state, content, firstSync } = await sandbox(t, name);
      await firstSync();
      state.put("target", "paper.md", "after cancel request\n");
      await sync.refresh();
      const approved = plan("toProject");
      const gate = state.holdWrite();
      const application = sync.apply(approved);
      await Promise.race([gate.entered, application.then(() => assert.fail("transfer ended before cancellation"))]);
      try {
        assert.equal(sync.cancel(), sync.cancellable);
        assert.equal(content("project", "paper.md"), "original\n");
      } finally {
        gate.release(false);
      }
      await application;
      assert.equal(content("project", "paper.md"), "after cancel request\n");
      assert.equal(state.writes.filter(({ side, path }) => side === "project" && path === "paper.md").length, 1);
      await assert.rejects(async () => sync.apply(approved), stale);
    });
  });
}

for (const changed of [false, true]) {
  const scenario = changed ? "refuses a changed remaining file" : "retries only the unfinished file";
  test(`Dropbox cancellation after an export ${scenario}`, async (t) => {
    const { sync, plan, state, id, content, firstSync } = await sandbox(t, "dropbox");
    await firstSync();
    const first = "appendix-a.md";
    const second = "appendix-b.md";
    state.put("project", first, "first appendix\n");
    state.put("project", second, "second appendix\n");
    await sync.refresh();
    const approved = plan("toTarget");
    assert.deepEqual(approved.rows.map(({ path }) => path), [first, second]);

    const before = state.writes.length;
    const exportedPaths = () => state.writes.slice(before).map(({ side, path }) => [side, path]);
    const events = [];
    let cancellation;
    await assert.rejects(sync.apply(approved, {
      onProgress(event) {
        events.push(event);
        if (event.phase === "applying" && event.completed === 1) cancellation = sync.cancel();
      },
    }), { name: "AbortError", completed: 1 });

    assert.equal(cancellation, true);
    progress(events, "cancelled");
    assert.equal(events.at(-1).completed, 1);
    assert.equal(events.at(-1).total, 2);
    assert.deepEqual(exportedPaths(), [["target", first]]);
    assert.equal(content("target", first), "first appendix\n");
    assert.equal(content("target", second), null);
    const confirmed = state.file("target", first);

    if (changed) {
      const external = state.put("target", second, "unreviewed Dropbox edit\n");
      await assert.rejects(sync.retry(approved.operationId), { stale: true, completed: 1, failedPath: second });
      assert.deepEqual(exportedPaths(), [["target", first]]);
      assert.equal(content("project", second), "second appendix\n");
      assert.equal(content("target", second), "unreviewed Dropbox edit\n");
      assert.equal(id("target", second), external.id);
    } else {
      const retryEvents = [];
      await sync.retry(approved.operationId, { onProgress: (event) => retryEvents.push(event) });
      progress(retryEvents, "complete");
      assert.equal(retryEvents.at(-1).completed, 2);
      assert.deepEqual(exportedPaths(), [["target", first], ["target", second]]);
      assert.equal(content("target", second), "second appendix\n");
      await assert.rejects(sync.retry(approved.operationId), stale);
    }
    assert.equal(state.file("target", first).rev, confirmed.rev);
    assert.equal(id("target", first), confirmed.id);
    assert.equal(content("target", first), "first appendix\n");
  });
}

for (const changedSide of [null, "project", "target"]) {
  const scenario = changedSide ? `refuses stale ${changedSide} content` : "confirms the existing receipt";
  test(`Dropbox import with a lost response ${scenario}`, async (t) => {
    const { sync, plan, state, content, firstSync } = await sandbox(t, "dropbox");
    await firstSync();
    state.put("target", "paper.md", "updated\r\n");
    state.put("target", "appendix.md", "appendix\n");
    await sync.refresh();
    const approved = plan("toProject");

    const gate = state.holdWrite();
    const rejected = assert.rejects(sync.apply(approved), { status: 503, completed: 0 });
    await Promise.race([gate.entered, rejected.then(() => assert.fail("failed before dispatch"))]);
    gate.release("afterCommit");
    await rejected;
    assert.equal(content("project", "paper.md"), "updated\n");
    assert.equal(content("project", "appendix.md"), "appendix\n");
    const appendixRevision = state.file("project", "appendix.md").rev;
    const [operation] = state.calls;
    const projectWrites = state.writes.filter(({ side }) => side === "project");
    assert.equal(projectWrites.length, 2);
    if (changedSide) {
      // A target rewrite with identical bytes still changes the reviewed revision.
      const bytes = changedSide === "target" ? "updated\r\n" : "unreviewed edit\n";
      state.put(changedSide, "paper.md", bytes);
      await assert.rejects(sync.retry(approved.operationId), { stale: true, failedPath: "paper.md" });
      assert.deepEqual(state.calls, [operation]);
      assert.equal(content(changedSide, "paper.md"), bytes);
    } else {
      const paperRevision = state.file("project", "paper.md").rev;
      const events = [];
      await sync.retry(approved.operationId, { onProgress: (event) => events.push(event) });
      progress(events, "complete");
      assert.deepEqual(state.calls, [operation, operation]);
      assert.equal(state.file("project", "paper.md").rev, paperRevision);
      const snapshot = await sync.refresh();
      assert.ok(snapshot.rows.filter(({ path }) => ["paper.md", "appendix.md"].includes(path))
        .every(({ kind }) => kind === "same"));
    }
    assert.equal(state.file("project", "appendix.md").rev, appendixRevision);
    assert.deepEqual(state.writes.filter(({ side }) => side === "project"), projectWrites);
  });
}

test("Dropbox is connected once a folder is chosen and remembers it for each account", async (t) => {
  const { context, connectArgs: [{ client, folder }] } = syncTransportFixtures.dropbox(t);
  const sync = createSync(createDropboxAdapter(context));
  const shape = ({ connected, root, account }) => [connected, root, account];
  assert.deepEqual(shape(await sync.connect({ client })), [false, null, "account"]);
  assert.deepEqual(shape(await sync.connect({ folder: "" })), [true, "", "account"], "the root is a folder too");
  assert.deepEqual(shape(await sync.connect({ folder })), [true, folder, "account"]);
  assert.deepEqual(shape(await sync.disconnect()), [false, null, ""]);
  assert.deepEqual(shape(await sync.connect({ client })), [true, folder, "account"]);
  assert.deepEqual(shape(await sync.connect({ client: { ...client, accountId: "other" } })), [false, null, "other"]);
  assert.deepEqual(shape(sync.status()), [false, null, "other"]);
});

function memory() {
  const values = new Map();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

function branchTransport() {
  const calls = [];
  const connected = { connected: true, signed_in: true, pending: false, url: "https://example.com/team/paper.git", branch: "main" };
  const record = (name, result) => async (...args) => { calls.push([name, ...args]); return typeof result === "function" ? result(...args) : result; };
  return {
    calls,
    transport: {
      branchStatus: record("status", connected),
      connectBranch: record("connect", (_project, { url, folder, branch } = {}) => (folder
        ? { ...connected, local: true, url: "/home/me/papers/thesis", branch: branch ?? "main" }
        : { ...connected, url: url ?? connected.url, branch: branch ?? "main" })),
      listBranches: record("branches", { branches: ["main", "draft"], default: "main" }),
      disconnectBranch: record("disconnect", { connected: false, pending: false }),
      checkBranch: record("check", {
        review_token: "token", empty_target: false,
        rows: [
          { path: "both.tex", kind: "combined", local: true, remote: true },
          { path: "clash.tex", kind: "conflict", local: true, remote: true, choice_revision: "c1" },
          { path: "other.tex", kind: "conflict", local: true, remote: true, choice_revision: "c2" },
        ],
      }),
      readBranchFile: record("file", { oldText: "mine", newText: "theirs", mergedText: "both" }),
      applyBranch: record("apply", { ...connected, pending: false }),
      retryBranch: record("retry", connected),
    },
  };
}

test("the branch adapter names the repository and branch, and switches by connecting again", async () => {
  const { transport, calls } = branchTransport();
  const sync = createSync(createBranchAdapter({ project: "p", transport, storage: memory() }));
  assert.equal((await sync.status()).root, "team/paper (main)");
  const switched = await sync.connect({ url: "https://example.com/team/paper.git", branch: "draft" });
  assert.equal(switched.root, "team/paper (draft)");
  assert.deepEqual(calls.at(-1), ["connect", "p", { url: "https://example.com/team/paper.git", branch: "draft" }]);
  await sync.connect({ url: "https://example.com/other.git" });
  assert.deepEqual(calls.at(-1), ["connect", "p", { url: "https://example.com/other.git" }]);
  assert.equal((await sync.disconnect()).root, undefined);
});

test("a folder connection is named by its folder, and connecting for a branch sends only the branch", async () => {
  const { transport, calls } = branchTransport();
  const sync = createSync(createBranchAdapter({ project: "p", transport, storage: memory() }));
  assert.equal((await sync.connect({ folder: true })).root, "thesis (main)");
  assert.deepEqual(calls.at(-1), ["connect", "p", { folder: true }]);
  assert.equal((await sync.connect({ branch: "draft" })).root, "thesis (draft)");
  assert.deepEqual(calls.at(-1), ["connect", "p", { branch: "draft" }]);
});

test("uncommitted files reach the review only when the check reports them", async () => {
  const { transport } = branchTransport();
  const check = transport.checkBranch;
  const plain = await createSync(createBranchAdapter({ project: "p", transport, storage: memory() })).refresh();
  assert.equal("uncommitted" in plain, false);
  transport.checkBranch = async (project) => ({ ...(await check(project)), rows: [], uncommitted: ["draft.md"] });
  const review = await createSync(createBranchAdapter({ project: "p", transport, storage: memory() })).refresh();
  assert.deepEqual(review.uncommitted, ["draft.md"]);
});

test("the branch adapter maps choice revisions, reads both sides and leaves unchosen conflicts", async () => {
  const { transport, calls } = branchTransport();
  const sync = createSync(createBranchAdapter({ project: "p", transport, storage: memory() }));
  const review = await sync.refresh();
  assert.deepEqual(review.rows.map(({ path, kind, choiceRevision }) => [path, kind, choiceRevision]), [
    ["both.tex", "combined", undefined], ["clash.tex", "conflict", "c1"], ["other.tex", "conflict", "c2"],
  ]);
  assert.deepEqual(await sync.read("both.tex", review.revision), { old: "mine", new: "theirs" });

  sync.chooseConflict(review, "remote", "clash.tex");
  // The message goes with a pull and with a push alike.
  await sync.apply(sync.plan("toProject", { message: "Pull it" }));
  assert.deepEqual(calls.at(-1), ["apply", "p", ["both.tex", "clash.tex"], "toProject", "token", "Pull it", [], ["other.tex"]]);
  await sync.refresh();
  await sync.apply(sync.plan("toTarget", { message: "Push it" }));
  assert.deepEqual(calls.at(-1), ["apply", "p", ["both.tex"], "toTarget", "token", "Push it", [], ["clash.tex", "other.tex"]]);
  assert.equal(typeof createBranchAdapter({ project: "p", transport }).readIgnore, "undefined");
});

test("the branch adapter retries a pending transfer by id and lists branches", async () => {
  const { transport, calls } = branchTransport();
  const adapter = createBranchAdapter({ project: "p", transport, storage: memory() });
  assert.equal(adapter.recover, true);
  await createSync(adapter).retry("pending-1");
  assert.deepEqual(calls.at(-1), ["retry", "p", "pending-1"]);
  assert.deepEqual((await adapter.branches()).branches, ["main", "draft"]);
});
