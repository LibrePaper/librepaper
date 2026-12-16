import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { parseTable, serializeTable, tableCellRanges } from "../../web/src/lib/prosemirror/tables.js";

const source = [
  "\\begin{tabular}{lcc}",
  "\\hline",
  "& \\multicolumn{2}{c}{Results} \\\\",
  "Model & Coef. & SE \\\\",
  "\\hline",
  "\\end{tabular}",
].join("\n");
const inline = text => text ? [{ type: "text", text }] : [];
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

test("LaTeX multicolumn keeps merged cells editable and source wrappers hidden", () => {
  const parsed = parseTable(source, "latex", { parseInline: inline });
  assert(parsed);
  const table = schema.nodeFromJSON(parsed);
  assert.equal(serializeTable(table, "latex"), source);
  assert.equal(table.childCount, 2);
  assert.equal(table.child(0).childCount, 2, "two native cells cover the three logical columns");
  assert.equal(table.child(0).child(1).attrs.colspan, 2);
  assert.equal(table.child(0).child(1).textContent, "Results");
  assert.equal(table.child(0).child(1).child(0).attrs.leading, " \\multicolumn{2}{c}{");
  assert.equal(table.child(0).child(1).child(0).attrs.trailing, "} ");

  const state = EditorState.create({ schema, doc: schema.node("doc", { format: "latex" }, [table]) });
  let from;
  state.doc.descendants((node, pos) => {
    if (from == null && node.isText && node.text === "Results") from = pos;
  });
  assert.equal(typeof from, "number");
  const changed = state.apply(state.tr.insertText("Finding", from, from + "Results".length)).doc.child(0);
  const output = serializeTable(changed, "latex");
  assert.equal(output, source.replace("{Results}", "{Finding}"));
  assert.equal(serializeTable(schema.nodeFromJSON(parseTable(output, "latex", { parseInline: inline })), "latex"), output);

  const ranges = tableCellRanges(table);
  assert.equal(source.slice(ranges[1].from, ranges[1].to), " \\multicolumn{2}{c}{Results} ");
});

test("LaTeX multicolumn declines unsupported alignment and invalid spans", () => {
  for (const cell of ["\\multicolumn{0}{c}{zero}", "\\multicolumn{3}{p{2cm}}{custom}"]) {
    const input = [
      "\\begin{tabular}{lc}",
      cell + " & value \\\\",
      "\\end{tabular}",
    ].join("\n");
    assert.equal(parseTable(input, "latex", { parseInline: inline }), null);
  }
});
