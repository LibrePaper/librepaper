import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { parseTypstHeading } from "../../web/src/lib/prosemirror/headings.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const textOf = node => node.text ?? (node.content || []).map(textOf).join("");
const headings = json => json.content.filter(node => node.type === "heading");
const citations = node => (node.type === "citation" ? [node.attrs.raw] : []).concat((node.content || []).flatMap(citations));

// Replaces the title of one heading and returns the serialized native source.
function editTitle(source, index, title) {
  const json = parse(source, "typst");
  headings(json)[index].content[0].text = title;
  return serialize(json, "typst");
}

test("Typst fixture labels hide from titles while references keep exact bytes", () => {
  const source = "= Introduction <intro>\nThe paper begins here.\n\n= Methods <methods>\nWe surveyed users.\nSee @methods and @intro.\n";
  const json = parse(source, "typst");
  assert.deepEqual(headings(json).map(node => textOf(node)), ["Introduction", "Methods"]);
  assert.deepEqual(headings(json).map(node => node.attrs.label), ["<intro>", "<methods>"]);
  assert.deepEqual(citations(json), ["@methods", "@intro"]);
  assert.equal(serialize(json, "typst"), source);

  const sentence = "= Introduction <intro>\nThe paper starts in @intro.\n\n= Results <results>\nSee @results for numbers.\n";
  const refs = parse(sentence, "typst");
  const para = refs.content.find(node => node.type === "paragraph");
  const index = para.content.findIndex(node => node.type === "citation");
  assert.equal(para.content[index].attrs.raw, "@intro");
  assert.equal(para.content[index + 1].text, ".");
  assert.equal(serialize(refs, "typst"), sentence);
});

test("deleting a Typst reference removes only its own bytes", () => {
  const source = "= Introduction <intro>\nThe paper starts in @intro.\n";
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  let pos = -1;
  doc.descendants((node, at) => { if (node.type.name === "citation") pos = at; });
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.delete(pos, pos + doc.nodeAt(pos).nodeSize);
  const result = planTransaction({ before, after: before.apply(tr), source, format: "typst", map: createPositionMap(doc, source, "typst"), transactions: [tr] });
  assert.equal(result.source, "= Introduction <intro>\nThe paper starts in .\n");
});

test("labels attached to the title or escaped by a backslash", () => {
  const tight = "= Introduction<intro>\nBody.\n";
  const [heading] = headings(parse(tight, "typst"));
  assert.equal(heading.attrs.label, "<intro>");
  const parsed = parseTypstHeading(tight);
  assert.equal(tight.slice(parsed.titleStart, parsed.titleEnd), "Introduction");
  assert.equal(editTitle(tight, 0, "Overview"), "= Overview<intro>\nBody.\n");

  const escaped = "= Use \\<intro>\nBody.\n";
  assert.equal(headings(parse(escaped, "typst"))[0].attrs.label, "");
  assert.equal(serialize(parse(escaped, "typst"), "typst"), escaped);
});

test("a label alone on the next line belongs to the heading", () => {
  const source = "= Introduction\n<intro>\nText.\n";
  const json = parse(source, "typst");
  assert.equal(headings(json)[0].attrs.label, "<intro>");
  const prose = json.content.filter(node => node.type !== "heading").map(textOf);
  assert.deepEqual(prose, ["Text."]);
  assert.equal(editTitle(source, 0, "Overview"), "= Overview\n<intro>\nText.\n");
});

test("identical titles keep their own labels when the second is edited", () => {
  const source = "= Overview <a>\n\n= Overview <b>\n\nBody.\n";
  assert.equal(editTitle(source, 1, "Summary"), "= Overview <a>\n\n= Summary <b>\n\nBody.\n");
});

test("trailing spaces after a label and CRLF line endings survive edits", () => {
  const spaced = "= Methods <methods>   \nBody.\n";
  assert.equal(serialize(parse(spaced, "typst"), "typst"), spaced);
  assert.equal(editTitle(spaced, 0, "Approach"), "= Approach <methods>   \nBody.\n");

  const crlf = "= Methods\r\n<methods>\r\nBody.\r\n";
  assert.equal(headings(parse(crlf, "typst"))[0].attrs.label, "<methods>");
  assert.equal(editTitle(crlf, 0, "Approach"), "= Approach\r\n<methods>\r\nBody.\r\n");
});

test("changing the heading level keeps its label", () => {
  const source = "= Methods <methods>\n\nBody.\n";
  const json = parse(source, "typst");
  headings(json)[0].attrs.level = 2;
  assert.equal(serialize(json, "typst"), "== Methods <methods>\n\nBody.\n");
});

test("a dotted reference inside a sentence stops before the full stop", () => {
  const source = "See @sec:a.b. Next.\n";
  const json = parse(source, "typst");
  assert.deepEqual(citations(json), ["@sec:a.b"]);
  assert.equal(serialize(json, "typst"), source);
});

function convertFirstHeading(source) {
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  let pos = -1;
  doc.forEach((node, at) => { if (pos < 0 && node.type.name === "heading") pos = at; });
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.setNodeMarkup(pos, schema.nodes.paragraph);
  return planTransaction({ before, after: before.apply(tr), source, format: "typst", map: createPositionMap(doc, source, "typst"), transactions: [tr] });
}

test("labelled Typst headings decline conversion to paragraphs", () => {
  const labelled = convertFirstHeading("= Methods <methods>\n\nBody.\n");
  assert.ok(labelled.reason, "a labelled heading must not become a paragraph");
  const plain = convertFirstHeading("= Methods\n\nBody.\n");
  assert.equal(plain.source, "Methods\n\nBody.\n");
});
