import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function editAt(source, format, sourceNeedle, replacement, visualNeedle = sourceNeedle) {
  const doc = schema.nodeFromJSON(parse(source, format));
  const start = source.indexOf(sourceNeedle);
  assert.notEqual(start, -1);
  const map = createPositionMap(doc, source, format);
  const from = map.toVisual(start, 1);
  const to = map.toVisual(start + sourceNeedle.length, -1);
  assert.ok(Number.isInteger(from) && Number.isInteger(to), `${sourceNeedle} has editable source mapping`);
  assert.equal(doc.textBetween(from, to, "", ""), visualNeedle);
  const tr = new Transform(doc);
  tr.replaceWith(from, to, schema.text(replacement, doc.resolve(from).nodeAfter?.marks || []));
  return serialize(tr.doc.toJSON(), format);
}

test("escaped spaces in Markdown subscript are editable and retain native spelling", () => {
  const source = String.raw`The index is x~i\ j~ in the matrix.`;
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  let subscript;
  doc.descendants(node => {
    if (node.isText && node.marks.some(mark => mark.type.name === "subscript")) subscript = node;
  });
  assert.equal(subscript.text, "i j");
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
  assert.equal(editAt(source, "markdown", String.raw`i\ j`, "i k", "i j"), String.raw`The index is x~i\ k~ in the matrix.`);
});

test("Markdown inline code attribute lists remain editable and round trip exactly", () => {
  for (const [source, before, after] of [
    ["The function `lm()`{.r} fits the model.", "lm()", "log()"],
    [String.raw`A key-value form: ` + '`x <- 1`{.r key="value"}.', "x <- 1", "x <- 2"],
  ]) {
    const doc = schema.nodeFromJSON(parse(source, "markdown"));
    let code;
    doc.descendants(node => {
      if (node.isText && node.marks.some(mark => mark.type.name === "code")) code = node;
    });
    assert.equal(code?.text, before);
    assert.equal(serialize(doc.toJSON(), "markdown"), source);
    assert.equal(editAt(source, "markdown", before, after), source.replace(before, after));
  }
});

test("native Markdown spans keep their original tags while prose remains editable", () => {
  const source = "A <span class=\"note\">native span</span> inside a sentence.";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  let marked;
  doc.descendants(node => {
    if (node.isText && node.marks.some(mark => mark.type.name === "span")) marked = node;
  });
  assert.equal(marked?.text, "native span");
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
  assert.equal(editAt(source, "markdown", "native", "natural"), "A <span class=\"note\">natural span</span> inside a sentence.");
});

test("plain Markdown code and attribute-like code remain source atoms", () => {
  for (const token of ["`plain`", "`text`{=latex}"]) {
    const doc = schema.nodeFromJSON(parse(token, "markdown"));
    assert.equal(doc.firstChild.firstChild.type.name, "raw_inline");
    assert.equal(serialize(doc.toJSON(), "markdown"), token);
  }
});

test("planner escapes inserted spaces inside native Markdown scripts", () => {
  for (const [source, marker, expected] of [
    ["Test x~ab~", "subscript", String.raw`Test x~a\ b~`],
    ["Test x^ab^", "superscript", String.raw`Test x^a\ b^`],
  ]) {
    const doc = schema.nodeFromJSON(parse(source, "markdown"));
    let insertAt;
    doc.descendants((node, pos) => {
      if (node.isText && node.marks.some(mark => mark.type.name === marker)) insertAt = pos + 1;
    });
    assert.ok(Number.isInteger(insertAt));
    const before = EditorState.create({ schema, doc });
    const transaction = before.tr.insertText(" ", insertAt);
    const after = before.apply(transaction);
    const map = createPositionMap(doc, source, "markdown");
    const result = planTransaction({ before, after, source, format: "markdown", map });
    assert.equal(result.source, expected);
    assert.equal(planTransaction({ before, after, source, format: "markdown", map, transactions: [transaction] }).source, expected);
  }
});
