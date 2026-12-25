// Which renderer modules a worker has loaded, and the promise the page waits on.
import assert from "node:assert/strict";
import { test } from "node:test";
import { engineLoaded, markEngineLoaded } from "../../src/lib/engine-loaded.js";

const settled = (promise) => {
  let done = false;
  promise.then(() => { done = true; });
  return () => new Promise((resolve) => setImmediate(() => resolve(done)));
};

test("the promise waits until a worker marks the module loaded", async () => {
  const address = "https://app.example/typst-a.wasm";
  const done = settled(engineLoaded(address));
  assert.equal(await done(), false, "pending before it is marked");
  markEngineLoaded(address);
  assert.equal(await done(), true, "resolved after it is marked");
});

test("asking after marking resolves at once", async () => {
  const address = "https://app.example/typst-b.wasm";
  markEngineLoaded(address);
  await engineLoaded(address);
});

test("different modules are independent", async () => {
  const one = "https://app.example/typst-c.wasm";
  const two = "https://app.example/typst-d.wasm";
  const done = settled(engineLoaded(two));
  markEngineLoaded(one);
  assert.equal(await done(), false);
  markEngineLoaded(two);
  assert.equal(await done(), true);
});

test("an empty address resolves at once and marks nothing", async () => {
  markEngineLoaded("");
  await engineLoaded("");
  await engineLoaded(undefined);
});
