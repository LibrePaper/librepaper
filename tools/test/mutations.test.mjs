import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { campaign, options, outcome, pilot, substitute } from "./mutations.mjs";

test("substitutes exactly one literal match without expanding replacement syntax", () => {
  const mutation = { name: "example", before: "b", after: "$&" };
  assert.equal(substitute("abc", mutation), "a$&c");
  assert.throws(() => substitute("ac", mutation), /Stale mutation/);
  assert.throws(() => substitute("abbc", mutation), /Stale mutation/);
});

test("keeps the default campaign at 16 mutations and extends it in a stable order", async () => {
  assert.equal((await campaign()).length, 16);
  const extended = await campaign(true);
  assert.ok(extended.length > pilot.length);
  assert.deepEqual(extended.slice(0, pilot.length), pilot);
  assert.deepEqual(await campaign(true), extended);
});

test("parses campaign options and rejects missing values or unknown flags", () => {
  assert.deepEqual(options([]), {});
  assert.deepEqual(options(["--extended", "--filter", "offline vector", "--report", "report.json"]), {
    extended: true,
    filter: "offline vector",
    report: "report.json",
  });
  assert.throws(() => options(["--filter", "--extended"]), /Missing value for --filter/);
  assert.throws(() => options(["--report"]), /Missing value for --report/);
  assert.throws(() => options(["--unknown"]), /Unknown option: --unknown/);
});

test("every mutation has a distinct name and an unambiguous source substitution", async () => {
  const names = new Set();
  for (const mutation of await campaign(true)) {
    assert.ok(!names.has(mutation.name), `Duplicate mutation: ${mutation.name}`);
    names.add(mutation.name);
    assert.ok(mutation.suites.length, `Missing suite: ${mutation.name}`);
    const source = await readFile(new URL(`../../web/${mutation.file}`, import.meta.url), "utf8");
    assert.notEqual(substitute(source, mutation), source);
  }
});

test("classifies passing tests and assertion failures separately from runner errors", () => {
  assert.equal(outcome({ status: 0, stdout: "# pass 1\n" }), "passed");
  assert.equal(outcome({ status: 0, stdout: "# pass 0\n" }), "error");
  assert.equal(outcome({ status: 1, stdout: "not ok 1 - test\n  code: 'ERR_ASSERTION'\n" }), "killed");
  assert.equal(outcome({
    status: 1,
    stdout: "# AssertionError [ERR_ASSERTION]: failed\nnot ok 1 - test file\n  code: 'ERR_TEST_FAILURE'\n",
  }), "killed");
  assert.equal(outcome({
    status: 1,
    stdout: "not ok 1 - test\n  code: 'ERR_ASSERTION'\nnot ok 2 - setup\n  code: 'ERR_MODULE_NOT_FOUND'\n",
  }), "error");
  assert.equal(outcome({ status: 1, stdout: "Error: Cannot find module\n" }), "error");
  assert.equal(outcome({ status: null, error: new Error("timeout") }), "error");
  assert.equal(outcome({ status: null, signal: "SIGTERM", stdout: "# pass 1\n" }), "error");
});
