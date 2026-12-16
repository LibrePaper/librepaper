import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const cases = [
  ["*", "\\*"], ["_", "\\_"], ["#", "\\#"], ["[", "\\["], ["\\", "\\\\"],
];

function docFor(source, format) { return schema.nodeFromJSON(parse(source, format)); }

function targetIn(doc, target) {
  let found;
  doc.descendants((node, pos) => {
    if (!found && node.isText) {
      const offset = node.text.indexOf(target);
      if (offset >= 0) found = { node, from: pos + offset };
    }
  });
  assert.ok(found, `decoded prose contains ${JSON.stringify(target)}`);
  return found;
}

test("Markdown and Quarto prose decode authored escapes without changing native round trips", () => {
  for (const format of ["markdown", "quarto"]) {
    const prefix = format === "quarto" ? "---\ntitle: Escaped punctuation\n---\n\n" : "";
    for (const [character, escaped] of cases) {
      const source = `${prefix}Before${escaped}After. **bold** stays.\n`;
      const doc = docFor(source, format);
      assert.equal(serialize(doc.toJSON(), format), source, `${format} ${character}: original spelling is unchanged`);
      assert.ok(targetIn(doc, "bold").node.marks.some(mark => mark.type.name === "strong"), `${format} ${character}: unescaped strong syntax remains formatted`);
      const target = targetIn(doc, `Before${character}After.`);
      const map = createPositionMap(doc, source, format);
      const sourceEscape = source.indexOf(escaped);
      const visualEscape = target.from + "Before".length;
      assert.equal(map.toSource(visualEscape), sourceEscape, `${format} ${character}: visual start maps before source escape`);
      assert.equal(map.toSource(visualEscape + 1), sourceEscape + escaped.length, `${format} ${character}: visual end maps after full source escape`);
      if (escaped.length === 2) assert.equal(map.toVisual(sourceEscape + 1), null, `${format} ${character}: source position inside escape has no visual caret`);

      const before = EditorState.create({ schema, doc });
      const transaction = before.tr.insertText("x", visualEscape + 1);
      const after = before.apply(transaction);
      const result = planTransaction({ before, after, source, format, map, transactions: [transaction] });
      const expected = source.replace(`${escaped}After.`, `${escaped}xAfter.`);
      assert.equal(result.reason, undefined, `${format} ${character}: subsequent prose insertion is plannable`);
      assert.equal(result.source, expected, `${format} ${character}: insertion preserves the exact escape`);
      assert.equal(serialize(after.doc.toJSON(), format), expected, `${format} ${character}: direct serialization retains the exact escape`);
      assert.equal(serialize(docFor(expected, format).toJSON(), format), expected, `${format} ${character}: edited source reparses losslessly`);
      assert.ok(targetIn(docFor(expected, format), `Before${character}xAfter.`), `${format} ${character}: reparsed visual prose omits escape slash`);
    }

    const source = `${prefix}A [^linked](https://example.org) reference, escaped \\[^escaped], and \`[^code]\`. A real note[^real].`;
    const doc = docFor(source, format);
    const target = targetIn(doc, "reference");
    const state = EditorState.create({ schema, doc });
    const after = state.apply(state.tr.insertText("X", target.from + 3));
    assert.equal(serialize(after.doc.toJSON(), format), source.replace("reference", "refXerence"), `${format}: adjacent edit preserves link, escaped reference and code spelling`);
  }
});

test("heading edits retain escaped Markdown spelling", () => {
  for (const format of ["markdown", "quarto"]) {
    const prefix = format === "quarto" ? "---\ntitle: Escapes\n---\n\n" : "";
    const source = `${prefix}# Before \\*After*\n\n- item\n`;
    const doc = docFor(source, format);
    const target = targetIn(doc, "Before *After");
    const state = EditorState.create({ schema, doc });
    const after = state.apply(state.tr.insertText("x", target.from + 6));
    assert.equal(serialize(after.doc.toJSON(), format), source.replace("Before", "Beforex"), `${format}: heading source escape survives adjacent edit`);
    for (const list of ["-", "1."]) {
      const listSource = `${prefix}${list} Before \\*After*\n`;
      const listDoc = docFor(listSource, format);
      const listTarget = targetIn(listDoc, "Before *After");
      const listState = EditorState.create({ schema, doc: listDoc });
      const listAfter = listState.apply(listState.tr.insertText("x", listTarget.from + 6));
      assert.equal(serialize(listAfter.doc.toJSON(), format), listSource.replace("Before", "Beforex"), `${format} ${list}: list item source escape survives adjacent edit`);
    }
  }
});
