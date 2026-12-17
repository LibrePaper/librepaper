import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

test("LaTeX hyperlink targets stay protected while display prose remains editable", () => {
  const source = "\\documentclass{article}\n\\usepackage{hyperref}\n\\begin{document}\n\nBefore stays.\n\n\\hypertarget{notes}{Notes} are at the end.\nSee \\hyperlink{notes}{the notes} for details.\n\nAfter stays.\n\n\\end{document}\n";
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const links = [];
  doc.descendants(node => {
    if (node.isText) for (const mark of node.marks.filter(item => item.type.name === "link")) links.push({ text: node.text, mark });
  });
  assert.deepEqual(links.map(item => [item.text, item.mark.attrs.destination]), [["Notes", "notes"], ["the notes", "notes"]]);
  assert.equal(markSpecs.link.toDOM({ attrs: { destination: "notes", title: "" } })[0], "span");

  const target = source.indexOf("the notes");
  const map = createPositionMap(doc, source, "latex");
  const from = map.toVisual(target, 1), to = map.toVisual(target + "the notes".length, -1);
  assert.ok(Number.isInteger(from) && Number.isInteger(to));
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText("the references", from, to);
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "latex", map, transactions: [transaction] });
  assert.equal(result.reason, undefined);
  assert.equal(result.source, source.replace("{the notes}", "{the references}"));
  assert.ok(result.source.includes("\\hyperlink{notes}{the references}"));
  assert.equal(serialize(schema.nodeFromJSON(parse(result.source, "latex")).toJSON(), "latex"), result.source);
});
test("An empty hypertarget can gain visible prose and reparse as an editable link", () => {
  const source = "\\hypertarget{notes}{}";
  const empty = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(empty.toJSON(), "latex"), source);
  const visibleSource = "\\hypertarget{notes}{Jump to the results}";
  const visible = schema.nodeFromJSON(parse(visibleSource, "latex"));
  assert.equal(serialize(visible.toJSON(), "latex"), visibleSource);
  let link;
  visible.descendants(node => {
    if (node.isText && node.text === "Jump to the results") link = node.marks.find(mark => mark.type.name === "link");
  });
  assert.equal(link?.attrs.destination, "notes");
});
