import assert from "node:assert/strict";
import { test } from "node:test";
import { createRunLifecycle, initialRunState, runStateForEntry } from "../../src/lib/reader/run-lifecycle.js";

test("stopping a run aborts it and revokes its right to update a restarted run", () => {
  let state = initialRunState();
  const lifecycle = createRunLifecycle(patch => { state = { ...state, ...patch }; });

  const first = lifecycle.start();
  assert.equal(state.phase, "running");
  assert.ok(state.startedAt > 0);
  assert.equal(lifecycle.start(), null);
  lifecycle.stop();
  assert.equal(state.phase, "idle");
  assert.equal(first.signal.aborted, true);
  assert.equal(first.gone(), true);

  const next = lifecycle.start();
  first.report("stale", ["stale"]);
  first.finish();
  first.fail();
  first.release();
  assert.equal(state.phase, "running");
  assert.equal(state.log, "");
  assert.equal(next.gone(), false);
  assert.equal(next.signal.aborted, false);
});

test("a completed run's diagnostics remain visible through a subsequent stop", () => {
  let state = initialRunState();
  const lifecycle = createRunLifecycle(patch => { state = { ...state, ...patch }; });
  const failed = lifecycle.start();
  const diagnostics = [{ severity: "error", message: "Missing input" }];
  failed.report("Missing input", diagnostics);
  failed.fail();
  failed.release();
  assert.equal(state.phase, "failed");
  assert.equal(failed.signal.aborted, false);

  lifecycle.start();
  lifecycle.stop();
  assert.equal(state.phase, "idle");
  assert.equal(state.log, "Missing input");
  assert.deepEqual(state.diagnostics, diagnostics);
});

test("run failures and retained reports belong to their own entry", () => {
  let state = initialRunState();
  const lifecycle = createRunLifecycle(patch => { state = { ...state, ...patch }; });

  const first = lifecycle.start();
  first.setPath("first.qmd");
  const diagnostics = [{ severity: "error", message: "Missing input" }];
  first.report("Missing input", diagnostics);
  first.fail();
  first.release();

  assert.equal(runStateForEntry(state, "first.qmd").phase, "failed");
  assert.deepEqual(runStateForEntry(state, "first.qmd").diagnostics, diagnostics);
  assert.deepEqual(runStateForEntry(state, "second.qmd"), {
    phase: "idle", startedAt: 0, log: "", diagnostics: [],
  });

  const second = lifecycle.start();
  second.setPath("second.qmd");
  assert.equal(runStateForEntry(state, "second.qmd").phase, "running");
  assert.equal(runStateForEntry(state, "second.qmd").log, "");
  assert.equal(runStateForEntry(state, "first.qmd").phase, "idle");
  assert.equal(runStateForEntry(state, "first.qmd").log, "Missing input");
  assert.equal(lifecycle.start(), null);
});
