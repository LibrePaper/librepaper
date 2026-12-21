import test from "node:test";
import assert from "node:assert/strict";
import { artifactKey, publishShared, fetchShared, writeArtifact, readArtifact } from "../../src/lib/compiler-visual/artifacts.js";
import { flushAll } from "../../src/lib/reader/preview-cache.js";

test("artifact keys sort plain object keys and retain array order", async () => {
  assert.equal(await artifactKey({ b: 2, a: [1, 2] }), await artifactKey({ a: [1, 2], b: 2 }));
  assert.notEqual(await artifactKey({ a: [1, 2] }), await artifactKey({ a: [2, 1] }));
});

test("shared artifacts require permission and transfer only bounded HTML", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let call;
  globalThis.fetch = async (...args) => { call = args; return { ok: true, text: async () => "<p>ok</p>" }; };
  const scope = { slug: "doc", headers: () => ({ Authorization: "Bearer x" }), canShare: () => true };
  const key = "a".repeat(64);
  assert.equal(await fetchShared(scope, key), "<p>ok</p>");
  assert.match(call[0], /render-cache\?key=/);
  assert.equal(await publishShared(scope, key, "<p>ok</p>"), "<p>ok</p>");
  assert.equal(call[1].headers["Content-Type"], "application/octet-stream");
  assert.equal(call[1].headers["x-librepaper-client"], "1");
  const readOnly = { ...scope, canShare: () => false };
  assert.equal(await fetchShared(readOnly, key), "<p>ok</p>");
  assert.equal(await publishShared(readOnly, key, "<p>x</p>"), null);
});

test("local artifact slot separates scopes and replaces changed identities", async () => {
  await writeArtifact({ id: "one" }, "a".repeat(64), { html: "first" });
  await writeArtifact({ id: "one" }, "b".repeat(64), { html: "second" });
  await writeArtifact({ id: "two" }, "a".repeat(64), { html: "other" });
  assert.equal(await readArtifact({ id: "one" }, "a".repeat(64)), null);
  assert.deepEqual(await readArtifact({ id: "one" }, "b".repeat(64)), { html: "second" });
  assert.deepEqual(await readArtifact({ id: "two" }, "a".repeat(64)), { html: "other" });
  await flushAll();
});
