import assert from "node:assert/strict";
import test from "node:test";
import { oxideAssets } from "./assets.mjs";

test("Oxide requires a local absolute directory", () => {
  assert.throws(() => oxideAssets(undefined), /Missing Oxide/);
  for (const path of ["dist", "http://127.0.0.1:4195/"]) {
    assert.throws(() => oxideAssets(path), /absolute directory/);
  }
});

const dist = process.env.LP_OXIDE_WASM;
test("stage the patched worker and its relative dependencies", { skip: !dist }, () => {
  const root = "/assets/oxide-test";
  const manifest = oxideAssets(dist, (name, files) => {
    assert.equal(name, "oxide");
    assert.equal(files.size, 18);
    assert.ok(files.has("/latexml.css"));
    assert.ok(files.has("/kpse-resolve.js"));
    assert.ok(files.has("/bundle-mode.js"));
    return root;
  });
  assert.equal(manifest.root, root);
  assert.equal(manifest.worker, "latexml-worker.js");
  for (const name of [manifest.worker, "latexml.js", "latexml.wasm"]) {
    const file = manifest.files[name];
    assert.equal(file.url, root + "/" + name);
    assert.match(file.sha256, /^[a-f0-9]{64}$/);
    assert.ok(file.size > 0);
  }
});
