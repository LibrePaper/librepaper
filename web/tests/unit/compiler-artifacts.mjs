import test from "node:test";
import assert from "node:assert/strict";
import { artifactKey, publishShared, fetchShared, renderCacheAvailable, writeArtifact, readArtifact } from "../../src/lib/compiler-visual/artifacts.js";
import { batchCompilerAssets, cachedDraft, installArtifactScope } from "../../src/lib/compiler-visual/engine.js";
import { flushAll } from "../../src/lib/reader/preview-cache.js";
import { render } from "../../src/lib/renderers.js";

test("artifact keys sort plain object keys and retain array order", async () => {
  assert.equal(await artifactKey({ b: 2, a: [1, 2] }), await artifactKey({ a: [1, 2], b: 2 }));
  assert.notEqual(await artifactKey({ a: [1, 2] }), await artifactKey({ a: [2, 1] }));
});

test("compiler asset batches reuse, replace and remove digests", () => {
  const sent = new Map();
  const first = { assets: { "fig.png": Uint8Array.of(1) }, assetDigests: { "fig.png": "1".repeat(64) } };
  assert.deepEqual(Object.keys(batchCompilerAssets(first, sent).assets), ["fig.png"]);
  assert.deepEqual(Object.keys(batchCompilerAssets(first, sent).assets), []);
  const changed = { assets: { "fig.png": Uint8Array.of(2) }, assetDigests: { "fig.png": "2".repeat(64) } };
  assert.deepEqual(Object.keys(batchCompilerAssets(changed, sent).assets), ["fig.png"]);
  const removed = { assets: {}, assetDigests: {} };
  assert.deepEqual(Object.keys(batchCompilerAssets(removed, sent).assets), []);
  const readded = { assets: { "fig.png": Uint8Array.of(1) }, assetDigests: { "fig.png": "1".repeat(64) } };
  assert.deepEqual(Object.keys(batchCompilerAssets(readded, sent).assets), ["fig.png"]);
});

test("oversized compiler asset batches reset reuse and transfer private inputs", () => {
  const sent = new Map();
  const bytes = new Uint8Array(16 * 1024 * 1024 + 1);
  const input = { assets: { "large.bin": bytes }, assetDigests: { "large.bin": "a".repeat(64) } };
  const result = batchCompilerAssets(input, sent);
  assert.equal(result.cacheable, false);
  assert.equal(result.assets["large.bin"].byteLength, bytes.byteLength);
  assert.notEqual(result.assets["large.bin"].buffer, bytes.buffer);
  assert.deepEqual(Object.keys(batchCompilerAssets(input, sent).assets), ["large.bin"]);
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

function draftScope(t, fetch) {
  const original = globalThis.fetch;
  globalThis.fetch = fetch;
  const scope = { id: t.name, slug: "trial", canShare: () => true };
  const dispose = installArtifactScope(scope);
  t.after(async () => {
    globalThis.fetch = original;
    dispose();
    await flushAll();
  });
  return scope;
}

const preview = { preview: true };
const background = { background: true };
const peerPage = "<p>peer</p>";
const fields = { source: "private source" };

test("Preview and background share a peer lookup while the newer key is unresolved", async t => {
  const calls = [];
  const scope = draftScope(t, async (url, options) => {
    calls.push([url, options.method, options.body]);
    return new Response(peerPage);
  });
  const local = { html: "<p>local</p>", map: { nodes: [] } };
  let compiles = 0;
  const compile = () => { compiles++; return local; };
  const newer = Promise.withResolvers();
  const paint = cachedDraft(fields, compile, preview);
  const warm = cachedDraft(() => newer.promise, compile, background);
  const key = await artifactKey({ version: 1, fields });
  newer.resolve(fields);
  assert.deepEqual(await paint, { html: peerPage, shared: true });
  assert.equal(await warm, null);
  assert.equal(await cachedDraft(fields, compile, background), null);
  assert.equal(compiles, 0);
  assert.equal(await readArtifact(scope, key), null);
  assert.deepEqual(await cachedDraft(fields, compile), local);
  assert.equal(compiles, 1);
  assert.equal(await cachedDraft(fields, compile, background), null);
  assert.deepEqual(calls, [[`/api/documents/trial/render-cache?key=${key}`, undefined, undefined]]);

  await cachedDraft({ source: "edit" }, compile, background);
  assert.equal(compiles, 2);
  assert.deepEqual(calls.map(([, method, body]) => [method, body]), [[undefined, undefined], ["PUT", local.html]]);
});

test("background opening first shares the in-flight GET with Preview", async t => {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  let calls = 0;
  draftScope(t, async () => {
    calls++;
    started.resolve();
    return response.promise;
  });
  const compile = () => assert.fail("peer hit should skip local compilation");
  const warm = cachedDraft(fields, compile, background);
  await started.promise;
  const paint = cachedDraft(fields, compile, preview);
  // Let Preview reach its lookup while the request is still in flight.
  await new Promise((resolve) => setTimeout(resolve, 20));
  response.resolve(new Response(peerPage));
  assert.equal(await warm, null);
  assert.deepEqual(await paint, { html: peerPage, shared: true });
  assert.equal(calls, 1);
});

test("a stale peer lookup cannot displace an edited local draft", async t => {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  const calls = [];
  const scope = draftScope(t, async (_, options) => {
    calls.push(options.method || "GET");
    if (options.method === "PUT") return new Response();
    started.resolve();
    return response.promise;
  });
  const paint = cachedDraft(fields, () => assert.fail("stale compile"), preview);
  await started.promise;
  const edited = { source: "newer" };
  const local = { html: "<p>edited</p>" };
  await cachedDraft(edited, () => local, background);
  response.resolve(new Response(peerPage));
  assert.equal(await paint, null);
  assert.deepEqual(calls, ["GET", "PUT"]);
  assert.deepEqual(await readArtifact(scope, await artifactKey({ version: 1, fields: edited })), local);
});

test("a manual render compiles here instead of using a peer or finished draft", async t => {
  draftScope(t, () => assert.fail("a manual build must not look for a peer draft"));
  const original = globalThis.Worker;
  let compiles = 0;
  globalThis.Worker = class {
    postMessage({ id }) {
      const html = `<p>build ${++compiles}</p>`;
      queueMicrotask(() => this.onmessage({ data: { id, page: { html } } }));
    }
    terminate() {}
  };
  t.after(() => { globalThis.Worker = original; });
  const tree = { main: "manual.md", texts: { "manual.md": "manual build" } };
  assert.match((await render(tree, "", { manual: true })).html, /build 1/);
  assert.match((await render(tree, "", { manual: true })).html, /build 2/);
});

test("a settled peer draft is asked for again, so the server can expire it", async t => {
  const responses = [new Response(peerPage), new Response(null, { status: 404 })];
  draftScope(t, async () => responses.shift());
  const local = { html: "<p>local</p>" };
  assert.deepEqual(await cachedDraft(fields, () => assert.fail("peer hit"), preview), { html: peerPage, shared: true });
  assert.deepEqual(await cachedDraft(fields, () => local, preview), local);
});

test("unscoped Q2 drafts for different inputs complete independently", async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const first = { html: "<p>first</p>" };
  const other = { html: "<p>other</p>" };
  const draft = cachedDraft({ source: "unscoped first" }, () => {
    started.resolve();
    return release.promise;
  }, { retain: true });
  await started.promise;
  try {
    assert.equal(await cachedDraft({ source: "unscoped other" }, () => other, { retain: true }), other);
  } finally {
    release.resolve(first);
  }
  assert.equal(await draft, first);
});

test("unscoped Q2 callers share pending work and discard results independently", async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const joined = Promise.withResolvers();
  const input = { source: "unscoped shared" };
  const page = { html: "<p>shared work</p>" };
  let current = true;
  const visual = cachedDraft(input, () => {
    started.resolve();
    return release.promise;
  }, { retain: true, current: () => current });
  await started.promise;
  let checks = 0;
  const noCompile = () => assert.fail("expected shared work");
  const paint = cachedDraft(input, noCompile, { retain: true, preview: true, current() {
    if (++checks === 2) joined.resolve();
    return true;
  } });
  await joined.promise;
  current = false;
  release.resolve(page);
  assert.equal(await visual, null);
  assert.equal(await paint, page);
  assert.equal(await cachedDraft(input, noCompile, { retain: true }), page);
});

for (const previewFirst of [false, true]) {
  const firstPane = previewFirst ? "Preview" : "Visual";
  test(`scoped Q2 ${firstPane} receives its own result while a newer draft retains the cache`, async t => {
    const scope = draftScope(t, async () => new Response(null, { status: 404 }));
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const firstInput = { source: "first" };
    const newerInput = { source: "newer", results: true };
    const firstPage = { html: "<p>first</p>" };
    const newerPage = { html: "<p>newer</p>" };
    const first = cachedDraft(firstInput, () => {
      started.resolve();
      return release.promise;
    }, { retain: true, preview: previewFirst });
    await started.promise;
    try {
      assert.equal(await cachedDraft(newerInput, () => newerPage, {
        retain: true, private: true, preview: !previewFirst,
      }), newerPage);
    } finally {
      release.resolve(firstPage);
    }
    assert.equal(await first, firstPage);
    assert.equal(await readArtifact(scope, await artifactKey({ version: 1, fields: firstInput })), null);
    assert.equal(await cachedDraft(newerInput, () => assert.fail("expected retained newer draft"), {
      retain: true, private: true,
    }), newerPage);
  });
}

test("scoped Q2 callers share pending work when Visual is canceled", async t => {
  draftScope(t, () => assert.fail("expected local work"));
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const joined = Promise.withResolvers();
  const input = { source: "same input" };
  const page = { html: "<p>shared</p>" };
  let current = true;
  const visual = cachedDraft(input, () => {
    started.resolve();
    return release.promise;
  }, { retain: true, current: () => current });
  await started.promise;
  let checks = 0;
  const noCompile = () => assert.fail("expected shared work");
  const paint = cachedDraft(input, noCompile, { retain: true, preview: true, current() {
    if (++checks === 2) joined.resolve();
    return true;
  } });
  await joined.promise;
  current = false;
  release.resolve(page);
  assert.equal(await visual, null);
  assert.equal(await paint, page);
  assert.equal(await cachedDraft(input, noCompile, { retain: true }), page);
});

test("a foreground Visual result survives a newer background generation", async t => {
  draftScope(t, () => assert.fail("private drafts do not use shared cache"));
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const firstInput = { source: "visual" };
  const firstPage = { html: "<p>visual</p>", map: { nodes: [] } };
  const visual = cachedDraft(firstInput, () => {
    started.resolve();
    return release.promise;
  }, { private: true });
  await started.promise;
  await cachedDraft({ source: "preview warm" }, () => ({ html: "<p>warm</p>" }), {
    private: true, background: true,
  });
  release.resolve(firstPage);
  assert.deepEqual(await visual, firstPage);
});

test("render-cache capability header disables GET and later PUT probes", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(null, { status: 404, headers: { "x-librepaper-render-cache": "disabled" } });
  };
  assert.equal(renderCacheAvailable(), true);
  const scope = { slug: "doc", canShare: () => true };
  assert.equal(await fetchShared(scope, "a".repeat(64)), null);
  assert.equal(await fetchShared(scope, "b".repeat(64)), null);
  assert.equal(await publishShared(scope, "c".repeat(64), "<p>x</p>"), null);
  assert.equal(calls, 1);
  assert.equal(renderCacheAvailable(), false);
});
