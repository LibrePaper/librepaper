import assert from "node:assert/strict";
import test from "node:test";
import { createSync, resolve } from "../../src/lib/sync/orchestrator.js";

const incoming = (path, hash = "new") =>
  ({ path, kind: "import", local: null, remote: { path, hash } });
const outgoing = (path) =>
  ({ path, kind: "export", local: { path, hash: "new" }, remote: null });
const removed = (path) =>
  ({ path, kind: "deletedRemote", local: { path, hash: "old" }, remote: null });
const conflict = (path, choiceRevision = "v1") =>
  ({ path, kind: "conflict", local: { path, hash: "old" }, remote: { path, hash: "new" }, choiceRevision });
const comparison = (revision = "one", rows = [incoming("one.tex")]) => ({ revision, rows });
const adapter = (changes = {}) => ({
  snapshot: () => comparison(),
  apply: () => undefined,
  ...changes,
});

test("only the issuing sync can apply an immutable plan once", async () => {
  const applied = [];
  const driver = adapter({ apply: (plan) => applied.push(plan) });
  const left = createSync(driver);
  const right = createSync(driver);
  const raw = comparison("pinned", [conflict("chosen.tex"), conflict("unselected.tex")]);
  const review = left.review(raw);
  right.review(raw);
  left.chooseConflict(review, "remote", "chosen.tex");
  const target = { nested: ["branch"] };
  const plan = left.plan("toProject", { target });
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

test("a plan holds the rows of its direction and the choices made, and exactly their deletions", () => {
  const sync = createSync(adapter());
  const review = sync.review(comparison("one", [
    incoming("new.tex"), outgoing("local.tex"), removed("old.tex"), conflict("both.tex"),
  ]));
  assert.throws(() => sync.plan("sideways"), { code: "selection" });
  assert.throws(() => sync.plan("toProject"), { code: "deletions" });
  assert.throws(() => sync.plan("toProject", { reviewedDeletions: ["old.tex", "new.tex"] }), { code: "deletions" });
  assert.throws(() => sync.plan("toProject", { reviewedDeletions: ["old.tex", "old.tex"] }), { code: "deletions" });
  const pull = { reviewedDeletions: ["old.tex"] };
  assert.deepEqual(sync.plan("toProject", pull).rows.map(({ path }) => path), ["new.tex", "old.tex"]);
  assert.deepEqual(sync.plan("toTarget").rows.map(({ path }) => path), ["local.tex"]);

  sync.chooseConflict(review, "remote", "both.tex");
  assert.deepEqual(sync.plan("toProject", pull).rows.map(({ path }) => path), ["new.tex", "old.tex", "both.tex"]);
  sync.chooseConflict(review, "local", "both.tex");
  assert.deepEqual(sync.plan("toTarget").rows.map(({ path }) => path), ["local.tex", "both.tex"]);
});

test("a plan with nothing to move is refused", () => {
  const sync = createSync(adapter());
  sync.review(comparison("one", [conflict("both.tex")]));
  assert.throws(() => sync.plan("toProject"), { code: "selection" });
  assert.throws(() => sync.plan("toTarget"), { code: "selection" });
});

test("an empty target cannot authorize deleting project files", () => {
  const sync = createSync(adapter());
  const review = sync.review({
    revision: "empty-target",
    emptyTarget: true,
    rows: [
      { path: "paper.tex", kind: "deletedRemote", local: { hash: "same" }, remote: null },
      { path: "blocked.tex", kind: "blocked", local: null, remote: { blocked: true } },
      outgoing("new.tex"),
    ],
  });
  const row = review.rows.find(({ path }) => path === "paper.tex");
  assert.deepEqual([row.kind, row.action, row.emptyTarget], ["conflict", "skip", true]);
  assert.equal(resolve(row, "remote"), null);
  assert.equal(review.rows.find(({ path }) => path === "blocked.tex").kind, "blocked");
  sync.chooseConflict(review, "remote", "paper.tex");
  assert.throws(() => sync.plan("toProject", { reviewedDeletions: ["paper.tex"] }), { code: "selection" });
  sync.chooseConflict(review, "local", "paper.tex");
  assert.deepEqual(sync.plan("toTarget").deletions, []);
});

test("review fills in the default action and detaches the rows that differ", () => {
  const sync = createSync(adapter());
  const review = sync.review(comparison("classifications", [
    { path: "incoming.tex", kind: "import", remote: true },
    { path: "outgoing.tex", kind: "export", local: true },
    { path: "deleted-local.tex", kind: "deletedLocal", remote: true },
    { path: "deleted-remote.tex", kind: "deletedRemote", local: true },
    { path: "conflict.tex", kind: "conflict", local: true, remote: true },
    { path: "same.tex", kind: "same", local: true, remote: true },
    { path: "blocked.tex", kind: "blocked", local: true, action: "export", emptyTarget: true },
  ]));
  assert.deepEqual(review.rows.map(({ kind, action, emptyTarget }) => [kind, action, emptyTarget]), [
    ["import", "import", false], ["export", "export", false], ["deletedLocal", "deleteRemote", false],
    ["deletedRemote", "deleteLocal", false], ["conflict", "skip", false], ["blocked", null, false],
  ]);
  assert.ok(Object.isFrozen(review.rows[0]));
});

test("review refuses an unknown kind, an empty path and a duplicate path", () => {
  const sync = createSync(adapter());
  for (const rows of [
    [{ path: "a.tex", kind: "added" }],
    [{ path: "", kind: "import" }],
    [incoming("a.tex"), outgoing("a.tex")],
  ]) assert.throws(() => sync.review(comparison("bad", rows)), { code: "selection" });
  assert.throws(() => sync.review({ revision: "", rows: [] }), { code: "stale" });
});

test("a review handed back to review() keeps its content and its expiry", () => {
  let now = 0;
  const sync = createSync(adapter(), { now: () => now, reviewTTL: 50 });
  const first = sync.review({
    revision: "again", emptyTarget: true, rows: [removed("old.tex"), incoming("new.tex")],
    transfers: { toProject: [removed("old.tex")] },
  });
  now = 20;
  const second = sync.review(first);
  assert.deepEqual(second, first);
  assert.equal(second.expiresAt, 50);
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

test("a target that moves everything at once takes every listed row and the exact deletions", () => {
  const sync = createSync(adapter());
  sync.review({
    revision: "whole-review", rows: [incoming("add.tex"), removed("remove.tex")],
    transfers: { toProject: [incoming("add.tex"), removed("remove.tex")], toTarget: [] },
  });
  assert.throws(() => sync.plan("toProject"), { code: "deletions" });
  assert.throws(() => sync.plan("toProject", { reviewedDeletions: ["remove.tex", "extra.tex"] }), { code: "deletions" });
  const plan = sync.plan("toProject", { reviewedDeletions: ["remove.tex"] });
  assert.deepEqual(plan.rows.map(({ path, action }) => [path, action]), [["add.tex", "import"], ["remove.tex", "deleteLocal"]]);
  assert.deepEqual(plan.deletions, ["remove.tex"]);
  assert.deepEqual(sync.plan("toTarget").rows, []);
});

test("a target with no transfer in a direction refuses a plan that way", () => {
  const sync = createSync(adapter());
  sync.review({ revision: "one-way", rows: [incoming("add.tex")], transfers: { toProject: [incoming("add.tex")] } });
  assert.throws(() => sync.plan("toTarget"), { code: "selection" });
});

test("an empty target refuses a transfer that would delete project files", () => {
  const sync = createSync(adapter());
  sync.review({ revision: "empty", emptyTarget: true, rows: [removed("remove.tex")], transfers: { toProject: [removed("remove.tex")] } });
  assert.throws(() => sync.plan("toProject", { reviewedDeletions: ["remove.tex"] }), { code: "unavailable" });
});

test("choices survive an identical refresh without reviving a deletion choice or a row without evidence", async () => {
  const both = { path: "both.tex", kind: "conflict", local: true, remote: true, choiceRevision: "one" };
  const bare = { path: "bare.tex", kind: "conflict", local: true, remote: true };
  const missing = { path: "missing.tex", kind: "conflict", local: true, remote: false };
  let evidence = "one";
  const driver = adapter({ snapshot: () => comparison("same", [{ ...both, choiceRevision: evidence }, bare, missing]) });
  const sync = createSync(driver);
  const first = await sync.refresh();
  sync.chooseConflict(first, "remote");
  assert.equal(sync.conflictChoices(first).get("missing.tex"), "deleteLocal");
  assert.equal(sync.conflictChoices(first).get("bare.tex"), "import");

  sync.invalidate();
  const next = await sync.refresh();
  assert.deepEqual([...sync.conflictChoices(next)], [["both.tex", "import"]]);
  assert.equal(sync.conflictChoices(first).size, 0);

  const other = createSync(driver);
  assert.equal(other.conflictChoices(await other.refresh()).size, 0);

  evidence = "two";
  assert.equal(sync.conflictChoices(await sync.refresh()).size, 0);
});

test("per-file choices follow matching provider revisions through refresh", async () => {
  const conflicting = (path) => ({
    path, kind: "conflict", local: true, remote: true, choiceRevision: "same-version",
  });
  let revision = "first";
  let rows = [conflicting("pull.tex"), conflicting("push.tex"), conflicting("change.tex"), conflicting("Case.tex")];
  const sync = createSync(adapter({ snapshot: () => ({ revision, rows }) }));
  const first = await sync.refresh();
  sync.chooseConflict(first, "local");
  sync.chooseConflict(first, "remote", "pull.tex");

  await sync.apply(sync.plan("toProject"));
  revision = "second";
  rows = [rows[0], rows[1], { ...rows[2], choiceRevision: "new-version" }, conflicting("case.tex")];

  const second = await sync.refresh();
  assert.deepEqual([...sync.conflictChoices(second)], [["push.tex", "export"]]);

  rows = rows.map((row) => ({ ...row, choiceRevision: "new-scope" }));
  revision = "third";
  assert.equal(sync.conflictChoices(await sync.refresh()).size, 0);
});

test("a target that recovers retries by the id it reports and keeps no plan", async () => {
  const calls = [];
  const sync = createSync(adapter({
    recover: true,
    apply: () => { throw new Error("interrupted"); },
    retry: (id, context) => { calls.push([id, context.plan]); return "settled"; },
  }));
  await sync.refresh();
  await assert.rejects(sync.apply(sync.plan("toProject")), { message: "interrupted" });
  await assert.rejects(sync.retry(""), { code: "stale" });
  assert.equal(await sync.retry("pending-1"), "settled");
  assert.deepEqual(calls, [["pending-1", undefined]]);
});

test("only the latest failed plan can be retried", async () => {
  const sync = createSync(adapter({
    apply: () => { throw new Error("failed"); },
    retry: () => "recovered",
  }));
  await sync.refresh();
  const first = sync.plan("toProject");
  await assert.rejects(sync.apply(first));
  await sync.refresh();
  const second = sync.plan("toProject");
  await assert.rejects(sync.apply(second));
  await assert.rejects(sync.retry(first.operationId), { code: "stale" });
  assert.equal(await sync.retry(second.operationId), "recovered");
});

test("the adapter's flags say whether it recovers by itself and whether it can cancel", () => {
  const plain = createSync(adapter());
  assert.deepEqual([plain.recover, plain.cancellable], [false, true]);
  const whole = createSync(adapter({ recover: true, cancel: false }));
  assert.deepEqual([whole.recover, whole.cancellable], [true, false]);
  assert.equal(whole.cancel(), false);
});

test("a throwing progress observer cannot fail a transfer", async () => {
  const sync = createSync(adapter());
  await sync.refresh();
  await sync.apply(sync.plan("toProject"), { onProgress: () => { throw new Error("observer"); } });
});

test("a combined row is planned in both directions and sent without deletions", async () => {
  const applied = [];
  const sync = createSync(adapter({ apply: (plan) => applied.push([plan.direction, plan.rows.map((row) => row.path), plan.deletions]) }));
  const combined = { path: "both.tex", kind: "combined", local: { path: "both.tex", hash: "a" }, remote: { path: "both.tex", hash: "b" } };
  for (const direction of ["toProject", "toTarget"]) {
    sync.review(comparison("one", [combined, conflict("clash.tex")]));
    await sync.apply(sync.plan(direction));
  }
  assert.deepEqual(applied, [["toProject", ["both.tex"], []], ["toTarget", ["both.tex"], []]]);
});
