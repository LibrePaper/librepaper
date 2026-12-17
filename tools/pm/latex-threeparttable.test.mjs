import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { Transform } from "prosemirror-transform";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const standalone = String.raw`\begin{threeparttable}
  \caption{Summary statistics.}
  \label{tab:summary}
  \begin{tabular}{lrr}
    \toprule
    Variable & Mean & SD \\
    \midrule
    Age & 42.1 & 11.3 \\
    Income & 51.7 & 19.8 \\
    \bottomrule
  \end{tabular}
  \begin{tablenotes}[flushleft]
    \small
    \item[a] Note: Estimates use weighted data.
    \item Second note.
  \end{tablenotes}
\end{threeparttable}`;

const floated = String.raw`\begin{table}[htbp]
  \centering
  \begin{threeparttable}
    \caption{Summary statistics.}
    \begin{tabular}{lrr}
      \toprule
      Variable & Mean & SD \\
      \midrule
      Age & 42.1 & 11.3 \\
      \bottomrule
    \end{tabular}
    \begin{tablenotes}
      \item Standard errors in parentheses.
    \end{tablenotes}
  \end{threeparttable}
\end{table}`;

const variant = String.raw`\begin{threeparttable}
  \begin{tabular}{l}
    Row \\
  \end{tabular}
  \begin{tablenotes}
    \item Standard errors in parentheses.
  \end{tablenotes}
\end{threeparttable}`;

const tnotes = String.raw`\begin{threeparttable}
  \caption{Income by region\tnote{a}}
  \begin{tabular}{lr}
    \toprule
    Region & Income \\
    \midrule
    North\tnote{b} & 51.2 \\
    \bottomrule
  \end{tabular}
  \begin{tablenotes}
    \item[a] Income in thousands of dollars.
    \item[b] Includes the metropolitan area.
  \end{tablenotes}
\end{threeparttable}`;

const commented = String.raw`\begin{threeparttable}
  \caption{Summary statistics.}
  \begin{tabular}{lr}
    \toprule
    Age & 42.1 \\
    \bottomrule
  \end{tabular}
  % Keep this comment where it is.
  \begin{tablenotes}
    \item Estimates use weighted data.
  \end{tablenotes}
\end{threeparttable}`;

const standaloneShape = ["threeparttable", ["paragraph", "table", "paragraph", "paragraph"]];
const floatedShape = ["table", ["paragraph", "table", "paragraph"]];
const variantShape = ["threeparttable", ["table", "paragraph"]];
const commentedShape = ["threeparttable", ["paragraph", "table", "paragraph"]];

const within = (environment, body, title = "") => `\\begin{${environment}}${title}\nBefore.\n\n${body}\n\nAfter.\n\\end{${environment}}`;
const read = source => schema.nodeFromJSON(parse(source, "latex"));
const childTypes = node => Array.from({ length: node.childCount }, (_, index) => node.child(index).type.name);

/** Replace text that occurs exactly once, so every expected source is unambiguous. */
function replaced(source, from, to) {
  const parts = source.split(from);
  assert.equal(parts.length, 2, `${JSON.stringify(from)} occurs once in the fixture`);
  return parts.join(to);
}

function findContainer(doc) {
  let found = null;
  doc.descendants((node, pos) => {
    if (!found && node.type.name === "container" && Array.isArray(node.attrs.sourceRanges)) found = { node, pos };
  });
  return found;
}

/** The whole table is one container with exactly these children, not prose split around a tabular. */
function assertShape(source, [environment, types]) {
  const doc = read(source);
  const found = findContainer(doc);
  assert.ok(found, "the threeparttable is one container");
  assert.equal(found.node.attrs.environment, environment);
  assert.deepEqual(childTypes(found.node), types);
  return { doc, ...found };
}

function locate(doc, text) {
  let range = null;
  doc.descendants((node, pos) => {
    const offset = !range && node.isText ? node.text.indexOf(text) : -1;
    if (offset >= 0) range = { from: pos + offset, to: pos + offset + text.length };
  });
  assert.ok(range, `expected directly editable text ${JSON.stringify(text)}`);
  return range;
}

function plan(before, source, tr) {
  const after = before.apply(tr);
  const result = planTransaction({
    before, after, source, format: "latex",
    map: createPositionMap(read(source), source, "latex"), transactions: [tr],
  });
  assert.equal(result.reason, undefined);
  return { after, source: result.source };
}

function edit(source, oldText, newText) {
  const before = EditorState.create({ schema, doc: read(source) });
  const { from, to } = locate(before.doc, oldText);
  return plan(before, source, before.tr.insertText(newText, from, to)).source;
}

function assertEdit(source, shape, oldText, newText) {
  assertShape(source, shape);
  const result = edit(source, oldText, newText);
  assert.equal(result, replaced(source, oldText, newText));
  assertShape(result, shape);
}

/** Delete the text, then type into the empty place one key at a time, as the live editor does. */
function emptyThenType(source, shape, text, typed) {
  let live = EditorState.create({ schema, doc: read(source) });
  const { from, to } = locate(live.doc, text);
  const emptied = plan(live, source, live.tr.delete(from, to));
  assertShape(emptied.source, shape);
  live = emptied.after;
  let current = emptied.source;
  for (let index = 0; index < typed.length; index++) {
    const step = plan(live, current, live.tr.insertText(typed[index], from + index));
    live = step.after;
    current = step.source;
    assertShape(current, shape);
  }
  return { emptied: emptied.source, retyped: current };
}

function assertFallback(source) {
  const json = parse(source, "latex");
  assert.deepEqual(json.content.map(node => [node.type, node.attrs.value]), [["raw_block", source]]);
  assert.equal(serialize(json, "latex"), source);
}

test("standalone threeparttable exposes caption, tabular and note items as editable blocks", () => {
  const { doc, node } = assertShape(standalone, standaloneShape);
  assert.equal(doc.childCount, 1);
  assert.equal(node.child(0).textContent, "Summary statistics.");
  assert.equal(node.child(2).textContent, "Note: Estimates use weighted data.");
  assert.equal(node.child(3).textContent, "Second note.");
  assertShape(variant, variantShape);
});

test("a threeparttable between paragraphs is one block", () => {
  const doc = read(`Before.\n${standalone}\nAfter.`);
  assert.deepEqual(childTypes(doc), ["paragraph", "container", "paragraph"]);
});

test("caption, cells and note prose edit only their own source range", () => {
  for (const [from, to] of [
    ["Summary statistics.", "Descriptive statistics."], ["Age", "Years"], ["51.7", "52.0"],
    ["weighted", "unweighted"], ["Second note.", "Second remark."],
  ]) assertEdit(standalone, standaloneShape, from, to);
  assertEdit(variant, variantShape, "Row", "Entry");
  assertEdit(variant, variantShape, "Standard errors", "Robust errors");
});

test("a table float keeps its wrapper around the edited inner blocks", () => {
  for (const [from, to] of [
    ["Summary statistics.", "Summary."], ["Age", "Years"], ["Standard errors in parentheses.", "Robust standard errors."],
  ]) assertEdit(floated, floatedShape, from, to);
});

test("\\tnote markers in captions and cells stay beside edited text", () => {
  for (const [from, to] of [
    ["Income by region", "Income by area"], ["North", "Northern"], ["Income in thousands", "Income in units"],
  ]) assertEdit(tnotes, standaloneShape, from, to);
  assert.equal(edit(tnotes, "North", "Northern"), replaced(tnotes, String.raw`North\tnote{b} & 51.2`, String.raw`Northern\tnote{b} & 51.2`));
});

test("source comments stay byte-exact after an edit", () => {
  assertEdit(commented, commentedShape, "weighted", "survey");
  const trailing = replaced(variant, "parentheses.", "parentheses. % Keep this one too.");
  assertEdit(trailing, variantShape, "Standard errors", "Robust errors");
});

test("an emptied note accepts typing after its marker", () => {
  for (const [source, shape, text] of [
    [standalone, standaloneShape, "Second note."],
    [standalone, standaloneShape, "Note: Estimates use weighted data."],
    [tnotes, standaloneShape, "Includes the metropolitan area."],
    [floated, floatedShape, "Standard errors in parentheses."],
    [replaced(variant, String.raw`\item Standard`, "\\item\n      Standard"), variantShape, "Standard errors in parentheses."],
  ]) {
    const result = emptyThenType(source, shape, text, "New note");
    assert.equal(result.emptied, replaced(source, text, ""));
    assert.equal(result.retyped, replaced(source, text, "New note"));
  }
  assert.equal(emptyThenType(standalone, standaloneShape, "Second note.", "N").retyped,
    replaced(standalone, String.raw`\item Second note.`, String.raw`\item N`));
  assert.equal(emptyThenType(standalone, standaloneShape, "Note: Estimates use weighted data.", "N").retyped,
    replaced(standalone, String.raw`\item[a] Note: Estimates use weighted data.`, String.raw`\item[a] N`));
});

test("an emptied caption and an emptied cell accept typing", () => {
  for (const [source, shape] of [[standalone, standaloneShape], [floated, floatedShape]]) {
    const caption = emptyThenType(source, shape, "Summary statistics.", "New caption");
    assert.equal(caption.emptied, replaced(source, "{Summary statistics.}", "{}"));
    assert.equal(caption.retyped, replaced(source, "Summary statistics.", "New caption"));
    // The caret of an empty cell sits against its closing delimiter.
    const first = emptyThenType(source, shape, "Age", "Years");
    assert.equal(first.emptied, replaced(source, "Age & 42.1", " & 42.1"));
    assert.equal(first.retyped, replaced(source, "Age & 42.1", " Years& 42.1"));
    const inner = emptyThenType(source, shape, "42.1", "40");
    assert.equal(inner.emptied, replaced(source, "Age & 42.1 &", "Age &  &"));
    assert.equal(inner.retyped, replaced(source, "Age & 42.1 &", "Age &  40&"));
  }
});

test("unedited sources round-trip, both stored and rendered from the tree", () => {
  for (const source of [standalone, floated, variant, tnotes, commented]) {
    assert.equal(serialize(parse(source, "latex"), "latex"), source);
  }
  for (const source of [standalone, floated, variant, tnotes]) {
    const json = read(source).toJSON();
    json.attrs.source = null;
    assert.equal(serialize(json, "latex"), source);
  }
});

test("serialization after edits changes only the edited text", () => {
  for (const [source, edits] of [
    [standalone, [["Summary statistics.", "Summary."], ["Income", "Earnings"], ["Second note.", "Second remark."]]],
    [floated, [["Summary statistics.", "Summary."], ["Age", "Years"], ["parentheses", "brackets"]]],
    [tnotes, [["Income by region", "Income by area"], ["North", "Northern"], ["metropolitan", "urban"]]],
    [commented, [["weighted", "survey"]]],
  ]) {
    const transform = new Transform(read(source));
    let expected = source;
    for (const [from, to] of edits) {
      const range = locate(transform.doc, from);
      transform.replaceWith(range.from, range.to, schema.text(to));
      expected = replaced(expected, from, to);
    }
    assert.equal(serialize(transform.doc.toJSON(), "latex"), expected);
  }
});

test("deleting the container removes the caption, tabular, notes and float together", () => {
  for (const [source, shape] of [[standalone, standaloneShape], [floated, floatedShape]]) {
    const full = `Before.\n\n${source}\n\nAfter.`;
    const { doc, node, pos } = assertShape(full, shape);
    const before = EditorState.create({ schema, doc });
    assert.equal(plan(before, full, before.tr.delete(pos, pos + node.nodeSize)).source, "Before.\n\nAfter.");

    const nested = within("theorem", source);
    const inner = assertShape(nested, shape);
    const state = EditorState.create({ schema, doc: inner.doc });
    assert.equal(plan(state, nested, state.tr.delete(inner.pos, inner.pos + inner.node.nodeSize)).source,
      replaced(nested, `${source}\n`, ""));
  }
});

test("a threeparttable inside a theorem or a frame keeps its structure and edits exactly", () => {
  for (const [source, types] of [
    [within("theorem", standalone), ["paragraph", "container", "paragraph"]],
    [within("frame", standalone, "{Results}"), ["heading", "paragraph", "container", "paragraph"]],
  ]) {
    assert.deepEqual(childTypes(read(source).firstChild), types);
    assertEdit(source, standaloneShape, "Summary statistics.", "Summary.");
    assertEdit(source, standaloneShape, "Age", "Years");
    assertEdit(source, standaloneShape, "Second note.", "Second remark.");
    assert.equal(serialize(parse(source, "latex"), "latex"), source);
  }
});

test("a center around a threeparttable stays one exact source block", () => {
  assertFallback(`\\begin{center}\n${standalone}\n\\end{center}`);
});

const imageWithNotes = String.raw`\begin{threeparttable}
    \includegraphics[width=0.8\linewidth]{plot.pdf}
    \caption{Income over time.}
    \label{fig:income}
    \begin{tablenotes}
      \small
      \item Note: Shaded areas show recessions.
    \end{tablenotes}
  \end{threeparttable}`;

test("a figure that uses threeparttable for its notes keeps an editable caption", () => {
  const source = `\\begin{figure}[htbp]\n  \\centering\n  ${imageWithNotes}\n\\end{figure}`;
  const doc = read(source);
  assert.deepEqual(childTypes(doc), ["figure"]);
  assert.equal(doc.firstChild.textContent, "Income over time.");
  assert.equal(doc.firstChild.attrs.src, "plot.pdf");
  let live = EditorState.create({ schema, doc });
  let current = source, expected = source;
  for (const [from, to] of [["Income", "Earnings"], ["over time", "by year"]]) {
    const range = locate(live.doc, from);
    const step = plan(live, current, live.tr.insertText(to, range.from, range.to));
    live = step.after;
    current = step.source;
    expected = replaced(expected, from, to);
    assert.equal(current, expected);
    assert.deepEqual(childTypes(read(current)), ["figure"]);
  }
  assert.equal(current, replaced(source, "Income over time.", "Earnings by year."));
});

test("a threeparttable around an image stays source outside a figure", () => {
  assertFallback(imageWithNotes);
  assertFallback(`\\begin{center}\n  ${imageWithNotes}\n\\end{center}`);
});

const unknownGap = replaced(variant, "  \\begin{tablenotes}", "  \\vspace{1em}\n  \\begin{tablenotes}");

test("unsupported content falls back to one exact source block", () => {
  assertFallback(unknownGap);
  assertFallback(`\\begin{table}\n${unknownGap}\n\\end{table}`);
  assertFallback(replaced(variant, "  \\end{tablenotes}\n", ""));
  assertFallback(replaced(variant, "  \\begin{tabular}{l}\n    Row \\\\\n  \\end{tabular}\n", ""));
});

test("an item without a safe place for text falls back to the exact source", () => {
  assertFallback(replaced(variant, String.raw`\item Standard`, String.raw`\item(a) Standard`));
  assertFallback(replaced(variant, String.raw`\item Standard errors in parentheses.`, String.raw`\item`));
  assertFallback(replaced(variant, "    \\item Standard errors in parentheses.\n  ", "    \\item "));
});

test("a rejected threeparttable inside a theorem is source, not prose", () => {
  for (const body of [unknownGap, `\\begin{table}\n${unknownGap}\n\\end{table}`]) {
    const source = within("theorem", body);
    const json = parse(source, "latex");
    assert.deepEqual(json.content[0].content.map(node => node.type), ["paragraph", "raw_block", "paragraph"]);
    assert.equal(json.content[0].content[1].attrs.value, `${body}\n`);
    assert.equal(serialize(json, "latex"), source);
  }
});
