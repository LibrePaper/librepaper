import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { exposeCommittedItemSpaces } from "../../web/src/lib/prosemirror/latex-item-text.js";
import { exposeCommittedTableSpaces } from "../../web/src/lib/prosemirror/table-spaces.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = source => schema.nodeFromJSON(parse(source, "latex"));

// Visible text of every text block, and the number of tables, as plain values.
function outline(doc) {
  const blocks = [];
  doc.descendants(node => { if (node.isTextblock) blocks.push(node.textContent); });
  return blocks.join("|");
}
function tableCount(doc) {
  let count = 0;
  doc.descendants(node => { if (node.type.name === "table") count++; });
  return count;
}

// The ordering and checks of fromVisual in web/src/components/ProseMirrorPane.svelte.
function applyAsFromVisual(old, plan) {
  const changes = [...plan.changes].sort((a, b) => a.from - b.from);
  let end = -1;
  for (const change of changes) {
    if (change.from < end || change.to < change.from || old.slice(change.from, change.to) !== change.expected) return null;
    end = change.to;
  }
  if (new Set(changes.map(change => change.from)).size !== changes.length) return null;
  return changes.reverse().reduce((text, change) => text.slice(0, change.from) + change.insert + text.slice(change.to), old);
}

// Consecutive edits as in editor.js: the committed state and draft move on first, and the next
// map comes from a parse of that draft with the live spaces exposed again.
function session(source) {
  let state = EditorState.create({ schema, doc: docFor(source) });
  const snapshot = () => {
    const json = parse(source, "latex");
    exposeCommittedTableSpaces(json, state.doc);
    exposeCommittedItemSpaces(json, state.doc);
    return schema.nodeFromJSON(json);
  };
  const edit = build => {
    const before = state, tr = build(state.tr), after = before.apply(tr);
    const plan = planTransaction({ before, after, source, format: "latex",
      map: createPositionMap(snapshot(), source, "latex"), transactions: [tr] });
    assert.equal(plan.reason, undefined, `planner declined an edit of ${JSON.stringify(source)}`);
    assert.equal(applyAsFromVisual(source, plan), plan.source, `the host refused an edit of ${JSON.stringify(source)}`);
    state = after;
    source = plan.source;
    if (transactionChangesContextDefinition([tr], "latex")) state = state.apply(applyProjectionUpdate(state.tr, snapshot()));
    return source;
  };
  const find = text => {
    let from = -1;
    state.doc.descendants((node, pos) => {
      if (from < 0 && node.isText && node.text.includes(text)) from = pos + node.text.indexOf(text);
    });
    assert.notEqual(from, -1, `missing text ${text}`);
    return { from, to: from + text.length };
  };
  return {
    edit, find,
    doc: () => state.doc,
    replace(text, inserted) {
      const { from, to } = find(text);
      return edit(tr => inserted ? tr.insertText(inserted, from, to) : tr.delete(from, to));
    },
    matchesReparse: () => assert.equal(outline(docFor(source)), outline(state.doc)),
  };
}

const environments = [
  [String.raw`\begin{tabular}{lc}`, String.raw`\end{tabular}`],
  [String.raw`\begin{tabular*}{\linewidth}{@{\extracolsep{\fill}}lc}`, String.raw`\end{tabular*}`],
  [String.raw`\begin{tabularx}{\linewidth}{lX}`, String.raw`\end{tabularx}`],
];
const oneLine = ([open, close]) => String.raw`\resizebox{0.6\linewidth}{!}{${open} Item & Price \\ Tea & 42 ${close}}`;
const manyLines = ([open, close]) => String.raw`\resizebox{\textwidth}{3cm}{% keep the box tight
  ${open}
    \hline
    Item & Price \\
    \hline % under the header
    Tea & 42 \\
    \hline
  ${close}%
}`;
const wrapped = [];
for (const environment of environments) {
  for (const layout of [oneLine, manyLines]) {
    for (const newline of ["\n", "\r\n"]) {
      for (const gap of ["\n\n", "\n"]) {
        wrapped.push(`Before.\n\n${layout(environment)}${gap}After the table.`.replaceAll("\n", newline));
      }
    }
  }
}

test("a table in a bare resizebox is one table and round-trips exactly", () => {
  for (const source of wrapped) {
    const doc = docFor(source);
    assert.equal(outline(doc), "Before.|Item|Price|Tea|42|After the table.");
    assert.equal(tableCount(doc), 1);
    assert.equal(serialize(doc.toJSON(), "latex"), source);
  }
});

test("several edits in two cells and around the table change only those ranges", () => {
  for (const source of wrapped) {
    const edits = session(source);
    let expected = source;
    for (const [text, inserted] of [["Price", "Cost"], ["42", "43"], ["After", "Below"], ["Cost", "Cost each"],
      ["Item", "Goods"], ["Before", "Above"], ["43", "44"], ["table", "box"]]) {
      // Only "table" may occur earlier in the source.
      const at = text === "table" ? expected.lastIndexOf(text) : expected.indexOf(text);
      expected = expected.slice(0, at) + inserted + expected.slice(at + text.length);
      assert.equal(edits.replace(text, inserted), expected);
      edits.matchesReparse();
    }
    assert.equal(tableCount(docFor(expected)), 1);
  }
});

test("typing in a cell letter by letter keeps a typed space", () => {
  for (const source of wrapped) {
    const edits = session(source);
    const { to } = edits.find("Price");
    let typed = "";
    for (const letter of " tag") {
      assert.equal(edits.edit(tr => tr.insertText(letter, to + typed.length)), source.replace("Price", `Price${typed + letter}`));
      typed += letter;
    }
    edits.matchesReparse();
  }
});

test("a cleared cell can be retyped, also after an edit elsewhere", () => {
  for (const source of wrapped) {
    for (const word of ["Item", "Price", "Tea", "42"]) {
      const edits = session(source);
      const { from } = edits.find(word);
      const cleared = source.replace(word, "");
      assert.equal(edits.replace(word, ""), cleared);
      edits.matchesReparse();
      assert.equal(edits.replace("After", "Later"), cleared.replace("After", "Later"));
      assert.equal(edits.edit(tr => tr.insertText("X", from)), source.replace(word, "X").replace("After", "Later"));
      assert.equal(edits.edit(tr => tr.insertText("y", from + 1)), source.replace(word, "Xy").replace("After", "Later"));
      edits.matchesReparse();
    }
  }
});

test("a last row without a row end can be cleared and retyped", () => {
  for (const newline of ["\n", "\r\n"]) {
    const source = String.raw`\resizebox{8cm}{!}{%
\begin{tabular}{l}
Item \\
Tea
\end{tabular}%
}

After.`.replaceAll("\n", newline);
    const edits = session(source);
    const { from } = edits.find("Tea");
    assert.equal(edits.replace("Tea", ""), source.replace("Tea", ""));
    assert.equal(edits.edit(tr => tr.insertText("Cup", from)), source.replace("Tea", "Cup"));
    edits.matchesReparse();
  }
});

test("the table serializer keeps the wrapper", () => {
  for (const source of wrapped) {
    const edits = session(source);
    const { from, to } = edits.find("Price");
    const expected = source.replace("Price", "Cost");
    const after = EditorState.create({ schema, doc: edits.doc() }).tr.insertText("Cost", from, to).doc;
    assert.equal(serialize(after.toJSON(), "latex"), expected);
  }
});

test("deleting the table removes its whole wrapper", () => {
  for (const environment of environments) {
    const edits = session(`Before.\n\n${oneLine(environment)}\n\nAfter.`);
    let at = -1, size = 0;
    edits.doc().forEach((node, pos) => { if (node.type.name === "table") { at = pos; size = node.nodeSize; } });
    assert.notEqual(at, -1);
    assert.equal(edits.edit(tr => tr.delete(at, at + size)), "Before.\n\nAfter.");
  }
});

// One string per top-level block: its type, and the types and text inside it.
const shape = source => parse(source, "latex").content.map(block => block.type === "raw_block"
  ? `raw_block:${block.attrs.value.trim()}`
  : `${block.type}(${(block.content || []).map(child => child.type).join(",")}):${(block.content || []).map(child => child.text ?? child.attrs?.raw ?? "").join("")}`);

test("a resizebox that does not hold exactly one supported table parses as before", () => {
  const cell = text => String.raw`\begin{tabular}{l} ${text} \end{tabular}`;
  for (const [box, kind] of [
    [String.raw`\resizebox{\linewidth}{!}{\includegraphics{plot.png}}`, "paragraph(text)"],
    [String.raw`\resizebox{0.5\linewidth}{!}{$x^2$}`, "paragraph(text,math_inline,text)"],
    [String.raw`\resizebox{\linewidth}{!}{Long label that must fit the line}`, "paragraph(text)"],
    [String.raw`\resizebox{\linewidth}{!}{${cell("one")} ${cell("two")}}`, "paragraph(text)"],
    [String.raw`\resizebox{\linewidth}{!}{${cell("one")} and prose}`, "paragraph(text)"],
    [String.raw`\resizebox{\linewidth}{!}{${cell("one")}} and prose`, "paragraph(text)"],
    [String.raw`\resizebox*{\linewidth}{!}{${cell("one")}}`, "paragraph(text)"],
    [String.raw`\resizebox{\linewidth}{!}{\begin{longtable}{l} one \end{longtable}}`, "raw_block"],
  ]) {
    const source = `Before.\n\n${box}\n\nAfter.`;
    assert.deepEqual(shape(source), ["paragraph(text):Before.", `${kind}:${box}`, "paragraph(text):After."]);
    assert.equal(serialize(parse(source, "latex"), "latex"), source);
  }
});

test("a resizebox follows a plain tabular in containers parsed as blocks, and stays text in center", () => {
  for (const [open, close] of [["\\begin{theorem}\n", "\n\\end{theorem}"], ["\\begin{frame}{Title}\n", "\n\\end{frame}"]]) {
    const source = open + manyLines(environments[0]) + close;
    const edits = session(source);
    assert.equal(tableCount(edits.doc()), 1);
    assert.equal(edits.replace("Price", "Cost"), source.replace("Price", "Cost"));
    assert.equal(edits.replace("42", "43"), source.replace("Price", "Cost").replace("42", "43"));
    edits.matchesReparse();
  }
  const centered = `\\begin{center}\n${oneLine(environments[0])}\n\\end{center}`;
  assert.equal(tableCount(docFor(centered)), 0);
  assert.equal(serialize(parse(centered, "latex"), "latex"), centered);
});
