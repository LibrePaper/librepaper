import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { createTypstPaperRenderer } from "../../src/lib/paper/typst-renderer.js";
const wasm = new URL("../../wasm/typst.wasm", import.meta.url);
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const project = name => ({ main: "main.typ", texts: { "main.typ": `#image("${name}.png")` }, assets: { [`${name}.png`]: name }, assetUrl: path => path });

test("prepare drains the latest project and resolves queued callers after its work", { skip: !existsSync(wasm) }, async () => {
  const first = deferred(), latest = deferred(), started = deferred(), latestStarted = deferred();
  const asked = [], updates = [];
  const renderer = await createTypstPaperRenderer(readFileSync(wasm), { fetchBytes: async url => {
    asked.push(url);
    if (url === "first.png") { started.resolve(); return first.promise; }
    latestStarted.resolve();
    return latest.promise;
  } });
  const a = renderer.prepare(project("first"), "", () => updates.push("first"));
  await started.promise;
  const b = renderer.prepare(project("obsolete"), "", () => updates.push("obsolete"));
  let settled = false;
  const c = renderer.prepare(project("latest"), "", () => updates.push("latest")).then(value => { settled = true; return value; });
  first.resolve(new Uint8Array([1]));
  await a;
  await latestStarted.promise;
  assert.equal(settled, false);
  assert.deepEqual(asked, ["first.png", "latest.png"]);
  latest.resolve(new Uint8Array([2]));
  await Promise.all([b, c]);
  assert.equal(settled, true);
  assert.deepEqual(updates, ["first", "latest"]);
  renderer.destroy();
});

test("destroy cancels queued work and suppresses follow-up fetches and updates", { skip: !existsSync(wasm) }, async () => {
  const assetUrl = deferred(), started = deferred();
  let fetches = 0, updates = 0;
  const renderer = await createTypstPaperRenderer(readFileSync(wasm), { fetchBytes: async () => { fetches++; return new Uint8Array([1]); } });
  const first = renderer.prepare({ ...project("first"), assetUrl: () => { started.resolve(); return assetUrl.promise; } }, "", () => updates++);
  await started.promise;
  const queued = renderer.prepare(project("latest"), "", () => updates++);
  renderer.destroy();
  assert.equal(await queued, false);
  assetUrl.resolve("first.png");
  assert.equal(await first, false);
  assert.equal(await renderer.prepare(project("later"), ""), false);
  assert.equal(fetches, 0);
  assert.equal(updates, 0);
});
