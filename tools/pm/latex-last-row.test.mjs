import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { exposeCommittedTableSpaces } from "../../web/src/lib/prosemirror/table-spaces.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const documentWith = (body, columns = "l") =>
  `\\begin{document}\n\\begin{tabular}{${columns}}${body}\\end{tabular}\n\nClosing words.\n\\end{document}`;

// As in editor.js: a fresh parse, reconciled with the live document.
function snapshotDoc(source, live) {
  const json = parse(source, "latex");
  if (live) exposeCommittedTableSpaces(json, live);
  return schema.nodeFromJSON(json);
}

const open = source => ({ source, state: EditorState.create({ schema, doc: snapshotDoc(source) }) });

function rowTexts(doc) {
  const rows = [];
  doc.descendants(node => { if (node.type.name === "table_row") rows.push(node.textContent); });
  return rows;
}

function commit({ source, state }, tr) {
  const doc = snapshotDoc(source, state.doc);
  assert.equal(doc.content.size, state.doc.content.size, `parsed and live positions agree for ${JSON.stringify(source)}`);
  const after = state.apply(tr);
  const plan = planTransaction({ before: state, after, source, format: "latex",
    map: createPositionMap(doc, source, "latex"), transactions: [tr] });
  assert.equal(plan.reason, undefined, `edit is planned in ${JSON.stringify(source)}`);
  return { source: plan.source, state: after };
}

function replace(session, text, inserted) {
  let from = -1;
  session.state.doc.descendants((node, pos) => {
    if (from < 0 && node.isText && node.text.includes(text)) from = pos + node.text.indexOf(text);
  });
  assert.notEqual(from, -1, `the document shows ${text}`);
  return commit(session, session.state.tr.replaceWith(from, from + text.length, inserted ? schema.text(inserted) : []));
}

function typeInLastRow(session, text) {
  let at = -1;
  session.state.doc.descendants((node, pos) => { if (node.type.name === "table_cell") at = pos + 2; });
  assert.notEqual(at, -1, "the document shows a table");
  return commit(session, session.state.tr.insertText(text, at));
}

for (const [name, body] of [
  ["on one line", " A \\\\ X "],
  ["on its own line", "\nA \\\\\nX\n"],
  ["with indentation", "\n  A \\\\\n  X\n"],
  ["directly before the end", "\nA \\\\\nX"],
  ["after a rule", "\n\\hline\nA \\\\ \\hline\nX\n"],
  ["after a partial rule", "\nA \\\\\n\\cline{1-1}\n  X  \n"],
]) {
  test(`an unterminated last row ${name} stays editable after it is emptied`, () => {
    const source = documentWith(body);
    let session = replace(open(source), "X", "");
    const cleared = source.replace("X", "");
    assert.equal(session.source, cleared);
    assert.equal(rowTexts(snapshotDoc(cleared, session.state.doc)).join("/"), "A/");
    assert.equal(serialize(snapshotDoc(cleared, session.state.doc).toJSON(), "latex"), cleared);
    session = replace(session, "A", "B");
    assert.equal(session.source, cleared.replace("A", "B"));
    session = replace(session, "Closing", "Final");
    assert.equal(session.source, cleared.replace("A", "B").replace("Closing", "Final"));
    session = typeInLastRow(session, "X");
    assert.equal(session.source, source.replace("A", "B").replace("Closing", "Final"));
    assert.equal(rowTexts(snapshotDoc(session.source)).join("/"), "B/X");
  });
}

test("a table opened with a blank tail gets no extra row", () => {
  for (const body of [" A \\\\  ", "\nA \\\\\n\n", "\nA \\\\\n\\hline\n"]) {
    const source = documentWith(body);
    const { state } = open(source);
    assert.equal(rowTexts(snapshotDoc(source, state.doc)).join("/"), "A");
    assert.equal(serialize(parse(source, "latex"), "latex"), source);
  }
});

test("a row is not restored into source that no longer holds it", () => {
  const cleared = replace(open(documentWith("\nA \\\\\nX\n")), "X", "");
  // The row end is gone, or other text or a rule took the row's place.
  for (const [body, rows] of [["\nA\n\n", "A"], ["\nA \\\\\nY\n", "A/Y"], ["\nA \\\\\n\\hline", "A"]]) {
    assert.equal(rowTexts(snapshotDoc(documentWith(body), cleared.state.doc)).join("/"), rows);
  }
  // A terminated row that disappeared was removed, not emptied.
  const terminated = replace(open(documentWith("\nA \\\\\nX \\\\\n")), "X", "");
  assert.equal(rowTexts(snapshotDoc(documentWith("\nA \\\\\n\n"), terminated.state.doc)).join("/"), "A");
});
