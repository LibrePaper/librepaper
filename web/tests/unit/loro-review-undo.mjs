import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState } from "@codemirror/state";
import { LoroDoc, LoroText, UndoManager } from "loro-crdt";
import { reviewUndoManager } from "../../src/lib/loro-review-undo.js";
import { UndoPluginValue } from "../../vendor/loro-codemirror/undo.ts";
import { CHANGES, PRUNE_ORIGIN, listChanges, trackedSplice } from "../../src/lib/track-changes.js";

const me = { who: "writer", author: "Writer" };
function setup(files = { "main.md": "Alpha old phrase.\n\nFollowing." }, ownsVisualCaret = () => false) {
  const doc = new LoroDoc();
  doc.setPeerId(1);
  for (const [file, source] of Object.entries(files)) doc.getMap("files").setContainer(file, new LoroText()).insert(0, source);
  doc.commit();
  const manager = reviewUndoManager(doc, new UndoManager(doc, { mergeInterval: 100000, excludeOriginPrefixes: [PRUNE_ORIGIN] }), ownsVisualCaret);
  let active = Object.keys(files)[0];
  const text = () => doc.getMap("files").get(active);
  const view = {
    state: EditorState.create({ doc: text().toString() }),
    dispatch(spec) {
      const transaction = this.state.update(spec);
      this.state = transaction.state;
      plugin.update({ state: this.state, selectionSet: transaction.selection !== undefined });
    },
  };
  const plugin = new UndoPluginValue(view, doc, manager, text);
  const local = (file, from, to, insert) => {
    trackedSplice(doc, file, from, to, insert, me);
    if (file === active) view.state = EditorState.create({ doc: text().toString() });
    doc.commit();
  };
  const switchFile = file => { active = file; view.state = EditorState.create({ doc: text().toString() }); };
  return { doc, manager, plugin, view, text, local, switchFile };
}
const rows = doc => listChanges(doc).map(({ id, file, from, to, inserted, deleted, who }) => ({ id, file, from, to, inserted, deleted, who })).sort((a, b) => a.id.localeCompare(b.id));
const settle = () => new Promise(resolve => setTimeout(resolve, 10));

test("tracked replacement and insertion retain exact review spans after merged undo/redo", async () => {
  const { doc, manager, plugin, text, local, view } = setup();
  try {
    manager.groupStart();
    local("main.md", 5, 5, "X");
    local("main.md", 7, 10, "n");
    local("main.md", 8, 8, "e");
    local("main.md", 9, 9, "w");
    manager.groupEnd();
    const source = text().toString(), expected = rows(doc);
    const maintenance = [];
    const unsubscribe = doc.subscribe(batch => { if (batch.by === "local" && batch.origin !== "undo") maintenance.push(batch.origin); });
    assert.equal(source, "AlphaX new phrase.\n\nFollowing.");
    assert.ok(expected.some(row => row.inserted === "X"));
    assert.ok(expected.some(row => row.inserted === "new" && row.deleted === "old"));
    for (let cycle = 0; cycle < 2; cycle++) {
      manager.undo(); await settle();
      assert.equal(text().toString(), "Alpha old phrase.\n\nFollowing.");
      assert.deepEqual(rows(doc), []);
      manager.redo(); await settle();
      assert.equal(text().toString(), source);
      assert.equal(view.state.doc.toString(), source);
      assert.deepEqual(rows(doc), expected);
    }
    unsubscribe();
    assert.ok(maintenance.length);
    assert.ok(maintenance.every(origin => origin === PRUNE_ORIGIN), "all anchor writes use the excluded origin");
  } finally { plugin.destroy(); manager.free(); }
});

test("remote insertion survives history and shifts restored native review spans", async () => {
  const { doc, manager, plugin, text, local, view } = setup();
  try {
    local("main.md", 6, 9, "new");
    const peer = new LoroDoc();
    peer.setPeerId(2);
    peer.import(doc.export({ mode: "snapshot" }));
    peer.getMap("files").get("main.md").insert(0, "Remote "); peer.commit();
    doc.import(peer.export({ mode: "update", from: doc.oplogVersion() }));
    // The ordinary sync layer owns imports, outside this undo-only plugin.
    view.state = EditorState.create({ doc: text().toString() });
    const expected = rows(doc);
    manager.undo(); await settle();
    assert.equal(text().toString(), "Remote Alpha old phrase.\n\nFollowing.");
    manager.redo(); await settle();
    assert.equal(text().toString(), "Remote Alpha new phrase.\n\nFollowing.");
    assert.deepEqual(rows(doc), expected);
  } finally { plugin.destroy(); manager.free(); }
});

test("one merged document history restores review anchors in multiple files", async () => {
  const { doc, manager, plugin, local, switchFile, view } = setup({ "main.md": "First old.", "other.typ": "Second old." });
  try {
    manager.groupStart();
    local("main.md", 6, 9, "new");
    switchFile("other.typ");
    local("other.typ", 7, 10, "new");
    manager.groupEnd();
    const expected = rows(doc);
    assert.equal(expected.length, 2);
    manager.undo(); await settle();
    assert.equal(doc.getMap("files").get("main.md").toString(), "First old.");
    assert.equal(doc.getMap("files").get("other.typ").toString(), "Second old.");
    assert.deepEqual(rows(doc), []);
    manager.redo(); await settle();
    assert.equal(doc.getMap("files").get("main.md").toString(), "First new.");
    assert.equal(view.state.doc.toString(), "Second new.");
    assert.deepEqual(rows(doc), expected);
    assert.ok(doc.getMap(CHANGES).size);
  } finally { plugin.destroy(); manager.free(); }
});

test("redo leaves an unaffected peer's insertion cursors and deletion fragments untouched", async () => {
  const { doc, manager, plugin, text, local, view } = setup();
  try {
    local("main.md", 6, 9, "new");
    const peer = new LoroDoc(); peer.setPeerId(2);
    peer.import(doc.export({ mode: "snapshot" }));
    const file = "main.md", other = { who: "peer", author: "Peer" };
    const from = peer.getMap("files").get(file).toString().indexOf("Following");
    trackedSplice(peer, file, from, from, "Peer ", other); peer.commit();
    trackedSplice(peer, file, from + 5, from + 9, "", other); peer.commit();
    doc.import(peer.export({ mode: "update", from: doc.oplogVersion() }));
    view.state = EditorState.create({ doc: text().toString() });
    const expected = rows(doc);
    const peerEntries = () => [...doc.getMap(CHANGES).entries()].filter(([, record]) => record.get("who") === "peer")
      .map(([id, record]) => [id, record.toJSON()]).sort(([a], [b]) => a.localeCompare(b));
    const originalPeerEntries = peerEntries();
    assert.ok(originalPeerEntries.length);
    manager.undo(); await settle();
    assert.ok(text().toString().includes("Peer owing"));
    manager.redo(); await settle();
    assert.deepEqual(rows(doc), expected);
    assert.deepEqual(peerEntries(), originalPeerEntries);
  } finally { plugin.destroy(); manager.free(); }
});

test("cached file views share one facade for their document manager", () => {
  const doc = new LoroDoc(), manager = new UndoManager(doc, {});
  try { assert.equal(reviewUndoManager(doc, manager), reviewUndoManager(doc, manager)); }
  finally { manager.free(); }
});

test("V2 history does not schedule an old CM caret over an immediate Source selection", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let visual = true;
  const { manager, plugin, view, text, local } = setup(undefined, () => visual);
  try {
    local("main.md", 5, 5, "X");
    const edited = text().toString();
    for (const action of ["undo", "redo"]) {
      visual = true;
      manager[action]();
      visual = false;
      view.dispatch({ selection: { anchor: 7 } });
      t.mock.timers.tick(1);
      await Promise.resolve();
      assert.equal(view.state.selection.main.anchor, 7, `${action}: explicit Source selection wins`);
    }
    assert.equal(text().toString(), edited);
    assert.equal(view.state.doc.toString(), edited);
  } finally { plugin.destroy(); manager.free(); }
});
