import assert from "node:assert/strict";
import test from "node:test";
import { createCompilerBackground } from "../../src/lib/compiler-visual/background.js";

function setup(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const jobs = [];
  const scheduler = createCompilerBackground(current => {
    const { promise, resolve, reject } = Promise.withResolvers();
    jobs.push({ current, resolve, reject });
    return promise;
  }, 100);
  return { ...scheduler, jobs, tick: ms => t.mock.timers.tick(ms) };
}

test("coalesces the initial request and edits, then waits for a quiet source", async t => {
  const { schedule, tick, jobs } = setup(t);
  schedule();
  tick(90);
  schedule();
  tick(99);
  assert.equal(jobs.length, 0);
  tick(1);
  assert.equal(jobs[0].current(), true);
  schedule();
  assert.equal(jobs[0].current(), false);
  jobs[0].resolve();
  await Promise.resolve();
  assert.equal(jobs.length, 1);
  tick(100);
  assert.equal(jobs.length, 2);
  jobs[1].resolve();
});

test("runs only the newest waiting request after a slow compiler fails", async t => {
  const { schedule, tick, jobs } = setup(t);
  for (let i = 0; i < 3; i++) {
    schedule();
    tick(100);
  }
  assert.equal(jobs.length, 1);
  jobs[0].reject(new Error("worker unavailable"));
  await Promise.resolve();
  assert.equal(jobs.length, 2);
  assert.equal(jobs[1].current(), true);
  jobs[1].resolve();
});

test("cleanup cancels timers and invalidates running and queued work", async t => {
  const { schedule, cancel, tick, jobs } = setup(t);
  schedule();
  cancel();
  tick(100);
  assert.equal(jobs.length, 0);
  schedule();
  tick(100);
  schedule();
  tick(100);
  cancel();
  jobs[0].resolve();
  await Promise.resolve();
  assert.equal(jobs[0].current(), false);
  assert.equal(jobs.length, 1);
});
