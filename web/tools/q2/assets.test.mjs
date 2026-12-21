import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { q2Assets, q2BridgeAssets, q2PackageNeedsBuild } from "./assets.mjs";

test("staged CSL bytes are registered at exact canonical VFS aliases", async () => {
  const directory = await mkdtemp(join(tmpdir(), "q2-csl-"));
  try {
    const cache = join(directory, "cache");
    await mkdir(cache);
    const style = "<?xml version=\"1.0\"?><style>Référence</style>";
    await writeFile(join(cache, "example.csl"), style);
    const assets = await q2BridgeAssets({ cslDirectory: cache });
    await writeFile(join(directory, "package.json"), '{"type":"module"}');
    for (const name of ["csl-cache.js", "csl-aliases.js"]) {
      await writeFile(join(directory, name), assets.get("/" + name));
    }
    const { addCslAliases } = await import(pathToFileURL(join(directory, "csl-aliases.js")));
    const files = new Map();
    const vfs = { vfs_add_file: (path, bytes) => files.set(path, bytes) };
    addCslAliases(vfs, value => value);
    assert.deepEqual([...files], [["/https:/raw.githubusercontent.com/citation-style-language/styles/master/example.csl", style]]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("conventional packages require a current manifest", async () => {
  const directory = await mkdtemp(join(tmpdir(), "q2-mode-"));
  try {
    assert.equal(q2PackageNeedsBuild(directory), true);
    await mkdir(join(directory, "pkg"));
    await writeFile(join(directory, "pkg", "wasm_quarto_hub_client.js"), "");
    await writeFile(join(directory, "pkg", "wasm_quarto_hub_client_bg.wasm"), "");
    assert.equal(q2PackageNeedsBuild(directory), true);
    await writeFile(join(directory, "q2-build-manifest.json"), JSON.stringify({ schema: 1, source_sha256: "bad", patch_sha256: "bad", build_sha256: "bad", outputs: {} }));
    assert.equal(q2PackageNeedsBuild(directory), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("explicit prebuilt packages reject tampered bytes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "q2-explicit-"));
  const previous = process.env.Q2_ROOT;
  try {
    await mkdir(join(directory, "pkg"));
    await writeFile(join(directory, "pkg", "wasm_quarto_hub_client.js"), "tampered");
    await writeFile(join(directory, "pkg", "wasm_quarto_hub_client_bg.wasm"), "tampered");
    process.env.Q2_ROOT = directory;
    await assert.rejects(q2Assets({ visual: true }), /Unexpected local asset/);
  } finally {
    if (previous === undefined) delete process.env.Q2_ROOT;
    else process.env.Q2_ROOT = previous;
    await rm(directory, { recursive: true, force: true });
  }
});
