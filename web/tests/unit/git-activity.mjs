import assert from "node:assert/strict";
import test from "node:test";
import { presentGitActivity } from "../../src/lib/reader/git-activity.js";

test("conflict stops and structured refusals take precedence over the route result", () => {
  const action = "to-project";
  for (const ok of [true, false]) {
    assert.equal(presentGitActivity({ action, ok, summary: { stopped: "conflicts" }, reason: "behind", status: 409 }).outcome.kind, "conflicts");
  }
  for (const reason of ["behind", "dirty", "changed"]) {
    assert.equal(presentGitActivity({ action, ok: false, reason, status: 409 }).outcome.kind, "refused");
  }
  for (const reason of ["network", "auth", "not-found"]) {
    assert.equal(presentGitActivity({ action, ok: false, reason, status: 502 }).outcome.kind, "failed");
  }
  assert.equal(presentGitActivity({ action, ok: false, error: "Refused: behind" }).outcome.kind, "failed");
});

test("only explicit transfer facts establish movement or a no-op", () => {
  const cases = [
    ["to-repository", { stopped: "conflicts" }, "conflicts"],
    ["to-repository", { merged: "up-to-date", pushed: "up-to-date", target: "branch" }, "unchanged"],
    ["to-project", { pushed: { nothing: true }, merged_project: false }, "unchanged"],
    ["to-repository", { merged: "up-to-date", pushed: null }, "unchanged"],
    ["to-repository", { merged: "up-to-date", pushed: "pushed" }, "transferred"],
    ["to-repository", { merged: "fast-forward", pushed: "up-to-date", target: "review" }, "transferred"],
    ["to-project", { pushed: { nothing: true } }, "unchanged"],
    ["to-project", { pushed: { files: 2 } }, "transferred"],
    ["to-project", { files: 0 }, "unchanged"],
    ["to-project", { files: 2, nothing: true }, "unclassified"],
    ["to-project", {}, "unclassified"],
    ["to-repository", { target: "review" }, "unclassified"],
  ];
  for (const [action, summary, expected] of cases) {
    const view = presentGitActivity({ action, ok: true, summary });
    assert.equal(view.outcome.kind, expected, JSON.stringify({ action, summary }));
    assert.equal(view.done, summary);
  }
  assert.equal(presentGitActivity({ action: "to-project", summary: { files: 2 } }).outcome.kind, "unclassified");
});

test("direction follows project-file movement for current and historical actions", () => {
  for (const action of ["to-repository", "pull-project"]) {
    const view = presentGitActivity({ action, ok: true, summary: { merged: "merged" } });
    assert.equal(view.direction, "to-repository");
    assert.equal(view.icon, "arrow-up");
    assert.equal(view.outcome.kind, "transferred");
  }
  for (const action of ["to-project", "push-project"]) {
    const view = presentGitActivity({ action, ok: true, summary: { pushed: { files: 3 } } });
    assert.equal(view.direction, "to-project");
    assert.equal(view.icon, "arrow-down");
    assert.equal(view.files, 3);
    assert.equal(view.outcome.kind, "transferred");
  }
  const sync = presentGitActivity({ action: "first-sync", ok: true, summary: { files: 2 } });
  assert.equal(sync.direction, undefined);
  assert.equal(sync.icon, "arrow-up-down");
  assert.deepEqual(sync.outcome, { kind: "unclassified", completedAction: true });

  for (const action of ["pull-later", "toString"]) {
    const view = presentGitActivity({ action, ok: true, summary: { files: 2 } });
    assert.equal(view.direction, undefined);
    assert.equal(view.icon, undefined);
    assert.deepEqual(view.outcome, { kind: "unclassified", completedAction: false });
  }
});
