import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { parseTable, serializeTable, tableCellRanges } from "../../web/src/lib/prosemirror/tables.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const source = `#table(\n  columns: 2,\n  [Tasks], [\n    - Draft\n    - Review\n  ],\n  [Owner], [Ada],\n)`;
const parse = raw => schema.nodeFromJSON(parseTable(raw, "typst", {
  parseInline: text => text ? [{ type: "text", text }] : [],
}));
const renderInline = child => child.type.name === "text" ? child.text : child.attrs.raw;
function editItem(sourceText, target, replacement) {
  const table = parse(sourceText);
  const cell = tableCellRanges(table).find(range => range.node.firstChild.content.content.some(child =>
    child.type.name === "text" && child.text.includes(target)))?.node;
  assert.ok(cell, `item ${JSON.stringify(target)} is visible`);
  const paragraph = cell.firstChild;
  const children = Array.from({ length: paragraph.childCount }, (_, index) => paragraph.child(index));
  const textIndex = children.findIndex(child => child.type.name === "text" && child.text.includes(target));
  const text = children[textIndex].text;
  children[textIndex] = schema.text(text.replace(target, replacement));
  const changedCell = cell.type.createChecked(cell.attrs, [paragraph.type.createChecked(paragraph.attrs, children)]);
  const rows = Array.from({ length: table.childCount }, (_, rowIndex) => {
    const row = table.child(rowIndex);
    return row.type.createChecked(row.attrs, Array.from({ length: row.childCount }, (_, cellIndex) => {
      const item = row.child(cellIndex);
      return item === cell ? changedCell : item;
    }));
  });
  return serializeTable(table.type.createChecked(table.attrs, rows), "typst", { serializeInline: renderInline });
}

test("literal Typst table cell lists expose editable item prose and retain native markers", () => {
  const table = parse(source);
  const taskCell = tableCellRanges(table).find(range => range.node.attrs.visibleText.includes("Draft"))?.node;
  assert.ok(taskCell);
  assert.deepEqual(taskCell.firstChild.content.content.map(child => child.type.name), ["text", "hard_break", "text"]);
  assert.equal(taskCell.firstChild.textContent, "DraftReview");
  const markerDOM = nodeSpecs.hard_break.toDOM(taskCell.firstChild.child(1));
  assert.equal(markerDOM[0], "span");
  assert.match(markerDOM[3], /•/);
  assert.equal(serializeTable(table, "typst", { serializeInline: renderInline }), source);

  const paragraph = taskCell.firstChild;
  const children = Array.from({ length: paragraph.childCount }, (_, index) => paragraph.child(index));
  children[0] = schema.text("Drafted");
  const changedParagraph = paragraph.type.createChecked(paragraph.attrs, children);
  const changedCell = taskCell.type.createChecked(taskCell.attrs, [changedParagraph]);
  const rows = Array.from({ length: table.childCount }, (_, rowIndex) => {
    const row = table.child(rowIndex);
    return row.type.createChecked(row.attrs, Array.from({ length: row.childCount }, (_, cellIndex) => {
      const cell = row.child(cellIndex);
      return cell === taskCell ? changedCell : cell;
    }));
  });
  const edited = serializeTable(table.type.createChecked(table.attrs, rows), "typst", { serializeInline: renderInline });
  assert.equal(edited, source.replace("Draft", "Drafted"));
});

test("Typst table list items preserve a pending trailing space and subsequent typing", () => {
  for (const [word, spaced, final] of [["Draft", "Draft ", "Draft X"], ["Review", "Review ", "Review X"]]) {
    const withSpace = editItem(source, word, spaced);
    assert.equal(withSpace, source.replace(word, spaced));
    assert.equal(editItem(withSpace, spaced, final), source.replace(word, final));
  }
  const crlf = source.replaceAll("\n", "\r\n");
  assert.equal(editItem(crlf, "Review", "Reviewed"), crlf.replace("Review", "Reviewed"));
});
