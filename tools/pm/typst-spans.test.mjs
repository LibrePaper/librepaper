import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Schema } from "prosemirror-model";
import { nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { parseTable, serializeTable, tableCellRanges } from "../../web/src/lib/prosemirror/tables.js";

const schema = new Schema({ nodes: { ...nodeSpecs }, marks: markSpecs });
const fixtures = JSON.parse(readFileSync(fileURLToPath(new URL("../../tools/syntax-inventory/edits/fixtures.json", import.meta.url)), "utf8"));
const fixtureFor = id => {
  const fixture = fixtures.find(item => item.id === id);
  assert.ok(fixture, `fixture ${id} exists`);
  return fixture;
};
const parse = source => {
  const table = parseTable(source, "typst", { parseInline: text => text ? [{ type: "text", text }] : [] });
  assert.ok(table, "Typst table parses");
  return schema.nodeFromJSON(table);
};

test("Typst colspan and rowspan cells retain native wrappers and visual span attributes", () => {
  const cases = [
    ["typst.table.cell-colspan", 2, 1, 2],
    ["typst.table.cell-rowspan", 3, 2, 1],
  ];
  for (const [fixture, rowCount, rowspan, colspan] of cases) {
    const { source: fullSource, example: source } = fixtureFor(fixture);
    const table = parse(source);
    assert.equal(table.childCount, rowCount);
    const target = fixture.endsWith("colspan") ? table.child(1).child(1) : table.child(0).child(0);
    assert.equal(target.attrs.rowspan || 1, rowspan);
    assert.equal(target.attrs.colspan || 1, colspan);
    assert.equal(serializeTable(table, "typst"), source);
    assert.equal(fullSource.replace(source, serializeTable(table, "typst")), fullSource);
    const rendered = nodeSpecs.table_cell.toDOM(target);
    assert.equal(rendered[1].rowspan || 1, rowspan);
    assert.equal(rendered[1].colspan || 1, colspan);
  }
});

test("Typst span cell edits replace only its bracket body", () => {
  for (const fixture of ["typst.table.cell-colspan", "typst.table.cell-rowspan"]) {
    const { source: fullSource, example: source } = fixtureFor(fixture);
    const table = parse(source);
    const needle = fixture.endsWith("colspan") ? "374 to 647" : "Group A";
    const replacement = `${needle}!`;
    const ranges = tableCellRanges(table);
    const range = ranges.find(item => item.raw === needle);
    assert.ok(range);
    const bodyStart = table.attrs.raw.indexOf(needle);
    assert.equal(range.from, bodyStart);
    assert.equal(range.to, bodyStart + needle.length);

    const changedCell = range.node.type.createChecked(
      range.node.attrs,
      [range.node.firstChild.type.createChecked(range.node.firstChild.attrs, [schema.text(replacement)])],
    );
    const rows = Array.from({ length: table.childCount }, (_, r) => {
      const row = table.child(r);
      const cells = Array.from({ length: row.childCount }, (_, c) => {
        const cell = row.child(c);
        return cell === range.node ? changedCell : cell;
      });
      return row.type.createChecked(row.attrs, cells);
    });
    const changed = table.type.createChecked(table.attrs, rows);
    const changedSource = serializeTable(changed, "typst");
    assert.equal(changedSource, source.replace(needle, replacement));
    assert.equal(fullSource.replace(source, changedSource), fullSource.replace(needle, replacement));
  }
});
