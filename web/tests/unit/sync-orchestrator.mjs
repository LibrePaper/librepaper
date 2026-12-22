import assert from "node:assert/strict";
import test from "node:test";
import { createSync, resolve } from "../../src/lib/sync/orchestrator.js";

const incoming = (path, hash = "new") =>
  ({ path, kind: "import", action: "import", local: null, remote: { path, hash } });
const outgoing = (path) =>
  ({ path, kind: "export", action: "export", local: { path, hash: "new" }, remote: null });
const removed = (path) =>
  ({ path, kind: "deletedRemote", action: "deleteLocal", local: { path, hash: "old" }, remote: null });
const comparison = (revision = "one", rows = [incoming("one.tex")]) => ({ revision, rows });
const adapter = (changes = {}) => ({
  capabilities: () => ({}),
  snapshot: () => comparison(),
  apply: () => undefined,
  ...changes,
});

test("only the issuing sync can apply an immutable plan once", async () => {
  const applied = [];
  const driver = adapter({ apply: (plan) => applied.push(plan) });
  const left = createSync(driver);
  const right = createSync(driver);
  const raw = comparison("pinned", [incoming("chosen.tex"), incoming("unselected.tex")]);
  left.review(raw);
  right.review(raw);
  const choices = [{ path: "chosen.tex", action: "import" }];
  const target = { nested: ["branch"] };
  const plan = left.plan("toProject", { rows: choices, target });
  choices[0].path = "unselected.tex";
  raw.rows[0].remote.hash = "changed";
  target.nested[0] = "changed";

  assert.throws(() => { plan.rows[0].remote.hash = "forged"; }, TypeError);
  await assert.rejects(left.apply({ ...plan }), { code: "stale" });
  await assert.rejects(right.apply(plan), { code: "stale" });
  await left.apply(plan);
  await assert.rejects(left.apply(plan), { code: "stale" });
  assert.equal(applied.length, 1);
  assert.deepEqual(applied[0].rows.map(({ path, remote }) => [path, remote.hash]), [["chosen.tex", "new"]]);
  assert.deepEqual(applied[0].options.target, { nested: ["branch"] });
});

test("explicit paths are a subset and have to match the direction and review", async () => {
  const sync = createSync(adapter());
  sync.review(comparison("one", [incoming("new.tex"), outgoing("local.tex"), removed("old.tex")]));
  const rows = [{ path: "new.tex", action: "import" }];
  assert.throws(() => sync.plan("toProject", { rows: [...rows, ...rows] }), { code: "selection" });
  assert.throws(() => sync.plan("toProject", { rows: [{ path: "local.tex", action: "export" }] }), { code: "selection" });
  assert.throws(() => sync.plan("toProject", { rows: [{ path: "made-up.tex", action: "import" }] }), { code: "selection" });
  assert.throws(() => sync.plan("toProject", { rows, reviewedDeletions: ["old.tex"] }), { code: "deletions" });
  assert.deepEqual(sync.plan("toProject", { rows }).rows.map(({ path }) => path), ["new.tex"]);
});

test("raw inventories are compared against the baseline after ignore filtering", async () => {
  const files = (inventory) => Object.entries(inventory).map(([path, hash]) => ({ path, hash }));
  const sync = createSync(adapter({
    snapshot: () => ({
      revision: "raw-inventories",
      project: files({ "both.tex": "project", "export.tex": "project", "import.tex": "before", "ignored.aux": "old" }),
      target: files({ "both.tex": "target", "export.tex": "before", "import.tex": "target", "ignored.aux": "new" }),
      base: { "both.tex": "before", "export.tex": "before", "import.tex": "before", "ignored.aux": "old" },
      ignored: ["ignored.aux"],
    }),
  }));
  const review = await sync.refresh();
  assert.equal(review.emptyTarget, false);
  assert.deepEqual(review.rows.map(({ path, kind }) => [path, kind]), [
    ["both.tex", "conflict"], ["export.tex", "export"], ["import.tex", "import"],
  ]);
  assert.deepEqual(sync.plan("toProject").rows.map(({ path }) => path), ["import.tex"]);
  assert.deepEqual(sync.plan("toTarget").rows.map(({ path }) => path), ["export.tex"]);
});

test("an agreed case-only rename does not collide with the old baseline spelling", () => {
  const sync = createSync(adapter());
  const current = { path: "Paper.tex", hash: "same" };
  const review = sync.review({
    revision: "renamed",
    project: [current],
    target: [current],
    base: { "paper.tex": "same" },
  });
  assert.equal(review.rows.find(({ path }) => path === "Paper.tex").kind, "same");
  assert.equal(review.rows.find(({ path }) => path === "paper.tex").kind, "same");

  const collision = sync.review({
    revision: "different-spellings",
    project: [current],
    target: [{ ...current, path: "paper.tex" }],
    base: { "paper.tex": "same" },
  });
  assert.deepEqual(collision.rows.map(({ kind }) => kind), ["blocked", "blocked"]);
});

test("a blocked-only target cannot authorize deleting project files", () => {
  const sync = createSync(adapter());
  const review = sync.review({
    revision: "blocked-only",
    project: [{ path: "paper.tex", hash: "same" }],
    target: [{ path: "blocked.tex", blocked: true }],
    base: { "paper.tex": "same" },
  });
  assert.equal(review.emptyTarget, true);
  const row = review.rows.find(({ path }) => path === "paper.tex");
  assert.equal(row.kind, "conflict");
  assert.equal(resolve(row, "remote"), null);
  assert.throws(() => sync.plan("toProject", {
    rows: [{ path: "paper.tex", action: "deleteLocal" }],
    reviewedDeletions: ["paper.tex"],
  }), { code: "selection" });
});

test("an ignored-only target cannot authorize deleting project files", async () => {
  const sync = createSync(adapter({
    snapshot: () => ({
      revision: "ignored-only",
      project: [{ path: "paper.tex", hash: "same" }],
      target: [{ path: "ignored.aux", hash: "generated" }],
      base: { "paper.tex": "same", "ignored.aux": "older" },
      ignored: (path) => path.endsWith(".aux"),
    }),
  }));
  const review = await sync.refresh();
  assert.equal(review.emptyTarget, true);
  assert.equal(review.rows.length, 1);
  assert.equal(review.rows[0].kind, "conflict");
  assert.equal(resolve(review.rows[0], "remote"), null);
  assert.throws(() => sync.plan("toProject", {
    rows: [{ path: "paper.tex", action: "deleteLocal" }],
    reviewedDeletions: ["paper.tex"],
  }), { code: "selection" });
  assert.deepEqual(sync.plan("toTarget", { rows: [{ path: "paper.tex", action: "export" }] }).deletions, []);
});

test("review infers transfer defaults and keeps flagged empty-target rows in conflict", () => {
  const sync = createSync(adapter());
  const review = sync.review(comparison("classifications", [
    { path: "incoming.tex", kind: "import", remote: true },
    { path: "outgoing.tex", kind: "export", local: true },
    { path: "deleted-local.tex", kind: "deletedLocal", remote: true },
    { path: "deleted-remote.tex", kind: "deletedRemote", local: true },
    { path: "conflict.tex", kind: "conflict", local: true, remote: true },
    { path: "old-target.tex", kind: "export", action: "export", local: true, emptyTarget: true },
    { path: "same.tex", kind: "same", local: true, remote: true, emptyTarget: true },
    { path: "blocked.tex", kind: "blocked", local: true, emptyTarget: true },
  ]));
  assert.deepEqual(review.rows.map(({ kind, action }) => [kind, action]), [
    ["import", "import"], ["export", "export"], ["deletedLocal", "deleteRemote"],
    ["deletedRemote", "deleteLocal"], ["conflict", "skip"], ["conflict", "skip"],
    ["same", "skip"], ["blocked", null],
  ]);
});

test("a late snapshot or read cannot restore a superseded review", async () => {
  const oldSnapshot = Promise.withResolvers();
  const oldRead = Promise.withResolvers();
  const reads = [];
  const sync = createSync(adapter({
    snapshot: (revision) => revision === "late" ? oldSnapshot.promise : comparison(revision),
    read: (path, revision) => {
      reads.push([path, revision]);
      return oldRead.promise;
    },
  }));
  const late = sync.refresh("late");
  await sync.refresh("current");
  oldSnapshot.resolve(comparison("late"));
  await assert.rejects(late, { code: "stale" });
  await assert.rejects(sync.read("one.tex", "late"), { code: "stale" });

  const reading = sync.read("one.tex", "current");
  await sync.refresh("next");
  oldRead.resolve({ old: "a", new: "b" });
  await assert.rejects(reading, { code: "stale" });
  assert.deepEqual(reads, [["one.tex", "current"]]);
  assert.equal(sync.plan("toProject").revision, "next");
});

test("saving ignore rules invalidates the last review and pins the ignore revision", async () => {
  const settings = [];
  const sync = createSync(adapter({
    readIgnore: () => ({ text: "", revision: "ignore-one" }),
    saveIgnore: (text, revision) => {
      settings.push([text, revision]);
      return { text, revision: "ignore-two" };
    },
  }));
  await sync.refresh();
  const plan = sync.plan("toProject");
  const { revision } = await sync.readIgnore();
  assert.deepEqual(await sync.saveIgnore("*.aux", revision), { text: "*.aux", revision: "ignore-two" });
  assert.deepEqual(settings, [["*.aux", "ignore-one"]]);
  await assert.rejects(sync.apply(plan), { code: "stale" });
});

test("a review expires before a plan reaches its provider", async () => {
  let now = 0;
  const sync = createSync(adapter({ apply: () => assert.fail("expired plan was dispatched") }), {
    now: () => now, reviewTTL: 50,
  });
  await sync.refresh();
  const plan = sync.plan("toProject");
  now = 50;
  await assert.rejects(sync.apply(plan), { code: "stale" });
});

test("a cancelled partial operation retries under the original plan and records success once", async () => {
  const settling = Promise.withResolvers();
  const calls = [];
  const history = [];
  const progress = [];
  const sync = createSync(adapter({
    async apply(plan, { signal, onProgress }) {
      onProgress({ completed: 1, failedPath: "two.tex" });
      await settling.promise;
      signal.throwIfAborted();
    },
    retry(operationId, { plan }) {
      calls.push([operationId, plan]);
      return "recovered";
    },
    recordHistory: (plan) => history.push(plan.operationId),
  }));
  sync.review(comparison("one", [incoming("one.tex"), incoming("two.tex")]));
  const plan = sync.plan("toProject");
  const onProgress = (update) => progress.push(update);
  const applying = sync.apply(plan, { onProgress });
  assert.equal(sync.cancel(), true);
  assert.equal(sync.cancel(), false);
  await assert.rejects(sync.retry(plan.operationId), { code: "busy" });
  settling.resolve();
  await assert.rejects(applying, { name: "AbortError" });
  assert.deepEqual(history, []);
  await sync.refresh();
  assert.equal(await sync.retry(plan.operationId, { onProgress }), "recovered");
  await assert.rejects(sync.retry(plan.operationId), { code: "stale" });
  assert.deepEqual(calls, [[plan.operationId, plan]]);
  assert.deepEqual(history, [plan.operationId]);
  assert.deepEqual(progress.map(({ phase, completed, operationId }) => [phase, completed, operationId]), [
    ["applying", 0, plan.operationId], ["applying", 1, plan.operationId], ["cancelled", 1, plan.operationId],
    ["retrying", 0, plan.operationId], ["complete", 2, plan.operationId],
  ]);
});

test("a stopped transfer reports the actual completed count and leaves history alone", async () => {
  const output = { stopped: "conflicts" };
  const progress = [];
  const history = [];
  const sync = createSync(adapter({
    apply: (_plan, { onProgress }) => {
      onProgress({ completed: 1 });
      return output;
    },
    recordHistory: (plan) => history.push(plan.operationId),
  }));
  sync.review(comparison("one", [incoming("one.tex"), incoming("two.tex")]));
  const plan = sync.plan("toProject");
  assert.equal(await sync.apply(plan, { onProgress: (update) => progress.push(update) }), output);
  assert.deepEqual(history, []);
  assert.deepEqual(progress.map(({ phase, completed, total }) => [phase, completed, total]), [
    ["applying", 0, 2], ["applying", 1, 2], ["stopped", 1, 2],
  ]);
});

test("a native atomic operation binds its projected paths and exact deletion review", async () => {
  const sync = createSync(adapter());
  sync.review({
    revision: "native-review", rows: [], native: true,
    nativeRows: { toProject: [incoming("add.tex"), removed("remove.tex")] },
    nativeDeletions: { toProject: ["remove.tex"] },
    nativeAlternatives: { join: { toProject: [outgoing("local.tex"), incoming("remote.tex")] } },
  });
  assert.throws(() => sync.plan("toProject", { rows: [incoming("add.tex")] }), { code: "selection" });
  assert.throws(() => sync.plan("toProject", { reviewedDeletions: ["remove.tex", "extra.tex"] }), { code: "deletions" });
  const plan = sync.plan("toProject", { reviewedDeletions: ["remove.tex"] });
  assert.deepEqual(plan.rows.map(({ path }) => path), ["add.tex", "remove.tex"]);
  assert.deepEqual(plan.deletions, ["remove.tex"]);
  assert.deepEqual(sync.plan("toProject", { nativeAlternative: "join" }).rows.map(({ path }) => path), ["local.tex", "remote.tex"]);
});

test("folder choices survive an identical refresh without reviving a deletion choice", async () => {
  const both = { path: "both.tex", kind: "conflict", local: true, remote: true };
  const missing = { path: "missing.tex", kind: "conflict", local: true, remote: false };
  let revision = "same";
  const driver = adapter({ snapshot: () => comparison(revision, [both, missing]) });
  const sync = createSync(driver);
  const first = await sync.refresh();
  sync.chooseConflict(first, "remote");
  assert.equal(sync.conflictChoices(first).get("missing.tex"), "deleteLocal");

  sync.invalidate();
  const next = await sync.refresh();
  assert.deepEqual([...sync.conflictChoices(next)], [["both.tex", "import"]]);
  assert.equal(sync.conflictChoices(first).size, 0);

  const other = createSync(driver);
  assert.equal(other.conflictChoices(await other.refresh()).size, 0);

  revision = "changed";
  assert.equal(sync.conflictChoices(await sync.refresh()).size, 0);
});

test("per-file choices follow matching versions and ignore rules through refresh", async () => {
  const conflict = (path) => ({
    path, kind: "conflict", local: { hash: "local" },
    remote: { hash: "remote", rawHash: "remote", id: "id", rev: "remote-revision" },
  });
  let revision = "first";
  let ignoreRevision = null;
  let rows = [conflict("pull.tex"), conflict("push.tex"), conflict("change.tex"), conflict("Case.tex")];
  const sync = createSync(adapter({ snapshot: () => ({ revision, ignoreRevision, rows }) }));
  const first = await sync.refresh();
  sync.chooseConflict(first, "local");
  sync.chooseConflict(first, "remote", "pull.tex");

  const selected = [{ path: "pull.tex", action: "import" }];
  await sync.apply(sync.plan("toProject", { rows: selected }));
  revision = "second";
  rows = [rows[0], rows[1], { ...rows[2], remote: { ...rows[2].remote, rev: "new" } }, conflict("case.tex")];

  const second = await sync.refresh();
  assert.deepEqual([...sync.conflictChoices(second)], [["push.tex", "export"]]);

  ignoreRevision = "new";
  revision = "third";
  assert.equal(sync.conflictChoices(await sync.refresh()).size, 0);
});
