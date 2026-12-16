import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const examples = {
  simple: "Item     Price\n-------  -------\nApple       1.20\nPear        0.85",
  multiline: "-------------------------------------------------------------\n Name            Notes\n--------------- ---------------------------------------------\n Alpha           The first line of a cell\n                 continues on a second line\n\n Beta            Single line\n-------------------------------------------------------------",
  grid: "+----------------+----------------+\n| Name           | Notes          |\n+================+================+\n| Alpha          | First line of  |\n|                | a cell         |\n+----------------+----------------+\n| Beta           | Single line    |\n+----------------+----------------+",
};

function documentFor(source) {
  return schema.nodeFromJSON(parse(`Before stays.\n\n${source}\n\nAfter stays.\n`, "markdown"));
}

function onlyTable(doc) {
  const tables = [];
  doc.descendants(node => { if (node.type.name === "table") tables.push(node); });
  assert.equal(tables.length, 1, "the source is represented by one complete table");
  const table = tables[0];
  assert.equal(table.childCount, 3, "header plus two logical rows");
  for (let row = 0; row < table.childCount; row++) assert.equal(table.child(row).childCount, 2);
  return table;
}

function findText(doc, value) {
  let result;
  doc.descendants((node, position) => {
    if (node.isText && result == null) {
      const at = node.text.indexOf(value);
      if (at >= 0) result = { from: position + at, to: position + at + value.length };
    }
  });
  assert.ok(result, `text must be editable: ${value}`);
  return result;
}

test("Pandoc simple, multiline and grid tables retain full structure and native source", () => {
  for (const [name, source] of Object.entries(examples)) {
    const doc = documentFor(source);
    const table = onlyTable(doc);
    assert.equal(serialize(doc.toJSON(), "markdown"), `Before stays.\n\n${source}\n\nAfter stays.\n`);
    assert.equal(doc.content.content.some(block => block.type.name === "heading" && block.textContent.includes("Beta")), false,
      `${name}: the final row is not parsed as a setext heading`);
    if (name === "multiline") {
      const finalCell = table.child(1).child(1).firstChild;
      assert.ok(finalCell.textContent.includes("The first line of a cell"));
      assert.ok(finalCell.textContent.includes("continues on a second line"));
      assert.equal(finalCell.childCount, 3, "the wrapped cell owns two text segments and one exact source break");
    }
    if (name === "grid") {
      const finalCell = table.child(1).child(1).firstChild;
      assert.ok(finalCell.textContent.includes("First line of"));
      assert.ok(finalCell.textContent.includes("a cell"));
      assert.equal(finalCell.childCount, 3, "the grid continuation belongs to its original logical row");
    }
  }
});

test("Pandoc multiline and grid continuations map to exact source offsets and edit locally", () => {
  for (const [name, phrase, source] of [
    ["multiline", "continues on a second line", examples.multiline],
    ["grid", "a cell", examples.grid],
  ]) {
    const fullSource = `Before stays.\n\n${source}\n\nAfter stays.\n`;
    const doc = documentFor(source);
    const table = onlyTable(doc);
    const text = findText(doc, phrase);
    const map = createPositionMap(doc, fullSource, "markdown");
    const nativeAt = fullSource.indexOf(phrase);
    assert.equal(map.toSource(text.from), nativeAt, `${name}: continuation maps to its exact native text`);
    assert.equal(map.toVisual(nativeAt), text.from, `${name}: native text maps back to the same visual caret`);

    const state = EditorState.create({ schema, doc });
    const transaction = state.tr.insertText("!", text.to);
    const result = planTransaction({
      before: state, after: state.apply(transaction), source: fullSource, format: "markdown", map, transactions: [transaction],
    });
    assert.equal(result.reason, undefined, `${name}: the continuation edit has a safe native mapping`);
    assert.equal(result.source, name === "grid" ? fullSource.replace("a cell ", "a cell!") : fullSource.replace(phrase, phrase + "!"), `${name}: only the selected continuation changes`);
    assert.equal(table.childCount, 3);
  }
});

test("Pandoc multiline tables preserve CRLF source and continuation mapping", () => {
  const source = examples.multiline.replaceAll("\n", "\r\n");
  const fullSource = `Before stays.\r\n\r\n${source}\r\n\r\nAfter stays.\r\n`;
  const doc = schema.nodeFromJSON(parse(fullSource, "markdown"));
  onlyTable(doc);
  assert.equal(serialize(doc.toJSON(), "markdown"), fullSource);
  const text = findText(doc, "continues on a second line");
  const map = createPositionMap(doc, fullSource, "markdown");
  assert.equal(map.toSource(text.from), fullSource.indexOf("continues on a second line"));
});

function editCell(source, oldText, newText) {
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  const state = EditorState.create({schema, doc});
  const target = findText(doc, oldText);
  const transaction = state.tr.insertText(newText, target.from, target.to);
  const result = planTransaction({before: state, after: state.apply(transaction), source,
    map: createPositionMap(doc, source, "markdown"), format: "markdown", transactions: [transaction]});
  assert.equal(result.reason, undefined);
  assert.equal(serialize(transaction.doc.toJSON(), "markdown"), result.source);
  return result.source;
}

test("simple Pandoc table cell edits consume padding without shifting adjacent columns", () => {
  const source = "Item     Price\n-------  -------\nApple       1.20\nPear        0.85\n";
  const changed = editCell(source, "Apple", "Apples");
  const oldRow = source.split("\n")[2], newRow = changed.split("\n")[2];
  assert.equal(newRow.indexOf("1.20"), oldRow.indexOf("1.20"));
  assert.equal(changed.split("\n").length, source.split("\n").length);
  assert.equal(changed, source.replace("Apple       1.20", "Apples      1.20"));
});

test("multiline Pandoc table cell edits preserve continuation and line breaks", () => {
  const source = "-----------------------------\n Name        Notes\n------      ----------------\n Alpha       First line of a cell\n             continues on a second line\n\n Beta        Single line\n-----------------------------\n";
  const changed = editCell(source, "Single line", "Several lines");
  assert.equal(changed.split("\n").length, source.split("\n").length);
  assert(changed.includes("             continues on a second line\n"));
  assert.equal(changed.split("\n")[6].indexOf("Several lines"), source.split("\n")[6].indexOf("Single line"));
});

test("grid Pandoc table cell edits keep neighboring columns and borders aligned", () => {
  const source = "+---------+---------+\n| Name    | Notes   |\n+=========+=========+\n| Apple   | A value |\n+---------+---------+\n";
  const changed = editCell(source, "Apple", "Apples");
  const oldRow = source.split("\n")[3], newRow = changed.split("\n")[3];
  assert.equal(newRow.indexOf("|", 1), oldRow.indexOf("|", 1));
  assert.equal(changed.split("\n")[4], source.split("\n")[4]);
  assert.equal(changed.split("\n").length, source.split("\n").length);
});

test("headerless simple tables retain editable cells and fixed column positions", () => {
  const source = "-------  ------\nApple    1.20\nPear     0.85\n-------  ------\n";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  let table;
  doc.descendants(node => { if (node.type.name === "table") table = node; });
  assert.ok(table, "the headerless dash table is semantic");
  assert.equal(table.childCount, 2);
  assert.equal(table.child(0).attrs.header, false);
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
  const changed = editCell(source, "Apple", "Apples");
  assert.equal(changed, source.replace("Apple    1.20", "Apples   1.20"));
  assert.equal(changed.split("\n")[1].indexOf("1.20"), source.split("\n")[1].indexOf("1.20"));
});

test("headerless grid tables retain editable data rows", () => {
  const source = "+----------------+----------------+\n| Apple          | A red fruit    |\n+----------------+----------------+\n| Pear           | A green fruit  |\n+----------------+----------------+\n";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  let table;
  doc.descendants(node => { if (node.type.name === "table") table = node; });
  assert.ok(table, "a grid without an equals separator is a table");
  assert.equal(table.childCount, 2);
  assert.equal(table.child(0).attrs.header, false);
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
  assert.equal(editCell(source, "Pear", "Pear fruit"), source.replace("Pear           |", "Pear fruit     |"));
});

test("escaped pipe delimiters stay inside editable cells", () => {
  const source = "| Expression | Meaning |\n|------------|---------|\n| a \\| b     | a or b  |\n| c \\| d     | c or d  |\n";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  let table;
  doc.descendants(node => { if (node.type.name === "table") table = node; });
  assert.ok(table);
  assert.equal(table.child(1).child(0).textContent, "a | b");
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
  assert.equal(editCell(source, "a | b", "a || b"), source.replace("a \\| b", "a \\|\\| b"));
});

test("Markdown caption attribute suffix remains exact during caption edits", () => {
  const source = "| Item  | Price |\n|-------|------:|\n| Apple | 1.20  |\n\n: Prices in dollars. {#tbl-prices .wide}\n";
  const doc = schema.nodeFromJSON(parse(source, "markdown"));
  let caption;
  doc.descendants(node => { if (node.type.name === "paragraph" && node.textContent === "Prices in dollars.") caption = node; });
  assert.ok(caption, "caption text is editable prose");
  assert.equal(caption.attrs.trailing, " {#tbl-prices .wide}\n");
  assert.equal(editCell(source, "Prices", "Costs"), source.replace("Prices in dollars.", "Costs in dollars."));
});
