import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { differences, previewSnapshot, sync } from "../../src/lib/dropbox/transfer.js";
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
const record = (hash) => ({ hash, remoteHash: hash, remoteId: null, remoteRev: null });
const preview = async (slug, client, folder) => (await previewSnapshot(slug, client, folder)).rows;
const approve = (rows, action) => rows.map((reviewed) => ({ ...reviewed, action }));
// Apply a reviewed snapshot the way the orchestrator does: every row gets an action.
const apply = (client, snapshot, action, options = {}) =>
  sync("paper", client, "/folder", approve(snapshot.rows, action), "", undefined, { ignoreRevision: snapshot.ignoreRevision, ...options });
const OPTIONS = { ignoreRevision: null };

test("a preview records files that are the same on both sides", async () => {
  storage();
  const local = await file("paper.md", "same");
  globalThis.fetch = projectFetch([local]);
  const client = { accountId: "acct", listFiles: async () => [{ path: "paper.md", hash: local.hash, rev: "r1", kind: "text" }] };
  const { rows } = await previewSnapshot("paper", client, "/folder");
  assert.deepEqual(rows.map(({ kind }) => kind), ["same"]);
  assert.equal(JSON.parse(localStorage.getItem(BASE_KEY))["paper.md"].hash, local.hash);
});

test("stale reviewed state is rejected before the Dropbox write", async () => {
  storage();
  const current = await file("paper.md", "new");
  globalThis.fetch = projectFetch([current]);
  let uploads = 0;
  const client = { accountId: "acct", listFiles: async () => [], upload: async () => { uploads++; } };
  await assert.rejects(sync("paper", client, "/folder", [row("paper.md", "old", "export")], "", undefined, OPTIONS), (error) => {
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
  const progress = [];
  const rows = [row(first.path, first.hash, "export"), row(second.path, second.hash, "export")];
  await assert.rejects(sync("paper", client, "/folder", rows, "", undefined, { ...OPTIONS, onProgress: (entry) => progress.push(entry) }), (error) => {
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
  assert.deepEqual(progress, [{ completed: 1, total: 2 }]);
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
  ], "", undefined, OPTIONS), (error) => {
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
  const base = { "deleted.tmp": record("old") };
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
  assert.deepEqual(rows.map(({ path, kind }) => [path, kind]), [["keep.tmp", "export"]]);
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
  const snapshot = await previewSnapshot("paper", client, "/folder");
  await assert.rejects(apply(client, snapshot, "export"), { stale: true, completed: 0 });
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
  const snapshot = await previewSnapshot("paper", client, "/folder");
  revision = "r2";
  await assert.rejects(apply(client, snapshot, "export"), { stale: true, completed: 0 });
});

test("a Dropbox replacement ID invalidates the reviewed action", async () => {
  storage();
  globalThis.fetch = projectFetch([]);
  const remote = { path: "new.md", hash: "raw", id: "id:reviewed", rev: "r1" };
  const client = {
    accountId: "acct", listFiles: async () => [remote],
    download: async () => assert.fail("stale review downloaded a file"),
  };
  const snapshot = await previewSnapshot("paper", client, "/folder");
  assert.equal(snapshot.rows[0].kind, "import");
  remote.id = "id:replacement";
  await assert.rejects(apply(client, snapshot, "import"), { stale: true, failedPath: "new.md", completed: 0 });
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
  const snapshot = await previewSnapshot("paper", client, "/folder");
  const reviewed = snapshot.rows.find(({ path }) => path === changed.path);
  assert.equal(reviewed.kind, "export");
  for (const entry of remote) entry.rev = "restored";
  await assert.rejects(sync("paper", client, "/folder", [{ ...reviewed, action: "export" }], "", undefined, { ignoreRevision: snapshot.ignoreRevision }),
    { stale: true, failedPath: changed.path, completed: 0 });
  // The same bytes under a new revision no longer share the baseline's history.
  const [conflict, blocked] = await preview("paper", client, "/folder");
  assert.deepEqual([conflict.kind, blocked.kind], ["conflict", "blocked"]);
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
  const importSnapshot = await previewSnapshot("paper", client, "/folder");
  assert.equal(importSnapshot.rows[0].kind, "import");
  assert.equal(downloads, 0);
  await apply(client, importSnapshot, "import");
  assert.equal(savedBase()[local.path].remoteRev, "r2");
  assert.equal((await preview("paper", client, "/folder"))[0].kind, "same");

  const changed = await file(local.path, "one\nupdated\n");
  globalThis.fetch = projectFetch([changed]);
  const exportSnapshot = await previewSnapshot("paper", client, "/folder");
  assert.equal(exportSnapshot.rows[0].kind, "export");
  await apply(client, exportSnapshot, "export");
  assert.equal(savedBase()[local.path].remoteRev, "r3");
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
  const snapshot = await previewSnapshot("paper", client, "/folder");
  assert.equal(snapshot.rows[0].kind, "conflict");
  assert.deepEqual(calls, []);
  await apply(client, snapshot, "export");
  assert.deepEqual(calls, [
    ["/folder/paper.md", "reviewed", remote.id],
    ["/folder/paper.md", after.bytes, "reviewed"],
  ]);
});

test("an empty filtered Dropbox target cannot authorize local deletions", async () => {
  storage();
  const a = await file("a.md", "changed-a");
  const b = await file("b.md", "unchanged-b");
  localStorage.setItem(BASE_KEY, JSON.stringify({ "a.md": record("old-a"), "b.md": record(b.hash), "gone.md": record("old-gone") }));
  globalThis.fetch = projectFetch([a, b]);
  const client = { accountId: "acct", listFiles: async () => [] };
  const snapshot = await previewSnapshot("paper", client, "/folder");
  assert.equal(snapshot.emptyTarget, true);
  assert.ok(snapshot.rows.every((entry) => !("emptyTarget" in entry) && !("action" in entry)));
  assert.deepEqual(snapshot.rows.map(({ kind }) => kind), ["conflict", "deletedRemote", "same"]);
  await assert.rejects(sync("paper", client, "/folder", [{ ...snapshot.rows[1], action: "deleteLocal" }], "", undefined, { ignoreRevision: snapshot.ignoreRevision }), { stale: true, completed: 0 });
  assert.deepEqual(JSON.parse(localStorage.getItem(BASE_KEY)), { "a.md": record("old-a"), "b.md": record(b.hash) });
});

test("blocked Dropbox entries cannot authorize project deletions", async () => {
  storage();
  const missing = await file("paper.md", "project");
  const pending = await file("pending.md", "pending");
  const existing = await file("existing.custom", "existing");
  localStorage.setItem(BASE_KEY, JSON.stringify({ [missing.path]: record(missing.hash) }));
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
  const snapshot = await previewSnapshot("paper", client, "/folder");
  const reviewed = snapshot.rows.find(({ path }) => path === missing.path);
  assert.equal(snapshot.emptyTarget, false);
  assert.equal(reviewed.kind, "deletedRemote");

  // The last eligible file disappears after review. Metadata, pending paths
  // and case-colliding files still appear in the Dropbox listing.
  files.pop();
  await assert.rejects(sync("paper", client, "/folder", [{ ...reviewed, action: "deleteLocal" }], "", undefined, { ignoreRevision: snapshot.ignoreRevision }), {
    stale: true, completed: 0,
  });
  const refreshed = await previewSnapshot("paper", client, "/folder");
  const { rows } = refreshed;
  assert.equal(refreshed.emptyTarget, true);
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
  const snapshot = await previewSnapshot("paper", client, "/folder");
  assert.deepEqual(snapshot.rows.map(({ kind }) => kind), ["import", "deletedRemote"]);
  const approved = snapshot.rows.map((reviewed) => ({ ...reviewed, action: reviewed.remote ? "import" : "deleteLocal" }));
  await sync("paper", client, "/folder", approved, "", undefined, { ignoreRevision: snapshot.ignoreRevision });
  // Pairing the two rows into a rename must not rewrite the rows the caller holds.
  assert.deepEqual(approved.map(({ action }) => action), ["import", "deleteLocal"]);
  assert.deepEqual(requests[0].change.rename, [{ from: "old.md", to: "new.md", expect: local.hash }]);
  assert.deepEqual(requests[0].change.delete, []);
  assert.deepEqual(requests[0].change.create, []);
  assert.deepEqual(Object.keys(JSON.parse(localStorage.getItem(BASE_KEY))), ["new.md"]);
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
  assert.deepEqual(await differences("paper", client, "/folder", row), { old: "before", new: "after\n" });
  kind = "asset";
  await assert.rejects(differences("paper", client, "/folder", row), { stale: true });
  assert.equal(downloads, 1);
});

// One Dropbox file waiting to be imported, with a source-change endpoint the test controls.
async function pendingImport() {
  storage();
  const remoteFile = await file("new.md", "Body\n");
  const project = [];
  const scene = { project, posts: [], downloads: 0, respond: () => Response.json({}), remoteFile };
  globalThis.fetch = async (url, options = {}) => {
    if (!url.includes("/source-change")) return projectFetch(project)(url);
    scene.posts.push(options.body);
    return scene.respond();
  };
  const remote = { path: "new.md", hash: remoteFile.hash, id: "id:new", rev: "r1" };
  scene.client = {
    accountId: "acct", listFiles: async () => [remote],
    download: async () => { scene.downloads++; return remoteFile.bytes; },
  };
  const snapshot = await previewSnapshot("paper", scene.client, "/folder");
  scene.run = (projectChange) => apply(scene.client, snapshot, "import", { projectChange });
  scene.projectChange = { request: null, refusal: null };
  return scene;
}
const savedBase = () => JSON.parse(localStorage.getItem(BASE_KEY));

test("a lost response is retried from the pending request and confirms the receipt", async () => {
  const scene = await pendingImport();
  scene.respond = () => { throw new Error("connection lost"); };
  await assert.rejects(scene.run(scene.projectChange), /connection lost/);
  assert.ok(scene.projectChange.request);
  assert.equal(savedBase()["new.md"], undefined);
  scene.respond = () => Response.json({});
  await scene.run(scene.projectChange);
  assert.equal(scene.posts.length, 2);
  assert.equal(scene.posts[0], scene.posts[1]);
  assert.equal(scene.downloads, 1);
  assert.equal(scene.projectChange.request, null);
  assert.equal(savedBase()["new.md"].hash, scene.remoteFile.hash);
});

test("a retry refuses when the project changed meanwhile, unless it already holds the result", async () => {
  const scene = await pendingImport();
  scene.respond = () => new Response(null, { status: 504 });
  await assert.rejects(scene.run(scene.projectChange), { status: 504 });
  scene.project.push(await file("new.md", "Someone else\n"));
  await assert.rejects(scene.run(scene.projectChange), { stale: true, failedPath: "new.md" });
  assert.equal(scene.posts.length, 1);
  scene.project[0] = scene.remoteFile;
  scene.respond = () => Response.json({});
  await scene.run(scene.projectChange);
  assert.equal(savedBase()["new.md"].hash, scene.remoteFile.hash);
  assert.equal(scene.posts.length, 2);
});

test("a definitive refusal is final for this review", async () => {
  const scene = await pendingImport();
  scene.respond = () => Response.json({ error: "no" }, { status: 422 });
  await assert.rejects(scene.run(scene.projectChange), { status: 422 });
  assert.equal(scene.projectChange.request, null);
  await assert.rejects(scene.run(scene.projectChange), { status: 422, completed: 0 });
  assert.equal(scene.posts.length, 1);
  assert.equal(scene.downloads, 1);
});

test("an exported project asset uploads its verified bytes without being downloaded for review", async () => {
  storage();
  const bytes = new Uint8Array([0, 1, 2, 255]);
  const digest = createHash("sha256").update(bytes).digest("hex");
  let downloads = 0;
  globalThis.fetch = async (url) => {
    if (url === "/api/config") return Response.json({ text_extensions: [".md"] });
    if (url.includes("/project?")) return Response.json({ tree: { files: { "figure.png": { kind: "asset", digest } } }, texts: {} });
    assert.match(url, new RegExp(`/assets/${digest}$`));
    downloads++;
    return new Response(bytes);
  };
  const uploads = [];
  const client = { accountId: "acct", listFiles: async () => [], upload: async (path, body, rev) => { uploads.push([path, body, rev]); return { hash: "raw", rev: "r1", id: "id:fig" }; } };
  const snapshot = await previewSnapshot("paper", client, "/folder");
  assert.equal(snapshot.rows[0].local.size, 4);
  assert.equal("bytes" in snapshot.rows[0].local, false);
  await apply(client, snapshot, "export");
  assert.deepEqual(uploads, [["/folder/figure.png", bytes, null]]);
  assert.equal(savedBase()["figure.png"].remoteRev, "r1");
  assert.equal(downloads, 2);
});
