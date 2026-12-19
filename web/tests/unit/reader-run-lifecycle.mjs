import assert from "node:assert/strict";
import { test } from "node:test";
import { createRunLifecycle, initialRunState } from "../../src/lib/reader/run-lifecycle.js";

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
