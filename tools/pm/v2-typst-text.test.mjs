import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planHeading } from "../../web/src/lib/compiler-visual/source/headings.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";
import { encodeTypstString, typstStringRuns } from "../../web/src/lib/compiler-visual/source/typst-string.js";
const visible = parsed => parsed.fields.map(field => field.value ?? field.text).join("");

test("template title, abstract, keyword tuple and funding retain independent source owners", () => {
  const source = '#show: paper.with(\n title: "Rain and fields",\n subtitle: "A subtitle",\n authors: ((name: "Private author", affiliation: [Private place]),),\n abstract: [First paragraph.\n\nSecond paragraph with *emphasis*.],\n index-terms: ("Research", "Typesetting"),\n funding: [Supported research.],\n)\n\nFollowing.';
  let parsed = parseDocument(source, "typst"), text = visible(parsed);
  for (const needle of ["Rain and fields", "A subtitle", "First paragraph.", "Second paragraph", "Research", "Typesetting", "Supported research.", "Following."]) assert.equal(text.includes(needle), true, needle);
  assert.equal(text.includes("Private author"), false);
  assert.equal(text.includes("Private place"), false);
  const field = parsed.fields.find(field => field.text === "Rain and fields");
  assert.equal(field.codec, "typst-string");
  const plan = planEdit(parsed, { kind: "replace", id: field.id, from: 5, to: 8, text: '"wet" \\ land' });
  assert.equal(plan.source, source.replace("and", String.raw`\"wet\" \\ land`));
  parsed = parseDocument(plan.source, "typst");
  assert.equal(visible(parsed).includes('Rain "wet" \\ land fields'), true);
  const tail = parsed.fields.find(field => field.text.includes("land fields"));
  const followup = planEdit(parsed, { kind: "replace", id: tail.id, from: tail.text.indexOf("land"), to: tail.text.indexOf("land") + 4, text: "earth" });
  assert.equal(followup.source, plan.source.replace("land fields", "earth fields"));
});
for (const wrapper of ['#align(center)', '#text(size: 14pt)', '#pad(x: 2em)', '#rotate(-8deg)', '#context']) test(`${wrapper}: known literal layout body and later prose remain editable`, () => {
  const source = `${wrapper}[\nFirst *marked* paragraph.\n\nSecond paragraph.\n]\n\nFollowing.`, parsed = parseDocument(source, "typst");
  assert.equal(visible(parsed).includes("Second paragraph."), true);
  assert.equal(visible(parsed).includes("Following."), true);
  const field = parsed.fields.find(field => field.text.includes("Second paragraph."));
  const plan = planEdit(parsed, { kind: "replace", id: field.id, from: field.text.indexOf("Second"), to: field.text.indexOf("Second") + 6, text: "Next" });
  assert.equal(plan.source, source.replace("Second", "Next"));
});
test("literal figure caption excludes the computed image body", () => {
  const source = '#figure(image("secret.svg", width: 50%), caption: [First caption.\nSecond with $x$ and #cite(<key>).]) <fig:one>\n\nFollowing.';
  const parsed = parseDocument(source, "typst"), text = visible(parsed);
  assert.equal(text.includes("First caption."), true);
  assert.equal(text.includes("Second with"), true);
  assert.equal(text.includes("secret.svg"), false);
  assert.equal(text.includes("key"), false);
  assert.equal(text.includes("Following."), true);
});
test("computed text arguments and custom calls remain protected", () => {
  const source = '#show: paper.with(title: makeTitle(), abstract: [Authored.], funding: compute())\n\n#custom[Generated.]\n\nFollowing.';
  const text = visible(parseDocument(source, "typst"));
  assert.equal(text.includes("makeTitle"), false);
  assert.equal(text.includes("compute"), false);
  assert.equal(text.includes("Generated"), false);
  assert.equal(text.includes("Authored."), true);
  assert.equal(text.includes("Following."), true);
});
test("empty text bodies can be refilled and strong spelling survives", () => {
  for (const source of ['#text(size: 12pt)[]', '#strong[]']) {
    const parsed = parseDocument(source, "typst"), field = parsed.fields[0];
    assert.equal(field.text, "");
    const plan = planEdit(parsed, { kind: "replace", id: field.id, from: 0, to: 0, text: "New" });
    assert.equal(plan.source, source.replace("[]", "[New]"));
    if (source.startsWith("#strong")) assert.deepEqual(parseDocument(plan.source, "typst").fields[0].marks, ["strong"]);
  }
});
test("quoted literal codec protects malformed strings and structural operations", () => {
  assert.equal(encodeTypstString('A "quote" \\ path'), String.raw`A \"quote\" \\ path`);
  assert.equal(encodeTypstString("two\nlines"), null);
  assert.equal(typstStringRuns('"bad\\q"', 1, 6), null);
  const parsed = parseDocument('#text("Body")', "typst"), field = parsed.fields[0];
  assert.equal(planEdit(parsed, { kind: "mark", id: field.id, from: 0, to: 4, mark: "strong" }), null);
  assert.equal(planEdit(parsed, { kind: "replace", id: field.id, from: 0, to: 4, text: "new\nparagraph" }), null);
});

test("quoted Typst titles reject heading conversion and structural edits", () => {
  for (const source of ['#show: paper.with(title: "Rain")\n\nFollowing.', '#text("Rain")\n\nFollowing.']) {
    const parsed = parseDocument(source, "typst"), field = parsed.fields.find(field => field.codec === "typst-string");
    assert.ok(field);
    for (const level of [0, 1, 2]) assert.equal(planHeading(parsed, { anchor: field.from + 1, head: field.from + 1 }, level), null);
    for (const kind of ["split", "mark"]) assert.equal(planEdit(parsed, { kind, id: field.id, from: 1, to: 2, mark: "strong" }), null);
  }
});
