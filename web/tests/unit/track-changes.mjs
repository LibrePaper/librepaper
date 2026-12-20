// The tracked-change planner and its Loro records.
//
// The shared fixtures pin the planner; the Rust port runs the same file. The
// Loro tests pin what the planner cannot: that cursors resolve back to the
// planned offsets, that a decision restores the right text in any order, that
// a remote peer typing beside a pending insertion does not grow it, that nested
// deletions come back in every order, that records of the earlier model are
// read in place, convert when touched and then decide in any order, that a
// empty record is marked, then rests, before prune drops it, that a stale cursor
// is marked first and healed once the mark has rested, that a fragment whose
// change is gone is read as a change of its own, and that two sessions of one
// author converge. The seeded fuzzers at the end check random histories
// against their oracles, and two peers editing at once must converge.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Cursor, LoroDoc, LoroMap, LoroText } from "loro-crdt";
import {
  CHANGES,
  PRUNE_ORIGIN,
  accept,
  adoptResolved,
  listChanges,
  planEditBatches,
  planEdits,
  plannedWrite,
  prune,
  recordEdits,
  reject,
  rejectMany,
  rejectRestoring,
  resolveChanges,
  resolveFile,
  resolveFileCached,
  shiftResolved,
  trackedSplice,
  trackedSplices,
  untrackedSplice,
  writePlanned,
  writtenState,
} from "../../src/lib/track-changes.js";
import { planEditsReference } from "../helpers/plan-edits-reference.mjs";

const fixtures = JSON.parse(
  readFileSync(new URL("../fixtures/track-changes.json", import.meta.url), "utf8"),
);

const ME = { who: "me", author: "Me" };
const BOB = { who: "bob", author: "Bob" };
const ALICE = { who: "alice", author: "Alice" };

// Stage 6a: CodeMirror's extracted transactions must preserve the established
// per-transaction decisions. Exercise every shared fixture as a sequence of
// transactions, including its seeded roles, tracked/untracked mode, and the
// fixture's insertion, deletion, or replacement (suggestion) behavior.
for (const f of fixtures) {
  const source = {
    changes: f.state.changes.map((c) => ({ ...c, author: c.who, run: null, at: 1 })),
    gaps: f.state.gaps.map((g, i) => ({ ...g, id: `gap-${i}` })),
  };
  const batches = [];
  let before = f.before;
  for (const edit of [...f.edits].reverse()) {
    batches.push({ before, edits: [edit] });
    before = applyEdits(before, [edit]);
  }
  assert.equal(before, f.after, `${f.name}: transaction text`);

  // Use both the fixture author and a different author to catch role-sensitive
  // decisions (for example, absorbing one's own insertion versus suggesting a
  // change to somebody else's insertion).
  for (const me of [f.me, f.me.who === ME.who ? BOB : ME]) {
    for (const untracked of [Boolean(f.untracked), !Boolean(f.untracked)]) {
      let id = 0;
      const opts = { now: 10, untracked, mintId: () => `fixture-${++id}` };
      let expected = source;
      const touched = new Set();
      for (const batch of batches) {
        const next = planEdits(batch.before, expected, batch.edits, me, opts);
        for (const item of [...next.changes, ...next.gaps]) if (item.state !== "kept") touched.add(item.id);
        expected = {
          changes: next.changes.filter((item) => item.state !== "removed"),
          gaps: next.gaps.filter((item) => item.state !== "removed"),
        };
      }
      id = 0;
      const actual = planEditBatches(source, batches, me, opts);
      assert.deepEqual(actual.state, expected, `${f.name}: role ${me.who}, untracked ${untracked}`);
      assert.deepEqual([...actual.touched].sort(), [...touched].sort(), `${f.name}: touched records`);
      assert.equal(actual.batches, batches.length, `${f.name}: transaction count`);
      assert.equal(actual.batchEdits, batches.length === 1 ? batches[0].edits : null, `${f.name}: single-batch edits`);
    }
  }
}

const byPlace = (a, b) => a.from - b.from || a.to - b.to || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const byAt = (a, b) => a.at - b.at;
const byJson = (a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);

function applyEdits(text, edits) {
  let out = text;
  let adj = 0;
  for (const e of edits) {
    out = out.slice(0, e.from + adj) + e.insert + out.slice(e.to + adj);
    adj += e.insert.length - (e.to - e.from);
  }
  return out;
}

// The generator the fuzz scripts were checked with, so a failing seed replays
// the same case.
function random(seed) {
  let state = seed;
  const rnd = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  const pick = (n) => Math.floor(rnd() * n);
  const shuffle = (xs) => {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) {
      const j = pick(i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  return { rnd, pick, shuffle };
}

// ---------------------------------------------------------------------------
// Fixtures through the planner

for (const f of fixtures) {
  assert.equal(applyEdits(f.before, f.edits), f.after, `${f.name}: after text`);
  let n = 0;
  const state = {
    changes: f.state.changes.map((c) => ({ ...c, author: c.who, run: null, at: 1 })),
    gaps: f.state.gaps.map((g, i) => ({ ...g, id: "gap-" + i })),
  };
  const planned = planEdits(f.before, state, f.edits, f.me, { now: 2, mintId: () => "new-" + ++n, untracked: Boolean(f.untracked) });
  // A foreign span the edit emptied stays in the planner's output with
  // emptied set. It holds no text, so the fixture does not describe it.
  const changes = planned.changes.filter((c) => c.state !== "removed" && !c.emptied).sort(byPlace);
  const gaps = planned.gaps.filter((g) => g.state !== "removed").sort(byAt);
  assert.deepEqual(
    changes.map(({ id, who, from, to }) => ({ id, who, from, to })),
    f.expect.changes.slice().sort(byPlace),
    f.name,
  );
  assert.deepEqual(
    gaps.map(({ at, fragments }) => ({ at, fragments })),
    f.expect.gaps.slice().sort(byAt),
    f.name,
  );
}

// Unchanged records are kept, edited ones are set, dropped ones are removed.
{
  const state = {
    changes: [
      { id: "a", who: "me", author: "Me", run: null, at: 1, from: 2, to: 4 },
      { id: "b", who: "bob", author: "Bob", run: null, at: 1, from: 10, to: 12 },
    ],
    gaps: [],
  };
  const planned = planEdits("0123456789abcdef", state, [{ from: 4, to: 4, insert: "Z" }], ME, {
    now: 5,
    mintId: () => "new-1",
  });
  const states = Object.fromEntries(planned.changes.map((c) => [c.id, c.state]));
  assert.deepEqual(states, { a: "set", b: "kept" });
  assert.equal(planned.changes.find((c) => c.id === "a").at, 5);
  // A span deleted whole, the author's own included, stays as an emptied record.
  const gone = planEdits(
    "abXYcd",
    { changes: [{ id: "a", who: "me", author: "Me", run: null, at: 1, from: 2, to: 4 }], gaps: [] },
    [{ from: 2, to: 4, insert: "" }],
    ME,
    { now: 5, mintId: () => "new-1" },
  );
  assert.deepEqual(gone.changes.map((c) => [c.id, c.state, Boolean(c.emptied)]), [["a", "kept", true]]);
  // Two own spans touching one edit: the first takes the edit and is set.
  // The second is handled like any other span. Here the edit deleted it
  // whole, so it is kept and emptied at the end of the first's span.
  const merged = planEdits(
    "aXbcYdef",
    {
      changes: [
        { id: "x", who: "me", author: "Me", run: null, at: 1, from: 1, to: 2 },
        { id: "y", who: "me", author: "Me", run: null, at: 1, from: 4, to: 5 },
      ],
      gaps: [],
    },
    [{ from: 1, to: 5, insert: "Z" }],
    ME,
    { now: 5, mintId: () => "new-2" },
  );
  const absorbed = merged.changes.find((c) => c.id === "y");
  assert.deepEqual([absorbed.state, Boolean(absorbed.emptied), absorbed.from, absorbed.to], ["kept", true, 2, 2]);
  assert.equal(merged.changes.find((c) => c.id === "x").state, "set");
  assert.equal(merged.changes.some((c) => c.state === "removed"), false);
  // The run tag lands on new changes.
  const tagged = planEdits("", { changes: [], gaps: [] }, [{ from: 0, to: 0, insert: "x" }], ME, {
    run: "pass-1",
    now: 5,
    mintId: () => "new-1",
  });
  assert.equal(tagged.changes[0].run, "pass-1");
}

// ---------------------------------------------------------------------------
// Loro helpers

function makeDoc(text, peer) {
  const doc = new LoroDoc();
  if (peer !== undefined) doc.setPeerId(peer);
  const body = doc.getMap("files").setContainer("f1", new LoroText());
  if (text) body.insert(0, text);
  doc.commit();
  return doc;
}

function textOf(doc) {
  return doc.getMap("files").get("f1").toString();
}

function track(doc, from, to, insert, me = ME, opts) {
  const ids = trackedSplice(doc, "f1", from, to, insert, me, opts);
  doc.commit();
  return ids;
}

// A tracked replacement must not follow a replaced text container.
{
  const doc = makeDoc("abcde");
  const [id] = track(doc, 1, 3, "X");
  const original = resolveFile(doc, "f1");
  assert.equal(original.changes.length, 1);
  assert.equal(original.gaps.length, 1);

  const replacement = doc.getMap("files").setContainer("f1", new LoroText());
  replacement.insert(0, "ABCDE");
  doc.commit();

  assert.deepEqual(resolveFile(doc, "f1"), { changes: [], gaps: [], orphans: [] });
  reject(doc, id);
  assert.equal(replacement.toString(), "ABCDE");
}

// Writes a record as a map container with the given fields, one key at a time,
// the way a peer writes it.
function putRecord(doc, id, fields) {
  const record = doc.getMap(CHANGES).setContainer(id, new LoroMap());
  for (const [key, value] of Object.entries(fields)) record.set(key, value);
  return record;
}

// Writes a copy of a record under another id, with some fields replaced.
function copyRecord(doc, from, to, overrides) {
  const source = doc.getMap(CHANGES).get(from);
  const fields = Object.fromEntries([...source.keys()].map((key) => [key, source.get(key)]));
  return putRecord(doc, to, { ...fields, ...overrides });
}

// Two copies of one document exchange their updates both ways.
function syncBoth(a, b) {
  a.import(b.export({ mode: "update", from: a.oplogVersion() }));
  b.import(a.export({ mode: "update", from: b.oplogVersion() }));
}

// The rows of the file, sorted, with the fields that identify them.
const rowsOf = (doc) =>
  resolveChanges(doc, "f1")
    .map(({ id, who, from, to, deleted }) => ({ id, who, from, to, deleted }))
    .sort(byJson);

// How many records are still plain values, the earlier model.
const plainCount = (doc) => [...doc.getMap(CHANGES).entries()].filter(([, v]) => !(v instanceof LoroMap)).length;

// ---------------------------------------------------------------------------
// recordEdits then resolveChanges agrees with the fixtures

// The deleted text a fixture gives one change: its fragments in document order.
const fixtureDeleted = (f, id) =>
  f.expect.gaps
    .slice()
    .sort(byAt)
    .flatMap((g) => g.fragments)
    .filter((x) => x.change === id)
    .map((x) => x.text)
    .join("");

for (const f of fixtures.filter((x) => x.state.changes.length === 0 && x.state.gaps.length === 0)) {
  const doc = makeDoc(f.before);
  const batchDoc = makeDoc(f.before);
  const snapshot = resolveFileCached(batchDoc, "f1");
  const texts = [doc, batchDoc].map((source) => source.getMap("files").get("f1"));
  for (const text of texts) {
    let adj = 0;
    for (const e of f.edits) {
      if (e.to > e.from) text.delete(e.from + adj, e.to - e.from);
      if (e.insert) text.insert(e.from + adj, e.insert);
      adj += e.insert.length - (e.to - e.from);
    }
    assert.equal(text.toString(), f.after, f.name);
  }
  recordEdits(doc, "f1", f.before, { changes: [], gaps: [] }, f.edits, f.me, { now: 3 });
  doc.commit();

  const batches = [{ before: f.before, edits: f.edits }];
  const plannedBatches = planEditBatches(snapshot, batches, f.me, {
    run: null,
    untracked: false,
    now: 3,
    mintId: () => crypto.randomUUID(),
  });
  if (plannedBatches.touched.size) {
    const planned = plannedWrite(snapshot, plannedBatches.state, plannedBatches.touched);
    const written = writePlanned(batchDoc, "f1", planned);
    const adopted = writtenState(batchDoc, planned, written, snapshot, plannedBatches.batchEdits);
    if (adopted) adoptResolved(batchDoc, "f1", adopted);
  }
  batchDoc.commit();
  const imported = new LoroDoc();
  imported.import(batchDoc.export({ mode: "snapshot" }));
  assert.equal(textOf(imported), f.after, f.name);

  const expected = f.expect.changes
    .map((c) => ({ who: c.who, from: c.from, to: c.to, deleted: fixtureDeleted(f, c.id) }))
    .sort(byJson);
  for (const [label, source] of [["recordEdits", doc], ["imported batch", imported]]) {
    const rows = resolveChanges(source, "f1")
      .map(({ who, from, to, deleted }) => ({ who, from, to, deleted }))
      .sort(byJson);
    assert.deepEqual(rows, expected, `round trip (${label}): ${f.name}`);
  }
}

// Typing character by character stays one change.
{
  const doc = makeDoc("hello world");
  track(doc, 5, 5, "A");
  track(doc, 6, 6, "B");
  track(doc, 7, 7, "C");
  const list = resolveChanges(doc, "f1");
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].from, list[0].to, list[0].deleted], [5, 8, ""]);
  assert.equal(textOf(doc), "helloABC world");
}

// A replacement's row has its span and its deleted text.
{
  const doc = makeDoc("abcd");
  track(doc, 1, 3, "Z");
  assert.deepEqual(
    resolveChanges(doc, "f1").map(({ from, to, deleted }) => ({ from, to, deleted })),
    [{ from: 1, to: 2, deleted: "bc" }],
  );
}

// listChanges carries the inserted text across files.
{
  const doc = makeDoc("hello world");
  doc.getMap("files").setContainer("f2", new LoroText()).insert(0, "second");
  doc.commit();
  track(doc, 0, 5, "howdy");
  trackedSplice(doc, "f2", 6, 6, "!", ME);
  doc.commit();
  const all = listChanges(doc);
  assert.equal(all.length, 2);
  const first = all.find((c) => c.file === "f1");
  assert.deepEqual([first.inserted, first.deleted], ["howdy", "hello"]);
  const second = all.find((c) => c.file === "f2");
  assert.deepEqual([second.inserted, second.deleted], ["!", ""]);
  assert.equal(resolveChanges(doc, "f1").length, 1);
}

// ---------------------------------------------------------------------------
// An emoji typed in the browser (Kata nef2)
//
// An ASCII insertion of two units at 4 in "café ☕ naïve" records [4, 6]. The same
// insertion of one emoji, which is two UTF-16 units too, was seen to leave no
// change behind. Three stages, each checked on its own so that one failure
// names the layer: the pure planner, the records writePlanned writes, and
// the offsets those records resolve to.
{
  const original = "café ☕ naïve";
  const inserts = [
    ["a control of two ASCII units", "XY"],
    ["one emoji", "😀"],
  ];
  for (const [label, insert] of inserts) {
    const planned = planEdits(original, { changes: [], gaps: [] }, [{ from: 4, to: 4, insert }], ME, { now: 1, mintId: () => "new-1" });
    const plannedSpans = planned.changes.filter((c) => c.state !== "removed").map(({ id, from, to }) => ({ id, from, to }));

    const doc = makeDoc(original);
    const ids = track(doc, 4, 4, insert);
    const records = ids.map((id) => {
      const record = doc.getMap(CHANGES).get(id);
      const at = (key) => {
        const bytes = record?.get(key);
        return bytes instanceof Uint8Array ? doc.getCursorPos(Cursor.decode(bytes)).offset : null;
      };
      return { id, start: at("start"), end: at("end") };
    });
    const resolved = resolveFile(doc, "f1").changes.map(({ id, from, to }) => ({ id, from, to }));
    const report = `${label}: text ${JSON.stringify(textOf(doc))}\n  planner: ${JSON.stringify(plannedSpans)}\n  written ids: ${JSON.stringify(ids)}, cursors it stored: ${JSON.stringify(records)}\n  resolveFile: ${JSON.stringify(resolved)}`;

    assert.deepEqual(plannedSpans, [{ id: "new-1", from: 4, to: 4 + insert.length }], `planner layer wrong\n${report}`);
    assert.equal(ids.length, 1, `writePlanned wrote no change record\n${report}`);
    assert.equal(textOf(doc), "café" + insert + " ☕ naïve", `text wrong\n${report}`);
    assert.deepEqual(
      resolved.map(({ from, to }) => ({ from, to })),
      [{ from: 4, to: 4 + insert.length }],
      `cursor layer wrong (the planner was right if its line above shows the span)\n${report}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Decisions

// Accept keeps the text and drops the record.
{
  const doc = makeDoc("abcd");
  const [id] = track(doc, 1, 3, "Z");
  assert.equal(textOf(doc), "aZd");
  assert.equal(accept(doc, id), true);
  assert.equal(textOf(doc), "aZd");
  assert.equal(doc.getMap(CHANGES).get(id), undefined);
  assert.equal(accept(doc, id), false);
  assert.equal(reject(doc, id), false);
}

// Reject restores a replacement, an insertion and a pure deletion.
for (const [original, from, to, insert] of [
  ["abcd", 1, 3, "Z"],
  ["ab", 1, 1, "XY"],
  ["abcd", 1, 3, ""],
  ["a😀b", 1, 3, "Q"],
]) {
  const doc = makeDoc(original);
  const [id] = track(doc, from, to, insert);
  assert.notEqual(textOf(doc), original);
  assert.equal(reject(doc, id), true);
  assert.equal(textOf(doc), original, `reject ${original} ${from} ${to} ${insert}`);
  assert.equal(resolveChanges(doc, "f1").length, 0);
}

// Two changes decided in either order.
for (const order of [0, 1]) {
  const doc = makeDoc("one two three");
  const [a] = track(doc, 0, 3, "1");
  const [b] = track(doc, 6, 11, "3");
  assert.equal(textOf(doc), "1 two 3");
  const ids = order === 0 ? [a, b] : [b, a];
  for (const id of ids) assert.equal(reject(doc, id), true);
  assert.equal(textOf(doc), "one two three");
  assert.equal(resolveChanges(doc, "f1").length, 0);
}
{
  const doc = makeDoc("one two three");
  const [a] = track(doc, 0, 3, "1");
  const [b] = track(doc, 6, 11, "3");
  accept(doc, a);
  reject(doc, b);
  assert.equal(textOf(doc), "1 two three");
}

// Rejecting another author's change works the same.
{
  const doc = makeDoc("abcd");
  const [id] = track(doc, 1, 3, "Z", BOB);
  assert.equal(resolveChanges(doc, "f1")[0].who, "bob");
  reject(doc, id);
  assert.equal(textOf(doc), "abcd");
}

// rejectMany rejects several changes in one commit, in either order.
for (const bobFirst of [true, false]) {
  const doc = makeDoc("abcde");
  const [a] = track(doc, 2, 3, "", ME);
  const b = track(doc, 1, 3, "Z", BOB).find((id) => id !== a);
  assert.equal(textOf(doc), "aZe");
  assert.equal(rejectMany(doc, bobFirst ? [b, a] : [a, b]), 2);
  assert.equal(textOf(doc), "abcde", `rejectMany: bobFirst=${bobFirst}`);
  assert.equal(resolveChanges(doc, "f1").length, 0);
}

// Rejecting one change leaves the other's text and its record in place.
{
  const doc = makeDoc("abcde");
  const [a] = track(doc, 2, 3, "", ME);
  track(doc, 1, 3, "Z", BOB);
  assert.equal(rejectMany(doc, [a]), 1);
  assert.equal(textOf(doc), "acZe");
  assert.equal(resolveChanges(doc, "f1").length, 1);
  assert.equal(rejectMany(doc, ["missing"]), 0);
}

// ---------------------------------------------------------------------------
// A remote peer typing beside a pending insertion does not grow it

{
  const a = makeDoc("hello world", 1);
  track(a, 5, 5, "XY");
  const b = new LoroDoc();
  b.setPeerId(2);
  b.import(a.export({ mode: "snapshot" }));
  const bt = b.getMap("files").get("f1");
  bt.insert(5, "a");
  bt.insert(8, "b");
  b.commit();
  assert.equal(bt.toString(), "helloaXYb world");
  a.import(b.export({ mode: "update" }));
  assert.equal(textOf(a), "helloaXYb world");
  const list = resolveChanges(a, "f1");
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].from, list[0].to], [6, 8]);
  // The record syncs too.
  assert.equal(resolveChanges(b, "f1").length, 1);
  assert.equal(reject(b, list[0].id), true);
  assert.equal(textOf(b), "helloab world");
}

// A peer deletes the last character of a pending insertion. The span still
// resolves to the text left, and prune keeps the record as it is.
{
  const a = makeDoc("hello world", 1);
  track(a, 5, 5, "XYZ");
  const b = new LoroDoc();
  b.setPeerId(2);
  b.import(a.export({ mode: "snapshot" }));
  b.getMap("files").get("f1").delete(7, 1);
  b.commit();
  a.import(b.export({ mode: "update" }));
  assert.equal(textOf(a), "helloXY world");
  const list = resolveChanges(a, "f1");
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].from, list[0].to], [5, 7]);
  assert.equal(prune(a), 0);
  a.commit();
  assert.deepEqual(resolveChanges(a, "f1").map((c) => [c.from, c.to]), [[5, 7]]);
}

// ---------------------------------------------------------------------------
// prune

{
  const doc = makeDoc("abcd");
  const [keep] = track(doc, 1, 2, "Z");
  const map = doc.getMap(CHANGES);
  // Empty: a change with no insertion and no fragment, and nothing recent.
  const text = doc.getMap("files").get("f1");
  putRecord(doc, "empty", { kind: "change", file: "f1", who: "me", author: "Me", run: null, at: 0, start: text.getCursor(0, -1).encode(), end: null });
  // Orphaned: the file is gone, and the record has rested.
  copyRecord(doc, keep, "orphan", { file: "missing", at: 0 });
  doc.commit();
  assert.equal(resolveChanges(doc, "f1").length, 1);
  assert.equal(listChanges(doc).length, 1);
  // The orphan goes at once. The empty record is only marked: it has not rested.
  assert.equal(prune(doc), 1);
  doc.commit();
  assert.equal(map.size, 3);
  assert.equal(typeof map.get("empty").get("emptied"), "number");
  map.get("empty").set("emptied", 0);
  doc.commit();
  assert.equal(prune(doc), 1);
  doc.commit();
  // The change and its fragment are left.
  assert.equal(map.size, 2);
  assert.notEqual(map.get(keep), undefined);
  assert.equal(prune(doc), 0);
}

// Accept and reject drop an orphan, and its gap once prune has run, without
// touching text.
for (const decide of [accept, reject]) {
  const doc = makeDoc("abcd");
  const [id] = track(doc, 1, 2, "Z");
  const map = doc.getMap(CHANGES);
  for (const [, value] of [...map.entries()]) value.set("file", "missing");
  doc.commit();
  assert.equal(decide(doc, id), true);
  assert.equal(textOf(doc), "aZcd");
  assert.equal(map.get(id), undefined);
  prune(doc);
  doc.commit();
  assert.equal(map.size, 0);
}

// prune reads a record of the earlier model in place: the row is there, the
// plain record stays plain, and nothing is dropped.
{
  const doc = makeDoc("abcd");
  const text = doc.getMap("files").get("f1");
  text.delete(1, 2);
  text.insert(1, "Z");
  doc.getMap(CHANGES).set("old", {
    file: "f1",
    author: "Me",
    who: "me",
    at: 1,
    run: null,
    start: text.getCursor(1, -1).encode(),
    end: text.getCursor(1, 1).encode(),
    deleted: "b",
  });
  doc.commit();
  const row = { id: "old", who: "me", from: 1, to: 2, deleted: "b" };
  assert.deepEqual(rowsOf(doc), [row]);
  assert.equal(prune(doc), 0);
  doc.commit();
  assert.equal(plainCount(doc), 1);
  assert.deepEqual(rowsOf(doc), [row]);
}

// A change emptied by another author's deletion leaves the rows at once but
// stays in the map until prune has seen it empty for a while: the first prune
// marks it and keeps it, and one marked long enough ago is dropped.
{
  const doc = makeDoc("abcd");
  const [alice] = track(doc, 2, 2, "XY", ALICE);
  track(doc, 2, 4, "", BOB);
  assert.equal(textOf(doc), "abcd");
  assert.equal(resolveChanges(doc, "f1").length, 0);
  assert.notEqual(doc.getMap(CHANGES).get(alice), undefined);
  assert.equal(prune(doc), 0);
  doc.commit();
  assert.notEqual(doc.getMap(CHANGES).get(alice), undefined);
  doc.getMap(CHANGES).get(alice).set("emptied", 0);
  doc.commit();
  assert.equal(prune(doc), 1);
  doc.commit();
  assert.equal(doc.getMap(CHANGES).get(alice), undefined);
}

// Settling: the first prune that sees a record empty marks it, and a later prune
// drops it once the mark is older than a minute. A record found live again
// loses its mark.
{
  const doc = makeDoc("abcd");
  const [alice] = track(doc, 2, 2, "XY", ALICE);
  track(doc, 2, 4, "", BOB);
  const map = doc.getMap(CHANGES);
  assert.equal(prune(doc), 0);
  doc.commit();
  assert.equal(typeof map.get(alice).get("emptied"), "number");
  map.get(alice).set("emptied", 0);
  doc.commit();
  assert.equal(prune(doc), 1);
  doc.commit();
  assert.equal(map.get(alice), undefined);
  const [live] = track(doc, 1, 1, "Q", ME);
  map.get(live).set("emptied", 5);
  doc.commit();
  assert.equal(prune(doc), 0);
  doc.commit();
  assert.notEqual(map.get(live), undefined);
  assert.equal(map.get(live).get("emptied"), undefined);
}

// A fragment whose change is gone, as a peer leaves it when it decides that
// change, is read as a change of its own, under the fragment's id. The row
// shows at once, with no write and no prune. Prune leaves it alone, and
// rejecting the row puts the text back and empties the records.
const orphanFields = (text) => ({
  kind: "fragment",
  file: "f1",
  change: "gone",
  text: "b",
  start: text.getCursor(1, -1).encode(),
  rank: 0,
  who: "bob",
  author: "Bob",
  run: null,
  at: 1,
});
{
  const doc = makeDoc("acd");
  putRecord(doc, "orphan", orphanFields(doc.getMap("files").get("f1")));
  doc.commit();
  const map = doc.getMap(CHANGES);
  const rows = rowsOf(doc);
  assert.deepEqual(rows, [{ id: "orphan", who: "bob", from: 1, to: 1, deleted: "b" }]);
  assert.deepEqual([...map.values()].map((v) => v.get("kind")), ["fragment"]);
  assert.equal(prune(doc), 0);
  doc.commit();
  assert.equal(map.get("orphan").get("emptied"), undefined);
  assert.deepEqual(rowsOf(doc), rows);
  assert.equal(reject(doc, "orphan"), true);
  assert.equal(textOf(doc), "abcd");
  assert.equal(map.size, 0);
  assert.equal(resolveChanges(doc, "f1").length, 0);
}

// The same orphan on a second copy: accepting it there leaves the text and
// empties the records, and the first copy agrees once the copies sync.
{
  const first = makeDoc("acd", 1);
  putRecord(first, "orphan", orphanFields(first.getMap("files").get("f1")));
  first.commit();
  const second = new LoroDoc();
  second.setPeerId(2);
  second.import(first.export({ mode: "snapshot" }));
  assert.equal(accept(second, "orphan"), true);
  assert.equal(textOf(second), "acd");
  assert.equal(second.getMap(CHANGES).size, 0);
  syncBoth(first, second);
  assert.equal(first.getMap(CHANGES).size, 0);
  assert.equal(textOf(first), "acd");
}

// The author replaces text right before a fragment of theirs that is read as a
// change of its own. That fragment is not joined into the new change: it has no
// record to merge into. The new span is tracked, both deletions stay pending,
// nothing is written over the fragment record, and rejecting all restores.
{
  const doc = makeDoc("aef", 1);
  putRecord(doc, "orphan", { ...orphanFields(doc.getMap("files").get("f1")), text: "d", who: "me", author: "Me" });
  doc.commit();
  track(doc, 0, 1, "Q", ME);
  assert.equal(textOf(doc), "Qef");
  const rows = resolveChanges(doc, "f1").map((r) => [textOf(doc).slice(r.from, r.to), r.deleted]).sort();
  assert.deepEqual(rows, [["", "d"], ["Q", "a"]]);
  assert.deepEqual([...doc.getMap(CHANGES).values()].map((v) => v.get("kind")).sort(), ["change", "fragment", "fragment"]);
  for (const r of resolveChanges(doc, "f1")) reject(doc, r.id);
  assert.equal(textOf(doc), "adef");
}

// Two own insertions around a deletion stay two changes: X at 0 and Y at 2 of
// "ab", then the "a" between them deleted. The first span takes the deletion,
// the second keeps its record and its text, and each is decided on its own.
{
  const doc = makeDoc("ab", 1);
  track(doc, 0, 0, "X", ME);
  track(doc, 2, 2, "Y", ME);
  track(doc, 1, 2, "", ME);
  assert.equal(textOf(doc), "XYb");
  const rows = resolveChanges(doc, "f1");
  assert.deepEqual(rows.map((r) => [textOf(doc).slice(r.from, r.to), r.deleted]).sort(), [["X", "a"], ["Y", ""]]);
  const copy = new LoroDoc();
  copy.setPeerId(2);
  copy.import(doc.export({ mode: "snapshot" }));
  const first = rows.find((r) => r.deleted === "a").id;
  const second = rows.find((r) => r.deleted === "").id;
  accept(doc, first);
  reject(doc, second);
  assert.equal(textOf(doc), "Xb");
  reject(copy, first);
  reject(copy, second);
  assert.equal(textOf(copy), "ab");
}

// Two sessions of one author. Session a deletes "bc" and a reviewer accepts that
// change while session b, not yet synced, deletes "d" under it. Both sessions
// read the orphan as one row, and rejecting it restores the text on both.
{
  const a = makeDoc("abcdef", 1);
  track(a, 1, 3, "", ME);
  const b = new LoroDoc();
  b.setPeerId(2);
  b.import(a.export({ mode: "snapshot" }));
  accept(a, resolveChanges(a, "f1")[0].id);
  assert.equal(textOf(a), "adef");
  track(b, 1, 2, "", ME);
  syncBoth(a, b);
  assert.equal(textOf(a), "aef");
  assert.equal(textOf(b), "aef");
  const [row] = rowsOf(a);
  assert.deepEqual([row.who, row.deleted, row.from, row.to], ["me", "d", 1, 1]);
  assert.deepEqual(rowsOf(b), rowsOf(a));
  assert.deepEqual([...a.getMap(CHANGES).values()].map((v) => v.get("kind")), ["fragment"]);
  assert.equal(reject(a, row.id), true);
  assert.equal(textOf(a), "adef");
  syncBoth(a, b);
  assert.equal(textOf(b), "adef");
  assert.equal(resolveChanges(b, "f1").length, 0);
}

// Two sessions of one author merge their own changes while another session
// extends the absorbed one. The extension keeps its record, and nothing of it
// is lost on rejection.
{
  const a = makeDoc("abcdef", 1);
  track(a, 1, 1, "X", ME);
  track(a, 4, 4, "Y", ME);
  const b = new LoroDoc();
  b.setPeerId(2);
  b.import(a.export({ mode: "snapshot" }));
  track(a, 1, 5, "Z", ME);
  prune(a);
  a.commit();
  track(b, 5, 5, "Q", ME);
  syncBoth(a, b);
  assert.equal(textOf(a), textOf(b));
  const spans = resolveChanges(a, "f1").map((c) => textOf(a).slice(c.from, c.to)).sort();
  assert.deepEqual(spans, ["Q", "Z"]);
  for (const r of resolveChanges(a, "f1")) reject(a, r.id);
  assert.equal(textOf(a), "abcdef");
}

// An old insertion whose start a peer deletes while its author prepends. The
// peer's prune sees the start stale and only marks it, so the author's prepend
// is still tracked after the sessions sync.
{
  const a = makeDoc("ab", 1);
  track(a, 1, 1, "XY", ME);
  for (const [, v] of a.getMap(CHANGES).entries()) if (v instanceof LoroMap) v.set("at", 0);
  a.commit();
  const b = new LoroDoc();
  b.setPeerId(2);
  b.import(a.export({ mode: "snapshot" }));
  track(a, 1, 2, "", ALICE);
  prune(a);
  a.commit();
  track(b, 1, 1, "W", ME);
  syncBoth(a, b);
  assert.equal(textOf(a), textOf(b));
  assert.deepEqual(resolveChanges(a, "f1").map((c) => textOf(a).slice(c.from, c.to)), ["WY"]);
  for (const r of resolveChanges(a, "f1")) reject(a, r.id);
  assert.equal(textOf(a), "ab");
}

// A raw deletion takes the character a fragment is anchored on, which leaves
// its cursor stale. The first prune that sees it stale only marks it. Once the
// mark has rested, prune heals the cursor onto a live character, and the
// fragment stays where it was.
{
  const doc = makeDoc("abcdef");
  track(doc, 2, 3, "", ME);
  doc.getMap("files").get("f1").delete(2, 1);
  doc.commit();
  const [before] = resolveFile(doc, "f1").gaps;
  assert.equal(before.stale, true);
  const id = before.fragments[0].id;
  assert.equal(prune(doc), 0);
  doc.commit();
  assert.equal(typeof doc.getMap(CHANGES).get(id).get("stale"), "number");
  assert.equal(resolveFile(doc, "f1").gaps[0].stale, true);
  prune(doc, Date.now() + 120_000);
  doc.commit();
  const [after] = resolveFile(doc, "f1").gaps;
  assert.equal(after.stale, false);
  assert.equal(after.at, 2);
  assert.equal(doc.getMap(CHANGES).get(id).get("stale"), undefined);
}

// A stale cursor that is found live again loses its mark: a peer re-anchors the
// fragment on the live character "e", and the next prune removes the mark.
{
  const doc = makeDoc("abcdef");
  track(doc, 2, 3, "", ME);
  const text = doc.getMap("files").get("f1");
  text.delete(2, 1);
  doc.commit();
  const [gap] = resolveFile(doc, "f1").gaps;
  assert.equal(gap.stale, true);
  const id = gap.fragments[0].id;
  prune(doc);
  doc.commit();
  assert.equal(typeof doc.getMap(CHANGES).get(id).get("stale"), "number");
  doc.getMap(CHANGES).get(id).set("start", text.getCursor(2, -1).encode());
  doc.commit();
  assert.equal(resolveFile(doc, "f1").gaps[0].stale, false);
  prune(doc);
  doc.commit();
  assert.equal(doc.getMap(CHANGES).get(id).get("stale"), undefined);
  assert.equal(resolveFile(doc, "f1").gaps[0].at, 2);
}

// ---------------------------------------------------------------------------
// Astral characters at the end of an insertion

{
  const doc = makeDoc("ab");
  const [id] = track(doc, 1, 1, "x😀");
  assert.equal(textOf(doc), "ax😀b");
  const list = resolveChanges(doc, "f1");
  assert.deepEqual([list[0].from, list[0].to], [1, 4]);
  assert.equal(reject(doc, id), true);
  assert.equal(textOf(doc), "ab");
  assert.equal(resolveChanges(doc, "f1").length, 0);
}

// A change written the way Rust writes it: the end cursor sits on the emoji's
// first unit, side 1.
{
  const doc = makeDoc("a😀b");
  const text = doc.getMap("files").get("f1");
  putRecord(doc, "rust", {
    kind: "change",
    file: "f1",
    author: "Me",
    who: "me",
    at: 1,
    run: null,
    start: text.getCursor(1, -1).encode(),
    end: text.getCursor(1, 1).encode(),
  });
  doc.commit();
  const list = resolveChanges(doc, "f1");
  assert.deepEqual([list[0].from, list[0].to], [1, 3]);
  assert.equal(reject(doc, "rust"), true);
  assert.equal(textOf(doc), "ab");
}

// writePlanned writes a plan and deletes removed ids.
{
  const doc = makeDoc("abcd");
  track(doc, 1, 2, "Z");
  const pre = resolveFile(doc, "f1");
  const text = doc.getMap("files").get("f1");
  text.delete(1, 1);
  const plan = planEdits("aZcd", pre, [{ from: 1, to: 2, insert: "" }], ME, { now: 9, mintId: () => "n" });
  const ids = writePlanned(doc, "f1", plan);
  doc.commit();
  // My own span, deleted whole by me, leaves a pure deletion of "b". Its record
  // is not rewritten: the fragment is what remains.
  assert.equal(ids.length, 0);
  assert.deepEqual(resolveChanges(doc, "f1").map((c) => [c.from, c.to, c.deleted]), [[1, 1, "b"]]);
  assert.equal(resolveChanges(doc, "f1")[0].deleted, "b");
}

// ---------------------------------------------------------------------------
// Nested deletions, every order

function permutations(xs) {
  return xs.length <= 1
    ? [xs]
    : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
}

// Each step is [from, to, insert] by the next author in turn.
function buildNested(start, steps) {
  const doc = makeDoc(start);
  const ids = [];
  steps.forEach(([from, to, insert = ""], i) => {
    const name = String.fromCharCode(97 + i);
    const got = trackedSplice(doc, "f1", from, to, insert, { who: name, author: name.toUpperCase() });
    doc.commit();
    ids.push(got.find((id) => doc.getMap(CHANGES).get(id)?.get("who") === name));
  });
  return { doc, ids };
}

const nested = [
  ["abcde", [[2, 3], [1, 3], [0, 1]]],
  ["abcde", [[2, 3, "X"], [1, 4], [0, 1]]],
  ["abcdefg", [[3, 4], [2, 5], [1, 3], [0, 1]]],
  ["abcdefgh", [[3, 4], [2, 4], [1, 3], [0, 2]]],
  ["abcdefgh", [[3, 4], [2, 4], [0, 5]]],
  ["abcdefg", [[1, 2], [4, 5], [0, 5]]],
  ["abcdefgh", [[1, 2], [4, 5], [0, 5], [0, 1]]],
];

for (const [start, steps] of nested) {
  const label = `${start} ${JSON.stringify(steps)}`;
  const orders = permutations(steps.map((_, i) => i));
  for (const order of orders) {
    const { doc, ids } = buildNested(start, steps);
    for (const k of order) if (doc.getMap(CHANGES).get(ids[k])) reject(doc, ids[k]);
    for (const id of [...doc.getMap(CHANGES).keys()]) reject(doc, id);
    assert.equal(textOf(doc), start, `${label}: one at a time in ${order}`);
    assert.equal(resolveChanges(doc, "f1").length, 0, `${label}: no record left, one at a time in ${order}`);
  }
  for (const order of orders) {
    const { doc, ids } = buildNested(start, steps);
    rejectMany(doc, order.map((k) => ids[k]));
    assert.equal(textOf(doc), start, `${label}: rejectMany in ${order}`);
    assert.equal(resolveChanges(doc, "f1").length, 0, `${label}: no record left after rejectMany in ${order}`);
  }
}

// Accept the middle change, reject the other two: what the middle one kept.
{
  const { doc, ids } = buildNested("abcde", [[2, 3], [1, 3], [0, 1]]);
  assert.equal(accept(doc, ids[1]), true);
  assert.equal(reject(doc, ids[0]), true);
  assert.equal(reject(doc, ids[2]), true);
  assert.equal(textOf(doc), "ace");
  assert.equal(resolveChanges(doc, "f1").length, 0);
}

// ---------------------------------------------------------------------------
// Records of the earlier model

// "abcde" reduced to "ae": Alice deleted c, then Bob deleted bd around it. Both
// anchor on the e, and Bob's deleted text lists Alice's point at offset 1.
function oldAliceBob() {
  const doc = makeDoc("ae");
  const text = doc.getMap("files").get("f1");
  const start = text.getCursor(1, -1).encode();
  const map = doc.getMap(CHANGES);
  map.set("alice", { file: "f1", who: "alice", author: "Alice", at: 1, run: null, start, end: null, deleted: "c" });
  map.set("bob", { file: "f1", who: "bob", author: "Bob", at: 2, run: null, start, end: null, deleted: "bd", points: [{ id: "alice", at: 1 }] });
  doc.commit();
  return doc;
}

// Cara later deleted the a. Her deleted text lists Bob and Alice at offset 1,
// but Alice is Bob's point, so she reaches Cara's gap through Bob.
function oldCara() {
  const doc = oldAliceBob();
  const text = doc.getMap("files").get("f1");
  text.delete(0, 1);
  doc.getMap(CHANGES).set("cara", { file: "f1", who: "cara", author: "Cara", at: 3, run: null, start: text.getCursor(0, -1).encode(), end: null, deleted: "a", points: [{ id: "bob", at: 1 }, { id: "alice", at: 1 }] });
  doc.commit();
  return doc;
}

// The records are read in place: the rows show them, nothing is written, and
// the gap holds the fragments in order.
{
  const doc = oldAliceBob();
  assert.deepEqual(rowsOf(doc), [
    { id: "alice", who: "alice", from: 1, to: 1, deleted: "c" },
    { id: "bob", who: "bob", from: 1, to: 1, deleted: "bd" },
  ]);
  assert.deepEqual(resolveFile(doc, "f1").gaps.map((g) => g.fragments.map((f) => f.text)), [["b", "c", "d"]]);
  assert.equal(plainCount(doc), 2);
  assert.equal(prune(doc), 0);
  assert.equal(plainCount(doc), 2);
}

// Rejecting in either order restores the text. Each reject converts the records
// it decides, so the file reads as containers from then on.
for (const order of [["bob", "alice"], ["alice", "bob"]]) {
  const doc = oldAliceBob();
  for (const id of order) assert.equal(reject(doc, id), true, `old records, ${order}`);
  assert.equal(textOf(doc), "abcde", `old records, ${order}`);
  assert.equal(resolveChanges(doc, "f1").length, 0);
}

// A tracked edit elsewhere in the file leaves the plain records as they are.
{
  const doc = oldAliceBob();
  track(doc, 2, 2, "X", ME);
  assert.equal(textOf(doc), "aeX");
  assert.equal(plainCount(doc), 2);
  assert.equal(resolveChanges(doc, "f1").length, 3);
}

// A tracked deletion right before the gap swallows it. The legacy fragments keep
// their anchors and ranks, so nothing about them is written: their records stay
// plain, and only the new change and its fragment are containers. Rejecting
// everything restores the text.
{
  const doc = oldAliceBob();
  track(doc, 0, 1, "", ME);
  assert.equal(textOf(doc), "e");
  const kinds = [...doc.getMap(CHANGES).entries()].map(([, v]) => (v instanceof LoroMap ? v.get("kind") : "plain")).sort();
  assert.deepEqual(kinds, ["change", "fragment", "plain", "plain"]);
  for (const r of resolveChanges(doc, "f1")) reject(doc, r.id);
  assert.equal(textOf(doc), "abcde");
  assert.equal(resolveChanges(doc, "f1").length, 0);
}

// Cara's three levels: the rows show all three, the gap holds the four
// fragments in order, and rejecting them in any order restores the text.
{
  const doc = oldCara();
  assert.deepEqual(rowsOf(doc).map(({ id, deleted }) => [id, deleted]), [["alice", "c"], ["bob", "bd"], ["cara", "a"]]);
  assert.deepEqual(resolveFile(doc, "f1").gaps.map((g) => g.fragments.map((f) => f.text)), [["a", "b", "c", "d"]]);
  assert.equal(plainCount(doc), 3);
}
for (const order of permutations(["cara", "bob", "alice"])) {
  const copy = oldCara();
  for (const id of order) assert.equal(reject(copy, id), true, `old records, ${order}`);
  assert.equal(textOf(copy), "abcde", `old records, three levels, ${order}`);
  assert.equal(resolveChanges(copy, "f1").length, 0);
}

// An old pending insertion is read as a span. A deletion inside that span
// shrinks it, and rejecting what is left gives back the text without it.
{
  const doc = makeDoc("ab");
  const text = doc.getMap("files").get("f1");
  text.insert(1, "XY");
  doc.getMap(CHANGES).set("old", {
    file: "f1",
    who: "me",
    author: "Me",
    at: 1,
    run: null,
    start: text.getCursor(1, -1).encode(),
    end: text.getCursor(2, 1).encode(),
    deleted: "",
  });
  doc.commit();
  assert.equal(plainCount(doc), 1);
  assert.deepEqual(resolveChanges(doc, "f1").map(({ from, to, deleted }) => [from, to, deleted]), [[1, 3, ""]]);
  const count = doc.getMap(CHANGES).size;
  trackedSplice(doc, "f1", 1, 2, "", ME);
  doc.commit();
  assert.equal(textOf(doc), "aYb");
  assert.deepEqual(resolveChanges(doc, "f1").map(({ from, to }) => [from, to]), [[1, 2]]);
  assert.equal(doc.getMap(CHANGES).size, count);
  for (const row of resolveChanges(doc, "f1")) reject(doc, row.id);
  assert.equal(textOf(doc), "ab");
}

// Two copies read the same old record. One converts it by editing next to it,
// the other edits elsewhere. After syncing both ways the rows agree, and
// rejecting everything on one copy and syncing leaves the start text on both.
{
  const a = oldAliceBob();
  const b = new LoroDoc();
  b.setPeerId(2);
  b.import(a.export({ mode: "snapshot" }));
  track(a, 0, 1, "", ME);
  track(b, 2, 2, "X", ME);
  syncBoth(a, b);
  assert.equal(textOf(a), "eX");
  assert.equal(textOf(b), "eX");
  assert.deepEqual(rowsOf(a), rowsOf(b));
  for (const r of resolveChanges(a, "f1")) reject(a, r.id);
  syncBoth(a, b);
  assert.equal(textOf(a), "abcde");
  assert.equal(textOf(b), "abcde");
  assert.equal(resolveChanges(b, "f1").length, 0);
}

// ---------------------------------------------------------------------------
// Two sessions of one author

// One author in two sessions, each with its own copy. The first session deletes
// c. Then the sessions delete b in one and d in the other. After syncing, both
// deletions are kept, and rejecting everything restores the text.
{
  const a = makeDoc("abcdef", 1);
  track(a, 2, 3, "", ME);
  const b = new LoroDoc();
  b.setPeerId(2);
  b.import(a.export({ mode: "snapshot" }));
  track(a, 1, 2, "", ME);
  track(b, 2, 3, "", ME);
  syncBoth(a, b);
  assert.equal(textOf(a), textOf(b));
  assert.equal(textOf(a), "aef");
  for (const r of resolveChanges(a, "f1")) reject(a, r.id);
  syncBoth(a, b);
  assert.equal(textOf(a), "abcdef");
  assert.equal(textOf(b), "abcdef");
}

// An insertion deleted whole by one session while the other extends it. The
// extension stays tracked, and rejecting everything gives back "ab".
{
  const a = makeDoc("ab", 1);
  track(a, 1, 1, "XY", ME);
  const b = new LoroDoc();
  b.setPeerId(2);
  b.import(a.export({ mode: "snapshot" }));
  track(a, 1, 3, "", ME);
  prune(a);
  a.commit();
  track(b, 3, 3, "Z", ME);
  syncBoth(a, b);
  assert.equal(textOf(a), textOf(b));
  assert.deepEqual(resolveChanges(a, "f1").map((c) => c.to - c.from), [1]);
  for (const r of resolveChanges(a, "f1")) reject(a, r.id);
  assert.equal(textOf(a), "ab");
}

// An insertion older than a minute, deleted by a peer that prunes at once, while
// the author extends it. The extension is still tracked.
{
  const a = makeDoc("ab", 1);
  track(a, 1, 1, "XY", ME);
  for (const [, v] of a.getMap(CHANGES).entries()) if (v instanceof LoroMap) v.set("at", 0);
  a.commit();
  const b = new LoroDoc();
  b.setPeerId(2);
  b.import(a.export({ mode: "snapshot" }));
  track(a, 1, 3, "", BOB);
  prune(a);
  a.commit();
  track(b, 3, 3, "Z", ME);
  syncBoth(a, b);
  assert.deepEqual(resolveChanges(a, "f1").map((c) => c.who + ":" + (c.to - c.from)), ["me:1"]);
  for (const r of resolveChanges(a, "f1")) reject(a, r.id);
  assert.equal(textOf(a), "ab");
}

// The author extends a deletion while a reviewer accepts the original change.
// After the sync and a prune, the new deletion is a row of its own.
{
  const a = makeDoc("abcde", 1);
  track(a, 1, 2, "", ME);
  const b = new LoroDoc();
  b.setPeerId(2);
  b.import(a.export({ mode: "snapshot" }));
  track(a, 1, 2, "", ME);
  accept(b, resolveChanges(b, "f1")[0].id);
  syncBoth(a, b);
  prune(a);
  a.commit();
  syncBoth(a, b);
  assert.equal(textOf(a), textOf(b));
  assert.deepEqual(resolveChanges(a, "f1").map((c) => c.deleted), ["c"]);
  for (const r of resolveChanges(a, "f1")) reject(a, r.id);
  assert.equal(textOf(a), "acde");
}

// The same, with the reviewer rejecting the original change: rejecting
// everything restores the text.
{
  const a = makeDoc("abcde", 1);
  track(a, 1, 2, "", ME);
  const b = new LoroDoc();
  b.setPeerId(2);
  b.import(a.export({ mode: "snapshot" }));
  track(a, 1, 2, "", ME);
  reject(b, resolveChanges(b, "f1")[0].id);
  syncBoth(a, b);
  prune(a);
  a.commit();
  syncBoth(a, b);
  assert.equal(textOf(a), textOf(b));
  for (const r of resolveChanges(a, "f1")) reject(a, r.id);
  assert.equal(textOf(a), "abcde");
}

// ---------------------------------------------------------------------------
// Regressions from review

{
  const doc = makeDoc("abcde");
  track(doc, 2, 3, "", ALICE);
  track(doc, 1, 3, "Z", BOB);
  reject(doc, resolveChanges(doc, "f1").find((c) => c.who === "alice").id);
  track(doc, 1, 1, "Q", BOB);
  for (const r of resolveChanges(doc, "f1").filter((c) => c.who === "bob")) reject(doc, r.id);
  assert.equal(textOf(doc), "abcde", "a touched fragment does not widen a distant span");
}

{
  const doc = makeDoc("abcdef");
  const M = { who: "m", author: "M" };
  track(doc, 0, 1, "", M);
  track(doc, 2, 3, "", { who: "n", author: "N" });
  track(doc, 1, 3, "", M);
  reject(doc, resolveChanges(doc, "f1").find((c) => c.who === "n").id);
  track(doc, 0, 1, "", M);
  for (const r of resolveChanges(doc, "f1").filter((c) => c.who === "m")) reject(doc, r.id);
  assert.equal(textOf(doc), "abcdef", "a merged change is relabelled in every gap");
}

{
  const doc = makeDoc("abcde");
  track(doc, 1, 2, "", { who: "p", author: "P" });
  track(doc, 2, 3, "", { who: "q", author: "Q" });
  untrackedSplice(doc, "f1", 1, 2, "");
  prune(doc);
  doc.commit();
  track(doc, 1, 1, "X", { who: "r", author: "R" });
  for (const r of resolveChanges(doc, "f1")) reject(doc, r.id);
  assert.equal(textOf(doc), "abde", "two gaps collapsed by an untracked edit");
}

// A change with fragments at two gaps. Each entry of the restored list says
// where its text starts once the rejection is done, so the text put back first
// moves with the text inserted below it.
{
  const doc = makeDoc("one three five");
  const text = doc.getMap("files").get("f1");
  putRecord(doc, "alice-1", { kind: "change", file: "f1", who: "alice", author: "Alice", run: null, at: 1, start: null, end: null });
  putRecord(doc, "frag-two", { kind: "fragment", file: "f1", change: "alice-1", text: "two ", start: text.getCursor(4, -1).encode(), rank: 0, who: "alice", author: "Alice", run: null, at: 1 });
  putRecord(doc, "frag-four", { kind: "fragment", file: "f1", change: "alice-1", text: "four ", start: text.getCursor(10, -1).encode(), rank: 0, who: "alice", author: "Alice", run: null, at: 1 });
  doc.commit();
  const { ok, restored } = rejectRestoring(doc, "alice-1");
  assert.equal(ok, true);
  assert.equal(textOf(doc), "one two three four five");
  assert.deepEqual(restored.map((r) => r.text).sort(), ["four ", "two "]);
  for (const r of restored) {
    assert.equal(textOf(doc).slice(r.at, r.at + r.text.length), r.text, `restored ${r.fragment} at ${r.at}`);
  }
}

// ---------------------------------------------------------------------------
// Seeded fuzz: pure deletions, some accepted and some rejected, in random order

{
  const rng = random(7);
  for (let iter = 0; iter < 200; iter++) {
    const start = "abcdefghijkl".slice(0, 5 + rng.pick(8));
    const doc = makeDoc(start);
    const steps = [];
    let cur = start;
    const n = 2 + rng.pick(4);
    for (let i = 0; i < n && cur.length > 0; i++) {
      const from = rng.pick(cur.length);
      const len = 1 + rng.pick(Math.min(4, cur.length - from));
      const w = "pqrs"[rng.pick(4)];
      steps.push([from, from + len, w]);
      trackedSplice(doc, "f1", from, from + len, "", { who: w, author: w });
      doc.commit();
      cur = cur.slice(0, from) + cur.slice(from + len);
    }
    const rows = resolveChanges(doc, "f1");
    const decisions = rows.map((r) => [r.id, rng.rnd() < 0.5 ? "accept" : "reject", r.deleted]);
    const gone = decisions.filter((d) => d[1] === "accept").map((d) => d[2]).join("");
    const expected = [...start].filter((ch) => !gone.includes(ch)).join("");
    const order = rng.shuffle(decisions);
    const label = `seed=7 iter=${iter} start=${start} steps=${JSON.stringify(steps)} decisions=${JSON.stringify(order.map((d) => d[1][0] + ":" + d[2]))}`;
    for (const [id, kind] of order) {
      if (!doc.getMap(CHANGES).get(id)) continue;
      (kind === "accept" ? accept : reject)(doc, id);
    }
    assert.equal(textOf(doc), expected, label);
    assert.equal(resolveChanges(doc, "f1").length, 0, label);
  }
}

// ---------------------------------------------------------------------------
// Seeded fuzz: insertions, deletions and replacements by several authors, then
// every author's changes accepted or rejected in random order

{
  const rng = random(11);
  let insertCounter = 0;
  for (let iter = 0; iter < 200; iter++) {
    const start = "abcdefghijkl".slice(0, 5 + rng.pick(8));
    const doc = makeDoc(start);
    const steps = [];
    // model: one entry per character, with the author of its insertion (or null)
    let model = [...start].map((ch) => ({ ch, by: null }));
    const deletedBy = new Map();
    const n = 2 + rng.pick(5);
    for (let i = 0; i < n; i++) {
      const w = "pqrs"[rng.pick(4)];
      const from = rng.pick(model.length + 1);
      const len = rng.pick(Math.min(4, model.length - from) + 1);
      let ins = "";
      if (len === 0 || rng.rnd() < 0.4) {
        const k = 1 + rng.pick(2);
        for (let j = 0; j < k; j++) ins += String.fromCharCode(0x391 + (insertCounter++ % 24));
      }
      if (len === 0 && ins === "") continue;
      steps.push([from, from + len, ins, w]);
      trackedSplice(doc, "f1", from, from + len, ins, { who: w, author: w });
      doc.commit();
      for (const e of model.slice(from, from + len)) if (e.by === null && !deletedBy.has(e.ch)) deletedBy.set(e.ch, w);
      model = [...model.slice(0, from), ...[...ins].map((ch) => ({ ch, by: w })), ...model.slice(from + len)];
      assert.equal(textOf(doc), model.map((e) => e.ch).join(""), `drift seed=11 iter=${iter} after step ${i}`);
    }
    const verdict = Object.fromEntries("pqrs".split("").map((w) => [w, rng.rnd() < 0.5 ? "accept" : "reject"]));
    const rows = resolveChanges(doc, "f1");
    const label = `seed=11 iter=${iter} start=${start} steps=${JSON.stringify(steps)} verdict=${JSON.stringify(verdict)}`;
    for (const r of rng.shuffle(rows)) {
      if (!doc.getMap(CHANGES).get(r.id)) continue;
      (verdict[r.who] === "accept" ? accept : reject)(doc, r.id);
    }
    // Oracle: an original character is gone iff its first deleter was accepted;
    // an inserted character still in the text is kept iff its author was
    // accepted; original characters keep their order.
    const expectedOriginal = [...start].filter((ch) => !deletedBy.has(ch) || verdict[deletedBy.get(ch)] === "reject");
    const expectedInserted = model.filter((e) => e.by !== null && verdict[e.by] === "accept").map((e) => e.ch);
    const final = textOf(doc);
    const finalOriginal = [...final].filter((ch) => ch.charCodeAt(0) < 0x300);
    const finalInserted = [...final].filter((ch) => ch.charCodeAt(0) >= 0x300).sort().join("");
    assert.equal(finalOriginal.join(""), expectedOriginal.join(""), label);
    assert.equal(finalInserted, expectedInserted.sort().join(""), label);
    assert.equal(resolveChanges(doc, "f1").length, 0, label);
  }
}

// ---------------------------------------------------------------------------
// Seeded fuzz: tracked edits, untracked edits and per-author decisions, with
// authors editing again after being decided. Every character is unique, so a
// state per character is the oracle: plain text (original, or inserted without
// tracking) is live, text deleted by a tracked change of author w is live again
// when w rejects and gone when w accepts, and a tracked insertion is pending
// until its author decides it. Original characters keep their order.

{
  const AUTHORS = ["p", "q", "r", "s"];
  const rng = random(23);
  let insertCounter = 0;
  for (let iter = 0; iter < 150; iter++) {
    const start = "abcdefghijkl".slice(0, 5 + rng.pick(8));
    const doc = makeDoc(start);
    const chars = new Map([...start].map((ch) => [ch, { plain: true, state: "live" }]));
    const verdict = Object.fromEntries(AUTHORS.map((w) => [w, rng.rnd() < 0.5 ? "accept" : "reject"]));
    const log = [];
    const decide = (w) => {
      for (const r of resolveChanges(doc, "f1").filter((c) => c.who === w)) (verdict[w] === "accept" ? accept : reject)(doc, r.id);
      for (const [, c] of chars) {
        if (c.plain && c.state === "deleted:" + w) c.state = verdict[w] === "accept" ? "gone" : "live";
        else if (!c.plain && c.by === w && c.state === "pending") {
          if (verdict[w] === "accept") {
            c.plain = true;
            c.state = "live";
          } else c.state = "gone";
        }
      }
    };
    const steps = 3 + rng.pick(6);
    try {
      for (let i = 0; i < steps; i++) {
        const kind = rng.rnd();
        if (kind < 0.2) {
          const w = AUTHORS[rng.pick(4)];
          decide(w);
          log.push(`decide ${w}=${verdict[w]}`);
          continue;
        }
        const text = textOf(doc);
        const from = rng.pick(text.length + 1);
        const len = rng.pick(Math.min(4, text.length - from) + 1);
        let insert = "";
        if (len === 0 || rng.rnd() < 0.3) insert = String.fromCharCode(0x391 + (insertCounter++ % 24));
        if (len === 0 && insert === "") continue;
        const untracked = kind > 0.85;
        const w = untracked ? null : AUTHORS[rng.pick(4)];
        log.push(`${untracked ? "untracked" : w} ${from}-${from + len} '${insert}'`);
        for (const ch of text.slice(from, from + len)) {
          const c = chars.get(ch);
          if (c.plain) c.state = untracked ? "gone" : "deleted:" + w;
          else c.state = "gone";
        }
        if (insert) chars.set(insert, untracked ? { plain: true, state: "live" } : { plain: false, by: w, state: "pending" });
        if (untracked) {
          untrackedSplice(doc, "f1", from, from + len, insert);
          prune(doc);
          doc.commit();
        } else {
          trackedSplice(doc, "f1", from, from + len, insert, { who: w, author: w });
          doc.commit();
        }
      }
      for (const w of AUTHORS) decide(w);
    } catch (e) {
      throw new Error(`fuzz seed=23 case=${iter} start=${start} log=${JSON.stringify(log)}: ${e.message}`);
    }
    const final = textOf(doc);
    const label = `fuzz seed=23 case=${iter} start=${start} verdict=${JSON.stringify(verdict)} log=${JSON.stringify(log)}`;
    const expected = [...chars].filter(([, c]) => c.state === "live").map(([ch]) => ch).sort().join("");
    const expectedOriginals = [...start].filter((ch) => chars.get(ch).state === "live").join("");
    assert.equal([...final].sort().join(""), expected, label);
    assert.equal([...final].filter((ch) => start.includes(ch)).join(""), expectedOriginals, label);
    assert.equal(resolveChanges(doc, "f1").length, 0, label);
  }
}

// ---------------------------------------------------------------------------
// Seeded fuzz: two peers edit the same text at the same moment, then exchange
// updates. The peers must converge on the same text and the same rows, and
// rejecting every change must give back the start text's characters. "apart"
// keeps a character between the two regions an edit touches; "touching" lets
// them meet.

// Two regions of the text, the first ending before the second starts.
function regions(text, rng, apart) {
  const cut = apart ? 2 + rng.pick(Math.max(1, text.length - 3)) : 1 + rng.pick(Math.max(1, text.length - 2));
  const f1 = rng.pick(cut);
  const t1 = f1 + rng.pick(Math.min(3, cut - f1) + 1);
  const f2 = apart ? cut + 1 + rng.pick(Math.max(1, text.length - cut - 1)) : cut + rng.pick(Math.max(1, text.length - cut));
  const t2 = Math.min(text.length, f2 + rng.pick(3));
  return { f1, t1, f2, t2 };
}

function twoPeers(variant) {
  const apart = variant === "apart";
  const rng = random(31);
  const CASES = 150;
  let insertCounter = 0;
  let misordered = 0;
  for (let iter = 0; iter < CASES; iter++) {
    const start = "abcdefghijkl".slice(0, 7 + rng.pick(6));
    const a = makeDoc(start, 1);
    const b = new LoroDoc();
    b.setPeerId(2);
    b.import(a.export({ mode: "snapshot" }));
    const sync = () => {
      a.import(b.export({ mode: "update", from: a.oplogVersion() }));
      b.import(a.export({ mode: "update", from: b.oplogVersion() }));
    };
    const rowKeys = (doc) => resolveChanges(doc, "f1").map((c) => `${c.who}:${c.deleted}+${c.to - c.from}`).sort().join(" ");
    const log = [];
    const where = () => `two peers ${variant} case=${iter} start=${start} log=${JSON.stringify(log)}`;
    try {
      for (let round = 0; round < 2 + rng.pick(3); round++) {
        const text = textOf(a);
        if (text.length < 4) break;
        const { f1, t1, f2, t2 } = regions(text, rng, apart);
        const i1 = t1 === f1 || rng.rnd() < 0.3 ? String.fromCharCode(0x391 + (insertCounter++ % 24)) : "";
        const i2 = t2 === f2 || rng.rnd() < 0.3 ? String.fromCharCode(0x391 + (insertCounter++ % 24)) : "";
        if (f1 === t1 && !i1) continue;
        // Alice edits the right region and Bob the left one, both against the same text.
        log.push(`A ${f2}-${t2} '${i2}' | B ${f1}-${t1} '${i1}'`);
        if (t2 > f2 || i2) track(a, f2, t2, i2, ALICE);
        track(b, f1, t1, i1, BOB);
        sync();
        assert.equal(textOf(a), textOf(b), where());
        assert.equal(rowKeys(a), rowKeys(b), where());
      }
      for (const r of resolveChanges(a, "f1")) reject(a, r.id);
      sync();
      const sorted = (t) => [...t].sort().join("");
      assert.equal(sorted(textOf(a)), sorted(start), where());
      assert.equal(textOf(a), textOf(b), where());
      assert.equal(resolveChanges(a, "f1").length, 0, where());
      if (textOf(a) !== start) misordered += 1;
    } catch (e) {
      throw new Error(`${where()}: ${e.message}`);
    }
  }
  assert.ok(misordered < CASES / 4, `two peers ${variant}: the order differed in ${misordered} of ${CASES} cases`);
}

twoPeers("apart");
twoPeers("touching");


// A document whose only records are legacy ones still lists them, and listing
// converts nothing.
{
  const doc = makeDoc("ae");
  const text = doc.getMap("files").get("f1");
  doc.getMap(CHANGES).set("alice", { file: "f1", who: "alice", author: "Alice", at: 1, run: null, start: text.getCursor(1, -1).encode(), end: null, deleted: "c" });
  doc.commit();
  const rows = listChanges(doc);
  assert.deepEqual(rows.map((r) => [r.file, r.who, r.deleted, r.inserted]), [["f1", "alice", "c", ""]]);
  assert.equal([...doc.getMap(CHANGES).values()].every((v) => !(v instanceof LoroMap)), true);
}

// Listing many files groups the global records once and keeps normal per-file
// ordering, including legacy rows. A second listing reuses cached resolutions.
{
  const doc = makeDoc("abc");
  const files = doc.getMap("files");
  for (const id of ["f2", "f3", "f4"]) {
    const body = files.setContainer(id, new LoroText());
    body.insert(0, "abc");
  }
  for (const id of ["f2", "f3", "f4"]) trackedSplice(doc, id, 1, 1, id, ME);
  const legacyText = files.get("f3");
  doc.getMap(CHANGES).set("legacy-f3", { file: "f3", who: "legacy", author: "Legacy", at: 1, run: null, start: legacyText.getCursor(1, -1).encode(), end: null, deleted: "z" });
  doc.commit();
  const originalEntries = LoroMap.prototype.entries;
  const originalGetCursorPos = doc.getCursorPos;
  let globalScans = 0;
  let cursorResolutions = 0;
  LoroMap.prototype.entries = function (...args) {
    if (this.id === doc.getMap(CHANGES).id) globalScans += 1;
    return originalEntries.apply(this, args);
  };
  doc.getCursorPos = function (...args) {
    cursorResolutions += 1;
    return originalGetCursorPos.apply(this, args);
  };
  let rows;
  try {
    rows = listChanges(doc);
    assert.equal(globalScans, 1, "one global changes-map scan per list refresh");
    assert.ok(cursorResolutions > 0, "the first listing resolves file cursors");
    globalScans = 0;
    cursorResolutions = 0;
    assert.deepEqual(listChanges(doc), rows, "same-version listing reuses resolved file states");
    assert.equal(globalScans, 1, "cached resolution still needs only the grouping scan");
    assert.equal(cursorResolutions, 0, "the second listing uses cached file resolutions");
  } finally {
    LoroMap.prototype.entries = originalEntries;
    doc.getCursorPos = originalGetCursorPos;
  }
  assert.deepEqual(rows.map((r) => [r.file, r.inserted, r.deleted]).sort(([a], [b]) => a.localeCompare(b)),
    [["f2", "f2", ""], ["f3", "", "z"], ["f3", "f3", ""], ["f4", "f4", ""]]);
}

// ---------------------------------------------------------------------------
// The resolved state is cached per document version

const shape = (s) => JSON.stringify({
  changes: s.changes.map((c) => [c.id, c.from, c.to]),
  gaps: s.gaps.map((g) => [g.at, g.fragments.map((f) => [f.id, f.change, f.text, f.rank])]),
});

// The state the editor reaches after an untracked edit, whichever way it takes:
// shifted when the edit touches no record, else planned, written and read back.
function untrackedKeystroke(doc, edit) {
  const text = doc.getMap("files").get("f1");
  const snapshot = resolveFileCached(doc, "f1");
  const before = text.toString();
  if (edit.to > edit.from) text.delete(edit.from, edit.to - edit.from);
  if (edit.insert) text.insert(edit.from, edit.insert);
  const shifted = shiftResolved(snapshot, [edit]);
  if (shifted) {
    adoptResolved(doc, "f1", shifted);
    return true;
  }
  const plan = planEdits(before, snapshot, [edit], { who: "", author: "" }, { now: Date.now(), mintId: () => crypto.randomUUID(), untracked: true });
  writePlanned(doc, "f1", plan);
  return false;
}

// Randomized: after 200 untracked edits, many of them at record boundaries, the
// cached state equals a fresh resolve every time.
{
  const rng = random(9);
  const doc = makeDoc("the quick brown fox jumps over the lazy dog ".repeat(40), 1);
  for (let i = 0; i < 60; i++) {
    const at = 10 + i * 25 + (i % 7);
    if (i % 2) track(doc, at, at + 6, "", BOB);
    else track(doc, at, at, "new", ME);
  }
  let shiftedCount = 0;
  for (let i = 0; i < 200; i++) {
    const state = resolveFileCached(doc, "f1");
    const len = doc.getMap("files").get("f1").length;
    let from;
    if (rng.rnd() < 0.5 && state.changes.length) {
      const c = state.changes[rng.pick(state.changes.length)];
      from = [c.from, c.to, c.from - 1, c.to + 1, c.from + 1][rng.pick(5)];
    } else from = rng.pick(len);
    from = Math.max(0, Math.min(len - 10, from));
    const del = rng.rnd() < 0.4 ? rng.pick(6) : 0;
    const insert = rng.rnd() < 0.7 ? "xyz".slice(0, 1 + rng.pick(3)) : "";
    if (!del && !insert) continue;
    if (untrackedKeystroke(doc, { from, to: from + del, insert })) shiftedCount += 1;
    doc.commit();
    assert.equal(shape(resolveFileCached(doc, "f1")), shape(resolveFile(doc, "f1")), `edit ${i} at ${from}`);
  }
  assert.ok(shiftedCount > 20, `the shift path ran ${shiftedCount} times`);
}

// A change imported from another document moves the version, so the cached
// state is not served for it.
{
  const a = makeDoc("hello world again", 1);
  const b = new LoroDoc();
  b.setPeerId(2);
  b.import(a.export({ mode: "snapshot" }));
  track(a, 6, 11, "", ME);
  const first = resolveFileCached(a, "f1");
  assert.equal(resolveFileCached(a, "f1"), first);
  track(b, 0, 0, "oh ", BOB);
  a.import(b.export({ mode: "update" }));
  const second = resolveFileCached(a, "f1");
  assert.notEqual(second, first);
  assert.equal(shape(second), shape(resolveFile(a, "f1")));
}

// shiftResolved gives up on an edit that touches a span or a gap, and moves
// whatever lies after an edit that does not.
{
  const doc = makeDoc("0123456789abcdefghij", 1);
  track(doc, 10, 10, "NEW", ME);
  track(doc, 3, 5, "", BOB);
  const state = resolveFile(doc, "f1");
  const [gap] = state.gaps;
  const [span] = state.changes.filter((c) => c.to > c.from);
  assert.equal(shiftResolved(state, [{ from: span.from + 1, to: span.from + 1, insert: "q" }]), null);
  assert.equal(shiftResolved(state, [{ from: span.to, to: span.to, insert: "q" }]), null);
  assert.equal(shiftResolved(state, [{ from: gap.at, to: gap.at, insert: "q" }]), null);
  assert.equal(shiftResolved(state, [{ from: gap.at - 1, to: gap.at, insert: "" }]), null);
  const moved = shiftResolved(state, [{ from: 0, to: 0, insert: "ab" }]);
  assert.equal(moved.gaps[0].at, gap.at + 2);
  assert.equal(moved.gaps[0].id, `gap@${gap.at + 2}`);
  const movedSpan = moved.changes.find((c) => c.id === span.id);
  assert.deepEqual([movedSpan.from, movedSpan.to], [span.from + 2, span.to + 2]);
  const between = shiftResolved(state, [{ from: gap.at + 2, to: gap.at + 4, insert: "" }]);
  assert.equal(between.gaps[0].at, gap.at);
  assert.equal(between.changes.find((c) => c.id === span.id).from, span.from - 2);
}

// A change whose span was deleted again keeps only its fragment. Its cursors
// stay stale, and once the mark has rested prune drops them: the row is read at
// its gap from then on and nothing is stale.
{
  const doc = makeDoc("the quick brown fox", 1);
  track(doc, 4, 9, "", ME);
  track(doc, 4, 4, "slow", ME);
  const inserted = resolveFile(doc, "f1").changes.find((c) => c.to > c.from);
  track(doc, inserted.from, inserted.to, "", ME);
  const id = inserted.id;
  const now = Date.now();
  assert.equal(resolveFile(doc, "f1").changes.some((c) => c.id === id), true);
  prune(doc, now);
  doc.commit();
  prune(doc, now + 120_000);
  doc.commit();
  const record = doc.getMap(CHANGES).get(id);
  assert.equal(record.get("start") instanceof Uint8Array, false);
  assert.equal(record.get("end") instanceof Uint8Array, false);
  const after = resolveFile(doc, "f1");
  const row = after.changes.find((c) => c.id === id);
  assert.ok(row, "the row is still listed");
  assert.equal(row.from, after.gaps[0].at);
  assert.equal(row.to, row.from);
  assert.equal(after.changes.some((c) => c.stale) || after.gaps.some((g) => g.stale), false);
  assert.equal(record.get("stale"), undefined);
}

// Prune resolves every file before it writes: resolving a stale cursor commits
// what is pending, so a write followed by another file's resolve would escape
// the caller's origin. The heals of two files stay pending until the caller
// commits them once, under the prune origin.
{
  const doc = new LoroDoc();
  for (const id of ["f1", "f2"]) {
    doc.getMap("files").setContainer(id, new LoroText()).insert(0, "the quick brown fox");
    trackedSplice(doc, id, 4, 9, "slow", ME, {});
  }
  doc.commit();
  for (const id of ["f1", "f2"]) {
    const row = resolveFile(doc, id).changes.find((c) => c.to > c.from);
    doc.getMap("files").get(id).delete(row.from, 1);
    doc.getMap("files").get(id).delete(row.to - 2, 1);
  }
  doc.commit();
  const now = Date.now();
  for (const id of ["f1", "f2"]) assert.equal(resolveFile(doc, id).changes.some((c) => c.stale) || resolveFile(doc, id).gaps.some((g) => g.stale), true);
  prune(doc, now);
  doc.commit();
  assert.equal(doc.getPendingTxnLength(), 0);
  const events = [];
  const off = doc.subscribe((e) => events.push(e));
  prune(doc, now + 120_000);
  assert.ok(doc.getPendingTxnLength() > 0, "prune left its writes pending");
  assert.equal(events.length, 0, "nothing committed during prune");
  doc.commit({ origin: PRUNE_ORIGIN });
  await Promise.resolve();
  off();
  assert.equal(events.length, 1);
  assert.equal(events[0].origin, PRUNE_ORIGIN);
  for (const id of ["f1", "f2"]) {
    const after = resolveFile(doc, id);
    assert.equal(after.changes.some((c) => c.stale) || after.gaps.some((g) => g.stale), false);
  }
}

// The planner agrees with the frozen copy of itself from before it was made
// linear, on random states with overlapping spans, several gaps to one point,
// own and other people's changes and fragments, and random batches of edits,
// tracked and not. The output is compared whole, order and states included.
{
  const rng = random(31);
  const text = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const people = [ME, BOB, ALICE];
  let cases = 0;
  for (let round = 0; round < 600; round++) {
    const changes = [];
    const count = rng.pick(9);
    for (let i = 0; i < count; i++) {
      const who = people[rng.pick(3)];
      const from = rng.pick(text.length);
      const to = rng.rnd() < 0.3 ? from : Math.min(text.length, from + 1 + rng.pick(14));
      changes.push({ id: `c${i}`, who: who.who, author: who.author, run: null, at: 1, from, to, ...(rng.rnd() < 0.1 ? { orphan: true } : {}) });
    }
    const gaps = [];
    let fragmentCount = 0;
    for (let i = 0, n = rng.pick(7); i < n; i++) {
      const at = rng.rnd() < 0.3 && gaps.length ? gaps[rng.pick(gaps.length)].at : rng.pick(text.length + 1);
      const fragments = [];
      for (let j = 0, m = 1 + rng.pick(3); j < m; j++) {
        const owner = changes.length && rng.rnd() < 0.9 ? changes[rng.pick(changes.length)].id : "ghost";
        const stored = rng.rnd() < 0.5;
        fragments.push({ change: owner, text: "d".repeat(1 + rng.pick(3)), ...(stored ? { id: `f${fragmentCount++}`, rank: j * 2 } : {}) });
      }
      gaps.push({ id: `g${i}`, at, fragments });
    }
    // Spans ordered as the resolver gives them, or in no order at all.
    if (rng.rnd() < 0.5) changes.sort((a, b) => a.from - b.from || a.to - b.to);
    const edits = [];
    let at = 0;
    for (let i = 0, n = 1 + rng.pick(3); i < n && at <= text.length; i++) {
      const from = at + rng.pick(Math.max(1, Math.floor((text.length - at) / 2)));
      const to = Math.min(text.length, from + (rng.rnd() < 0.5 ? 0 : rng.pick(rng.rnd() < 0.3 ? 30 : 4)));
      const insert = rng.rnd() < 0.6 ? "xyz".slice(0, 1 + rng.pick(3)) : "";
      edits.push({ from, to, insert });
      at = to + 1;
    }
    const me = people[rng.pick(2)];
    const untracked = rng.rnd() < 0.25;
    const run = async (plan) => {
      let n = 0;
      try {
        return plan(text, structuredClone({ changes, gaps }), structuredClone(edits), me, { now: 5, mintId: () => "new-" + ++n, untracked });
      } catch (error) {
        return { threw: String(error) };
      }
    };
    assert.deepEqual(await run(planEdits), await run(planEditsReference), `round ${round}`);
    cases += 1;
  }
  assert.equal(cases, 600);
}

// Tracked typing as the editor does it: each keystroke is planned against the
// cached state, written with the gaps no step touched left alone, and the state
// that was written is adopted. It must equal a fresh resolve every time.
function trackedKeystroke(doc, edits) {
  const text = doc.getMap("files").get("f1");
  const snapshot = resolveFileCached(doc, "f1");
  const before = text.toString();
  let adj = 0;
  for (const e of edits) {
    if (e.to > e.from) text.delete(e.from + adj, e.to - e.from);
    if (e.insert) text.insert(e.from + adj, e.insert);
    adj += e.insert.length - (e.to - e.from);
  }
  const plan = planEdits(before, snapshot, edits, ME, { now: Date.now(), mintId: () => crypto.randomUUID() });
  const touched = new Set();
  for (const item of [...plan.changes, ...plan.gaps]) if (item.state !== "kept") touched.add(item.id);
  const state = { changes: plan.changes.filter((c) => c.state !== "removed"), gaps: plan.gaps.filter((g) => g.state !== "removed") };
  const result = { adopted: false, kept: 0 };
  if (touched.size) {
    const planned = plannedWrite(snapshot, state, touched);
    result.kept = planned.gaps.filter((g) => g.state === "kept").length;
    const written = writePlanned(doc, "f1", planned);
    const adopted = writtenState(doc, planned, written, snapshot, edits);
    if (adopted) {
      adoptResolved(doc, "f1", adopted);
      result.adopted = true;
    }
  }
  doc.commit();
  return result;
}

{
  const rng = random(77);
  const doc = makeDoc("the quick brown fox jumps over the lazy dog ".repeat(40), 1);
  for (let i = 0; i < 60; i++) {
    const at = 10 + i * 25 + (i % 7);
    if (i % 2) track(doc, at, at + 6, "", i % 4 === 1 ? BOB : ME);
    else track(doc, at, at, "new", i % 4 === 0 ? ME : ALICE);
  }
  let adopted = 0;
  let kept = 0;
  for (let i = 0; i < 200; i++) {
    const state = resolveFileCached(doc, "f1");
    const len = doc.getMap("files").get("f1").length;
    let from;
    if (rng.rnd() < 0.7 && state.changes.length) {
      const c = state.changes[rng.pick(state.changes.length)];
      from = [c.from, c.to, c.from - 1, c.to + 1, c.from + 1][rng.pick(5)];
    } else from = rng.pick(len);
    from = Math.max(0, Math.min(len - 30, from));
    const edits = [];
    const del = rng.rnd() < 0.4 ? rng.pick(20) : 0;
    const insert = rng.rnd() < 0.7 ? "xyz".slice(0, 1 + rng.pick(3)) : "";
    if (!del && !insert) continue;
    edits.push({ from, to: from + del, insert });
    if (rng.rnd() < 0.2) {
      const second = from + del + 3 + rng.pick(10);
      edits.push({ from: second, to: second + rng.pick(3), insert: rng.rnd() < 0.5 ? "q" : "" });
    }
    const result = trackedKeystroke(doc, edits);
    if (result.adopted) adopted += 1;
    kept += result.kept;
    const cached = resolveFileCached(doc, "f1");
    const fresh = resolveFile(doc, "f1");
    assert.equal(shape(cached), shape(fresh), `keystroke ${i} at ${from}`);
    assert.deepEqual(cached.changes.map((c) => [c.id, c.who, c.run, c.at]), fresh.changes.map((c) => [c.id, c.who, c.run, c.at]), `keystroke ${i} rows`);
  }
  assert.ok(adopted > 100, `the written state was adopted ${adopted} times`);
  assert.ok(kept > 1000, `untouched gaps were kept ${kept} times`);
}

// A gap no step touched is not written again, and a gap the edit reaches is.
// The ranks of two fragment records are altered behind the planner's back: the
// one far from the keystroke is still altered afterwards, the one beside it was
// written from the plan.
{
  const doc = makeDoc("the quick brown fox jumps over the lazy dog ".repeat(12), 1);
  track(doc, 20, 25, "", ME);
  track(doc, 200, 205, "", ME);
  track(doc, 400, 405, "", ME);
  const text = doc.getMap("files").get("f1");
  const snapshot = resolveFileCached(doc, "f1");
  assert.equal(snapshot.gaps.length, 3);
  const [far, near] = [snapshot.gaps[0], snapshot.gaps[1]];
  const rank = (id) => doc.getMap(CHANGES).get(id).get("rank");
  const farId = far.fragments[0].id;
  const nearId = near.fragments[0].id;
  doc.getMap(CHANGES).get(farId).set("rank", 99);
  doc.getMap(CHANGES).get(nearId).set("rank", 99);
  doc.commit();
  const before = text.toString();
  text.insert(near.at, "Z");
  const edits = [{ from: near.at, to: near.at, insert: "Z" }];
  const plan = planEdits(before, snapshot, edits, ME, { now: 9, mintId: () => crypto.randomUUID() });
  const touched = new Set();
  for (const item of [...plan.changes, ...plan.gaps]) if (item.state !== "kept") touched.add(item.id);
  const state = { changes: plan.changes.filter((c) => c.state !== "removed"), gaps: plan.gaps.filter((g) => g.state !== "removed") };
  const planned = plannedWrite(snapshot, state, touched);
  const stateOf = (id) => planned.gaps.find((g) => g.state !== "removed" && g.fragments.some((f) => f.id === id)).state;
  assert.equal(stateOf(farId), "kept");
  assert.equal(stateOf(nearId), "set");
  // The far gap's snapshot counterpart is not listed for removal, and no
  // fragment that is live in a gap that stays is deleted.
  assert.equal(planned.gaps.filter((g) => g.state === "removed").some((g) => g.fragments.some((f) => f.id === farId)), false);
  writePlanned(doc, "f1", planned);
  assert.equal(rank(farId), 99);
  assert.notEqual(rank(nearId), 99);
  assert.ok(doc.getMap(CHANGES).get(farId) instanceof LoroMap);
}

// A kept change is not written, so its place is what its cursors say, which
// the plan can get wrong: a deletion just before an own insertion leaves the
// planner with an empty record at the deletion, while the cursors moved with
// the text and still hold the two characters. The state is then not adopted, or
// is the one a fresh resolve gives.
{
  const doc = makeDoc("the quick brown fox jumps over the lazy dog", 1);
  track(doc, 10, 10, "ab", ME);
  const row = resolveFile(doc, "f1").changes.find((c) => c.to > c.from);
  const text = doc.getMap("files").get("f1");
  const snapshot = resolveFileCached(doc, "f1");
  const before = text.toString();
  const edits = [{ from: row.from - 1, to: row.from, insert: "" }];
  text.delete(row.from - 1, 1);
  const plan = planEdits(before, snapshot, edits, ME, { now: 9, mintId: () => crypto.randomUUID() });
  const touched = new Set();
  for (const item of [...plan.changes, ...plan.gaps]) if (item.state !== "kept") touched.add(item.id);
  const state = { changes: plan.changes.filter((c) => c.state !== "removed"), gaps: plan.gaps.filter((g) => g.state !== "removed") };
  const planned = plannedWrite(snapshot, state, touched);
  const written = writePlanned(doc, "f1", planned);
  const adopted = writtenState(doc, planned, written, snapshot, edits);
  doc.commit();
  if (adopted) assert.equal(shape(adopted), shape(resolveFile(doc, "f1")));
  else assert.equal(adopted, null);
  const again = makeDoc("the quick brown fox jumps over the lazy dog", 3);
  track(again, 10, 10, "ab", ME);
  const at = resolveFile(again, "f1").changes.find((c) => c.to > c.from).from;
  trackedKeystroke(again, [{ from: at - 1, to: at, insert: "" }]);
  assert.equal(shape(resolveFileCached(again, "f1")), shape(resolveFile(again, "f1")));
}

// A fragment whose cursor lies inside another change's span, as concurrent
// edits leave it, reads at the span's start. A keystroke that splits the span
// sends it back to its cursor, so the written state is not adopted for it and
// the next read resolves.
{
  const doc = makeDoc("abcdefghijklmnop", 1);
  const text = doc.getMap("files").get("f1");
  putRecord(doc, "span", { kind: "change", file: "f1", who: "alice", author: "Alice", run: null, at: 1, start: text.getCursor(1, -1).encode(), end: text.getCursor(4, 1).encode() });
  putRecord(doc, "gone", { kind: "change", file: "f1", who: "bob", author: "Bob", run: null, at: 1, start: null, end: null });
  putRecord(doc, "frag", { kind: "fragment", file: "f1", who: "bob", author: "Bob", run: null, at: 1, change: "gone", text: "zz", rank: 0, start: text.getCursor(3, -1).encode() });
  doc.commit();
  const before = resolveFile(doc, "f1");
  const gap = before.gaps.find((g) => g.fragments.some((f) => f.id === "frag"));
  assert.equal(gap.at, 1, "the fragment reads at the span's start");
  assert.equal(gap.relocated, true, "and its gap says it was moved there");
  const result = trackedKeystroke(doc, [{ from: 2, to: 3, insert: "Q" }]);
  assert.equal(result.adopted, false, "a relocated gap is not adopted");
  assert.equal(shape(resolveFileCached(doc, "f1")), shape(resolveFile(doc, "f1")));
}

// Overlapping spans retain the first containing span in the supplied record
// order when resolving a fragment's location.
{
  const doc = makeDoc("abcdefghijklmnop", 1);
  const text = doc.getMap("files").get("f1");
  const span = (id, from, end) => putRecord(doc, id, {
    kind: "change", file: "f1", who: id, author: id,
    start: text.getCursor(from, -1).encode(), end: text.getCursor(end, 1).encode(),
  });
  const first = span("first", 2, 8);
  const second = span("second", 0, 10);
  const fragment = putRecord(doc, "fragment", {
    kind: "fragment", file: "f1", who: "carol", author: "Carol",
    start: text.getCursor(4, -1).encode(), change: "first", text: "x", rank: 0,
  });
  doc.commit();
  const gapAt = (entries) => resolveFile(doc, "f1", entries).gaps.find((g) => g.fragments.some((f) => f.id === "fragment"))?.at;
  assert.equal(gapAt([["first", first], ["second", second], ["fragment", fragment]]), 2);
  assert.equal(gapAt([["second", second], ["first", first], ["fragment", fragment]]), 0);
}

// A tracked batch of two replacements in one file gives the same text and the
// same change records as two single splices applied from the end back.
{
  const single = makeDoc("the cat and the dog");
  const batch = makeDoc("the cat and the dog");
  trackedSplice(single, "f1", 16, 19, "fox", ME);
  trackedSplice(single, "f1", 0, 3, "a", ME);
  trackedSplices(batch, "f1", [{ from: 0, to: 3, insert: "a" }, { from: 16, to: 19, insert: "fox" }], ME);
  single.commit();
  batch.commit();
  assert.equal(textOf(batch), textOf(single));
  assert.equal(listChanges(batch).length, listChanges(single).length);
}

console.log("track-changes: ok");
