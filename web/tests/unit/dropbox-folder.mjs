// The chosen Dropbox folder is kept by its id: a rename keeps the history, a
// folder that is gone is never read as deleted files, and the root is refused.
import assert from "node:assert/strict";
import { test } from "node:test";
import { contentHash } from "../../src/lib/dropbox/api.js";
import { createDropboxAdapter } from "../../src/lib/sync/dropbox.js";

const KEY = "librepaper-dropbox:paper:acct:folder";

async function scene() {
  const stored = new Map();
  globalThis.localStorage = {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: (key) => stored.delete(key),
  };
  const bytes = new TextEncoder().encode("same");
  const hash = await contentHash(bytes);
  globalThis.fetch = async (url) => Response.json(url === "/api/config"
    ? { text_extensions: [".md"] }
    : { tree: { files: { "paper.md": { kind: "text" } } }, texts: { "paper.md": "same" }, changes: [] });
  const remote = { path: "/Old", files: [{ path: "paper.md", hash, rev: "r1" }], gone: false, uploads: [] };
  const missing = () => Object.assign(new Error("gone"), { tag: "not_found" });
  const at = (address) => { if (remote.gone || address !== remote.path) throw missing(); };
  const client = {
    accountId: "acct",
    async folder(address) {
      if (remote.gone || (address !== "id:1" && address !== remote.path)) throw missing();
      return { id: "id:1", path: remote.path };
    },
    async listFiles(address) { at(address); return remote.files; },
    async upload(path) { remote.uploads.push(path); return { rev: "r9", hash: "h" }; },
  };
  return { stored, remote, client, adapter: createDropboxAdapter({ slug: "paper" }) };
}

test("a renamed folder keeps its history", async () => {
  const { adapter, client, remote } = await scene();
  await adapter.connect({ client, folder: "/Old" });
  await adapter.snapshot();
  remote.path = "/New";
  remote.files = [{ path: "paper.md", hash: "edited", rev: "r2" }];
  const review = await adapter.snapshot();
  // Without the baseline this would be a conflict.
  assert.deepEqual(review.rows.map(({ kind }) => kind), ["import"]);
  assert.deepEqual(review.target, { root: "/New", folderId: "id:1" });
  assert.equal(adapter.status().root, "/New");
  await adapter.saveIgnore("*.log\n", null);
  assert.deepEqual(remote.uploads, ["/New/.librepaperignore"]);
});

test("a folder that is gone is reported, not compared", async () => {
  const { adapter, client, remote } = await scene();
  await adapter.connect({ client, folder: "/Old" });
  await adapter.snapshot();
  remote.gone = true;
  await assert.rejects(adapter.snapshot(), { tag: "not_found" });
  await assert.rejects(adapter.saveIgnore("", null), { tag: "not_found" });
  assert.deepEqual(remote.uploads, []);
});

test("a folder remembered by path gets its id", async () => {
  const { adapter, client, stored } = await scene();
  stored.set(KEY, "/Old");
  const status = await adapter.connect({ client });
  assert.equal(status.folderId, "id:1");
  assert.deepEqual(JSON.parse(stored.get(KEY)), { id: "id:1", path: "/Old" });
});

test("the account root is never the project folder", async () => {
  const { adapter, client, stored } = await scene();
  await assert.rejects(adapter.connect({ client, folder: "" }), /root/);
  stored.set(KEY, "");
  assert.equal((await adapter.connect({ client })).connected, false);
  stored.set(KEY, JSON.stringify({ id: null, path: "" }));
  assert.equal((await adapter.connect({ client })).connected, false);
});
