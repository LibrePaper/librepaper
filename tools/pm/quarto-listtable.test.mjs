import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const compact = `::: {.list-table}

- - Fruit
  - Price

- - Apple
  - 1.20

- - Orange
  - 0.90

:::
`;

const starBullets = `::: {.list-table header-rows=0}
* * Function
  * Description
* * Sum
  * Add values
:::
`;

const attributes = `::: {.list-table header-rows=2 widths="[30, 70]" #tbl-prices .striped}
- - Item
  - Unit
- - Key
  - Value
- - Apple
  - 1.20
:::
`;

function parsed(source) {
  const doc = schema.nodeFromJSON(parse(source, "quarto"));
  let table = null, tablePos = null;
  doc.descendants((node, pos) => {
    if (!table && node.type.name === "table") { table = node; tablePos = pos; }
  });
  return { doc, table, tablePos, map: createPositionMap(doc, source, "quarto") };
}

function rawBlocks(doc) {
  const found = [];
  doc.descendants(node => { if (node.type.name === "raw_block") found.push(node); });
  return found;
}

function edit(source, beforeText, afterText) {
  const context = parsed(source);
  let range = null;
  context.doc.descendants((node, pos) => {
    if (!range && node.isText) {
      const offset = node.text.indexOf(beforeText);
      if (offset >= 0) range = { from: pos + offset, to: pos + offset + beforeText.length };
    }
  });
  assert.ok(range, `expected directly editable cell text ${JSON.stringify(beforeText)}`);
  const before = EditorState.create({ schema, doc: context.doc });
  const tr = before.tr.insertText(afterText, range.from, range.to);
  return planTransaction({
    before,
    after: before.apply(tr),
    source,
    format: "quarto",
    map: context.map,
    transactions: [tr],
  });
}

test("compact list table becomes a table with one row per top-level bullet", () => {
  const { table } = parsed(compact);
  assert.ok(table, "list table is an editable table");
  assert.equal(table.attrs.environment, "quarto-list-table");
  assert.equal(table.childCount, 3);
  assert.equal(table.child(0).attrs.header, true, "default header-rows is one");
  assert.equal(table.child(1).attrs.header, false);
  assert.equal(table.child(0).child(0).textContent, "Fruit");
  assert.equal(table.child(2).child(1).textContent, "0.90");
});

test("compact list table cell edits change only the edited text", () => {
  const body = edit(compact, "Apple", "Pear");
  assert.equal(body.source, compact.replace("Apple", "Pear"));
  const number = edit(compact, "1.20", "1.50");
  assert.equal(number.source, compact.replace("1.20", "1.50"));
  const header = edit(compact, "Fruit", "Item");
  assert.equal(header.source, compact.replace("Fruit", "Item"));
  const reparsed = parsed(body.source);
  assert.equal(reparsed.table.child(1).child(0).textContent, "Pear");
});

test("star bullets, header-rows=0 and body-only rows are editable", () => {
  const { table } = parsed(starBullets);
  assert.ok(table);
  assert.equal(table.childCount, 2);
  assert.equal(table.child(0).attrs.header, false, "header-rows=0 means no header row");
  const result = edit(starBullets, "Add values", "Sum values");
  assert.equal(result.source, starBullets.replace("Add values", "Sum values"));
  const first = edit(starBullets, "Function", "Name");
  assert.equal(first.source, starBullets.replace("Function", "Name"));
});

test("widths, id and classes stay exact and header-rows sets the header count", () => {
  const { table } = parsed(attributes);
  assert.ok(table);
  assert.equal(table.childCount, 3);
  assert.equal(table.child(0).attrs.header, true);
  assert.equal(table.child(1).attrs.header, true);
  assert.equal(table.child(2).attrs.header, false);
  const result = edit(attributes, "Unit", "Price");
  assert.equal(result.source, attributes.replace("Unit", "Price"));
  assert.ok(result.source.startsWith(`::: {.list-table header-rows=2 widths="[30, 70]" #tbl-prices .striped}\n`));
});

test("unedited list tables round trip byte for byte", () => {
  for (const source of [compact, starBullets, attributes]) {
    assert.equal(serialize(parsed(source).doc.toJSON(), "quarto"), source);
  }
});

test("unequal cell counts fall back to the exact source", () => {
  const source = `::: {.list-table}
- - A
  - B
- - C
:::
`;
  assert.equal(parsed(source).table, null);
  const [block] = rawBlocks(parsed(source).doc);
  assert.equal(block?.attrs.value, source);
  assert.equal(serialize(parsed(source).doc.toJSON(), "quarto"), source);
});

test("a missing closing fence falls back to the exact source", () => {
  const source = `::: {.list-table}
- - A
  - B
- - C
  - D
`;
  assert.equal(parsed(source).table, null);
  assert.equal(serialize(parsed(source).doc.toJSON(), "quarto"), source);
});

test("a top-level bullet without nested bullets falls back", () => {
  const source = `::: {.list-table}
- Fruit
- - A
  - B
:::
`;
  assert.equal(parsed(source).table, null);
  assert.equal(serialize(parsed(source).doc.toJSON(), "quarto"), source);
});

test("a caption paragraph before the first bullet falls back to the exact source", () => {
  const source = `::: {.list-table}
Prices

- - A
  - B
:::
`;
  assert.equal(parsed(source).table, null);
  assert.equal(serialize(parsed(source).doc.toJSON(), "quarto"), source);
});

test("code-block cells fall back for the whole table", () => {
  const source = `::: {.list-table}

- - Step
  - Code
- - Load
  - Read the data:

      \`\`\`python
      import pandas
      \`\`\`
:::
`;
  assert.equal(parsed(source).table, null);
  assert.equal(serialize(parsed(source).doc.toJSON(), "quarto"), source);
});

test("header-rows larger than the row count falls back", () => {
  const source = `::: {.list-table header-rows=5}
- - A
  - B
:::
`;
  assert.equal(parsed(source).table, null);
});

test("ordinary divs are not parsed as list tables", () => {
  const source = `::: {.note}
- - A
  - B
:::
`;
  assert.equal(parsed(source).table, null);
  assert.equal(serialize(parsed(source).doc.toJSON(), "quarto"), source);
});
