import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { projection } from "../../web/tests/fixtures/legacy-visual/projection.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";

const table = `table(
  // Keep the table settings exact.
  columns: (6em, auto), align: (left, right),
  stroke: (x, y) => if y <= 1 { (top: 0.5pt) },
  fill: (x, y) => if y > 0 { rgb("#efefef") },
  table.header[Planet][Distance],
  [Mercury], [57.9],
)`;
for (const captionFirst of [true, false]) for (const content of [false, true]) {
  test(`Typst figure literal table ${content ? "content" : "code"} body, caption ${captionFirst ? "first" : "last"}`, () => {
    const body = content ? `[\n#${table}\n#unknown([Protected note])\n]` : table;
    const args = captionFirst ? `caption: [Orbital data], placement: top,\n${body}` : `${body},\ncaption: [Orbital data], placement: top`;
    let source = `Before prose.\n\n#figure(${args}) <tab:orbits>\n\nFollowing prose.`;
    let snapshot = parseDocument(source, "typst");
    let figure = snapshot.blocks.find(block => block.role === "figure");
    assert.ok(figure);
    assert.equal(figure.children.some(block => block.kind === "table"), true);
    assert.equal(snapshot.fields.some(field => field.text.includes("Protected note")), false);
    const projected = projection(snapshot);
    let tableCount = 0;
    projected.doc.descendants(node => { if (node.type.name === "table") tableCount++; });
    assert.equal(tableCount, 1);
    for (const [word, replacement] of [["Planet", "World"], ["Mercury", "Venus"], ["Orbital data", "Measured data"], ["Following prose.", "Later prose."]]) {
      const field = snapshot.fields.find(field => field.text === word);
      assert.ok(field);
      const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: field.text.length, text: replacement });
      source = source.replace(word, replacement);
      assert.equal(plan?.source, source);
      snapshot = parseDocument(source, "typst");
    }
    assert.equal(source.includes('stroke: (x, y) => if y <= 1 { (top: 0.5pt) }'), true);
    assert.equal(source.includes("<tab:orbits>"), true);
  });
}
for (const body of ["unknown([Secret])", "table(columns: count, [Secret])", "table(columns: 2, table.cell(colspan: 2, [Secret]))", "table(columns: 1, [Secret]).map(fn)"]) {
  test(`Typst figure unsupported body stays protected: ${body}`, () => {
    const source = `#figure(${body}, caption: [Visible caption])\n\nFollowing prose.`;
    const snapshot = parseDocument(source, "typst");
    assert.equal(snapshot.fields.some(field => field.text.includes("Secret")), false);
    assert.equal(snapshot.fields.some(field => field.text === "Visible caption"), true);
    assert.equal(snapshot.fields.some(field => field.text === "Following prose."), true);
  });
}
test("unqualified table is recognized only in the known figure code argument", () => {
  const snapshot = parseDocument("table(columns: 1, [Ordinary text])", "typst");
  assert.equal(snapshot.blocks.some(block => block.kind === "table"), false);
});
