import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { awaitingSuggestions, choose, compare, DEFAULT_ACTIONS, resolve, selection } from "../../src/lib/sync/plan.js";

const file = (path, hash, extra = {}) => ({ path, hash, ...extra });
const base = (hashes) => Object.fromEntries(Object.entries(hashes).map(([path, hash]) => [path, { hash }]));
const byPath = (rows) => Object.fromEntries(rows.map((row) => [row.path, row]));

test("classifies initial one-sided additions and identical files", () => {
  const rows = byPath(compare(
    [file("local.md", "l"), file("same.md", "s")],
    [file("remote.md", "r"), file("same.md", "s")],
  ));
  assert.equal(rows["local.md"].kind, "export");
  assert.equal(rows["remote.md"].kind, "import");
  assert.equal(rows["same.md"].kind, "same");
});

test("rows describe the comparison and leave the action to the orchestrator", () => {
  const [row] = compare([file("a.md", "l")], [file("a.md", "r")]);
  assert.deepEqual(Object.keys(row).sort(), ["kind", "local", "path", "remote"]);
  assert.deepEqual(DEFAULT_ACTIONS, {
    import: "import", export: "export", deletedLocal: "deleteRemote",
    deletedRemote: "deleteLocal", conflict: "skip", combined: "combined", blocked: null,
  });
});

test("uses the common hash to choose the changed side or expose a conflict", () => {
  const rows = byPath(compare(
    [file("local.md", "new"), file("remote.md", "base"), file("both.md", "local")],
    [file("local.md", "base"), file("remote.md", "new"), file("both.md", "remote")],
    base({ "local.md": "base", "remote.md": "base", "both.md": "base" }),
  ));
  assert.equal(rows["local.md"].kind, "export");
  assert.equal(rows["remote.md"].kind, "import");
  assert.equal(rows["both.md"].kind, "conflict");
});

test("requires an explicit choice for deletions and handles both sides deleted", () => {
  const rows = byPath(compare(
    [file("deleted-remote.md", "base")],
    [file("deleted-local.md", "base")],
    base({ "deleted-local.md": "base", "deleted-remote.md": "base", "gone.md": "base" }),
  ));
  assert.equal(rows["deleted-local.md"].kind, "deletedLocal");
  assert.equal(rows["deleted-remote.md"].kind, "deletedRemote");
  assert.equal(rows["gone.md"].kind, "same");
  assert.equal(resolve(rows["deleted-local.md"], "local"), "deleteRemote");
  assert.equal(resolve(rows["deleted-local.md"], "remote"), "import");
  assert.equal(resolve(rows["deleted-remote.md"], "local"), "export");
  assert.equal(resolve(rows["deleted-remote.md"], "remote"), "deleteLocal");
});

test("changed content on one side conflicts with a deletion on the other", () => {
  const row = compare([file("doc.md", "changed")], [], base({ "doc.md": "base" }))[0];
  assert.equal(row.kind, "conflict");
});

test("compares inventories against the baseline path by path", () => {
  const rows = compare(
    [file("both.tex", "project"), file("export.tex", "project"), file("import.tex", "before")],
    [file("both.tex", "target"), file("export.tex", "before"), file("import.tex", "target")],
    base({ "both.tex": "before", "export.tex": "before", "import.tex": "before" }),
  );
  assert.deepEqual(rows.map(({ path, kind }) => [path, kind]), [
    ["both.tex", "conflict"], ["export.tex", "export"], ["import.tex", "import"],
  ]);
});

test("blocks pending suggestions and case collisions", () => {
  const rows = byPath(compare(
    [file("Pending.md", "a", { blocked: true }), file("Notes.md", "n")],
    [file("notes.md", "m")],
  ));
  assert.equal(rows["Pending.md"].kind, "blocked");
  assert.equal(rows["Notes.md"].kind, "blocked");
  assert.equal(rows["notes.md"].kind, "blocked");
  assert.equal(resolve(rows["Pending.md"], "local"), null);
});

test("an agreed case-only rename does not collide with the old baseline spelling", () => {
  const current = file("Paper.tex", "same");
  const renamed = compare([current], [current], base({ "paper.tex": "same" }));
  assert.deepEqual(Object.entries(byPath(renamed)).map(([path, { kind }]) => [path, kind]).sort(), [["Paper.tex", "same"], ["paper.tex", "same"]]);

  const collision = compare([current], [file("paper.tex", "same")], base({ "paper.tex": "same" }));
  assert.deepEqual(collision.map(({ kind }) => kind), ["blocked", "blocked"]);
});

test("resolve maps conflict choices and skip explicitly", () => {
  const row = compare([file("doc.md", "l")], [file("doc.md", "r")])[0];
  assert.equal(resolve(row, "local"), "export");
  assert.equal(resolve(row, "remote"), "import");
  assert.equal(resolve(row, "skip"), "skip");
  assert.throws(() => resolve(row, "both"), TypeError);
});

test("the planner follows the shared sync contract", () => {
  const fixtures = JSON.parse(readFileSync(new URL("../../../tests/sync-contract.json", import.meta.url), "utf8"));
  const expectedKind = { same: "same", toTarget: "export", toProject: "import", deleteProject: "deletedRemote", deleteTarget: "deletedLocal", conflict: "conflict" };
  for (const item of fixtures) {
    const project = item.project === null ? [] : [file("paper.md", item.project)];
    const target = item.target === null ? [] : [file("paper.md", item.target)];
    const baseline = item.base === null ? {} : base({ "paper.md": item.base });
    const result = compare(project, target, baseline)[0];
    assert.equal(result.kind, expectedKind[item.expected], item.name);
  }
});

test("a combined row moves in both directions, with no choice and no deletion", () => {
  const row = { path: "a.md", kind: "combined", action: DEFAULT_ACTIONS.combined, local: file("a.md", "l"), remote: file("a.md", "r") };
  for (const direction of ["toProject", "toTarget"]) {
    const { rows, deletions } = selection([row], direction);
    assert.deepEqual(rows.map(({ path }) => path), ["a.md"]);
    assert.deepEqual(deletions, []);
  }
  // Choosing a side belongs to conflicts; a combined row ignores it.
  assert.equal(choose([row], new Map(), "local").size, 0);
  assert.equal(choose([row], new Map(), "remote").size, 0);
  // Without both sides there is nothing to combine.
  assert.deepEqual(selection([{ ...row, remote: null }], "toProject").rows, []);
  assert.deepEqual(selection([{ ...row, local: null }], "toTarget").rows, []);
});

test("a Pull lists the files that wait for pending suggestions", () => {
  const rows = compare(
    [file("a.md", "base", { suggested: true }), file("b.md", "base")],
    [file("a.md", "new"), file("b.md", "new")],
    base({ "a.md": "base", "b.md": "base" }),
  );
  assert.deepEqual(rows.map(({ kind }) => kind), ["import", "import"]);
  assert.deepEqual(awaitingSuggestions(rows), ["a.md"]);
});
