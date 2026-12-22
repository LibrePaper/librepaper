import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

function fieldFor(snapshot, word) {
  const field = snapshot.fields.find(field => field.text.includes(word));
  assert.ok(field, `missing editable ${word}`);
  return field;
}
function replace(source, word, text, native = text) {
  const snapshot = parseDocument(source, "latex"), field = fieldFor(snapshot, word), from = field.text.indexOf(word);
  const plan = planEdit(snapshot, { kind: "replace", id: field.id, from, to: from + word.length, text });
  assert.ok(plan, `refused ${word}`);
  assert.equal(plan.source, source.replace(word, native));
  for (const patch of plan.changes) assert.equal(source.slice(patch.from, patch.to), patch.expected);
  return plan.source;
}
for (const eol of ["\n", "\r\n"]) for (const nested of [false, true]) {
  const body = ["Plain **Bold** and _soft_ words.", "", "- First item", "- Second item", "", "Citation @secretkey and `secretCode`.", "", "Following inside."].join(eol);
  const embedded = `\\begin{markdown}${eol}${body}${eol}\\end{markdown}`;
  const block = nested ? `\\begin{ltgexample}${eol}${embedded}${eol}\\end{ltgexample}` : embedded;
  const source = `Before.${eol}${eol}${block}${eol}${eol}After.`;
  test(`embedded Markdown ${nested ? "in ltgexample" : "standalone"}, EOL ${eol.length}: exact owned fields and consecutive edits`, () => {
    const snapshot = parseDocument(source, "latex");
    for (const [word, marks] of [["Bold", ["strong"]], ["soft", ["em"]], ["First item", []], ["Second item", []], ["secretCode", ["code"]]]) {
      const field = fieldFor(snapshot, word);
      assert.equal(field.codec, "embedded");
      assert.deepEqual(field.marks, marks);
      assert.equal(source.slice(field.from, field.to), field.text);
      assert.ok(field.from <= source.indexOf(word) && field.to >= source.indexOf(word) + word.length);
      assert.equal(source.slice(field.region.from, field.region.from + field.region.snapshot.source.length), field.region.snapshot.source);
      assert.ok(field.region.from <= source.indexOf(body));
      const inner = field.region.snapshot.fields.find(item => item.id === field.region.id);
      assert.ok(inner);
      assert.equal(inner.from + field.region.from, field.from);
      assert.equal(inner.to + field.region.from, field.to);
      assert.equal(field.region.snapshot.format, "markdown");
    }
    const visible = snapshot.fields.map(field => field.value ?? field.text).join("");
    assert.equal(visible.includes("secretkey"), false);
    let edited = replace(source, "Bold", "Bright * &", "Bright \\* &");
    edited = replace(edited, "Bright", "Brighter");
    edited = replace(edited, "soft", "gentle_", "gentle\\_");
    edited = replace(edited, "First item", "First $item", "First \\$item");
    edited = replace(edited, "secretCode", "x_y");
    edited = replace(edited, "After", "Outside &", "Outside \\&");
    assert.equal(edited.includes(`\\begin{markdown}${eol}`), true);
    assert.equal(edited.includes(`${eol}\\end{markdown}`), true);
    assert.equal(edited.includes("**Brighter \\* &**"), true);
    assert.equal(edited.includes("_gentle\\__"), true);
    assert.deepEqual(fieldFor(parseDocument(edited, "latex"), "Brighter").marks, ["strong"]);
    assert.deepEqual(fieldFor(parseDocument(edited, "latex"), "gentle").marks, ["em"]);
  });
  test(`embedded Markdown toggles strong and em using Markdown delimiters, EOL ${eol.length}, nested ${nested}`, () => {
    for (const [mark, token, existing] of [["strong", "**", "Bold"], ["em", "*", "soft"]]) {
      const snapshot = parseDocument(source, "latex"), plain = fieldFor(snapshot, "Plain");
      const start = plain.text.indexOf("Plain");
      const marked = planEdit(snapshot, { kind: "mark", id: plain.id, mark, from: start, to: start + 5 });
      assert.ok(marked, `mark plain word ${mark}`);
      assert.equal(marked.source, source.replace("Plain", `${token}Plain${token}`));
      const reparsed = parseDocument(marked.source, "latex"), field = fieldFor(reparsed, "Plain");
      assert.deepEqual(field.marks, [mark]);
      const removed = planEdit(reparsed, { kind: "mark", id: field.id, mark, from: 0, to: field.text.length });
      assert.ok(removed, `remove newly added ${mark}`);
      assert.equal(removed.source, source);
      const original = fieldFor(snapshot, existing);
      const unmarked = planEdit(snapshot, { kind: "mark", id: original.id, mark, from: 0, to: original.text.length });
      assert.ok(unmarked, `remove existing ${mark}`);
      const wrapped = mark === "strong" ? "**Bold**" : "_soft_";
      assert.equal(unmarked.source, source.replace(wrapped, existing));
      assert.deepEqual(fieldFor(parseDocument(unmarked.source, "latex"), existing).marks, []);
      replace(unmarked.source, existing, `${existing}X`);
    }
  });
  test(`embedded Markdown refuses structural operations, EOL ${eol.length}, nested ${nested}`, () => {
    const snapshot = parseDocument(source, "latex"), field = fieldFor(snapshot, "Bold");
    for (const op of [
      { kind: "replace", from: 0, to: 0, text: `New${eol}${eol}paragraph` },
      { kind: "split", from: 1 }, { kind: "join" }, { kind: "heading", level: 2 },
    ]) assert.equal(planEdit(snapshot, { id: field.id, ...op }), null);
    assert.equal(snapshot.source, source);
  });
}
test("unknown options and malformed Markdown environments remain protected", () => {
  for (const block of [
    "\\begin{markdown}[unknown]\nSecret **words**.\n\\end{markdown}",
    "\\begin{markdown}\nSecret **words**.",
    "\\begin{markdown}[broken\nSecret **words**.\n\\end{markdown}",
  ]) {
    const snapshot = parseDocument(block, "latex");
    assert.equal(snapshot.source, block);
    assert.equal(snapshot.fields.some(field => field.text.includes("Secret") || field.text.includes("words")), false);
  }
});
