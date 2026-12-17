#!/usr/bin/env node
// Usage: node tools/pm/compare-reference.mjs /absolute/frozen-checkout
import assert from "node:assert/strict";
import { readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

async function adapter(root) {
  const load = name => import(pathToFileURL(join(root, "web/src/lib/prosemirror", name)));
  const require = createRequire(join(root, "web/package.json"));
  // Use each checkout's own ESM ProseMirror classes, matching its source imports.
  const dependency = name => import(pathToFileURL(join(dirname(require.resolve(name)), "index.js")));
  const [core, positions, planner, { Schema }, { EditorState }] = await Promise.all([
    load("core.js"), load("positions.js"), load("planner.js"),
    dependency("prosemirror-model"), dependency("prosemirror-state"),
  ]);
  const schema = new Schema({ nodes: core.nodeSpecs, marks: core.markSpecs });
  return {
    core,
    read(source, format) {
      const json = core.parse(source, format);
      const doc = schema.nodeFromJSON(json);
      return { json, doc, map: positions.createPositionMap(doc, source, format) };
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

// Only the schema-added mark policy is irrelevant to parser equivalence.
function comparable(value) {
  if (Array.isArray(value)) return value.map(comparable);
  if (!value || typeof value !== "object") return value;
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "marks") result[key] = item.map(mark => {
      const copy = comparable(mark);
      if (copy.attrs) delete copy.attrs.emptyPolicy;
      return copy;
    });
    else result[key] = comparable(item);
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
  const [current, frozen] = await Promise.all([adapter(root), adapter(reference)]);
  const counts = { fixtures: 0, edits: 0, endpointComparisons: 0, nonExactRoundtrips: 0, skips: {}, declines: {} };
  const skip = reason => { counts.skips[reason] = (counts.skips[reason] || 0) + 1; };
  for (const fixture of fixtures) {
    const { id, source, format } = fixture;
    const a = current.read(source, format), b = frozen.read(source, format);
    assert.deepEqual(comparable(a.json), comparable(b.json), `${id}: parse`);
    const written = current.core.serialize(a.json, format);
    const referenceWritten = frozen.core.serialize(b.json, format);
    assert.equal(written, referenceWritten, `${id}: serialization`);
    // The frozen parser determines whether this fixture supports exact roundtrip.
    if (referenceWritten === source) assert.equal(written, source, `${id}: exact native roundtrip`);
    else counts.nonExactRoundtrips++;
    assert.equal(a.doc.content.size, b.doc.content.size, `${id}: visual size`);
    for (const assoc of [-1, 1]) {
      for (let offset = 0; offset <= source.length; offset++) {
        for (const method of ["toVisual", "toVisualCaret"]) {
          assert.equal(a.map[method](offset, assoc), b.map[method](offset, assoc), `${id}: ${method} ${offset} assoc ${assoc}`);
          counts.endpointComparisons++;
        }
      }
      for (let position = 0; position <= a.doc.content.size; position++) {
        assert.equal(a.map.toSource(position, assoc), b.map.toSource(position, assoc), `${id}: toSource ${position} assoc ${assoc}`);
        counts.endpointComparisons++;
      }
    }
    const target = fixture.type?.[0];
    if (!target) skip("no-annotated-prose");
    else {
      assert.equal(source.slice(target.at, target.at + target.text.length), target.text, `${id}: invalid annotation`);
      const left = current.insert(a, source, format, target.at);
      const right = frozen.insert(b, source, format, target.at);
      assert.deepEqual(left, right, `${id}: annotated insertion`);
      if (left.skipped) {
        skip(left.skipped);
        if (left.reason) counts.declines[left.reason] = (counts.declines[left.reason] || 0) + 1;
      } else {
        assert.notEqual(left.source, source, `${id}: successful insertion is a no-op`);
        assert.equal(left.changes.length > 0, true, `${id}: successful insertion has no changes`);
        counts.edits++;
      }
    }
    counts.fixtures++;
  }
  console.log(JSON.stringify(counts));
}

main().catch(error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
