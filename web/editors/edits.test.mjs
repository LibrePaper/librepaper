import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EphemeralStore, LoroDoc, LoroText } from "loro-crdt";
import { createAnchor, resolveAnchors, statusOf } from "../src/lib/anchors.js";
import { createProjectSession } from "../src/lib/project-session.js";
import { resolveChanges, trackedSplice, unsuggestedText } from "../src/lib/track-changes.js";
import { createApi } from "./api.mjs";
import { createEdits } from "./edits.mjs";

async function fixture(source = "", prepare = () => {}) {
  const root = await mkdtemp(join(tmpdir(), "librepaper-nvim-edits-"));
  const session = createProjectSession({ send() {}, standalone: true });
  session.setRules({ text_extensions: ["md", "txt"] });
  const file = session.addText("document.md", source);
  prepare(session.doc, file);
  const notifications = [];
  const edits = createEdits({
    session,
    notify: (method, params) => notifications.push({ method, params }),
    root,
    rules: { text_extensions: ["md", "txt"] },
    request: async () => new Response(null, { status: 404 }),
    slug: "test-project",
    server: "http://127.0.0.1:1",
    send() {},
  });
  await edits.refresh();
  return {
    root,
    session,
    file,
    edits,
    notifications,
    async close() {
      await edits.close();
      session.leave();
      await rm(root, { recursive: true, force: true });
      await rm(root + ".librepaper-manifest.json", {force: true});
    },
  };
}

test("edits exposes text files, preserves LF text, and uses UTF-8 byte offsets", async () => {
  const f = await fixture("café 😀\n");
  try {
    let enumerations = 0;
    const list = f.session.list;
    f.session.list = () => {
      enumerations++;
      return list.call(f.session);
    };
    assert.deepEqual(await f.edits.files(), [{ id: f.file, path: "document.md", kind: "text" }]);
    assert.equal(enumerations, 1, "a complete listing still reads the directory");
    const before = await f.edits.read({ file: f.file });
    assert.equal(before.text, "café 😀\n");
    assert.equal(typeof before.rev, "number");

    // "😀" begins after café + space: 6 bytes, and occupies 4 bytes.
    const after = await f.edits.edit({ file: f.file, rev: before.rev, start: 6, end: 10, text: "🌍" });
    assert.equal(after.text, "café 🌍\n");
    assert.ok(after.rev > before.rev);
    assert.equal((await f.edits.read({ file: f.file })).text, after.text);
    assert.equal(await readFile(join(f.root, "document.md"), "utf8"), after.text);
    assert.ok(f.notifications.some(({ method, params }) => method === "changed" && params.file === f.file && params.rev === after.rev));
    const normalized = await f.edits.edit({ file: f.file, rev: after.rev, start: 0, end: 0, text: "a\r\nb\rc" });
    assert.equal(normalized.text, "a\nb\nccafé 🌍\n");
    await assert.rejects(() => f.edits.edit({
      file: f.file, rev: normalized.rev, start: 0, end: 0, text: "\ud800",
    }), /valid Unicode/);
    assert.deepEqual(await f.edits.read({ file: f.file }), normalized);
    const retainedLf = await f.edits.edit({ file: f.file, rev: normalized.rev, start: 0, end: 1, text: "new\r" });
    assert.equal(retainedLf.text, "new\nb\nccafé 🌍\n");
    assert.equal(enumerations, 1, "file reads and edits never enumerate the directory");
    await f.edits.refresh();
    assert.equal(enumerations, 2, "a complete refresh still reads the directory");
  } finally {
    await f.close();
  }
});

test("stale UTF-8 edits rebase disjoint ranges and reject overlapping ranges", async () => {
  const f = await fixture("café 😀\n");
  try {
    const base = await f.edits.read({ file: f.file });
    const first = await f.edits.edit({ file: f.file, rev: base.rev, start: 0, end: 5, text: "茶" });
    const second = await f.edits.edit({ file: f.file, rev: base.rev, start: 6, end: 10, text: "🌍" });
    assert.equal(first.text, "茶 😀\n");
    assert.equal(second.text, "茶 🌍\n");
    assert.equal(second.rev, first.rev + 1);
    await assert.rejects(
      () => f.edits.edit({ file: f.file, rev: base.rev, start: 3, end: 5, text: "e" }),
      /stale edit overlaps a concurrent change/,
    );
    assert.deepEqual(await f.edits.read({ file: f.file }), second);
    assert.deepEqual(f.notifications.filter(({ method }) => method === "changed").map(({ params }) => params),
      [first, second]);
  } finally {
    await f.close();
  }
});

test("restoring a file container invalidates its old revision while a rename preserves it", async () => {
  const f = await fixture("same\n");
  try {
    const { doc } = f.session;
    const before = await f.edits.read({ file: f.file });
    const originalId = f.session.textOf(f.file).id;
    const restored = doc.getMap("files").setContainer(f.file, new LoroText());
    restored.insert(0, before.text);
    doc.commit();
    assert.notEqual(restored.id, originalId);

    await assert.rejects(() => f.edits.edit({
      file: f.file, rev: before.rev, start: 0, end: 4, text: "stale",
    }), { message: "file binding changed. Copy your draft before reopening the file." });
    assert.equal(restored.toString(), before.text);
    const fresh = await f.edits.read({ file: f.file });
    assert.equal(fresh.text, before.text);
    assert.ok(fresh.rev > before.rev);
    const edited = await f.edits.edit({
      file: f.file, rev: fresh.rev, start: 0, end: 4, text: "fresh",
    });
    assert.equal(edited.text, "fresh\n");
    assert.equal(restored.toString(), edited.text);

    const renamed = await f.edits.file({ action: "rename", file: f.file, path: "renamed.md" });
    assert.equal(renamed.file.id, f.file);
    assert.equal(f.session.textOf(f.file).id, restored.id);
    const afterRename = await f.edits.edit({
      file: f.file, rev: edited.rev, start: 0, end: 5, text: "renamed",
    });
    assert.equal(afterRename.text, "renamed\n");
    assert.equal(restored.toString(), afterRename.text);
  } finally {
    await f.close();
  }
});

test("a bridge edit and its review and anchor effects undo and redo in one step", async () => {
  const f = await fixture("café fin\n", (doc, file) => {
    trackedSplice(doc, file, 5, 5, "mot ", { who: "reviewer", author: "Reviewer" });
    doc.commit();
    assert.ok(createAnchor(doc, file, "comment", 5, 8, {
      exact: "mot", prefix: "café ", suffix: " fin\n",
    }));
    doc.commit();
  });
  try {
    const { doc } = f.session;
    const changes = () => resolveChanges(doc, f.file).map(({ id }) => id);
    const anchor = () => resolveAnchors(doc, f.file).find(({ id }) => id === "comment");
    const base = await f.edits.read({ file: f.file });
    const originalChanges = changes();
    assert.equal(originalChanges.length, 1);
    assert.equal(base.text, "café mot fin\n");
    assert.equal(statusOf(doc, anchor()), "exact");
    assert.equal(unsuggestedText(doc, f.file), "café fin\n");

    const edited = await f.edits.edit({ file: f.file, rev: base.rev, start: 6, end: 10, text: "" });
    assert.equal(edited.text, "café fin\n");
    assert.deepEqual(changes(), []);
    assert.equal(anchor().detached, true);
    assert.equal(statusOf(doc, anchor()), "deleted");

    const undone = await f.edits.undo({ file: f.file });
    assert.equal(undone.text, base.text);
    assert.deepEqual(changes(), originalChanges);
    const reopened = new LoroDoc();
    reopened.import(doc.export({ mode: "snapshot" }));
    assert.deepEqual(resolveChanges(reopened, f.file).map(({ id, from, to }) => [id, from, to]),
      [[originalChanges[0], 5, 9]]);
    assert.equal(statusOf(reopened, resolveAnchors(reopened, f.file)[0]), "exact");
    assert.equal(unsuggestedText(doc, f.file), "café fin\n");
    assert.equal(statusOf(doc, anchor()), "exact");
    assert.deepEqual([anchor().from, anchor().to], [5, 8]);
    assert.deepEqual(await f.edits.undo({ file: f.file }), undone);

    const redone = await f.edits.redo({ file: f.file });
    assert.equal(redone.text, edited.text);
    assert.deepEqual(changes(), []);
    assert.equal(anchor().detached, true);
    assert.equal(statusOf(doc, anchor()), "deleted");
    assert.deepEqual([edited.rev, undone.rev, redone.rev], [base.rev + 1, base.rev + 2, base.rev + 3]);
    assert.deepEqual(f.notifications.filter(({ method }) => method === "changed").map(({ params }) => params),
      [edited, undone, redone]);
  } finally {
    await f.close();
  }
});

test("undo keeps a peer's imported Loro text while reverting only the local edit", async () => {
  const f = await fixture("local\n");
  const peer = createProjectSession({ send() {}, standalone: true });
  try {
    // This is a second LoroDoc, not a fake callback: import the first session's
    // complete graph before the peer makes its own operation.
    peer.doc.import(f.session.doc.export({ mode: "update" }));
    const peerFile = peer.list().find((file) => file.path === "document.md");
    assert.ok(peerFile);
    peer.textOf(peerFile.id).insert(0, "peer ");
    f.session.doc.import(peer.doc.export({ mode: "update" }));
    await f.edits.refresh();

    const base = await f.edits.read({ file: f.file });
    const edited = await f.edits.edit({ file: f.file, rev: base.rev, start: 10, end: 10, text: " mine", });
    assert.equal(edited.text, "peer local mine\n");
    const undone = await f.edits.undo({ file: f.file });
    assert.equal(undone.text, "peer local\n");
  } finally {
    peer.leave();
    await f.close();
  }
});

test("undo and redo return authoritative snapshots and preserve their notifications", async () => {
  const f = await fixture("before\n");
  try {
    const base = await f.edits.read({ file: f.file });
    const edited = await f.edits.edit({ file: f.file, rev: base.rev, start: 0, end: 6, text: "after" });
    const undone = await f.edits.undo({ file: f.file });
    assert.equal(undone.text, "before\n");
    assert.ok(undone.rev > edited.rev);
    const redone = await f.edits.redo({ file: f.file });
    assert.equal(redone.text, "after\n");
    assert.ok(redone.rev > undone.rev);
    assert.deepEqual(f.notifications.filter(({ method }) => method === "changed").map(({ params }) => params.text),
      ["after\n", "before\n", "after\n"]);
  } finally {
    await f.close();
  }
});

test("the project root mirror stays confined to the project and is refreshed", async () => {
  const f = await fixture("asset\n");
  try {
    const listed = await f.edits.files();
    assert.equal(listed.length, 1);
    await assert.rejects(() => stat(join(f.root, "missing.md")));
    const snapshot = await f.edits.read({ file: f.file });
    await f.edits.edit({ file: f.file, rev: snapshot.rev, start: 0, end: 5, text: "updated" });
    assert.equal(await readFile(join(f.root, "document.md"), "utf8"), "updated\n");
  } finally {
    await f.close();
  }
});

test("file RPC returns listings and preserves ids across directory actions", async () => {
  const f = await fixture("source\n");
  try {
    const added = await f.edits.file({ action: "add", file: f.file, path: "added.md" });
    assert.ok(Array.isArray(added.files));
    assert.equal(added.file.path, "added.md");
    const id = added.file.id;
    const renamed = await f.edits.file({ action: "rename", file: id, path: "renamed.md" });
    assert.equal(renamed.file.id, id);
    const moved = await f.edits.file({ action: "move", file: id, path: "nested/moved.md" });
    assert.equal(moved.file.id, id);
    assert.equal(moved.file.path, "nested/moved.md");
    const duplicate = await f.edits.file({ action: "duplicate", file: id, path: "nested/copy.md" });
    assert.notEqual(duplicate.file.id, id);
    assert.equal(duplicate.file.path, "nested/copy.md");
    const removed = await f.edits.file({ action: "delete", file: duplicate.file.id });
    assert.equal(removed.file, null);
    await assert.rejects(() => f.edits.file({ action: "rename", file: id, path: "../outside.md" }));
  } finally {
    await f.close();
  }
});

test("presence API sends all records and removes only its own records on close", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const remote = new EphemeralStore(30000);
  const local = createProjectSession({
    name: "Local",
    presenceId: () => "local-tab",
    standalone: true,
    send(frame) {
      if (frame.type === "doc-presence") remote.apply(Buffer.from(frame.update, "base64"));
    },
  });
  local.setRules({ text_extensions: ["md"] });
  const file = local.addText("document.md", "hello world\n");
  remote.set("user:unrelated-tab", { name: "Unrelated", peer: "peer-unrelated", tab: "unrelated-tab" });
  remote.set("peer-unrelated-cm-user", { name: "Unrelated", colorClassName: "user-color-0072b2" });
  remote.set("peer-unrelated-cm-cursor", { anchor: null, head: null });
  const before = remote.getAllStates();
  local.ephemeral.apply(remote.encodeAll());
  // Loro orders writes by millisecond. Publish after the automatic join reply.
  t.mock.timers.tick(1);
  const api = createApi({
    session: local,
    request: async () => new Response(null, { status: 404 }),
    slug: "test-project",
  });
  try {
    api.presence({ file, offset: 1, selection_end: 4 });
    t.mock.timers.tick(100);

    const own = local.localPresence();
    const remoteStates = remote.getAllStates();
    assert.equal(remoteStates[`user:${own.tab}`].file, file);
    assert.equal(remoteStates[`${own.peer}-cm-user`].name, "Local");
    assert.ok(remoteStates[`${own.peer}-cm-cursor`]);

    assert.ok(local.ephemeral.get("user:unrelated-tab"));
    api.close();
    assert.deepEqual(remote.getAllStates(), before);
    assert.ok(local.ephemeral.get("user:unrelated-tab"));
  } finally {
    local.leave();
    remote.destroy();
  }
});
