import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { escapeNativeText } from "../../web/src/lib/prosemirror-shared/native.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = source => schema.nodeFromJSON(parse(source, "typst"));
const fixtures = JSON.parse(readFileSync(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url), "utf8"));
const fixture = id => fixtures.find(item => item.id === id).source;
const visibleText = node => node.type === "text" ? [node.text] : (node.content || []).flatMap(visibleText);
const plain = node => visibleText(node).join("");
const calls = source => parse(source, "typst").content.filter(node => node.attrs?.titleMode === "content-call");
const locateText = (doc, needle) => {
  let found = null;
  doc.descendants((node, pos) => {
    if (found || !node.isText) return;
    const at = node.text.indexOf(needle);
    if (at >= 0) found = { from: pos + at, to: pos + at + needle.length, node };
  });
  assert.ok(found, `missing text: ${needle}`);
  return found;
};

const roundTrip = [
  "typst.scripting.function-named-default", "typst.scripting.function-content-argument", "typst.scripting.call-trailing-content",
  "typst.styling.custom-function-named", "typst.styling.set-scoped-block",
];

function typeOver(source, needle, replacement, expected = source.replace(needle, replacement)) {
  const doc = docFor(source);
  const found = locateText(doc, needle);
  const map = createPositionMap(doc, source, "typst");
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.insertText(replacement, found.from, found.to);
  const result = planTransaction({
    before: state, after: state.apply(transaction), source, format: "typst", map, transactions: [transaction],
  });
  assert.equal(result.source, expected);
}

test("content calls and scopes in the fixtures round trip byte for byte", () => {
  for (const id of roundTrip) {
    const source = fixture(id);
    assert.equal(serialize(docFor(source).toJSON(), "typst"), source, id);
  }
});

test("typing in literal prose splices only the touched characters", () => {
  const cases = [
    ["typst.scripting.function-named-default", "imminent", "soon"],
    ["typst.scripting.function-named-default", "tracks", "rails"],
    ["typst.scripting.function-content-argument", "markup", "text"],
    ["typst.scripting.call-trailing-content", "First", "1st"],
    ["typst.scripting.call-trailing-content", "Second", "2nd"],
    ["typst.styling.custom-function-named", "backed", "stored"],
    ["typst.styling.set-scoped-block", "affected", "touched"],
    ["typst.styling.set-scoped-block", "Dash", "Dot"],
  ];
  for (const [id, needle, replacement] of cases) typeOver(fixture(id), needle, replacement);
});

test("a typed bracket is escaped the way escapeNativeText writes it", () => {
  assert.equal(escapeNativeText("]", "typst"), "\\]");
  const source = fixture("typst.scripting.function-named-default");
  typeOver(source, "imminent", "soon]", source.replace("imminent", "soon\\]"));
});

test("declarations stay one raw block each and no call syntax shows as prose", () => {
  for (const id of roundTrip) {
    const source = fixture(id);
    const declarations = source.match(/^#let /gm)?.length ?? 0;
    const raws = parse(source, "typst").content.filter(node => node.type === "raw_block" && /^#let /.test(node.attrs.value));
    assert.equal(raws.length, declarations, id);
    for (const text of parse(source, "typst").content.flatMap(visibleText)) {
      assert.ok(!/#alert\[|\]\[|#\[|\]/.test(text), `${id}: ${text}`);
    }
  }
});

test("without the declaration the calls are raw blocks and the source round trips", () => {
  const source = fixture("typst.scripting.function-named-default");
  const without = source.replace(/#let alert[\s\S]*?\n}\n\n/, "");
  assert.equal(calls(without).length, 0);
  const raws = parse(without, "typst").content.filter(node => node.type === "raw_block").map(node => node.attrs.value.trim());
  assert.ok(raws.includes("#alert[Danger is imminent!]"));
  assert.ok(raws.includes("#alert(fill: blue)[Keep off the tracks]"));
  assert.equal(serialize(docFor(without).toJSON(), "typst"), without);
});

test("each group of a multi-group call is one paragraph and a scope keeps its set rule raw", () => {
  const [call] = calls(fixture("typst.scripting.call-trailing-content"));
  assert.equal(call.attrs.environment, "enum");
  assert.deepEqual(call.content.map(plain), ["First", "Second"]);
  const [scope] = calls(fixture("typst.styling.set-scoped-block"));
  assert.equal(scope.attrs.environment, "scope");
  assert.equal(scope.content[0].type, "raw_block");
  assert.equal(scope.content.at(-1).type, "bullet_list");
});

test("standard, undeclared, labelled and #let-bearing calls keep today's result", () => {
  const declarations = "#let alert(body) = body\n#let icon(body) = body\n";
  for (const line of ["#box[Some text]", "#rect(width: 1cm)[Body text]", "#footnote[A note]", "#assumption[A][B]", "#icon[]", "#alert[Hi] <lbl>", "#alert[#let x = 1]"]) {
    const source = `${declarations}\nBefore stays.\n\n${line}\n\nAfter stays.\n`;
    assert.equal(calls(source).length, 0, line);
    assert.equal(serialize(docFor(source).toJSON(), "typst"), source, line);
  }
});

test("a call in the middle of a text line stays inline", () => {
  const source = "#let alert(body) = body\n\nBefore stays.\n\nThe series runs on #alert[danger] and then stops.\n\nAfter stays.\n";
  assert.equal(calls(source).length, 0);
  assert.equal(serialize(docFor(source).toJSON(), "typst"), source);
});

test("fidelity sources with undeclared calls stay raw blocks", () => {
  for (const source of [
    "First paragraph.\n\n#mycustom[opaque argument]\n\nSecond paragraph.",
    "#duplicate(\n  count: 2,\n)[\n= Nested\n\n#strong[Body]\n]",
  ]) {
    assert.equal(calls(source).length, 0);
    assert.ok(parse(source, "typst").content.some(node => node.type === "raw_block"));
    assert.equal(serialize(docFor(source).toJSON(), "typst"), source);
  }
});

test("a declared call with a nested multi-line call in its body stays raw", () => {
  const source = "#let question(body) = block[#body]\n\n#question[\n  Intro text.\n  #part[\n    Nested body.\n  ]\n]\n\nAfter stays.\n";
  assert.equal(calls(source).length, 0);
  const raws = parse(source, "typst").content.filter(node => node.type === "raw_block").map(node => node.attrs.value);
  assert.ok(raws.some(value => value.includes("#part[")));
  assert.equal(serialize(docFor(source).toJSON(), "typst"), source);
});

test("a declared call with a multi-line prose and list body is a container that splices", () => {
  const source = "#let question(body) = block[#body]\n\n#question[\n  First line of prose.\n  Second line of prose.\n\n  - Item one\n  - Item two\n]\n\nAfter stays.\n";
  const [call] = calls(source);
  assert.equal(call.attrs.environment, "question");
  assert.equal(serialize(docFor(source).toJSON(), "typst"), source);
  typeOver(source, "Item two", "Item 2");
});
