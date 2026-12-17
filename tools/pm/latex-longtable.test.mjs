import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const longtable = String.raw`\begin{longtable}{lrr}
\caption{Full list of respondents by wave.}\label{tab:long}\\
\hline
Wave & Respondents & Dropped \\
\hline
\endfirsthead
\multicolumn{3}{c}{\tablename\ \thetable{} -- continued} \\
\hline
Wave & Respondents & Dropped \\
\hline
\endhead
\hline
\multicolumn{3}{r}{Continued on next page} \\
\endfoot
\hline
\endlastfoot
1 & 1200 & 14 \\
2 & 1187 & 9 \\
\end{longtable}`;

const headersFooters = String.raw`\begin{longtable}[c]{lr}
\hline
Variable & Mean \\
\hline
\endfirsthead
\hline
Variable & Mean \\
\hline
\endhead
\hline
\multicolumn{2}{r}{Continued} \\
\endfoot
\hline
\endlastfoot
Age & 42.1 \\
Income & 51.7 \\
\end{longtable}`;

const onlyRow = String.raw`\begin{longtable}{l}
\endfirsthead
\endhead
\endfoot
\endlastfoot
Only \\
\end{longtable}`;

const captions = String.raw`\begin{longtable}{lr}
\caption[Short title]{Wave}\label{tab:waves} \\
\hline
Wave & Count \\
\hline
\endfirsthead
\caption[]{(continued)} \\
\hline
Wave & Count \\
\hline
\endhead
First & 1200 \\
\end{longtable}`;

const styled = String.raw`\begin{longtable}{lr}
\hline
\textbf{Wave} & \textbf{Count} \\
\hline
\endfirsthead
\textbf{Wave} & \textbf{Count} \\
\endhead
\emph{first} & $\beta$ \\
Second\tnote{a} & 1187 \\
\end{longtable}`;

function parsed(source) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  let table = null, tablePos = null;
  doc.descendants((node, pos) => {
    if (!table && node.type.name === "table") { table = node; tablePos = pos; }
  });
  assert.ok(table, "LONGTABLE is represented as an editable table");
  return { doc, table, tablePos, map: createPositionMap(doc, source, "latex") };
}

// Range of the index-th occurrence of text across all text nodes, in document order.
function textRange(doc, text, index = 0) {
  let seen = 0, range = null;
  doc.descendants((node, pos) => {
    if (range || !node.isText) return;
    let offset = node.text.indexOf(text);
    while (offset >= 0) {
      if (seen === index) { range = { from: pos + offset, to: pos + offset + text.length }; return; }
      seen++;
      offset = node.text.indexOf(text, offset + 1);
    }
  });
  return range;
}

// Source with the index-th occurrence of needle replaced.
function replaceNth(source, needle, replacement, index = 0) {
  let at = -1;
  for (let i = 0; i <= index; i++) at = source.indexOf(needle, at + 1);
  assert.notEqual(at, -1, `expected occurrence ${index} of ${needle}`);
  return source.slice(0, at) + replacement + source.slice(at + needle.length);
}

function edit(source, beforeText, afterText, index = 0) {
  const context = parsed(source);
  const range = textRange(context.doc, beforeText, index);
  assert.ok(range, `expected directly editable cell text ${JSON.stringify(beforeText)}`);
  const before = EditorState.create({ schema, doc: context.doc });
  const tr = before.tr.insertText(afterText, range.from, range.to);
  const after = before.apply(tr);
  const result = planTransaction({ before, after, source, format: "latex", map: context.map, transactions: [tr] });
  assert.equal(result.reason, undefined);
  assert.equal(serialize(after.doc.toJSON(), "latex"), result.source, "the serializer agrees with the planned splice");
  return result;
}

const replaceText = (text, replacement) => state => {
  const range = textRange(state.doc, text);
  assert.ok(range, `expected directly editable text ${JSON.stringify(text)}`);
  return state.tr.insertText(replacement, range.from, range.to);
};

// Applies [makeTransaction, expectedSource] steps. Each map comes from a fresh parse of the
// current source, while the live state keeps the attributes it was first parsed with.
function editInTurn(source, steps) {
  let state = EditorState.create({ schema, doc: parsed(source).doc });
  for (const [makeTransaction, expectedSource] of steps) {
    const { map } = parsed(source);
    const tr = makeTransaction(state);
    const after = state.apply(tr);
    const result = planTransaction({ before: state, after, source, format: "latex", map, transactions: [tr] });
    assert.equal(result.reason, undefined);
    assert.equal(result.source, expectedSource(source));
    source = result.source;
    state = after;
  }
}

// Plans the deletion of the node at pos.
function remove(source, find) {
  const { doc, map } = parsed(source);
  let pos = null;
  doc.descendants((node, at) => { if (pos == null && find(node)) pos = at; });
  assert.notEqual(pos, null);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.delete(pos, pos + doc.nodeAt(pos).nodeSize);
  return planTransaction({ before, after: before.apply(tr), source, format: "latex", map, transactions: [tr] });
}

// The whole source is one raw block.
function assertRaw(source) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(hasTable(doc), false, source);
  assert.equal(doc.childCount, 1, source);
  assert.deepEqual(rawBlockValues(doc), [source]);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
}

function rawBlockValues(doc) {
  const values = [];
  doc.descendants(node => {
    if (node.type.name === "raw_block") values.push(node.attrs.value);
  });
  return values;
}

function hasTable(doc) {
  let found = false;
  doc.descendants(node => { if (node.type.name === "table") found = true; });
  return found;
}

test("longtable rows, including repeated head and foot copies, are table rows with their roles", () => {
  const { table } = parsed(longtable);
  assert.equal(table.attrs.environment, "longtable");
  assert.equal(table.childCount, 6);
  assert.equal(table.child(0).attrs.header, true, "first-head row is a head row");
  assert.equal(table.child(1).attrs.header, true, "continuation head row is a head row");
  assert.equal(table.child(3).attrs.footer, true, "foot row is a foot row");
  assert.equal(table.child(4).attrs.header, false, "body rows are not head rows");
  assert.ok(!table.child(4).attrs.footer, "body rows are not foot rows");
});

test("editing a longtable body cell changes only that cell and keeps markers, rules and caption", () => {
  const result = edit(longtable, "1200", "1250");
  assert.equal(result.source, longtable.replace("1200", "1250"));
  assert.equal(parsed(result.source).table.childCount, 6);
});

test("each copy of a repeated header maps to its own source range", () => {
  const firstHead = edit(longtable, "Respondents", "Count", 0);
  assert.equal(firstHead.source, replaceNth(longtable, "Respondents", "Count", 0));
  const continuationHead = edit(longtable, "Respondents", "Sample", 1);
  assert.equal(continuationHead.source, replaceNth(longtable, "Respondents", "Sample", 1));
  assert.match(continuationHead.source, /\\endfirsthead\n\\multicolumn[^\n]*\n\\hline\nWave & Sample & Dropped/);
  assert.match(continuationHead.source, /^Wave & Respondents & Dropped \\\\\n\\hline\n\\endfirsthead/m);
});

test("literal foot cells are editable, and the foot copy is the only one changed", () => {
  const result = edit(headersFooters, "Continued", "More", 0);
  assert.equal(result.source, headersFooters.replace("\\multicolumn{2}{r}{Continued}", "\\multicolumn{2}{r}{More}"));
  const body = edit(headersFooters, "42.1", "42.4");
  assert.equal(body.source, headersFooters.replace("42.1", "42.4"));
  assert.match(body.source, /^\\begin\{longtable\}\[c\]\{lr\}\n/);
});

test("the plain foot text of the inventory example is editable", () => {
  const result = edit(longtable, "Continued on next page", "More overleaf");
  assert.equal(result.source, longtable.replace("Continued on next page", "More overleaf"));
});

test("commands in the continuation line stay exact beside its editable text", () => {
  const { doc, table } = parsed(longtable);
  const atoms = [];
  doc.descendants(node => { if (node.type.name === "raw_inline") atoms.push(node.attrs.value); });
  assert.deepEqual(atoms, ["\\tablename", "\\thetable{}"]);
  const line = table.child(1).firstChild.firstChild;
  assert.equal(line.lastChild.text, " continued");
  const result = edit(longtable, "continued", "carried over");
  assert.equal(result.source, longtable.replace("-- continued", "-- carried over"));
});

test("styled header and body cells are edited inside their style", () => {
  const { doc, table } = parsed(styled);
  assert.deepEqual(table.child(0).child(0).firstChild.firstChild.marks.map(mark => mark.type.name), ["strong"]);
  assert.equal(table.child(2).child(1).firstChild.firstChild.type.name, "math_inline");
  assert.equal(textRange(doc, "textbf"), null);
  assert.equal(edit(styled, "Wave", "Round", 0).source, replaceNth(styled, "Wave", "Round", 0));
  assert.equal(edit(styled, "Wave", "Round", 1).source, replaceNth(styled, "Wave", "Round", 1));
  assert.equal(edit(styled, "first", "initial").source, styled.replace("\\emph{first}", "\\emph{initial}"));
});

test("text beside an unknown command is editable and the command is an exact atom", () => {
  const { table } = parsed(styled);
  const atom = table.child(3).child(0).firstChild.child(1);
  assert.equal(atom.type.name, "raw_inline");
  assert.equal(atom.attrs.value, "\\tnote{a}");
  assert.equal(edit(styled, "Second", "Next").source, styled.replace("Second", "Next"));
});

test("a cell whose command would show as prose stays one exact atom", () => {
  const source = styled.replace("\\emph{first}", "\\centering first");
  const { table } = parsed(source);
  const cell = table.child(2).child(0).firstChild;
  assert.equal(cell.childCount, 1);
  assert.equal(cell.firstChild.type.name, "raw_inline");
  assert.equal(cell.firstChild.attrs.value, "\\centering first");
  assert.equal(edit(source, "1187", "1188").source, source.replace("1187", "1188"));
});

test("a leading caption is a paragraph above the table, and both cover their exact source", () => {
  const { doc, table } = parsed(longtable);
  const container = doc.firstChild;
  assert.equal(doc.childCount, 1);
  assert.equal(container.type.name, "container");
  assert.equal(container.attrs.environment, "longtable");
  assert.equal(container.childCount, 2);
  assert.equal(container.child(0).textContent, "Full list of respondents by wave.");
  assert.equal(container.child(1).type.name, "table");
  assert.deepEqual(container.attrs.sourceRanges.map(([from, to]) => longtable.slice(from, to)), [
    String.raw`\caption{Full list of respondents by wave.}`,
    table.attrs.raw,
  ]);
  const captionRow = String.raw`\caption{Full list of respondents by wave.}\label{tab:long}\\`;
  assert.equal(longtable, String.raw`\begin{longtable}{lrr}` + "\n" + captionRow + table.attrs.raw + String.raw`\end{longtable}`);
});

test("a longtable without a caption stays a plain table", () => {
  const { doc, table } = parsed(headersFooters);
  assert.equal(doc.childCount, 1);
  assert.equal(doc.firstChild.type.name, "table");
  assert.equal(table.attrs.raw, headersFooters);
});

test("the caption and the cells of one table are edited in turn", () => {
  editInTurn(longtable, [
    [replaceText("Full list of respondents", "Everyone surveyed"), source => source.replace("Full list of respondents", "Everyone surveyed")],
    [replaceText("1187", "1188"), source => source.replace("1187", "1188")],
    [replaceText("continued", "carried over"), source => source.replace("continued", "carried over")],
  ]);
});

test("a caption with an escaped percent sign keeps the table editable", () => {
  const source = longtable.replace("by wave.", "by wave (42\\% kept).");
  const container = parsed(source).doc.firstChild;
  assert.equal(container.attrs.environment, "longtable");
  assert.equal(container.childCount, 2);
  assert.equal(edit(source, "Full list", "Complete list").source, source.replace("Full list", "Complete list"));
  assert.equal(edit(source, "1187", "1188").source, source.replace("1187", "1188"));
});

test("special characters typed in the caption are escaped and later edits still work", () => {
  for (const [typed, native] of [["5%", "5\\%"], ["R&D", "R\\&D"], ["wave_id", "wave\\_id"], ["wave #2", "wave \\#2"]]) {
    editInTurn(longtable, [
      [replaceText("wave", typed), source => source.replace("wave", native)],
      [replaceText("1187", "1188"), source => source.replace("1187", "1188")],
      [replaceText("Full list", "Complete list"), source => source.replace("Full list", "Complete list")],
    ]);
  }
});

test("the caption can be cleared and typed again", () => {
  const caption = "Full list of respondents by wave.";
  const { from, to } = textRange(parsed(longtable).doc, caption);
  editInTurn(longtable, [
    [state => state.tr.delete(from, to), source => source.replace(caption, "")],
    [state => state.tr.insertText("New title", from), source => source.replace("\\caption{}", "\\caption{New title}")],
    [replaceText("1187", "1188"), source => source.replace("1187", "1188")],
  ]);
});

test("a comment after the caption row stays exact", () => {
  const source = longtable.replace("\\label{tab:long}\\\\", "\\label{tab:long}\\\\ % 5% sample");
  editInTurn(source, [
    [replaceText("Full list", "Complete list"), text => text.replace("Full list", "Complete list")],
    [replaceText("1187", "1188"), text => text.replace("1187", "1188")],
  ]);
});

test("a star typed at the start of a row is refused, and elsewhere is accepted", () => {
  const { doc, map } = parsed(headersFooters);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText("*", textRange(doc, "Income").from);
  const refused = planTransaction({ before, after: before.apply(tr), source: headersFooters, format: "latex", map, transactions: [tr] });
  assert.equal(refused.reason, "longtable-starred-row-end");
  assert.equal(edit(headersFooters, "51.7", "51.7*").source, headersFooters.replace("51.7", "51.7*"));
  assert.equal(edit(headersFooters, "51.7", "*51.7").source, headersFooters.replace("51.7", "*51.7"));
});

test("a caption with the same text as a cell edits only itself, and keeps its short title and label", () => {
  assert.equal(textRange(parsed(captions).doc, "Short title"), null);
  assert.equal(edit(captions, "Wave", "Round", 0).source, replaceNth(captions, "Wave", "Round", 0));
  assert.equal(edit(captions, "Wave", "Round", 1).source, replaceNth(captions, "Wave", "Round", 1));
  assert.equal(edit(captions, "Wave", "Round", 2).source, replaceNth(captions, "Wave", "Round", 2));
});

test("a continuation caption is an editable full-width head row", () => {
  const { table } = parsed(captions);
  assert.equal(table.childCount, 4);
  const row = table.child(1);
  assert.equal(row.attrs.header, true);
  assert.equal(row.childCount, 1);
  assert.equal(row.firstChild.attrs.colspan, 2);
  assert.equal(row.textContent, "(continued)");
  const result = edit(captions, "continued", "cont.");
  assert.equal(result.source, captions.replace("(continued)", "(cont.)"));
});

test("deleting a captioned longtable takes the caption with it, and its rows alone cannot be deleted", () => {
  const source = `Before.\n\n${longtable}\n\nAfter.\n`;
  const whole = remove(source, node => node.type.name === "container");
  assert.equal(whole.source, "Before.\n\nAfter.\n");
  const rows = remove(source, node => node.type.name === "table");
  assert.ok(rows.reason);
  assert.equal(rows.source, undefined);
});

test("unedited longtables serialize byte for byte without the cached document source", () => {
  for (const source of [longtable, headersFooters, onlyRow, captions, styled]) {
    const json = parsed(source).doc.toJSON();
    json.attrs = { ...json.attrs, source: null, original: null };
    assert.equal(serialize(json, "latex"), source);
  }
});

test("single-row longtable with only markers is directly editable", () => {
  const result = edit(onlyRow, "Only", "Just");
  assert.equal(result.source, onlyRow.replace("Only", "Just"));
});

test("a longtable grouped with spacing settings stays one raw block", () => {
  for (const table of [longtable, headersFooters]) {
    assertRaw(`{\\setlength{\\tabcolsep}{4pt}\n${table}\n}`);
    assertRaw(`{\\renewcommand{\\arraystretch}{1.4}\n${table}}`);
  }
});

test("starred and spaced row ends fall back to exact source", () => {
  for (const source of [longtable, headersFooters]) {
    const row = source === longtable ? "1 & 1200 & 14 \\\\" : "Age & 42.1 \\\\";
    assertRaw(source.replace(row, `${row}*`));
    assertRaw(source.replace(row, `${row}[2pt]`));
  }
  assertRaw("\\begin{tabular}{l}\nA \\\\[2pt]\nB \\\\\n\\end{tabular}");
});

test("a malformed caption row falls back to exact source", () => {
  assertRaw(longtable.replace("\\label{tab:long}\\\\", "\\label{tab:long}"));
  assertRaw(longtable.replace("\\label{tab:long}\\\\", "\\label{tab:long}\\\\[2pt]"));
  assertRaw(longtable.replace("\\label{tab:long}\\\\", "\\label{tab:long}\\\\*"));
  assertRaw(longtable.replace("\\label{tab:long}", " stray text\x20"));
});

test("unterminated longtable falls back to exact source", () => {
  assertRaw(longtable.replace("\\end{longtable}", ""));
});

test("unsupported column specification falls back to exact source", () => {
  assertRaw(longtable.replace("{lrr}", "{l?r}"));
});

test("misordered, duplicated and incomplete markers fall back to exact source", () => {
  assertRaw(String.raw`\begin{longtable}{l}
\endhead
\endfirsthead
Row \\
\end{longtable}`);
  assertRaw(longtable.replace("\\endfoot", "\\endhead\n\\endfoot"));
  assertRaw(longtable.replace("\\endhead\n", ""));
});

test("typing after longtable head and foot markers does not extend their control words", () => {
  for (const marker of ["endfirsthead", "endhead", "endfoot", "endlastfoot"]) {
    const beforeMarker = marker === "endfirsthead" || marker === "endhead" ? "" : "\\endhead\n";
    const afterMarker = marker === "endfirsthead" ? "\\endhead\n" : "";
    const source = "\\begin{longtable}{lr}\n" + beforeMarker + "\\" + marker + "& Value \\\\\n" + afterMarker + "1 & 2 \\\\\n\\end{longtable}";
    const { doc, table, tablePos } = parsed(source);
    const row = table.child(0);
    assert.equal(row.childCount, 2, `${marker}: first cell is editable`);
    const from = tablePos + 1 + 1 + 2;
    const before = EditorState.create({ schema, doc });
    const tr = before.tr.insertText("X", from);
    const after = before.apply(tr);
    const result = planTransaction({ before, after, source, format: "latex", map: createPositionMap(doc, source, "latex"), transactions: [tr] });
    assert.equal(result.reason, undefined, `${marker}: cell insertion is safely mapped`);
    assert.equal(result.source, source.replace(`\\${marker}&`, `\\${marker} X&`), `${marker}: terminator prevents control-word joining`);
  }
});
