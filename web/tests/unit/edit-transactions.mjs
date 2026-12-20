import assert from "node:assert/strict";
import { test } from "node:test";
import { LoroDoc, LoroText } from "loro-crdt";
import { AnchorIndex, createAnchor, MoveMemory } from "../../src/lib/anchors.js";
import { createEditTransactionGroups } from "../../src/lib/browser-edit-history.js";
import { createEditHistory } from "../../src/lib/edit-history.js";
import { acknowledgeEditPlan, planSourceEdits, readEditBinding, submitEditBatch, submitEditTransaction, validateEditPlan } from "../../src/lib/edit-transactions.js";
import { listChanges } from "../../src/lib/track-changes.js";

function fixture() {
  const doc = new LoroDoc();
  const files = doc.getMap("files");
  const text = files.setContainer("f", new LoroText());
  text.insert(0, "a😀bc");
  doc.commit();
  const path = "main.md";
  const readBinding = (fileId = "f") => readEditBinding(doc, fileId, path, doc.opCount());
  const readSnapshot = () => readBinding()?.snapshot ?? null;
  const base = readSnapshot();
  const plan = {
    file: base.file, baseSource: base.source, baseRevision: base.revision,
    source: "aéb!", changes: [
      { from: 4, to: 5, expected: "c", insert: "!" },
      { from: 1, to: 3, expected: "😀", insert: "é" },
    ],
  };
  return { doc, files, text, base, plan, readSnapshot, readBinding };
}

test("an accepted headless edit reports the authoritative source, revision and directed selection", () => {
  const { doc, base, plan, readSnapshot, readBinding } = fixture();
  const origins = [];
  const unsubscribe = doc.subscribe(batch => origins.push(batch.origin));
  const selection = { anchor: 3, head: 1 };
  try {
    const result = submitEditTransaction(plan, { readBinding, selection });
    assert.equal(result.accepted, true);
    assert.equal(result.snapshots[0].source, "aéb!");
    assert.ok(result.snapshots[0].revision > base.revision);
    assert.deepEqual(result.snapshots, [readSnapshot()]);
    assert.deepEqual(result.selection, selection);
    assert.equal(origins.length, 1);
  } finally { unsubscribe(); }
});

test("stale revisions cannot write after a concurrent edit", () => {
  const { doc, text, base, plan, readSnapshot, readBinding } = fixture();
  text.insert(0, "remote ");
  doc.commit();
  const current = readSnapshot();
  assert.equal(submitEditTransaction(plan, { readBinding }).accepted, false);
  assert.equal(doc.opCount(), current.revision);
  assert.equal(text.toString(), "remote a😀bc");

  // When the source comes back to the same text, the revision still differs.
  text.delete(0, "remote ".length);
  doc.commit();
  assert.equal(text.toString(), base.source);
  assert.equal(submitEditTransaction(plan, { readBinding }).accepted, false);
});

test("a plan cannot target an identical file in another document", () => {
  const { base, plan } = fixture();
  const { doc, readSnapshot, readBinding } = fixture();
  const live = readSnapshot();
  assert.equal(validateEditPlan(plan, { ...base, file: { ...base.file, doc } }), null);

  assert.equal(submitEditTransaction(plan, { readBinding }).accepted, false);
  assert.deepEqual(readSnapshot(), live);
});

test("a plan cannot target a moved file at the same revision", () => {
  const { doc, base, plan, readSnapshot } = fixture();
  const moved = readEditBinding(doc, "f", "moved.md", base.revision);
  assert.equal(validateEditPlan(plan, moved.snapshot), null);
  assert.equal(submitEditTransaction(plan, { readBinding: () => readEditBinding(doc, "f", "moved.md", base.revision) }).accepted, false);
  assert.deepEqual(readSnapshot(), base);
});

test("a plan cannot target a replacement text container with identical content", () => {
  const { doc, files, base, plan, readSnapshot } = fixture();
  const replacement = files.setContainer("f", new LoroText());
  replacement.insert(0, base.source);
  doc.commit();
  assert.equal(submitEditTransaction(plan, {
    readBinding: () => readEditBinding(doc, "f", "main.md", base.revision),
  }).accepted, false);
  assert.equal(readSnapshot().source, base.source);
});

test("invalid ranges, planned sources and a missing tracking author make no writes", () => {
  const { doc, base, plan, readSnapshot, readBinding } = fixture();
  for (const invalid of [
    { source: "wrong" },
    { changes: undefined },
    { changes: [{ from: -1, to: 0, insert: "!", expected: "" }] },
    { changes: [{ from: 2, to: 2, insert: "!", expected: "" }] },
    { changes: [...plan.changes, { from: 1, to: 4, insert: "!", expected: "😀b" }] },
  ]) {
    assert.equal(validateEditPlan({ ...plan, ...invalid }, base), null);
    assert.equal(submitEditTransaction({ ...plan, ...invalid }, { readBinding }).accepted, false);
  }
  assert.equal(submitEditTransaction(plan, { readBinding, tracked: true }).accepted, false);
  assert.equal(doc.opCount(), base.revision);
  assert.equal(readSnapshot().source, base.source);
});

test("a mismatched expected slice rejects an otherwise valid plan", () => {
  const { base, plan, readSnapshot, readBinding } = fixture();
  const [first, ...rest] = plan.changes;
  const stale = { ...plan, changes: [{ ...first, expected: "x" }, ...rest] };

  assert.equal(planSourceEdits(base, stale.changes), null);
  assert.equal(validateEditPlan(stale, base), null);
  assert.equal(submitEditTransaction(stale, { readBinding }).accepted, false);
  assert.deepEqual(readSnapshot(), base);
});

test("an empty plan acknowledges its revision without touching tracking or anchors", () => {
  const { doc, base, plan, readBinding } = fixture();
  const result = submitEditTransaction({ ...plan, changes: [], source: base.source }, {
    readBinding, tracked: true, anchors: { get: () => assert.fail("empty plan loaded anchors") },
  });
  assert.equal(result.accepted, true);
  assert.deepEqual(result.snapshots, [base]);
  assert.equal(doc.opCount(), base.revision);
});

test("inserts with carriage returns are rejected before the source can change", () => {
  const { doc, base, plan, readSnapshot, readBinding } = fixture();
  for (const insert of ["\r", "\r\n"]) {
    const intent = { ...plan, source: `${insert}${base.source}`, changes: [{ from: 0, to: 0, expected: "", insert }] };
    assert.equal(validateEditPlan(intent, base), null);
    assert.equal(submitEditTransaction(intent, { readBinding }).accepted, false);
  }
  assert.equal(doc.opCount(), base.revision);
  assert.equal(readSnapshot().source, base.source);
});

test("changed source needs a newer revision and a failed acknowledgment reports a committed edit", () => {
  const { doc, base, plan, readSnapshot } = fixture();
  const unchanged = { ...plan, changes: [], source: base.source };
  assert.equal(acknowledgeEditPlan(unchanged, base), base);

  const result = submitEditTransaction(plan, {
    readBinding: id => readEditBinding(doc, id, base.file.path, base.revision),
  });
  assert.deepEqual(result, { accepted: false, reason: "result-mismatch", committed: true });
  assert.equal(readSnapshot().source, plan.source);
  assert.ok(readSnapshot().revision > base.revision);
});

test("an insertion with an anchor index requires its move memory before the source changes", () => {
  const { doc, base, plan, readSnapshot, readBinding } = fixture();
  const anchors = new AnchorIndex(doc);
  const cached = anchors.get("f");
  const result = submitEditTransaction({ ...plan, source: `${base.source}!`, changes: [
    { from: base.source.length, to: base.source.length, expected: "", insert: "!" },
  ] }, { readBinding, anchors });
  assert.equal(result.accepted, false);
  assert.equal(doc.opCount(), base.revision);
  assert.equal(readSnapshot().source, base.source);
  assert.equal(anchors.get("f"), cached);
  assert.equal(anchors.get("f").text, base.source);
});

test("headless submission refreshes a stale anchor cache before recording edits", () => {
  const { text, base, plan, readSnapshot, readBinding } = fixture();
  const anchors = new AnchorIndex(base.file.doc);
  anchors.load("f");
  text.insert(0, "prefix ");
  base.file.doc.commit();
  const live = readSnapshot();
  assert.equal(anchors.get("f").text, base.source);

  const intent = { ...plan, baseSource: live.source, baseRevision: live.revision,
    source: `${live.source}!`, changes: [{ from: live.source.length, to: live.source.length, expected: "", insert: "!" }] };
  const result = submitEditTransaction(intent, { readBinding, anchors, anchorMemory: new MoveMemory() });
  assert.equal(result.accepted, true);
  assert.equal(anchors.get("f").text, intent.source);
});

test("selection endpoints must be valid UTF-16 offsets in the planned result", () => {
  const { doc, base, plan, readSnapshot, readBinding } = fixture();
  for (const selection of [{ anchor: 1.5, head: 0 }, { anchor: 1, head: -1 }, { anchor: 5, head: 0 }]) {
    assert.equal(submitEditTransaction(plan, { readBinding, selection }).accepted, false);
  }
  const empty = { ...plan, changes: [], source: base.source };
  assert.equal(submitEditTransaction(empty, { readBinding, selection: { anchor: 2, head: 2 } }).accepted, false);
  assert.equal(submitEditTransaction(empty, { readBinding, selection: { anchor: 3, head: 1 } }).accepted, true);
  assert.equal(doc.opCount(), base.revision);
  assert.equal(readSnapshot().source, base.source);
});

test("a visual isolation boundary also covers the next edit and closes on a failed dispatch", () => {
  const events = [];
  const manager = { groupStart: () => events.push("start"), groupEnd: () => events.push("end") };
  const groups = createEditTransactionGroups(manager);
  groups.run(true, () => events.push("first"));
  groups.run(false, () => events.push("second"));
  groups.run(false, () => events.push("third"));
  groups.isolateNext();
  assert.throws(() => groups.run(false, () => { throw new Error("dispatch"); }), /dispatch/);
  assert.deepEqual(events, ["start", "first", "end", "start", "second", "end", "third", "start", "end"]);
});

function batchFixture(withAnchors = false) {
  const { doc, files, text } = fixture();
  const other = files.setContainer("g", new LoroText());
  other.insert(0, "second");
  doc.commit();
  if (withAnchors) {
    assert.equal(createAnchor(doc, "f", "first-comment", 1, 3, { exact: "😀", prefix: "a", suffix: "bc" }), true);
    assert.equal(createAnchor(doc, "g", "second-comment", 0, 6, { exact: "second", prefix: "", suffix: "" }), true);
    doc.commit();
  }
  const revisions = new Map([["f", 1], ["g", 1]]);
  const readBinding = fileId => readEditBinding(doc, fileId, `${fileId}.md`, revisions.get(fileId));
  const readSnapshot = fileId => readBinding(fileId)?.snapshot ?? null;
  const plans = [
    planSourceEdits(readSnapshot("f"), [{ from: 1, to: 3, expected: "😀", insert: "é" }]),
    planSourceEdits(readSnapshot("g"), [{ from: 0, to: 6, expected: "second", insert: "other" }]),
  ];
  assert.ok(plans.every(Boolean));
  const history = createEditHistory(doc, { mergeInterval: 0 });
  doc.subscribe(({ events }) => {
    for (const [fileId, container] of [["f", text], ["g", other]]) {
      if (events.some(event => event.target === container.id && event.diff.type === "text")) {
        revisions.set(fileId, revisions.get(fileId) + 1);
      }
    }
  });
  const options = { readBinding, history };
  return { doc, text, other, plans, revisions, options, history };
}

test("a stale second plan or duplicate file rejects the entire batch before opening an undo group", () => {
  const { doc, text, other, plans, revisions, options, history } = batchFixture();
  let groups = 0;
  options.history = {
    ...history,
    runBatch: write => {
      groups++;
      return history.runBatch(write);
    },
  };
  revisions.set("g", 2);
  const before = doc.opCount();
  try {
    assert.equal(submitEditBatch(plans, options).accepted, false);
    assert.equal(submitEditBatch([plans[0], plans[0]], options).accepted, false);
    assert.equal(groups, 0);
    assert.equal(history.canUndo(), false);
    assert.equal(doc.opCount(), before);
    assert.deepEqual([text.toString(), other.toString()], ["a😀bc", "second"]);
  } finally { history.destroy(); }
});

test("a tracked batch commits both files with one undo and redo step", async () => {
  const { doc, text, other, plans, options, history } = batchFixture(true);
  const selection = { anchor: 3, head: 1 };
  const sources = () => [text.toString(), other.toString()];
  const changedFiles = () => [...new Set(listChanges(doc).map(change => change.file))].sort();
  const anchors = new AnchorIndex(doc);
  const anchorMemory = new MoveMemory();
  try {
    assert.equal(history.canUndo(), false);
    anchors.load("f");
    anchors.load("g");
    const result = submitEditBatch(plans, {
      ...options, selection, anchors, anchorMemory, tracked: true, me: { who: "test", author: "Test" },
    });
    assert.equal(result.accepted, true);
    assert.deepEqual(result.snapshots, [options.readBinding("f").snapshot, options.readBinding("g").snapshot]);
    assert.deepEqual(result.selection, selection);
    assert.deepEqual(sources(), ["aébc", "other"]);
    assert.deepEqual(changedFiles(), ["f", "g"]);

    assert.equal(history.undo(), true);
    await Promise.resolve();
    assert.deepEqual(sources(), ["a😀bc", "second"]);
    assert.deepEqual(changedFiles(), []);
    assert.equal(history.canUndo(), false);

    assert.equal(history.redo(), true);
    await Promise.resolve();
    assert.deepEqual(sources(), ["aébc", "other"]);
    assert.deepEqual(changedFiles(), ["f", "g"]);
    assert.equal(history.canRedo(), false);
  } finally { history.destroy(); }
});

test("a failure starting the second write leaves the first write in one undo step", t => {
  const { doc, text, other, plans, options, history } = batchFixture();
  const sources = () => [text.toString(), other.toString()];
  const failure = new Error("second write");
  const log = t.mock.method(console, "error", () => {});
  const observed = [];
  const unsubscribe = doc.subscribe(({ events }) => {
    if (events.some(event => event.diff.type === "text")) observed.push(sources());
  });
  let writes = 0;
  try {
    const result = submitEditBatch(plans, {
      ...options,
      history: {
        ...history,
        beforeLocalEdit() {
          if (++writes === 2) throw failure;
        },
      },
    });
    assert.deepEqual(observed, [["aébc", "second"]]);
    assert.equal(result.accepted, false);
    assert.equal(result.committed, true);
    assert.equal(log.mock.calls[0]?.arguments[1], failure);
    assert.equal(history.undo(), true);
    assert.deepEqual(sources(), ["a😀bc", "second"]);
    assert.equal(history.canUndo(), false);
  } finally {
    unsubscribe();
    history.destroy();
  }
});

test("an untracked edit shifts a pending insertion, then removes it when the edit overlaps it", () => {
  const { doc, readSnapshot, readBinding } = fixture();
  const edit = (from, to, insert, options = {}) => {
    const base = readSnapshot();
    const plan = planSourceEdits(base, [{ from, to, insert, expected: base.source.slice(from, to) }]);
    assert.equal(submitEditTransaction(plan, { readBinding, ...options }).accepted, true);
  };

  edit(5, 5, "!", { tracked: true, me: { who: "test", author: "Test" } });
  const [pending] = listChanges(doc);
  assert.equal(pending.inserted, "!");
  assert.equal(pending.from, 5);

  edit(0, 0, "é");
  const [shifted] = listChanges(doc);
  assert.equal(shifted.id, pending.id);
  assert.equal(shifted.inserted, "!");
  assert.equal(shifted.from, 6);

  edit(6, 7, "");
  assert.deepEqual(listChanges(doc), []);
  assert.equal(readSnapshot().source, "éa😀bc");
});

test("insertions at the same offset preserve their input order", () => {
  const { base, readBinding } = fixture();
  const plan = planSourceEdits(base, [
    { from: 3, to: 3, insert: "X", expected: "" },
    { from: 3, to: 3, insert: "Y", expected: "" },
  ]);
  assert.equal(plan.source, "a😀XYbc");
  const result = submitEditTransaction(plan, { readBinding });
  assert.equal(result.accepted, true);
  assert.equal(result.snapshots[0].source, "a😀XYbc");
});

test("adjacent edits produce a single tracked replacement", () => {
  const { doc, readSnapshot, readBinding } = fixture();
  const plan = planSourceEdits(readSnapshot(), [
    { from: 3, to: 4, insert: "東", expected: "b" },
    { from: 1, to: 3, insert: "🚀", expected: "😀" },
    { from: 4, to: 4, insert: "", expected: "" },
  ]);
  const result = submitEditTransaction(plan, { readBinding, tracked: true, me: { who: "test", author: "Test" } });
  assert.equal(result.accepted, true);
  assert.deepEqual(listChanges(doc).map(change => change.inserted), ["🚀東"]);
  assert.equal(readSnapshot().source, "a🚀東c");
});

test("invalid selections, stale plans and missing history leave the batch state intact", () => {
  const { doc, plans, revisions, options, history } = batchFixture(true);
  const before = doc.toJSON();
  const revision = doc.opCount();
  try {
    for (const [batch, overrides, reason] of [
      [plans, { selection: { anchor: 5, head: 0 } }, "invalid-selection"],
      [[], { selection: { anchor: 0, head: 0 } }, "invalid-selection"],
      [plans, { history: undefined }, "missing-history"],
      [plans, { tracked: true }, "missing-author"],
    ]) {
      assert.deepEqual(submitEditBatch(batch, { ...options, ...overrides }), {
        accepted: false, reason,
      });
    }
    revisions.set("g", 2);
    assert.deepEqual(submitEditBatch(plans, options), {
      accepted: false, reason: "stale-or-invalid-plan",
    });
    assert.deepEqual(doc.toJSON(), before);
    assert.equal(doc.opCount(), revision);
    assert.equal(history.canUndo(), false);
  } finally { history.destroy(); }
});

test("seeded Unicode splices agree with an independent code point model", () => {
  const { readSnapshot, readBinding } = fixture();
  const alphabet = ["a", "é", "\u0301", "東", "\n", "😀", "𐐷", "\u200d"];
  let seed = 8675309;
  const pick = limit => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 2 ** 32 * limit);
  };
  let model = Array.from(readSnapshot().source);
  for (let round = 0; round < 100; round++) {
    const base = readSnapshot();
    const context = `round ${round}`;
    const edits = [];
    const replacements = [];
    for (let start = 0; start <= model.length && edits.length < 4;) {
      start += pick(4);
      if (start > model.length) break;
      const end = Math.min(start + pick(4), model.length);
      const replacement = Array.from({ length: pick(4) }, () => alphabet[pick(alphabet.length)]);
      const from = model.slice(0, start).join("").length;
      const expected = model.slice(start, end).join("");
      edits.push({ from, to: from + expected.length, insert: replacement.join(""), expected });
      replacements.push({ start, end, replacement });
      start = Math.max(start + 1, end);
    }
    for (const { start, end, replacement } of replacements.reverse()) {
      model.splice(start, end - start, ...replacement);
    }

    const expectedSource = model.join("");
    const plan = planSourceEdits(base, edits.reverse());
    assert.equal(plan?.source, expectedSource, context);
    const result = submitEditTransaction(plan, { readBinding });
    assert.equal(result.accepted, true, context);
    assert.equal(result.snapshots[0].source, expectedSource, context);
    assert.deepEqual(result.snapshots, [readSnapshot()], context);
    if (expectedSource !== base.source) {
      const committed = readSnapshot();
      assert.deepEqual(submitEditTransaction(plan, { readBinding }), {
        accepted: false, reason: "stale-or-invalid-plan",
      }, context);
      assert.deepEqual(readSnapshot(), committed, context);
    }
  }
});
