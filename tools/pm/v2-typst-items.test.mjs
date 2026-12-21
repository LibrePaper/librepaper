import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";
import { sourceRange } from "../../web/tests/fixtures/legacy-visual/clipboard.js";

const parse = source => parseDocument(source, "typst");
const visible = snapshot => snapshot.fields.map(field => field.value ?? field.text);
const newlines = ["\n", "\r\n"];
const native = (source, newline) => source.replaceAll("\n", newline);
const fixtures = JSON.parse(readFileSync(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url), "utf8"));
const fixture = id => fixtures.find(item => item.id === id).source;
/** Replace `from` by `text` inside the text field that holds the word; the edit is a plan or null. */
function replace(source, word, text, op = {}) {
  const snapshot = parse(source), field = snapshot.fields.find(item => item.text.includes(word));
  assert.ok(field, word);
  const at = field.text.indexOf(word);
  return planEdit(snapshot, { kind: "replace", id: field.id, from: at, to: at + word.length, text, ...op });
}

test("terms.item: the term and the description are editable and the item stays source", () => {
  for (const newline of newlines) {
    let source = native(fixture("typst.terms.item-element"), newline), snapshot = parse(source);
    assert.deepEqual(visible(snapshot), ["Before stays.", "Ligature", "A merged glyph.", "Kerning", "A spacing adjustment.", "After stays."]);
    source = replace(source, "Ligature", "Ligatures").source;
    source = replace(source, "merged", "joined").source;
    assert.equal(source, native(fixture("typst.terms.item-element"), newline).replace("Ligature]", "Ligatures]").replace("merged", "joined"));
    assert.deepEqual(visible(parse(source)).slice(1, 3), ["Ligatures", "A joined glyph."]);
  }
});

test("enum.item and list.item: the body is editable and the number is not", () => {
  for (const newline of newlines) {
    const source = native(fixture("typst.enum.item-number"), newline), snapshot = parse(source);
    assert.deepEqual(visible(snapshot), ["Before stays.", "First step", "Fifth step", "Tenth step", "After stays."]);
    assert.equal(replace(source, "Fifth", "Fourth").source, source.replace("Fifth", "Fourth"));
    assert.equal(snapshot.fields.some(field => field.text === "5"), false);
    const list = native(fixture("typst.list.item-function"), newline);
    assert.deepEqual(visible(parse(list)), ["Before stays.", "First item with a body", "Second item", "After stays."]);
    assert.equal(replace(list, "Second", "Third").source, list.replace("Second", "Third"));
  }
});

test("named arguments keep their bytes", () => {
  for (const newline of newlines) {
    const source = native("Before.\n\n#enum(\n  start: 3,\n  tight: false,\n  enum.item(1)[A],\n)\n\nAfter.", newline);
    assert.deepEqual(visible(parse(source)), ["Before.", "A", "After."]);
    assert.equal(replace(source, "A", "B").source, source.replace("[A]", "[B]"));
  }
});

test("literal enum and list content arguments edit and copy exactly", () => {
  for (const call of ["#enum([Skipping], [Ahead])", "#enum(start: 3, [Skipping], [Ahead])", "#list([Skipping], [Ahead])"]) for (const newline of newlines) {
    const source = native(`Before.\n\n${call}\n\nAfter.`, newline), snapshot = parse(source);
    assert.deepEqual(visible(snapshot), ["Before.", "Skipping", "Ahead", "After."]);
    const first = snapshot.fields.find(field => field.text === "Skipping"), second = snapshot.fields.find(field => field.text === "Ahead");
    const selected = sourceRange(snapshot, [{ id: first.id, from: 0, to: 8 }]);
    assert.equal(source.slice(selected.from, selected.to), "Skipping");
    const crossing = sourceRange(snapshot, [{ id: first.id, from: 2, to: 8 }, { id: second.id, from: 0, to: 3 }]);
    assert.equal(source.slice(crossing.from, crossing.to), "[Skipping], [Ahead]");
    const edited = replace(source, "Skipping", "Walking");
    assert.equal(edited?.source, source.replace("[Skipping]", "[Walking]"));
    const next = replace(edited.source, "Ahead", "Onward");
    assert.equal(next?.source, source.replace("[Skipping]", "[Walking]").replace("[Ahead]", "[Onward]"));
    assert.equal(replace(next.source, "After", "Following").source, next.source.replace("After.", "Following."));
  }
});

test("anything not proven keeps the whole call protected", () => {
  for (const call of ['#list(list.item("x"))', "#list(..items)", "#list(items.map(x => x))", "#list([#line(length: 1cm)])", "#enum([A], computed)", "#terms([A], [B])",
    "#terms(terms.item[A])", "#terms(terms.item[A][B][C])", "#enum(enum.item(1)[A][B])", "#list(list.item[A].x)", "#list(list.item[A](x))", "#list(list.item[A])[B]", "#enum(enum.item[A])(x)", "#enum(enum.item[A]).x",
    "#enum(list.item[A])", "#list(list.item(1)[A])", "#list(list.item[#line(length: 1cm)])", "#list(list.itemx[A])"]) for (const newline of newlines) {
    const snapshot = parse(native(`Before.\n\n${call}\n\nAfter.`, newline));
    assert.deepEqual(visible(snapshot), ["Before.", "After."], call);
    assert.equal(snapshot.blocks[1].kind, "opaque", call);
  }
});

test("control flow is never text, beside words or alone", () => {
  for (const newline of newlines) {
    const alone = parse(native("Before.\n\n#list(list.item[#for i in (1, 2) { [x] }])\n\nAfter.", newline));
    assert.deepEqual(visible(alone), ["Before.", "After."]);
    const beside = parse(native("Before.\n\n#list(list.item[words #for i in (1, 2) { [x] } more])\n\nAfter.", newline));
    assert.deepEqual(visible(beside), ["Before.", "words ", " more", "After."]);
  }
});

test("items nest, and deep nesting is read in a single pass", () => {
  const nest = depth => depth ? `#list(list.item[w\n\n${nest(depth - 1)}])` : "x";
  const visibleNested = visible(parse(`Before.\n\n${nest(20)}\n\nAfter.`));
  assert.equal(visibleNested.includes("x"), true);
  assert.equal(visibleNested.filter(word => word === "w").length, 20);
});

test("Enter and join are refused inside an item", () => {
  const snapshot = parse(fixture("typst.terms.item-element")), field = snapshot.fields[2];
  assert.equal(planEdit(snapshot, { kind: "split", id: field.id, from: 3, to: 3 }), null);
  assert.equal(planEdit(snapshot, { kind: "join", id: snapshot.fields[1].id, from: 0, to: 0 }), null);
  assert.equal(planEdit(snapshot, { kind: "split", id: snapshot.fields[1].id, from: 3, to: 3 }), null);
});

test("copying inside a body gives its text and across an item edge gives the whole item", () => {
  for (const newline of newlines) {
    const source = native(fixture("typst.terms.item-element"), newline), snapshot = parse(source), [, term, description, term2] = snapshot.fields;
    const within = sourceRange(snapshot, [{ id: description.id, from: 2, to: 8 }]);
    assert.equal(source.slice(within.from, within.to), "merged");
    const across = sourceRange(snapshot, [{ id: term.id, from: 3, to: 8 }, { id: description.id, from: 0, to: 4 }]);
    assert.equal(source.slice(across.from, across.to), "terms.item[Ligature][A merged glyph.]");
    const items = sourceRange(snapshot, [{ id: description.id, from: 2, to: 8 }, { id: term2.id, from: 0, to: 3 }]);
    assert.equal(source.slice(items.from).startsWith("terms.item[Ligature]"), true);
    assert.equal(source.slice(items.from, items.to).endsWith("terms.item[Kerning][A spacing adjustment.]"), true);
    const enumeration = native(fixture("typst.enum.item-number"), newline), numbered = parse(enumeration);
    const item = sourceRange(numbered, [{ id: numbered.fields[2].id, from: 0, to: 5 }, { id: numbered.fields[3].id, from: 0, to: 5 }]);
    assert.equal(enumeration.slice(item.from, item.to).startsWith("enum.item(5)[Fifth step]"), true);
  }
});
