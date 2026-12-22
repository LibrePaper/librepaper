import test from "node:test";
import assert from "node:assert/strict";
import { differences, preview, resolve, sync } from "../../src/lib/dropbox/transfer.js";
import { contentHash } from "../../src/lib/dropbox/api.js";

function storage() {
  const values = new Map();
  globalThis.localStorage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
  return values;
}
function projectFetch(files, changes = []) {
  return async (url) => {
    if (url === "/api/config") return Response.json({ text_extensions: [".md"] });
    if (url.includes("/project?")) {
      return Response.json({
        tree: { files: Object.fromEntries(files.map(({ path }) => [path, { kind: "text" }])) },
        texts: Object.fromEntries(files.map(({ path, bytes }) => [path, new TextDecoder().decode(bytes)])),
        changes,
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
}
const file = async (path, text) => {
  const bytes = new TextEncoder().encode(text);
  return { path, kind: "text", hash: await contentHash(bytes), bytes };
};
const row = (path, hash, action, kind = "export") => ({ path, kind, action, local: { path, kind: "text", hash }, remote: null });
const BASE_KEY = "librepaper.dropbox.base.acct:paper:%2Ffolder";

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
    if (url === "/api/config" || url.includes("/project?")) return projectFetch([first, second])(url);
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

test("an ignore revision change invalidates the reviewed action even if the file stays included", async () => {
  storage();
  globalThis.fetch = projectFetch([await file("a.md", "A")]);
  let revision = "r1";
  const client = {
    accountId: "acct",
    listFiles: async () => [{ path: ".librepaperignore", rev: revision }],
    download: async () => new TextEncoder().encode("*.tmp\n"),
    upload: async () => assert.fail("stale review uploaded a file"),
  };
  const rows = await preview("paper", client, "/folder");
  revision = "r2";
  await assert.rejects(sync("paper", client, "/folder", rows), { stale: true, failedPath: "a.md", completed: 0 });
});

test("a Dropbox replacement ID invalidates the reviewed action", async () => {
  storage();
  globalThis.fetch = projectFetch([]);
  const remote = { path: "new.md", hash: "raw", id: "id:reviewed", rev: "r1" };
  const client = {
    accountId: "acct", listFiles: async () => [remote],
    download: async () => assert.fail("stale review downloaded a file"),
  };
  const rows = await preview("paper", client, "/folder");
  assert.equal(rows[0].action, "import");
  remote.id = "id:replacement";
  await assert.rejects(sync("paper", client, "/folder", rows), { stale: true, failedPath: "new.md", completed: 0 });
});

test("a restored Dropbox revision requires review and keeps pending paths blocked", async () => {
  storage();
  const original = await file("paper.md", "original\n");
  const raw = await file("paper.md", "original\r\n");
  const changed = await file("paper.md", "project edit\n");
  const pending = { ...changed, path: "pending.md" };
  const record = { hash: original.hash, remoteHash: raw.hash, remoteId: "id:paper", remoteRev: "r1" };
  localStorage.setItem(BASE_KEY, JSON.stringify({
    [original.path]: record,
    [pending.path]: { ...record, remoteId: "id:pending" },
  }));
  globalThis.fetch = projectFetch([changed, pending], [{ path: pending.path }]);
  const remote = [
    { path: changed.path, hash: raw.hash, id: "id:paper", rev: "r1" },
    { path: pending.path, hash: raw.hash, id: "id:pending", rev: "r1" },
  ];
  const client = {
    accountId: "acct", listFiles: async () => remote,
    upload: async () => assert.fail("stale review uploaded a file"),
    download: async () => assert.fail("preview downloaded already known bytes"),
  };
  const reviewed = (await preview("paper", client, "/folder")).find(({ path }) => path === changed.path);
  assert.equal(reviewed.action, "export");
  for (const entry of remote) entry.rev = "restored";
  await assert.rejects(sync("paper", client, "/folder", [reviewed]), { stale: true, failedPath: changed.path, completed: 0 });
  const [conflict, blocked] = await preview("paper", client, "/folder");
  assert.deepEqual([conflict.kind, conflict.action, conflict.remoteHistoryChanged], ["conflict", null, true]);
  assert.deepEqual([blocked.kind, blocked.action], ["blocked", null]);
  assert.deepEqual(JSON.parse(localStorage.getItem(BASE_KEY))[changed.path], record);
});

test("a CRLF-only import converges and the next export preserves the Dropbox line endings", async () => {
  storage();
  const local = await file("paper.md", "one\ntwo\n");
  const crlf = await file(local.path, "one\r\ntwo\r\n");
  const remote = { path: local.path, hash: local.hash, id: "id:paper", rev: "r1" };
  let downloads = 0;
  const expectedExport = await file(local.path, "one\r\nupdated\r\n");
  const client = {
    accountId: "acct", listFiles: async () => [remote],
    async download(path, rev, id) {
      assert.deepEqual([path, rev, id], ["/folder/paper.md", "r2", remote.id]);
      downloads++;
      return crlf.bytes;
    },
    async upload(path, bytes, rev) {
      assert.deepEqual([path, bytes, rev], ["/folder/paper.md", expectedExport.bytes, "r2"]);
      Object.assign(remote, { rev: "r3", hash: expectedExport.hash });
      return remote;
    },
  };
  globalThis.fetch = projectFetch([local]);
  assert.equal((await preview("paper", client, "/folder"))[0].kind, "same");
  Object.assign(remote, { rev: "r2", hash: crlf.hash });
  const importRows = await preview("paper", client, "/folder");
  assert.equal(importRows[0].action, "import");
  assert.equal(downloads, 0);
  assert.equal((await sync("paper", client, "/folder", importRows)).imported, 1);
  assert.equal((await preview("paper", client, "/folder"))[0].kind, "same");

  const changed = await file(local.path, "one\nupdated\n");
  globalThis.fetch = projectFetch([changed]);
  const exportRows = await preview("paper", client, "/folder");
  assert.equal(exportRows[0].action, "export");
  assert.equal((await sync("paper", client, "/folder", exportRows)).exported, 1);
  assert.equal((await preview("paper", client, "/folder"))[0].kind, "same");
  assert.equal(downloads, 1);
  assert.deepEqual(JSON.parse(localStorage.getItem(BASE_KEY))[local.path], {
    hash: changed.hash, remoteHash: expectedExport.hash, remoteId: remote.id, remoteRev: "r3", lineEnding: "\r\n",
  });
});

test("export learns the existing line endings when the reviewed Dropbox bytes are new", async () => {
  storage();
  const local = await file("paper.md", "one\nupdated\n");
  const before = await file(local.path, "different\r\nremote\r\n");
  const after = await file(local.path, "one\r\nupdated\r\n");
  const remote = { path: local.path, hash: before.hash, id: "id:paper", rev: "reviewed" };
  globalThis.fetch = projectFetch([local]);
  const calls = [];
  const client = {
    accountId: "acct", listFiles: async () => [remote],
    async download(...args) { calls.push(args); return before.bytes; },
    async upload(path, bytes, rev) {
      calls.push([path, bytes, rev]);
      return { id: remote.id, rev: "new", hash: after.hash };
    },
  };
  const [reviewed] = await preview("paper", client, "/folder");
  assert.equal(reviewed.kind, "conflict");
  assert.deepEqual(calls, []);
  await sync("paper", client, "/folder", [{ ...reviewed, action: resolve(reviewed, "local") }]);
  assert.deepEqual(calls, [
    ["/folder/paper.md", "reviewed", remote.id],
    ["/folder/paper.md", after.bytes, "reviewed"],
  ]);
});

test("an empty filtered Dropbox target cannot authorize local deletions", async () => {
  storage();
  const a = await file("a.md", "changed-a");
  const b = await file("b.md", "unchanged-b");
  localStorage.setItem(BASE_KEY, JSON.stringify({ "a.md": "old-a", "b.md": b.hash, "gone.md": "old-gone" }));
  globalThis.fetch = projectFetch([a, b]);
  const client = { accountId: "acct", listFiles: async () => [] };
  const rows = await preview("paper", client, "/folder");
  assert.deepEqual(rows.map(({ kind, action, emptyTarget }) => [kind, action, emptyTarget]), [
    ["conflict", null, true], ["deletedRemote", null, true], ["same", "skip", false],
  ]);
  await assert.rejects(sync("paper", client, "/folder", [{ ...rows[1], action: "deleteLocal" }]), { stale: true, completed: 0 });
  assert.deepEqual(JSON.parse(localStorage.getItem(BASE_KEY)), { "a.md": "old-a", "b.md": b.hash });
});

test("blocked Dropbox entries cannot authorize project deletions", async () => {
  storage();
  const missing = await file("paper.md", "project");
  const pending = await file("pending.md", "pending");
  const existing = await file("existing.custom", "existing");
  localStorage.setItem(BASE_KEY, JSON.stringify({ [missing.path]: missing.hash }));
  globalThis.fetch = projectFetch([missing, pending, existing], [{ path: pending.path }]);
  const blocked = [
    { path: ".DS_Store", hash: "dotfile", rev: "r1" },
    { path: "build.log", hash: "log", rev: "r1" },
    { path: pending.path, hash: pending.hash, rev: "r1" },
    { path: "Figure.md", hash: "figure-one", rev: "r1" },
    { path: "figure.md", hash: "figure-two", rev: "r1" },
  ];
  const files = [...blocked, { path: existing.path, hash: existing.hash, rev: "r1" }];
  const client = { accountId: "acct", listFiles: async () => files };
  const reviewed = (await preview("paper", client, "/folder")).find(({ path }) => path === missing.path);
  assert.equal(reviewed.emptyTarget, false);
  assert.equal(resolve(reviewed, "remote"), "deleteLocal");

  // The last eligible file disappears after review. Metadata, pending paths
  // and case-colliding files still appear in the Dropbox listing.
  files.pop();
  await assert.rejects(sync("paper", client, "/folder", [{ ...reviewed, action: "deleteLocal" }]), {
    stale: true, completed: 0,
  });
  const rows = await preview("paper", client, "/folder");
  const refreshed = rows.find(({ path }) => path === missing.path);
  assert.equal(refreshed.emptyTarget, true);
  assert.equal(resolve(refreshed, "remote"), null);
  for (const entry of blocked.slice(0, 2)) assert.equal(rows.some(({ path }) => path === entry.path), false);
  for (const entry of blocked.slice(2)) assert.equal(rows.find(({ path }) => path === entry.path).kind, "blocked");
});

test("a reviewed Dropbox move with a stable id becomes a checked project rename", async () => {
  storage();
  const local = await file("old.md", "same text\n");
  const raw = await file("new.md", "same text\r\n");
  localStorage.setItem(BASE_KEY, JSON.stringify({
    "old.md": { hash: local.hash, remoteHash: raw.hash, remoteId: "id:stable", remoteRev: "r1", lineEnding: "\r\n" },
  }));
  const remote = { path: raw.path, id: "id:stable", rev: "r2", hash: raw.hash };
  const requests = [];
  let current = local;
  globalThis.fetch = async (url, options = {}) => {
    if (url.includes("/source-change")) {
      requests.push(JSON.parse(options.body));
      current = { ...local, path: raw.path };
      return Response.json({});
    }
    return projectFetch([current])(url);
  };
  const client = { accountId: "acct", listFiles: async () => [remote], download: async () => raw.bytes };
  const rows = await preview("paper", client, "/folder");
  assert.deepEqual(rows.map(({ kind }) => kind), ["import", "deletedRemote"]);
  await sync("paper", client, "/folder", rows.map((row) => ({ ...row, action: resolve(row, "remote") })));
  assert.deepEqual(requests[0].change.rename, [{ from: "old.md", to: "new.md", expect: local.hash }]);
  assert.deepEqual(requests[0].change.delete, []);
  assert.deepEqual(requests[0].change.create, []);
  assert.deepEqual((await preview("paper", client, "/folder")).map(({ kind }) => kind), ["same"]);
});

test("unsupported remote paths preserve shared history, pending changes, and case collisions", async () => {
  storage();
  const prior = { hash: "shared", remoteHash: "shared", remoteRev: "r1" };
  localStorage.setItem(BASE_KEY, JSON.stringify({ "prior.log": prior }));
  globalThis.fetch = projectFetch([], [{ path: "pending.log" }]);
  const files = ["prior.log", "pending.log", "Build.log", "build.log", ".DS_Store"]
    .map((path) => ({ path, hash: "shared", rev: "r1" }));
  const client = { accountId: "acct", listFiles: async () => files };
  const rows = await preview("paper", client, "/folder");
  assert.deepEqual(new Set(rows.map(({ path }) => path)), new Set(files.slice(0, 4).map(({ path }) => path)));
  assert.ok(rows.every(({ kind }) => kind === "blocked"));
  assert.deepEqual(JSON.parse(localStorage.getItem(BASE_KEY)), { "prior.log": prior });
});

test("a text diff reads only the selected text and rejects a path that became an asset", async () => {
  const local = await file("paper.md", "before");
  const row = { path: local.path, local, remote: { kind: "text", rev: "r1" } };
  let kind = "text";
  let downloads = 0;
  globalThis.fetch = async (url) => {
    assert.match(url, /\/project\?/);
    return Response.json({
      tree: { files: { "paper.md": { kind }, "image.png": { kind: "asset", digest: "image" } } },
      texts: { "paper.md": "before" },
    });
  };
  const client = { download: async () => {
    downloads++;
    return new TextEncoder().encode("after\r\n");
  } };
  assert.deepEqual(await differences("paper", client, "/folder", row), { local: "before", remote: "after\n" });
  kind = "asset";
  await assert.rejects(differences("paper", client, "/folder", row), { stale: true });
  assert.equal(downloads, 1);
});
