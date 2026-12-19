import assert from "node:assert/strict";
import { test } from "node:test";
import { outcome, substitute } from "./mutations.mjs";

test("substitutes exactly one literal match without expanding replacement syntax", () => {
  const mutation = { name: "example", before: "b", after: "$&" };
  assert.equal(substitute("abc", mutation), "a$&c");
  assert.throws(() => substitute("ac", mutation), /Stale mutation/);
  assert.throws(() => substitute("abbc", mutation), /Stale mutation/);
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
});
