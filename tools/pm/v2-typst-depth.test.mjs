import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const parse = source => parseDocument(source, "typst");
const visible = snapshot => snapshot.fields.map(field => field.value ?? field.text);
const nest = (open, count, close = "]") => open.repeat(count) + "x" + close.repeat(count);

/** The whole document is one protected object that still holds every byte. */
function protectedWhole(source, name) {
  const snapshot = parse(source);
  assert.equal(snapshot.source, source, name);
  assert.deepEqual(snapshot.blocks, [{ kind: "opaque", from: 0, to: source.length, text: source }], name);
  assert.deepEqual(snapshot.fields, [], name);
}

test("a chain of context keywords stays a single protected inline without recursion", () => {
  const source = "[#" + "context ".repeat(16000), snapshot = parse(source);
  assert.deepEqual(snapshot.fields, []);
  assert.deepEqual(snapshot.blocks[0].inline, [{ kind: "opaque", from: 0, to: source.length, text: source }]);
});

for (const [name, source] of Object.entries({
  "bare brackets": "[".repeat(16000),
  "a block call": "#block" + "[".repeat(4000),
  "brackets with text": "[a ".repeat(4000),
  "nested calls": "#f(".repeat(4000),
  "math and brackets": "$[".repeat(4000),
  conditionals: "#if x [".repeat(4000),
  "context calls": "#context ".repeat(4000),
  "separate paragraphs": Array(4000).fill("a [b").join("\n\n"),
  "unclosed blocks": "#block[".repeat(4000),
  "a table cell": "#table(columns: 1, [" + "[".repeat(4000),
})) test(`deep unclosed input is one protected object: ${name}`, () => protectedWhole(source, name));

for (const [name, source] of Object.entries({
  brackets: nest("[", 16000),
  blocks: nest("#block[", 4000),
  emphasis: nest("#emph[", 4000),
  "blocks on their own lines": nest("#block[\n", 1000, "\n]"),
  "a figure caption": `#figure(caption: [${nest("[", 4000)}])`,
})) test(`deep balanced input is one protected object: ${name}`, () => {
  protectedWhole(source, name);
  protectedWhole(`Before ${source} tail.\n\nAfter.`, name);
});

test("no part of a construct that is too deep becomes text", () => {
  for (const source of [
    `Read #{ let a = ${nest("[", 400)} } end.`,
    `Read #f(${"[".repeat(400)} a) b ${"]".repeat(400)}) end.`,
    `Read #f(\n  plain words,\n  ${nest("[", 400)},\n) end.\n\nAfter.`,
  ]) protectedWhole(source);
});
test("a few unclosed brackets protect only their own lines", () => {
  const snapshot = parse(Array(50).fill("a [b").join("\n\n"));
  assert.deepEqual(visible(snapshot), Array(50).fill("a "));
});
test("ordinary nesting stays editable", () => {
  for (const [open, count] of [["#block[", 10], ["#block[", 60], ["#emph[", 10], ["#context [", 10]]) {
    const source = `${nest(open, count)}\n\nAfter.`, snapshot = parse(source);
    assert.deepEqual(visible(snapshot), ["x", "After."], open);
    const plan = planEdit(snapshot, { kind: "replace", id: snapshot.fields[0].id, from: 1, to: 1, text: "y)" });
    assert.equal(plan.source, source.replace("x]", "xy)]"));
    assert.deepEqual(visible(parse(plan.source)), ["xy)", "After."], open);
  }
});
test("many groups beside each other do not count as depth", () => {
  const source = `#block[${"#emph[x] [y] ".repeat(500)}]\n\nAfter.`, snapshot = parse(source);
  assert.equal(visible(snapshot).filter(text => text === "x").length, 500);
  assert.equal(visible(snapshot).at(-1), "After.");
});
