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

test("author list-of-maps exposes names, affiliation details, email and ORCID", () => {
  const source = `---
title: Study
author:
  - name: "Jane Doe"
    affiliations:
      - id: univ-a
        name: University A
        city: Boston
        state: MA
        country: USA
    email: jane@example.com
    orcid: "0000-0002-1825-0097"
  - name:
      given: Norah
      family: Jones
      dropping-particle: von
    affiliations:
      - name: Bill & Melinda Gates Foundation
        department: Policy
        address: 440 5th Ave N
        city: "Seattle"
        state: WA
        postal-code: "98109-4631"
        country: USA
---

Body.
`;
  let edited = edit(source, "author-name", "Jane Doe", "Jane D.");
  edited = edit(edited, "author-given", "Norah", "Nora");
  edited = edit(edited, "author-family", "Jones", "Smith");
  edited = edit(edited, "author-dropping-particle", "von", "de");
  edited = edit(edited, "author-affiliation-name", "University A", "Example University");
  edited = edit(edited, "author-affiliation-department", "Policy", "Research");
  edited = edit(edited, "author-affiliation-address", "440 5th Ave N", "440 5th Avenue North");
  edited = edit(edited, "author-affiliation-city", "Seattle", "Bellevue");
  edited = edit(edited, "author-email", "jane@example.com", "jane.d@example.com");
  edited = edit(edited, "author-orcid", "0000-0002-1825-0097", "0000-0001-5109-3700");
  const expected = source
    .replace('name: "Jane Doe"', 'name: "Jane D."')
    .replace("given: Norah", "given: Nora")
    .replace("family: Jones", "family: Smith")
    .replace("dropping-particle: von", "dropping-particle: de")
    .replace("name: University A", "name: Example University")
    .replace("department: Policy", "department: Research")
    .replace("address: 440 5th Ave N", "address: 440 5th Avenue North")
    .replace('city: "Seattle"', 'city: "Bellevue"')
    .replace("email: jane@example.com", "email: jane.d@example.com")
    .replace('orcid: "0000-0002-1825-0097"', 'orcid: "0000-0001-5109-3700"');
  assert.equal(edited, expected);
});

test("author affiliation fields preserve CRLF and list syntax", () => {
  const source = `---\ntitle: Brief\nauthor:\n  - name: Jane Doe\n    affiliations:\n      - name: University A\n        city: Boston\n---\n\nBody.\n`.replaceAll("\n", "\r\n");
  assert.equal(edit(source, "author-affiliation-name", "University A", "Example University"), source.replace("University A", "Example University"));
});

test("author projection skips internal IDs, unknown nested names and literal blocks; DOI stays editable", () => {
  const source = `---
author:
  - name:
      given: Jane
    email: jane@example.com
    extra:
      name: Hidden nested name
    biography: |
      name: Literal author text
    affiliations:
      - id: internal-only
        name: University A
---

Body.
`;
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  const values = [];
  doc.descendants(node => { if (node.type.name === "metadata_field") values.push([node.attrs.kind, node.textContent]); });
  assert.deepEqual(values, [
    ["author-given", "Jane"],
    ["author-email", "jane@example.com"],
    ["author-affiliation-name", "University A"],
  ]);

  const doiSource = "---\ntitle: Brief\ndoi: 10.1234/example.5678\n---\n\nBody.\n";
  assert.equal(edit(doiSource, "doi", "10.1234/example", "10.5678/example"), doiSource.replace("10.1234/example", "10.5678/example"));
});

test("DOI and prose insertions beside repeated characters use the actual transaction position", () => {
  const fixtures = [
    ["quarto", '---\ndoi: "10.1234/example.5678"\n---\n\nBefore stays.\n\nAfter stays.\n', 20, "x"],
    ["quarto", "---\ntitle: Brief\n---\n\nBefore xxy.\n", "Before x".length + "---\ntitle: Brief\n---\n\n".length, "x"],
  ];
  for (const [format, source, nativeAt, inserted] of fixtures) {
    const doc = schema.nodeFromJSON(parse(source, format));
    const map = createPositionMap(doc, source, format);
    const visualAt = map.toVisual(nativeAt, 1);
    assert.notEqual(visualAt, null);
    assert.equal(map.toSource(visualAt, 1), nativeAt);
    const before = EditorState.create({ schema, doc });
    const tr = before.tr.insertText(inserted, visualAt);
    const result = planTransaction({ before, after: before.apply(tr), source, format, map, transactions: [tr] });
    assert.equal(result.reason, undefined);
    const expected = source.slice(0, nativeAt) + inserted + source.slice(nativeAt);
    assert.equal(result.source, expected);
    assert.equal(serialize(schema.nodeFromJSON(parse(expected, format)).toJSON(), format), expected);
  }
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
test("ordinary repeated-character deletion uses the transaction range", () => {
  const source = "Before xxxy.\n";
  const nativeAt = source.indexOf("xxxy") + 1;
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  const map = createPositionMap(doc, source, "quarto");
  const from = map.toVisual(nativeAt, 1), to = map.toVisual(nativeAt + 1, -1);
  assert.notEqual(from, null);
  assert.notEqual(to, null);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.delete(from, to);
  const result = planTransaction({ before, after: before.apply(tr), source, format: "quarto", map, transactions: [tr] });
  assert.equal(result.reason, undefined);
  const expected = source.slice(0, nativeAt) + source.slice(nativeAt + 1);
  assert.equal(result.source, expected);
  assert.equal(serialize(schema.nodeFromJSON(parse(expected, "quarto")).toJSON(), "quarto"), expected);
});
