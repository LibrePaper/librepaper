// The build recorder: steps, the live store, and the clock the test owns.

import test from "node:test";
import assert from "node:assert/strict";
import { startBuild, liveBuild, setClock } from "../../src/lib/build-steps.js";

function watch() {
  const seen = [];
  const stop = liveBuild.subscribe((value) => seen.push(value));
  return { seen, stop };
}

test("a step runs, updates and ends with its log", () => {
  let now = 1000;
  setClock(() => now);
  const steps = startBuild("latex");
  const step = steps.begin({ kind: "pass", label: "Pass 1", detail: "a" });
  assert.equal(steps.list()[0].status, "running");
  assert.equal(steps.list()[0].endedAt, null);
  now = 1500;
  step.update({ detail: "b" });
  now = 2500;
  step.end("failed", { log: "boom", logName: "x.log", reason: "bad" });
  const [one] = steps.list();
  assert.deepEqual({ ...one, id: 0 }, {
    id: 0, kind: "pass", label: "Pass 1", detail: "b", reason: "bad", status: "failed",
    startedAt: 1000, endedAt: 2500, log: "boom", logName: "x.log",
  });
  steps.finish();
  setClock();
});

test("list returns copies", () => {
  const steps = startBuild("typst");
  steps.begin({ kind: "typst", label: "Typst" }).end();
  steps.list()[0].label = "changed";
  assert.equal(steps.list()[0].label, "Typst");
  assert.equal(steps.list()[0].status, "done");
  steps.finish();
});

test("the live store follows begin, update, end and finish", () => {
  const { seen, stop } = watch();
  assert.equal(seen[0], null);
  const steps = startBuild("markdown");
  assert.deepEqual(seen.at(-1), { format: "markdown", steps: [] });
  const step = steps.begin({ kind: "convert", label: "Rendering" });
  assert.equal(seen.at(-1).steps[0].status, "running");
  step.update({ detail: "half" });
  assert.equal(seen.at(-1).steps[0].detail, "half");
  step.end("done");
  assert.equal(seen.at(-1).steps[0].status, "done");
  steps.finish();
  assert.equal(seen.at(-1), null);
  stop();
});

test("finish leaves a newer build alone", () => {
  const { seen, stop } = watch();
  const first = startBuild("latex");
  const second = startBuild("typst");
  first.finish();
  assert.equal(seen.at(-1).format, "typst");
  first.begin({ kind: "pass", label: "late" });
  assert.equal(seen.at(-1).steps.length, 0, "a superseded build does not write to the store");
  second.finish();
  assert.equal(seen.at(-1), null);
  stop();
});

test("a step ends once", () => {
  const steps = startBuild("org");
  const step = steps.begin({ kind: "convert", label: "x" });
  step.end("timeout");
  step.end("done");
  assert.equal(steps.list()[0].status, "timeout");
  steps.finish();
});
