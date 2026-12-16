import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
function edit(source, kind, oldText, newText, nth = 1) {
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  const field = [];
  doc.descendants((node, pos, parent) => {
    if (parent.type.name === "metadata_field" && parent.attrs.kind === kind && node.isText && node.text.includes(oldText)) {
      field.push({ node, pos });
    }
  });
  assert.ok(field.length >= nth, `${kind}: target occurrence ${nth} exists`);
  const target = field[nth - 1];
  const from = target.pos + target.node.text.indexOf(oldText);
  const to = from + oldText.length;
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText(newText, from, to);
  const plan = planTransaction({ before, after: before.apply(tr), source, format: "quarto", map: createPositionMap(doc, source, "quarto"), transactions: [tr] });
  assert.equal(plan.reason, undefined, `${kind}: planner accepts literal field edit`);
  assert.equal(plan.changes.length, 1);
  assert.equal(source.slice(plan.changes[0].from, plan.changes[0].to), plan.changes[0].expected);
  const expected = source.slice(0, plan.changes[0].from) + plan.changes[0].insert + source.slice(plan.changes[0].to);
  assert.equal(plan.source, expected, `${kind}: planner patch equals full serialization`);
  assert.equal(serialize(schema.nodeFromJSON(parse(expected, "quarto")).toJSON(), "quarto"), expected, `${kind}: edited source reparses losslessly`);
  return plan.source;
}

test("subtitle edits target the metadata occurrence, preserving repeated body prose and YAML quoting", () => {
  const source = '---\ntitle: Brief\nsubtitle: "Quarterly Report" # editor note\n---\n\nQuarterly Report is repeated in the body.\n';
  const expected = source.replace('"Quarterly Report"', '"Annual Report"');
  assert.equal(edit(source, "subtitle", "Quarterly", "Annual"), expected);
  assert.ok(expected.includes("# editor note"));
});

test("each abstract block-scalar line maps independently and retains CRLF and comments", () => {
  const source = "---\r\ntitle: Brief\r\nabstract: |\r\n  This is the abstract.\r\n  It can span multiple lines.\r\nsubtitle: Summary # kept\r\n---\r\n\r\nBody.\r\n";
  const expected = source.replace("This is the abstract.", "This is a concise abstract.");
  assert.equal(edit(source, "abstract", "the abstract", "a concise abstract"), expected);
  assert.ok(expected.includes("\r\n  It can span multiple lines.\r\n"));
  assert.ok(expected.includes("subtitle: Summary # kept"));
});

test("keyword list items are independent editable fields", () => {
  const source = "---\ntitle: Brief\nkeywords:\n  - data science\n  - statistics\n---\n\nBody.\n";
  const expected = source.replace("  - statistics", "  - econometrics");
  assert.equal(edit(source, "keywords", "statistics", "econometrics"), expected);
});

test("escaped, commented and complex YAML values remain untouched", () => {
  for (const value of ['subtitle: "A \\"quoted\\" title"', "subtitle: [one, two]", "subtitle: {text: complex}", "subtitle: value # inline note", "date: !custom 2024-01-15", "keywords:\n  - 'O''Brien'"]) {
    const source = `---\ntitle: Brief\n${value}\n---\n\nBody.\n`;
    const doc = schema.nodeFromJSON(parse(source, "quarto"));
    const fields = [];
    doc.descendants(node => { if (node.type.name === "metadata_field") fields.push(node); });
    assert.equal(fields.length, 0, `${value}: unsupported or commented YAML stays opaque`);
    assert.equal(serialize(doc.toJSON(), "quarto"), source);
  }
});
