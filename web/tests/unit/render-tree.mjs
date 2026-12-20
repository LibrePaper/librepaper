import assert from "node:assert/strict";
import test from "node:test";
import { attachRenderFigures, capturePreviewTree } from "../../src/lib/render-tree.js";

test("the exact render captures source, manifest, and preloaded figures", () => {
  const live = {
    main: "main.md",
    texts: { "main.md": "before" },
    digests: { "image.png": "old" },
    files: { "image.png": { sha: "old" } },
    assets: { "image.png": new Uint8Array([1]) },
    urls: { "image.png": "old-url" },
  };
  const captured = capturePreviewTree(live);
  live.texts["main.md"] = "after";
  live.digests["image.png"] = live.files["image.png"].sha = "new";
  live.assets["image.png"][0] = 2;
  live.urls["image.png"] = "new-url";

  assert.equal(captured.texts["main.md"], "before");
  assert.equal(captured.digests["image.png"], "old");
  assert.equal(captured.files["image.png"].sha, "old");
  assert.equal(captured.assets["image.png"][0], 1);
  assert.equal(captured.urls["image.png"], "old-url");
});

test("gathered figures replace bytes but keep unrelated render URLs", () => {
  const tree = capturePreviewTree({
    digests: { "image.png": "sha" },
    assets: { "obsolete.png": new Uint8Array([1]) },
    urls: { "run.png": "run-url", "image.png": "old-url" },
  });
  const held = {
    assets: { "image.png": new Uint8Array([2]) },
    urls: { "image.png": "fetched-url" },
  };
  attachRenderFigures(tree, held);
  assert.equal(tree.assets, held.assets);
  assert.deepEqual(tree.urls, { "run.png": "run-url", "image.png": "fetched-url" });
  assert.deepEqual(tree.digests, { "image.png": "sha" });
});
