import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProjectSession } from "../src/lib/project-session.js";
import { createEdits } from "./edits.mjs";

async function fixture(source = "") {
  const root = await mkdtemp(join(tmpdir(), "librepaper-nvim-edits-"));
  const session = createProjectSession({ send() {}, standalone: true });
  session.setRules({ text_extensions: ["md", "txt"] });
  const file = session.addText("document.md", source);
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
    assert.deepEqual(await f.edits.files(), [{ id: f.file, path: "document.md", kind: "text" }]);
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
  } finally {
    await f.close();
  }
});

test("stale edits rebase against the current snapshot instead of dropping a peer change", async () => {
  const f = await fixture("one two\n");
  try {
    const base = await f.edits.read({ file: f.file });
    const first = await f.edits.edit({ file: f.file, rev: base.rev, start: 0, end: 3, text: "ONE" });
    const second = await f.edits.edit({ file: f.file, rev: base.rev, start: 4, end: 7, text: "TWO" });
    assert.equal(first.text, "ONE two\n");
    assert.equal(second.text, "ONE TWO\n");
    assert.equal(second.rev, first.rev + 1);
    assert.equal((await f.edits.read({ file: f.file })).text, "ONE TWO\n");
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
