import test from "node:test";
import assert from "node:assert/strict";
import { preview, sync } from "../../src/lib/dropbox/transfer.js";
import { contentHash } from "../../src/lib/dropbox/api.js";

function storage() {
  const values = new Map();
  globalThis.localStorage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
  return values;
}
function projectFetch(files) {
  return async (url) => {
    if (url === "/api/config") return Response.json({});
    if (url.includes("/project?")) {
      return new Response(JSON.stringify({ tree: { files: Object.fromEntries(files.map((file) => [file.path, { kind: "text" }])) }, texts: Object.fromEntries(files.map((file) => [file.path, new TextDecoder().decode(file.bytes)])) }), { status: 200 });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
}
const file = async (path, text) => {
  const bytes = new TextEncoder().encode(text);
  return { path, kind: "text", hash: await contentHash(bytes), bytes };
};
const row = (path, hash, action, kind = "export") => ({ path, kind, action, local: { path, kind: "text", hash }, remote: null });

test("same reviewed files advance the shared hash, while a skipped conflict does not", async () => {
  storage();
  const local = await file("paper.md", "same");
  globalThis.fetch = projectFetch([local]);
  const client = { accountId: "acct", listFiles: async () => [{ path: "paper.md", hash: local.hash, rev: "r1", kind: "text" }] };
  const result = await sync("paper", client, "/folder", [{ path: "paper.md", kind: "same", action: "skip", local, remote: { path: local.path, hash: local.hash, rev: "r1" } }]);
  assert.equal(result.skipped, 1);
  assert.equal([...Object.values(JSON.parse(localStorage.getItem("librepaper.dropbox.base.acct:paper:%2Ffolder")))][0].hash, local.hash);
});

test("stale reviewed state is rejected before the Dropbox write", async () => {
  storage();
  const current = await file("paper.md", "new");
  globalThis.fetch = projectFetch([current]);
  let uploads = 0;
  const client = { accountId: "acct", listFiles: async () => [], upload: async () => { uploads++; } };
  await assert.rejects(sync("paper", client, "/folder", [row("paper.md", "old", "export")]), (error) => {
    assert.match(error.message, /Reviewed file changed/);
    assert.equal(error.completed, 0);
    assert.equal(error.failedPath, "paper.md");
    assert.equal(error.stale, true);
    return true;
  });
  assert.equal(uploads, 0);
});

test("a successful export keeps its baseline when a later export fails", async () => {
  storage();
  const first = await file("a.md", "A");
  const second = await file("b.md", "B");
  globalThis.fetch = projectFetch([first, second]);
  let uploads = 0;
  const client = {
    accountId: "acct", listFiles: async () => [],
    upload: async (_path, _bytes) => {
      uploads++;
      if (uploads === 2) throw Object.assign(new Error("network broke"), { status: 503, tag: "temporarily_unavailable" });
      return { hash: first.hash, rev: "r2" };
    },
  };
  await assert.rejects(sync("paper", client, "/folder", [row(first.path, first.hash, "export"), row(second.path, second.hash, "export")]), (error) => {
    assert.match(error.message, /network broke/);
    assert.equal(error.completed, 1);
    assert.equal(error.failedPath, "b.md");
    assert.equal(error.status, 503);
    assert.equal(error.tag, "temporarily_unavailable");
    assert.equal(error.stale, false);
    return true;
  });
  const saved = Object.values(JSON.parse(localStorage.getItem("librepaper.dropbox.base.acct:paper:%2Ffolder")));
  assert.deepEqual(saved.map((entry) => entry.hash), [first.hash]);
});

test("blocked skipped rows do not prevent an explicit export", async () => {
  storage();
  const local = await file("paper.md", "paper");
  globalThis.fetch = projectFetch([local]);
  let uploads = 0;
  const client = {
    accountId: "acct",
    listFiles: async () => [{ path: "odd.bin", hash: "remote", rev: "r1", kind: "blocked", blocked: true }],
    upload: async (_path, bytes) => { uploads++; assert.deepEqual(bytes, local.bytes); return { hash: local.hash, rev: "r2" }; },
  };
  const result = await sync("paper", client, "/folder", [
    { path: "odd.bin", kind: "blocked", action: "skip", local: null, remote: { path: "odd.bin", hash: "remote", rev: "r1", blocked: true } },
    { path: local.path, kind: "export", action: "export", local, remote: null },
  ]);
  assert.equal(uploads, 1);
  assert.equal(result.exported, 1);
  assert.equal(result.skipped, 1);
});

test("multi-file checked import failures do not blame the first path", async () => {
  storage();
  const first = await file("a.md", "old a");
  const second = await file("b.md", "old b");
  globalThis.fetch = async (url) => {
    if (url.includes("/project?")) return projectFetch([first, second])(url);
    if (url.includes("/source-change")) return Response.json({ error: "stale" }, { status: 409 });
    throw new Error(`unexpected fetch: ${url}`);
  };
  const remoteFirst = await file("a.md", "new a");
  const remoteSecond = await file("b.md", "new b");
  const remoteEntries = [remoteFirst, remoteSecond].map((file, index) => ({ path: file.path, hash: file.hash, rev: `r${index}`, kind: "text" }));
  const client = {
    accountId: "acct", listFiles: async () => remoteEntries,
    download: async (path) => path.endsWith("a.md") ? remoteFirst.bytes : remoteSecond.bytes,
  };
  await assert.rejects(sync("paper", client, "/folder", [
    { path: "a.md", kind: "import", action: "import", local: first, remote: remoteEntries[0] },
    { path: "b.md", kind: "import", action: "import", local: second, remote: remoteEntries[1] },
  ]), (error) => {
    assert.equal(error.status, 409);
    assert.equal(error.completed, 0);
    assert.equal(error.failedPath, undefined);
    assert.equal(error.stale, true);
    assert.equal(error.tag, "stale");
    return true;
  });
});

test("preview excludes Dropbox rules, ignored files on either side and ignored baseline entries", async () => {
  storage();
  const key = "librepaper.dropbox.base.acct:paper:%2Ffolder";
  const base = { "deleted.tmp": "old" };
  localStorage.setItem(key, JSON.stringify(base));
  globalThis.fetch = projectFetch([await file("local.tmp", "local"), await file("keep.tmp", "keep")]);
  let lists = 0;
  const client = {
    accountId: "acct",
    async listFiles() {
      lists++;
      return [{ path: ".librepaperignore", rev: "r1" }, { path: "cache/remote.md", rev: "r2" }];
    },
    async download(path, revision) {
      assert.equal(path, "/folder/.librepaperignore");
      assert.equal(revision, "r1");
      return new TextEncoder().encode("*.tmp\n!keep.tmp\ncache/\n");
    },
  };
  const rows = await preview("paper", client, "/folder");
  assert.deepEqual(rows.map(({ path, action }) => [path, action]), [["keep.tmp", "export"]]);
  assert.equal(lists, 1);
  assert.deepEqual(JSON.parse(localStorage.getItem(key)), base);
});

test("new Dropbox rules prevent reviewed transfers before the first write", async () => {
  storage();
  globalThis.fetch = projectFetch([await file("a.md", "A"), await file("b.md", "B")]);
  let lists = 0;
  let uploads = 0;
  const client = {
    accountId: "acct",
    listFiles: async () => ++lists === 1 ? [] : [{ path: ".librepaperignore", rev: "new" }],
    download: async () => new TextEncoder().encode("b.md"),
    upload: async () => { uploads++; },
  };
  const rows = await preview("paper", client, "/folder");
  await assert.rejects(sync("paper", client, "/folder", rows), {
    stale: true, failedPath: "b.md", completed: 0,
  });
  assert.equal(lists, 2);
  assert.equal(uploads, 0);
});

test("an empty filtered Dropbox target cannot authorize local deletions", async () => {
  storage();
  const key = "librepaper.dropbox.base.acct:paper:%2Ffolder";
  localStorage.setItem(key, JSON.stringify({ "a.md": "old-a", "b.md": "old-b" }));
  const a = await file("a.md", "changed-a");
  const b = await file("b.md", "changed-b");
  globalThis.fetch = projectFetch([a, b]);
  const client = { accountId: "acct", listFiles: async () => [] };
  const rows = await preview("paper", client, "/folder");
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.kind === "conflict" && row.action === null && row.emptyTarget));
});

test("a reviewed Dropbox move with a stable id becomes a checked project rename", async () => {
  storage();
  const local = await file("old.md", "same text\n");
  globalThis.localStorage.setItem("librepaper.dropbox.base.acct:paper:%2Ffolder", JSON.stringify({
    "old.md": { hash: local.hash, remoteHash: "old-raw", remoteId: "id:stable", remoteRev: "r1" },
  }));
  const remote = { path: "new.md", id: "id:stable", rev: "r2", hash: "new-raw", kind: "text" };
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    if (url.includes("/project?")) return projectFetch([local])(url);
    if (url.includes("/source-change")) { requests.push(JSON.parse(options.body)); return Response.json({}); }
    throw new Error(`unexpected fetch: ${url}`);
  };
  const client = { accountId: "acct", listFiles: async () => [remote], download: async () => local.bytes };
  await sync("paper", client, "/folder", [
    { path: "new.md", kind: "import", action: "import", local: null, remote },
    { path: "old.md", kind: "deletedRemote", action: "deleteLocal", local, remote: null },
  ]);
  assert.deepEqual(requests[0].change.rename, [{ from: "old.md", to: "new.md", expect: local.hash }]);
  assert.deepEqual(requests[0].change.delete, []);
});

