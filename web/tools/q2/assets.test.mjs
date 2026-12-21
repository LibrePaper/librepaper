import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { q2BridgeAssets, q2Mode } from "./assets.mjs";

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

test("Q2 mode gives Visual precedence and preserves explicit opt-out", () => {
  assert.equal(q2Mode({ LP_Q2_VISUAL: "1", LP_Q2: "1" }, "/missing"), "visual");
  assert.equal(q2Mode({ LP_Q2_VISUAL: "0", LP_Q2: "1" }, "/missing"), null);
  assert.equal(q2Mode({ LP_Q2: "1" }, "/missing"), "stock");
});

test("Q2 mode discovers a conventional package and stays disabled when absent", async () => {
  const directory = await mkdtemp(join(tmpdir(), "q2-mode-"));
  try {
    assert.equal(q2Mode({}, directory), null);
    await mkdir(join(directory, "pkg"));
    assert.equal(q2Mode({}, directory), "visual");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
