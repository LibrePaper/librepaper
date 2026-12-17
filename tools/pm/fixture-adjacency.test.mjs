import assert from "node:assert/strict";
import test from "node:test";
import { fixtureAdjacency } from "./fixture-adjacency.mjs";
test("before-only fixtures never schedule an after sentinel check", () => {
  assert.deepEqual(fixtureAdjacency("before"), ["before"]);
  assert.deepEqual(fixtureAdjacency(true), ["before", "after"]);
  assert.deepEqual(fixtureAdjacency(false), []);
});
