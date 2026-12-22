import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { plan, resolve } from "../../src/lib/dropbox/plan.js";

const file = (path, hash, extra = {}) => ({ path, hash, ...extra });
const byPath = (rows) => Object.fromEntries(rows.map((row) => [row.path, row]));

test("plans initial one-sided additions and identical files", () => {
  const rows = byPath(plan(
    [file("local.md", "l"), file("same.md", "s")],
    [file("remote.md", "r"), file("same.md", "s")],
  ));
  assert.deepEqual([rows["local.md"].kind, rows["local.md"].action], ["export", "export"]);
  assert.deepEqual([rows["remote.md"].kind, rows["remote.md"].action], ["import", "import"]);
  assert.deepEqual([rows["same.md"].kind, rows["same.md"].action], ["same", "skip"]);
});

test("uses the common hash to choose the changed side or expose a conflict", () => {
  const rows = byPath(plan(
    [file("local.md", "new"), file("remote.md", "base"), file("both.md", "local")],
    [file("local.md", "base"), file("remote.md", "new"), file("both.md", "remote")],
    { "local.md": "base", "remote.md": "base", "both.md": "base" },
  ));
  assert.deepEqual([rows["local.md"].kind, rows["local.md"].action], ["export", "export"]);
  assert.deepEqual([rows["remote.md"].kind, rows["remote.md"].action], ["import", "import"]);
  assert.deepEqual([rows["both.md"].kind, rows["both.md"].action], ["conflict", null]);
});

test("requires an explicit choice for deletions and handles both sides deleted", () => {
  const rows = byPath(plan(
    [file("deleted-remote.md", "base")],
    [file("deleted-local.md", "base")],
    { "deleted-local.md": "base", "deleted-remote.md": "base", "gone.md": "base" },
  ));
  assert.deepEqual([rows["deleted-local.md"].kind, rows["deleted-local.md"].action], ["deletedLocal", null]);
  assert.deepEqual([rows["deleted-remote.md"].kind, rows["deleted-remote.md"].action], ["deletedRemote", null]);
  assert.deepEqual([rows["gone.md"].kind, rows["gone.md"].action], ["same", "skip"]);
  assert.equal(resolve(rows["deleted-local.md"], "local"), "deleteRemote");
  assert.equal(resolve(rows["deleted-local.md"], "remote"), "import");
  assert.equal(resolve(rows["deleted-remote.md"], "local"), "export");
  assert.equal(resolve(rows["deleted-remote.md"], "remote"), "deleteLocal");
});

test("changed content on one side conflicts with a deletion on the other", () => {
  const row = plan([file("doc.md", "changed")], [], { "doc.md": "base" })[0];
  assert.deepEqual([row.kind, row.action], ["conflict", null]);
});

test("blocks pending suggestions and case collisions", () => {
  const rows = byPath(plan(
    [file("Pending.md", "a", { blocked: true }), file("Notes.md", "n")],
    [file("notes.md", "m")],
  ));
  assert.deepEqual([rows["Pending.md"].kind, rows["Pending.md"].action], ["blocked", null]);
  assert.deepEqual([rows["Notes.md"].kind, rows["Notes.md"].action], ["blocked", null]);
  assert.deepEqual([rows["notes.md"].kind, rows["notes.md"].action], ["blocked", null]);
  assert.equal(resolve(rows["Pending.md"], "local"), null);
});

test("resolve maps conflict choices and skip explicitly", () => {
  const row = plan([file("doc.md", "l")], [file("doc.md", "r")])[0];
  assert.equal(resolve(row, "local"), "export");
  assert.equal(resolve(row, "remote"), "import");
  assert.equal(resolve(row, "skip"), "skip");
});

test("Dropbox planner follows the shared sync contract", () => {
  const fixtures = JSON.parse(readFileSync(new URL("../../../tests/sync-contract.json", import.meta.url), "utf8"));
  const expectedKind = { same: "same", toTarget: "export", toProject: "import", deleteProject: "deletedRemote", deleteTarget: "deletedLocal", conflict: "conflict" };
  for (const item of fixtures) {
    const project = item.project === null ? [] : [file("paper.md", item.project)];
    const target = item.target === null ? [] : [file("paper.md", item.target)];
    const baseline = item.base === null ? {} : { "paper.md": item.base };
    const result = plan(project, target, baseline)[0];
    assert.equal(result.kind, expectedKind[item.expected], item.name);
  }
});
