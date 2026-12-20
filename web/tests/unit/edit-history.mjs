import assert from "node:assert/strict";
import { test } from "node:test";
import { LoroDoc, LoroText, UndoManager } from "loro-crdt";
import { ANCHORS_ORIGIN, AnchorIndex, MoveMemory, createAnchor, resolveAnchors, statusOf } from "../../src/lib/anchors.js";
import { readEditBinding, submitEditTransaction } from "../../src/lib/edit-transactions.js";
import { LINE_ENDINGS_ORIGIN } from "../../src/lib/line-endings.js";
import { createBrowserEditHistory } from "../../src/lib/browser-edit-history.js";
import { createEditHistory } from "../../src/lib/edit-history.js";
import { PRUNE_ORIGIN, listChanges, resolveFile, trackedSplice } from "../../src/lib/track-changes.js";

const author = { who: "writer", author: "Writer" };
const excluded = ["directory", ANCHORS_ORIGIN, LINE_ENDINGS_ORIGIN, PRUNE_ORIGIN];

function fixture() {
  const doc = new LoroDoc();
  doc.setPeerId(1);
  const files = doc.getMap("files");
  for (const [id, source] of [["main", "one two three"], ["other", "other"]]) {
    files.setContainer(id, new LoroText()).insert(0, source);
  }
  const text = id => files.get(id);
  const sources = () => ["main", "other"].map(id => text(id).toString());
  const append = (id, value) => {
    text(id).insert(text(id).length, value);
    doc.commit();
  };
  const readBinding = id => readEditBinding(doc, id, `${id}.md`, doc.opCount());
  const plan = (id, from, to, insert) => {
    const { snapshot: base } = readBinding(id);
    return {
      file: base.file, baseSource: base.source, baseRevision: base.revision,
      source: base.source.slice(0, from) + insert + base.source.slice(to),
      changes: [{ from, to, insert, expected: base.source.slice(from, to) }],
    };
  };
  doc.commit();
  return { doc, text, sources, append, readBinding, plan };
}

function undoTrace(manager, sources) {
  const steps = [];
  while (manager.canUndo()) {
    assert.equal(manager.undo(), true);
    steps.push(sources());
  }
  while (manager.canRedo()) {
    assert.equal(manager.redo(), true);
    steps.push(sources());
  }
  return steps;
}

test("ordinary typing and visual isolation match the previous document-wide history", () => {
  function exercise(history, { append, sources }) {
    history.runVisualEdit(false, () => append("main", "A"));
    history.runVisualEdit(false, () => append("other", "B"));
    history.runVisualEdit(true, () => append("main", "C"));
    history.runVisualEdit(false, () => append("other", "D"));
    return undoTrace(history.bindingManager(), sources);
  }

  const before = fixture(), after = fixture();
  const previous = new UndoManager(before.doc, { mergeInterval: Number.MAX_SAFE_INTEGER, excludeOriginPrefixes: excluded });
  const history = createBrowserEditHistory(after.doc, { mergeInterval: Number.MAX_SAFE_INTEGER });
  try {
    before.append("main", "A");
    before.append("other", "B");
    previous.groupStart();
    before.append("main", "C");
    previous.groupEnd();
    previous.groupStart();
    before.append("other", "D");
    previous.groupEnd();
    const expected = undoTrace(previous, before.sources);
    assert.deepEqual(expected.slice(0, 3), [
      ["one two threeAC", "otherB"],
      ["one two threeA", "otherB"],
      ["one two three", "other"],
    ]);
    assert.deepEqual(exercise(history, after), expected);
  } finally {
    previous.free();
    history.destroy();
  }
});

test("document history takes back local edits across files and preserves imports and excluded commits", () => {
  const { doc, sources, append } = fixture();
  const history = createEditHistory(doc);
  const maintenance = doc.getMap("maintenance");
  try {
    for (const origin of excluded) {
      maintenance.set(origin, origin);
      doc.commit({ origin: `${origin}:test` });
    }
    assert.equal(history.canUndo(), false);

    history.runRpc(() => {
      append("main", " local");
      append("other", " local");
    });
    const peer = new LoroDoc();
    peer.setPeerId(2);
    peer.import(doc.export({ mode: "snapshot" }));
    peer.getMap("files").get("main").insert(0, "remote ");
    peer.commit();
    doc.import(peer.export({ mode: "update", from: doc.oplogVersion() }));

    history.undo();
    assert.equal(history.canUndo(), false);
    assert.deepEqual(sources(), ["remote one two three", "other"]);
    assert.deepEqual(maintenance.toJSON(), Object.fromEntries(excluded.map(origin => [origin, origin])));
    history.redo();
    assert.deepEqual(sources(), ["remote one two three local", "other local"]);
  } finally {
    history.destroy();
  }
});

test("isolated document history matches a seeded snapshot model across files", () => {
  const { doc, sources, append } = fixture();
  const history = createEditHistory(doc, { mergeInterval: 0 });
  const peer = new LoroDoc();
  peer.setPeerId(2);
  const files = ["main", "other"];
  const remotePrefixes = ["", ""];
  const past = [], future = [];
  let local = sources();
  const seed = 0x4c505248;
  let state = seed;
  const next = limit => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % limit;
  };

  try {
    // Guarantee a divergent edit after undo, even if the seed changes.
    const initialActions = ["edit", "undo", "remote", "edit", "redo"];
    const actions = ["edit", "edit", "remote", "undo", "redo"];
    for (let step = 0; step < 80; step += 1) {
      const action = initialActions[step] ?? actions[next(actions.length)];
      const file = next(files.length);
      const value = `[${step}]`;
      switch (action) {
        case "edit": {
          const edited = next(3) === 0 ? [file, 1 - file] : [file];
          history.runRpc(() => {
            for (const index of edited) append(files[index], value);
          });
          past.push(local);
          local = local.map((source, index) => edited.includes(index) ? source + value : source);
          future.length = 0;
          break;
        }
        case "remote": {
          peer.import(doc.export({ mode: "snapshot" }));
          peer.getMap("files").get(files[file]).insert(0, value);
          peer.commit();
          doc.import(peer.export({ mode: "update", from: doc.oplogVersion() }));
          remotePrefixes[file] = value + remotePrefixes[file];
          break;
        }
        case "undo":
          if (history.canUndo()) history.undo();
          if (past.length) {
            future.push(local);
            local = past.pop();
          }
          break;
        case "redo":
          if (history.canRedo()) history.redo();
          if (future.length) {
            past.push(local);
            local = future.pop();
          }
          break;
      }
      const context = `seed 0x${seed.toString(16)}, step ${step} (${action})`;
      assert.deepEqual(sources(), local.map((source, index) => remotePrefixes[index] + source), context);
      assert.equal(history.canUndo(), past.length > 0, context);
      assert.equal(history.canRedo(), future.length > 0, context);
    }
  } finally {
    history.destroy();
    peer.free();
  }
});

test("document undo and redo through the shared history retain review cursors", async () => {
  const { doc, text } = fixture();
  const history = createEditHistory(doc);
  const binding = history.bindingManager();
  try {
    assert.equal(history.bindingManager(), binding);
    const restored = [];
    binding.setOnPush(() => ({ value: "selection", cursors: [text("main").getCursor(1)] }));
    binding.setOnPop((isUndo, item) => restored.push({ isUndo, item }));
    trackedSplice(doc, "main", 4, 7, "new", author);
    doc.commit();
    const rows = () => listChanges(doc).map(({ id, from, to, inserted, deleted }) => ({ id, from, to, inserted, deleted }));
    const expected = rows();
    assert.ok(expected.some(row => row.inserted === "new"));
    history.undo();
    assert.deepEqual(rows(), []);
    history.redo();
    await Promise.resolve();
    assert.equal(text("main").toString(), "one new three");
    assert.deepEqual(rows(), expected);
    assert.deepEqual(restored.map(({ isUndo, item }) => [isUndo, item.value, item.cursors.length]), [
      [true, "selection", 1],
      [false, "selection", 1],
    ]);
  } finally {
    history.destroy();
  }
});

test("zero-interval RPC history keeps text, tracking and comment following in one item", () => {
  const { doc, text, readBinding, plan } = fixture();
  createAnchor(doc, "main", "comment", 4, 7, { exact: "two", prefix: "one ", suffix: " three" });
  doc.commit();
  const anchorMemory = new MoveMemory();
  const anchors = new AnchorIndex(doc);
  anchors.load("main");
  const detach = anchors.attach(anchorMemory);
  const history = createEditHistory(doc, { mergeInterval: 0 });
  const anchor = () => resolveAnchors(doc, "main").find(record => record.id === "comment");
  const fragments = () => resolveFile(doc, "main").gaps.flatMap(gap => gap.fragments);
  try {
    const result = history.runRpc(() => submitEditTransaction(plan("main", 4, 8, ""), {
      readBinding, tracked: true, me: author, anchors, anchorMemory, origin: "rpc",
    }));
    assert.equal(result.accepted, true);
    assert.equal(text("main").toString(), "one three");
    const [fragment] = fragments();
    assert.equal(fragment.text, "two ");
    assert.equal(anchor().fragment, fragment.id);
    assert.equal(statusOf(doc, anchor()), "pending_deletion");

    history.undo();
    assert.equal(history.canUndo(), false);
    assert.equal(text("main").toString(), "one two three");
    assert.deepEqual(fragments(), []);
    assert.equal(statusOf(doc, anchor()), "exact");

    history.redo();
    assert.equal(text("main").toString(), "one three");
    assert.equal(anchor().fragment, fragment.id);
    assert.equal(statusOf(doc, anchor()), "pending_deletion");
  } finally {
    detach();
    history.destroy();
  }
});

test("Vim groups one insert session and starts a fresh item on the next normal-mode key", () => {
  function exercise({ append, sources }, controls) {
    controls.start();
    const write = value => {
      append("main", value);
      controls.local();
    };
    controls.key();
    controls.mode(true);
    write("A");
    write("B");
    controls.mode(false);
    controls.key();
    controls.mode(true);
    write("C");
    controls.mode(false);
    controls.end();
    return undoTrace(controls.manager, sources);
  }

  const before = fixture(), after = fixture();
  const previous = new UndoManager(before.doc);
  const history = createBrowserEditHistory(after.doc);
  let pending = true, inserting = false;
  const apply = () => previous.setMergeInterval(pending ? 0 : inserting ? Number.MAX_SAFE_INTEGER : 1000);
  try {
    const expected = exercise(before, {
      manager: previous,
      start: apply,
      key() { pending = true; apply(); },
      mode(next) { inserting = next; apply(); },
      local() { pending = false; apply(); },
      end() { previous.setMergeInterval(1000); },
    });
    assert.deepEqual(expected, [
      ["one two threeAB", "other"], ["one two three", "other"],
      ["one two threeAB", "other"], ["one two threeABC", "other"],
    ]);
    assert.deepEqual(exercise(after, {
      manager: history.bindingManager(),
      start: () => history.startVim(false),
      key: () => history.onVimKey(),
      mode: next => history.onVimMode(next),
      local: () => history.onVimLocalEdit(),
      end: () => history.endVim(),
    }), expected);
  } finally {
    previous.free();
    history.destroy();
  }
});

test("entering and leaving Visual matches the previous mode-boundary merge intervals", () => {
  const before = fixture(), after = fixture();
  const previous = new UndoManager(before.doc, { mergeInterval: 1000 });
  const history = createBrowserEditHistory(after.doc);
  try {
    before.append("main", "S");
    previous.setMergeInterval(0);
    before.append("main", "V");
    previous.setMergeInterval(1000);
    before.append("main", "v");
    previous.setMergeInterval(0);
    before.append("main", "S");
    previous.setMergeInterval(1000);
    before.append("main", "s");
    const expected = undoTrace(previous, before.sources);
    assert.deepEqual(expected.slice(0, 3), [
      ["one two threeSVv", "other"],
      ["one two threeS", "other"],
      ["one two three", "other"],
    ]);

    const local = value => {
      history.beforeLocalEdit();
      after.append("main", value);
      history.afterLocalEdit();
    };
    history.setVisualMode(false);
    local("S");
    assert.equal(history.setVisualMode(true), true);
    local("V");
    assert.equal(history.setVisualMode(true), false);
    local("v");
    assert.equal(history.setVisualMode(false), true);
    local("S");
    local("s");
    assert.deepEqual(undoTrace(history.bindingManager(), after.sources), expected);
  } finally {
    previous.free();
    history.destroy();
  }
});

test("review history suppresses caret restoration when Visual owns it", () => {
  const { doc, text, append } = fixture();
  let ownsVisualCaret = true;
  const history = createEditHistory(doc, { ownsVisualCaret: () => ownsVisualCaret });
  const binding = history.bindingManager();
  try {
    const caretRestorations = [];
    binding.setOnPush(() => ({ value: "caret", cursors: [text("main").getCursor(1)] }));
    binding.setOnPop((_isUndo, { value, cursors }) => caretRestorations.push([value, cursors.length]));
    append("main", "!");
    history.undo();
    assert.equal(text("main").toString(), "one two three");
    ownsVisualCaret = false;
    history.redo();
    assert.equal(text("main").toString(), "one two three!");
    assert.deepEqual(caretRestorations, [["caret", 0], ["caret", 1]]);
  } finally {
    history.destroy();
  }
});

test("back-to-back tracked RPCs undo separately and restore precise review spans on redo", async () => {
  const { doc, text, readBinding, plan } = fixture();
  const history = createEditHistory(doc, { mergeInterval: 0 });
  const replace = (from, to, insert) => history.runRpc(() => submitEditTransaction(
    plan("main", from, to, insert),
    { readBinding, tracked: true, me: author, origin: "rpc" },
  ));
  const spans = () => listChanges(doc).filter(row => row.inserted).map(({ id, from, to, inserted }) =>
    ({ id, from, to, inserted })).sort((left, right) => left.from - right.from);
  const coordinates = entries => entries.map(({ from, to, inserted }) => [from, to, inserted]);

  try {
    assert.equal(replace(4, 7, "second").accepted, true);
    const first = spans();
    assert.deepEqual(coordinates(first), [[4, 10, "second"]]);
    assert.equal(replace(11, 16, "third").accepted, true);
    const both = spans();
    assert.deepEqual(coordinates(both), [[4, 10, "second"], [11, 16, "third"]]);

    history.undo();
    await Promise.resolve();
    assert.equal(text("main").toString(), "one second three");
    assert.deepEqual(spans(), first);
    history.undo();
    await Promise.resolve();
    assert.equal(text("main").toString(), "one two three");
    assert.deepEqual(listChanges(doc), []);
    assert.equal(history.canUndo(), false);

    history.redo();
    await Promise.resolve();
    assert.equal(text("main").toString(), "one second three");
    assert.deepEqual(spans(), first);
    history.redo();
    await Promise.resolve();
    assert.equal(text("main").toString(), "one second third");
    assert.deepEqual(spans(), both);
    assert.equal(history.canRedo(), false);
  } finally {
    history.destroy();
  }
});
