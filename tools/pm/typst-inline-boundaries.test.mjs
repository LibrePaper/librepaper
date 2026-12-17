import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function editAfterExpression(source, expression, replacement) {
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  const at = source.indexOf(expression) + expression.length;
  assert.ok(at >= expression.length, `Expected ${expression} in source`);
  const map = createPositionMap(doc, source, "typst");
  const from = map.toVisual(at, 1);
  const to = map.toVisual(at + 1, -1);
  assert.ok(Number.isInteger(from) && Number.isInteger(to), `Expected editable punctuation after ${expression}`);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, from, to);
  const live = before.apply(transaction).doc;
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "typst", map, transactions: [transaction] });
  assert.equal(result.reason, undefined);
  const fresh = schema.nodeFromJSON(parse(result.source, "typst"));
  assert.equal(serialize(fresh.toJSON(), "typst"), result.source);
  const inlineChildren = root => {
    let found;
    root.descendants(node => {
      if (!found && node.type.name === "paragraph" && node.textContent.includes("Zebra")) found = node.content.toJSON();
    });
    return found;
  };
  assert.deepEqual(inlineChildren(live), inlineChildren(fresh), "edited inline syntax has the same parsed structure after reload");
  return result.source;
}

function deleteSpaceAfterExpression(source, expression) {
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  const at = source.indexOf(expression) + expression.length;
  const map = createPositionMap(doc, source, "typst");
  const from = map.toVisual(at, 1), to = map.toVisual(at + 1, -1);
  assert.ok(Number.isInteger(from) && Number.isInteger(to));
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.delete(from, to);
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "typst", map, transactions: [transaction] });
  assert.equal(result.reason, undefined);
  const fresh = schema.nodeFromJSON(parse(result.source, "typst"));
  assert.equal(serialize(fresh.toJSON(), "typst"), result.source);
  return result.source;
}

function replaceText(source, target, replacement) {
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  const at = source.indexOf(target);
  assert.ok(at >= 0, `Expected ${target} in source`);
  const map = createPositionMap(doc, source, "typst");
  const from = map.toVisual(at, 1), to = map.toVisual(at + target.length, -1);
  assert.ok(Number.isInteger(from) && Number.isInteger(to));
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, from, to);
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "typst", map, transactions: [transaction] });
  assert.equal(result.reason, undefined);
  const fresh = schema.nodeFromJSON(parse(result.source, "typst"));
  assert.equal(serialize(fresh.toJSON(), "typst"), result.source);
  const inlineChildren = root => {
    let found;
    root.descendants(node => {
      if (!found && node.type.name === "paragraph" && node.textContent.includes("after.")) found = node.content.toJSON();
    });
    return found;
  };
  assert.deepEqual(inlineChildren(before.apply(transaction).doc), inlineChildren(fresh));
  return result.source;
}

function insertAfter(source, expression, text) {
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  const offset = source.indexOf(expression) + expression.length;
  const map = createPositionMap(doc, source, "typst");
  const at = map.toVisual(offset, 1);
  assert.ok(Number.isInteger(at));
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(text, at);
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "typst", map, transactions: [transaction] });
  assert.equal(result.reason, undefined);
  assert.equal(serialize(schema.nodeFromJSON(parse(result.source, "typst")).toJSON(), "typst"), result.source);
  return result.source;
}

const cases = [
  {
    name: "word after a Typst citation reference",
    source: "Before stays.\n\nThe estimate is uncertain.#footnote[Sample size was small.] <fn-sample>\nSee the note at @fn-sample.\n\nAfter stays.\n",
    expression: "@fn-sample",
    expected: "Before stays.\n\nThe estimate is uncertain.#footnote[Sample size was small.] <fn-sample>\nSee the note at @fn-sample\\Zebra\n\nAfter stays.\n",
  },
  {
    name: "word after an array variable",
    source: "Before stays.\n\n#let items = (1, 2)\n#items.push(3)\n#items.insert(0, 0)\n#let last = items.pop()\n#let _ = items.remove(1)\nLast removed: #last.\n\nAfter stays.\n",
    expression: "#last",
    expected: "Before stays.\n\n#let items = (1, 2)\n#items.push(3)\n#items.insert(0, 0)\n#let last = items.pop()\n#let _ = items.remove(1)\nLast removed: #last;Zebra\n\nAfter stays.\n",
  },
  {
    name: "word after a JSON field expression",
    source: "Before stays.\n\n#let data = json(bytes(\"{\\\"name\\\": \\\"Ada\\\", \\\"age\\\": 36}\"))\n#data.name is #data.age.\n\nAfter stays.\n",
    expression: "#data.age",
    expected: "Before stays.\n\n#let data = json(bytes(\"{\\\"name\\\": \\\"Ada\\\", \\\"age\\\": 36}\"))\n#data.name is #data.age;Zebra\n\nAfter stays.\n",
  },
  {
    name: "word after a YAML field expression",
    source: "Before stays.\n\n#let cfg = yaml(bytes(\"title: Notes\\nauthor: Ada\"))\n#cfg.title by #cfg.author.\n\nAfter stays.\n",
    expression: "#cfg.author",
    expected: "Before stays.\n\n#let cfg = yaml(bytes(\"title: Notes\\nauthor: Ada\"))\n#cfg.title by #cfg.author;Zebra\n\nAfter stays.\n",
  },
];

for (const item of cases) {
  test(`${item.name} keeps the expression boundary invisible and stable`, () => {
    assert.equal(editAfterExpression(item.source, item.expression, "Zebra"), item.expected);
  });
}

test("Typst semicolon separators are hidden in mapped text and retained in serialization", () => {
  const source = "Before. #data.age;Zebra after.\n";
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const paragraph = doc.firstChild;
  assert.equal(paragraph.child(1).type.name, "raw_inline");
  assert.equal(paragraph.child(1).attrs.value, "#data.age");
  assert.equal(paragraph.child(2).text, "Zebra after.");
  const map = createPositionMap(doc, source, "typst");
  const zebraAt = source.indexOf("Zebra");
  const visual = map.toVisual(zebraAt, 1);
  assert.ok(Number.isInteger(visual));
  assert.equal(doc.textBetween(visual, visual + "Zebra".length), "Zebra");
});

test("existing Typst semicolon atoms keep their source boundary before following words or spaces", () => {
  for (const source of [
    "Before. #word;s here.\n",
    "Before. #word; s here.\n",
  ]) {
    const doc = schema.nodeFromJSON(parse(source, "typst"));
    assert.equal(serialize(doc.toJSON(), "typst"), source);
  }
  const attached = schema.nodeFromJSON(parse("Before. #word;s here.\n", "typst")).firstChild;
  const atom = Array.from({ length: attached.childCount }, (_, index) => attached.child(index)).find(child => child.type.name === "raw_inline");
  assert.equal(atom.attrs.value, "#word");
  assert.ok(attached.textContent.includes("s here."));
});

test("deleting a space between a Typst code expression or reference and prose adds only an invisible separator", () => {
  const expressionSource = "Before. #last Apple after.\n";
  assert.equal(deleteSpaceAfterExpression(expressionSource, "#last"), "Before. #last;Apple after.\n");
  const referenceSource = "Before. @fn-sample Apple after.\n";
  assert.equal(deleteSpaceAfterExpression(referenceSource, "@fn-sample"), "Before. @fn-sample\\Apple after.\n");
});

test("Typst boundaries are removed when edited prose no longer needs an escape", () => {
  const citation = "Before. @fn-sample\\Zebra after.\n";
  assert.equal(replaceText(citation, "Zebra", " Zebra"), "Before. @fn-sample Zebra after.\n");
  assert.equal(replaceText(citation, "Zebra", ""), "Before. @fn-sample after.\n");
  const expression = "Before. #last;Zebra after.\n";
  assert.equal(replaceText(expression, "Zebra", " Zebra"), "Before. #last Zebra after.\n");
  assert.equal(replaceText(expression, "Zebra", ""), "Before. #last after.\n");
});

test("Typst literal symbols retain their terminator across adjacent text edits", () => {
  assert.equal(insertAfter("Before. #sym.dash.em next.\n", "#sym.dash.em", "x"), "Before. #sym.dash.em;x next.\n");
  assert.equal(insertAfter("Before. #sym.dash.em; next.\n", "#sym.dash.em;", "x"), "Before. #sym.dash.em;x next.\n");
  assert.equal(replaceText("Before. #sym.dash.em;Zebra after.\n", "Zebra", ""), "Before. #sym.dash.em; after.\n");
});
