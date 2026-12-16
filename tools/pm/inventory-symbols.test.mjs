import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const inventory = readFileSync(join(root, "tools/syntax-inventory/names/typst/symbols.tsv"), "utf8")
  .trim().split("\n").slice(1).map(line => line.split("\t")).filter(([path]) => path.startsWith("sym.") || path.startsWith("emoji."))
  .map(([path, value]) => [path, value]).filter(([, value]) => value && !/[\p{Cc}\p{Cf}\p{Z}\s]/u.test(value) && !/^\p{M}/u.test(value));
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const literals = doc => {
  const found = [];
  doc.descendants((node, pos) => { if (node.type.name === "literal") found.push({ node, pos }); });
  return found;
};

test("all explicit visible Typst sym and emoji inventory paths map as literal atoms", () => {
  assert.ok(inventory.length > 2500, `full visible inventory loaded (${inventory.length})`);
  for (const [path, value] of inventory) {
    for (const standalone of [false, true]) {
      const spelling = `#${path}`;
      const source = standalone ? `Before.\n\n${spelling}\n\nAfter.` : `Before ${spelling} after`;
      const doc = schema.nodeFromJSON(parse(source, "typst"));
      doc.check();
      assert.equal(serialize(doc.toJSON(), "typst"), source);
      const atom = literals(doc).find(({ node }) => node.attrs.raw === spelling);
      assert.ok(atom, `visible literal atom ${spelling}`);
      assert.equal(atom.node.attrs.value, value);
      const map = createPositionMap(doc, source, "typst");
      const offset = source.indexOf(spelling);
      assert.equal(map.toVisual(offset), atom.pos, `${path} source maps to atom position`);
      assert.equal(map.toSource(atom.pos), offset, `${path} atom maps to native source`);
      const state = EditorState.create({ schema, doc });
      const start = source.lastIndexOf(standalone ? "After." : "after");
      const from = map.toVisual(start, 1);
      assert.ok(Number.isInteger(from));
      const tr = state.tr.insertText("Later", from, from + 5);
      const result = planTransaction({ before: state, after: state.apply(tr), source, format: "typst", map, transactions: [tr] });
      assert.equal(result.source, source.slice(0, start) + "Later" + source.slice(start + 5), spelling);
    }
  }
});

test("unknown longer chains, suffixes, code and math remain source text", () => {
  const source = "#sym.dash.enough #sym.dash.en_日本 #sym.dash.en.more `#sym.dash.en` $x + #sym.dash.en$";
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.equal(literals(doc).length, 0);
});

test("unicode inventory excludes invisible/control entries but retains variation selectors", () => {
  assert.ok(inventory.some(([, value]) => /\ufe0f/u.test(value)), "emoji variation selectors remain in visible values");
  assert.ok(inventory.every(([, value]) => !/[\p{Cc}\p{Cf}\p{Z}\s]/u.test(value) && !/^\p{M}/u.test(value)));
});
