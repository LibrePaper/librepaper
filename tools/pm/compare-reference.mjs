#!/usr/bin/env node
// Usage: node tools/pm/compare-reference.mjs /absolute/frozen-checkout
import assert from "node:assert/strict";
import { readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

async function adapter(root, diagnostics = false) {
  const load = name => import(pathToFileURL(join(root, "web/src/lib/prosemirror", name)));
  const require = createRequire(join(root, "web/package.json"));
  // Use each checkout's own ESM ProseMirror classes, matching its source imports.
  const dependency = name => import(pathToFileURL(join(dirname(require.resolve(name)), "index.js")));
  const [core, positions, planner, { Schema }, { EditorState, TextSelection }, { canSplit, canJoin }] = await Promise.all([
    load("core.js"), load("positions.js"), load("planner.js"),
    dependency("prosemirror-model"), dependency("prosemirror-state"), dependency("prosemirror-transform"),
  ]);
  const advanced = await load("advanced.js"), native = await load("native.js");
  const ownership = diagnostics ? await load("ownership.js") : null;
  const schema = new Schema({ nodes: core.nodeSpecs, marks: core.markSpecs });
  return {
    core, advanced, fingerprint: native.fingerprint,
    read(source, format, owned = false) {
      const parsed = owned ? core.parseWithOwnership(source, format) : null;
      const json = parsed ? parsed.doc : core.parse(source, format);
      const doc = schema.nodeFromJSON(json);
      const walks = [];
      const map = positions.createPositionMap(doc, source, format, parsed ? (...args) => walks.push(args) : null);
      return { json, doc, map, ...(parsed ? {
        ownedCount: ownership.countMappedOwnership(json, doc, parsed.ownershipOf, walks),
      } : {}) };
    },
    operation(value, source, format, selection, operation) {
      const from = value.map.toVisualCaret(selection.from, 1);
      const to = value.map.toVisualCaret(selection.to, -1);
      if (!Number.isInteger(from) || !Number.isInteger(to) || from > to) return { skipped: "selection-unmapped" };
      const before = EditorState.create({ schema, doc: value.doc,
        selection: TextSelection.create(value.doc, from, to) });
      const transaction = before.tr;
      const $from = before.selection.$from;
      if ($from.parent.type.name !== "paragraph") return { skipped: "not-paragraph" };
      if (operation === "insert") transaction.insertText("xy");
      else if (operation === "delete") {
        if (from - $from.start() < 2) return { skipped: "no-preceding-text" };
        transaction.delete(from - 2, from);
      } else if (operation === "strong-add") {
        const end = Math.min(from + 2, $from.end());
        if (end <= from || !schema.marks.strong) return { skipped: "no-mark-range" };
        transaction.addMark(from, end, schema.marks.strong.create());
        transaction.setSelection(TextSelection.create(transaction.doc, from, end));
      } else if (operation === "strong-remove") {
        if (from === to) return { skipped: "no-selected-mark-range" };
        transaction.removeMark(from, to, schema.marks.strong);
      } else if (operation === "split") {
        if (to <= $from.start() || to >= $from.end() || !canSplit(value.doc, to)) return { skipped: "cannot-split" };
        transaction.setSelection(TextSelection.create(transaction.doc, to));
        transaction.split(to);
      } else if (operation === "join") {
        const boundary = $from.before();
        if (!canJoin(value.doc, boundary)) return { skipped: "cannot-join" };
        transaction.join(boundary);
      }
      const after = before.apply(transaction);
      let plan;
      try {
        plan = planner.planTransaction({ before, after, source, format,
          map: value.map, transactions: [transaction] });
      } catch (error) {
        if (format === "typst" && error instanceof Error && error.message === "Cannot safely update Typst list rows") {
          return { skipped: "serialization-refused", reason: error.message };
        }
        throw error;
      }
      if (typeof plan.reason === "string") return { skipped: "planner-declined", reason: plan.reason };
      let applied = source;
      for (const change of [...plan.changes].sort((a, b) => b.from - a.from)) {
        assert.equal(source.slice(change.from, change.to), change.expected, `${operation}: native change guard`);
        applied = applied.slice(0, change.from) + change.insert + applied.slice(change.to);
      }
      assert.equal(applied, plan.source, `${operation}: applying guarded changes`);
      const fresh = schema.nodeFromJSON(core.parse(plan.source, format));
      // Raw source bookkeeping is stale in after.doc. PM positions survive only
      // when the fresh parse has the same text and node structure.
      const shape = node => ({ type: node.type.name, ...(node.isText ? { text: node.text } : {}),
        content: node.content.content.map(shape) });
      const compatible = JSON.stringify(shape(after.doc)) === JSON.stringify(shape(fresh));
      const afterMap = positions.createPositionMap(fresh, plan.source, format);
      return { changes: plan.changes, source: plan.source,
        before: comparable(before.doc.toJSON(), true), after: comparable(after.doc.toJSON(), true),
        visualSelection: { from: after.selection.from, to: after.selection.to },
        selection: compatible ? { from: afterMap.toSource(after.selection.from, 1), to: afterMap.toSource(after.selection.to, -1) }
          : { from: null, to: null } };
    },
    insert(value, source, format, offset) {
      const position = value.map.toVisual(offset, 1);
      if (!Number.isInteger(position)) return { skipped: "target-unmapped" };
      const before = EditorState.create({ schema, doc: value.doc });
      const transaction = before.tr.insertText("x", position);
      const plan = planner.planTransaction({ before, after: before.apply(transaction), source, format,
        map: value.map, transactions: [transaction] });
      if (typeof plan.reason === "string") return { skipped: "planner-declined", reason: plan.reason };
      if (plan.source === source || !plan.changes.length) return { skipped: "planner-no-op", changes: plan.changes, source: plan.source };
      return { changes: plan.changes, source: plan.source };
    },
  };
}

// Exact fingerprint subtrees whose only approved addition is a proven body range.
const addedBounds = new Set(), addedOwners = new Set();
const ownerKey = attrs => JSON.stringify([attrs?.raw, attrs?.environment, attrs?.bodyStart, attrs?.bodyEnd]);
function proveBounds(current, frozen, reference, label) {
  if (!current || !frozen || current.type !== frozen.type) return;
  const a = current.attrs, b = frozen.attrs;
  if (current.type === "container" && a?.format === "latex" && b?.bodyStart == null &&
      Number.isInteger(a.bodyStart) && Number.isInteger(a.bodyEnd)) {
    assert.equal(a.raw, b.raw, `${label}: body owner source`);
    const range = reference.advanced.latexEnvironment(b.raw, /^\s*/.exec(b.raw)[0].length);
    assert.equal(range?.environment, b.environment, `${label}: body environment`);
    let start = range.openEnd, titleAt = start;
    if (b.environment !== "questions") while (/[ \t\r\n]/.test(b.raw[titleAt] || "")) titleAt++;
    if (b.raw[titleAt] === "[") {
      start = reference.advanced.optionalLabelEnd(b.raw, titleAt);
      assert.equal(Number.isInteger(start), true, `${label}: optional title end`);
    }
    if (b.labelPrefix) {
      assert.equal(b.raw.slice(start, start + b.labelPrefix.length), b.labelPrefix, `${label}: label prefix`);
      start += b.labelPrefix.length;
    }
    assert.equal(a.bodyStart, start, `${label}: parser-owned body start`);
    assert.equal(a.bodyEnd, range.closeStart, `${label}: parser-owned body end`);
    const clean = JSON.parse(reference.fingerprint(frozen));
    clean.attrs = { ...clean.attrs, bodyStart: start, bodyEnd: range.closeStart };
    addedBounds.add(boundsKey(clean));
    addedOwners.add(ownerKey(a));
  }
  for (let index = 0; index < (current.content?.length || 0); index++) {
    proveBounds(current.content[index], frozen.content?.[index], reference, `${label}/${index}`);
  }
}
function boundsKey(node) {
  const { bodyStart, bodyEnd, ...attrs } = node.attrs || {};
  return JSON.stringify([bodyStart, bodyEnd, { ...node, attrs }]);
}
function comparablePair(current, frozen, reference, label) {
  proveBounds(current, frozen, reference, label);
  return [comparable(current), comparable(frozen)];
}

// Only the schema-added mark policy is irrelevant to parser equivalence.
function comparable(value, pmProjection = false) {
  if (Array.isArray(value)) return value.map(item => comparable(item, pmProjection));
  if (!value || typeof value !== "object") return value;
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "marks") result[key] = item.map(mark => {
      const copy = comparable(mark, pmProjection);
      if (copy.attrs) delete copy.attrs.emptyPolicy;
      return copy;
    });
    else if ((key === "original" || key === "bodyOriginal") && typeof item === "string" && item.startsWith("{")) {
      result[key] = JSON.stringify(comparable(JSON.parse(item)));
    } else result[key] = comparable(item, pmProjection);
  }
  if (result.type === "container" && (addedOwners.has(ownerKey(result.attrs)) || addedBounds.has(boundsKey(result)))) {
    if (pmProjection) {
      result.attrs.bodyStart = null;
      result.attrs.bodyEnd = null;
    } else {
      delete result.attrs.bodyStart;
      delete result.attrs.bodyEnd;
    }
    if (!Object.keys(result.attrs).length) delete result.attrs;
  }
  return result;
}

async function main() {
  const reference = process.argv[2];
  if (!reference || !isAbsolute(reference) || process.argv.length !== 3) {
    throw new Error("Usage: node tools/pm/compare-reference.mjs /absolute/frozen-checkout");
  }
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  assert.notEqual(await realpath(root), await realpath(reference), "Reference must be a distinct checkout");
  const fixtures = JSON.parse(await readFile(join(root, "tools/syntax-inventory/edits/fixtures.json"), "utf8"));
  const [current, frozen] = await Promise.all([adapter(root, true), adapter(reference)]);
  const counts = { fixtures: 0, variantComparisons: 0, edits: 0, endpointComparisons: 0, nonExactRoundtrips: 0, skips: {}, declines: {}, ownedBlocks: 0, ownedFixtures: 0, ownedByFormat: {}, operations: {} };
  const skip = reason => { counts.skips[reason] = (counts.skips[reason] || 0) + 1; };
  for (const fixture of fixtures) {
    const { id, source, format } = fixture;
    addedBounds.clear();
    addedOwners.clear();
    const ordinary = current.read(source, format), b = frozen.read(source, format);
    const owned = current.read(source, format, true);
    assert.equal(Number.isInteger(owned.ownedCount) && owned.ownedCount >= 0, true, `${id}: invalid owned count`);
    counts.ownedBlocks += owned.ownedCount;
    counts.ownedByFormat[format] = (counts.ownedByFormat[format] || 0) + owned.ownedCount;
    if (owned.ownedCount > 0) counts.ownedFixtures++;
    for (const [variant, a] of [["ordinary", ordinary], ["owned", owned]]) {
      const label = `${id}/${variant}`;
      counts.variantComparisons++;
      assert.deepEqual(...comparablePair(a.json, b.json, frozen, `${label}: parse`), `${label}: parse`);
      const written = current.core.serialize(a.json, format);
      const referenceWritten = frozen.core.serialize(b.json, format);
      assert.equal(written, referenceWritten, `${label}: serialization`);
      // The frozen parser determines whether this fixture supports exact roundtrip.
      if (referenceWritten === source) assert.equal(written, source, `${label}: exact native roundtrip`);
      else counts.nonExactRoundtrips++;
      assert.equal(a.doc.content.size, b.doc.content.size, `${label}: visual size`);
      for (const assoc of [-1, 1]) {
        for (let offset = 0; offset <= source.length; offset++) {
          for (const method of ["toVisual", "toVisualCaret"]) {
            assert.equal(a.map[method](offset, assoc), b.map[method](offset, assoc), `${label}: ${method} ${offset} assoc ${assoc}`);
            counts.endpointComparisons++;
          }
        }
        for (let position = 0; position <= a.doc.content.size; position++) {
          assert.equal(a.map.toSource(position, assoc), b.map.toSource(position, assoc), `${label}: toSource ${position} assoc ${assoc}`);
          counts.endpointComparisons++;
        }
      }
      const target = fixture.type?.[0];
      if (!target) skip("no-annotated-prose");
      else {
        assert.equal(source.slice(target.at, target.at + target.text.length), target.text, `${label}: invalid annotation`);
        const left = current.insert(a, source, format, target.at);
        const right = frozen.insert(b, source, format, target.at);
        assert.deepEqual(left, right, `${label}: annotated insertion`);
        if (left.skipped) {
          skip(left.skipped);
          if (left.reason) counts.declines[left.reason] = (counts.declines[left.reason] || 0) + 1;
        } else {
          assert.notEqual(left.source, source, `${label}: successful insertion is a no-op`);
          assert.equal(left.changes.length > 0, true, `${label}: successful insertion has no changes`);
          counts.edits++;
        }
      }
    }
    const target = fixture.type?.[0];
    if (target) {
      for (const variant of ["ordinary", "owned"]) {
        for (const pair of [["insert", "delete"], ["strong-add", "strong-remove"], ["split", "join"]]) {
          let liveSource = source;
          let selection = { from: target.at, to: pair[0] === "split"
            ? target.at + Math.min(2, target.text.length) : target.at };
          let blocked = false;
          for (const operation of pair) {
            const label = `${id}/${variant}/${operation}`;
            const row = counts.operations[operation] ||= { applied: 0, noOp: 0, skipped: {} };
            const skipped = reason => { row.skipped[reason] = (row.skipped[reason] || 0) + 1; };
            if (blocked) { skipped("previous-operation-unavailable"); continue; }
            const leftBefore = current.read(liveSource, format, variant === "owned");
            const rightBefore = frozen.read(liveSource, format);
            assert.deepEqual(...comparablePair(leftBefore.json, rightBefore.json, frozen, `${label}: before reparse`), `${label}: before reparse`);
            const run = (implementation, before, name) => {
              try {
                return implementation.operation(before, liveSource, format, selection, operation);
              } catch (error) {
                throw new Error(`${label}/${name}: ${error.message}`, { cause: error });
              }
            };
            const left = run(current, leftBefore, "current");
            const right = run(frozen, rightBefore, "reference");
            assert.deepEqual(left, right, `${label}: plan, guard, document and selection`);
            if (left.skipped) {
              skipped(left.reason || left.skipped);
              blocked = true;
              continue;
            }
            if (left.source === liveSource) row.noOp++;
            else row.applied++;
            liveSource = left.source;
            const next = current.read(liveSource, format, variant === "owned");
            const referenceNext = frozen.read(liveSource, format);
            assert.deepEqual(...comparablePair(next.json, referenceNext.json, frozen, `${label}: after reparse`), `${label}: after reparse`);
            assert.equal(current.core.serialize(next.json, format), frozen.core.serialize(referenceNext.json, format), `${label}: after serialization`);
            if (!Number.isInteger(left.selection.from) || !Number.isInteger(left.selection.to)) {
              skipped("continued-selection-unmapped");
              blocked = true;
              continue;
            }
            selection = left.selection;
            for (const endpoint of [selection.from, selection.to]) {
              for (const assoc of [-1, 1]) assert.equal(next.map.toVisualCaret(endpoint, assoc),
                referenceNext.map.toVisualCaret(endpoint, assoc), `${label}: reparsed selection ${endpoint}/${assoc}`);
            }
          }
        }
      }
    }
    counts.fixtures++;
  }
  for (const operation of ["insert", "delete", "strong-add", "strong-remove", "split", "join"]) {
    assert.equal((counts.operations[operation]?.applied || 0) > 0, true, `${operation}: no successful non-no-op comparisons`);
  }
  // Preserve diagnostic coverage recorded by the frozen-inventory R19 trial.
  assert.equal(counts.ownedBlocks, 7018, "matching mapped descriptor count");
  assert.equal(counts.ownedFixtures, 2116, "fixtures with matching mapped descriptors");
  assert.deepEqual(counts.ownedByFormat, { latex: 3149, markdown: 714, quarto: 940, typst: 2215 }, "mapped descriptors by format");
  console.log(JSON.stringify(counts));
}

main().catch(error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
