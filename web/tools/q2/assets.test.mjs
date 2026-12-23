import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { q2BridgeAssets, q2ScriptAssets } from "./assets.mjs";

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

test("the shipped scripts carry every notice the Quarto module needs", async () => {
  const assets = await q2ScriptAssets();
  const text = (name) => new TextDecoder().decode(assets.get("/licenses/quarto-" + name));
  assert.match(text("LICENSE"), /MIT License/);
  assert.match(text("MPL-2.0.txt"), /Mozilla Public License Version 2\.0/);
  assert.match(text("Font-Awesome.txt"), /SIL OPEN FONT LICENSE/);
  const notices = text("THIRD_PARTY_NOTICES.md");
  for (const part of ["Viz.js", "Graphviz", "cssparser", "selectors", "CSL"]) assert.ok(notices.includes(part), part);
  for (const name of ["Viz.js.txt", "Mermaid.txt", "Reveal.js.txt", "CARGO-LOCK-SHA256.txt"]) assert.ok(text(name), name);
});
