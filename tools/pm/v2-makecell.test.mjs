import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";
import { sourceRange } from "../../web/src/lib/prosemirror-v2/clipboard.js";

const parse = source => parseDocument(source, "latex");
const texts = source => parse(source).fields.map(field => field.text);
const table = body => `\\begin{tabular}{lc}\n${body}\n\\end{tabular}`;
/** One row whose second cell is `cell`. */
const row = cell => table(`X & ${cell} \\\\`);
const inlineAt = (source, line, column) => parse(source).blocks[0].children[line].children[column].inline;
/** Replace part of the one field whose native text is `word`; null when refused. */
function edit(source, word, from, to, text) {
  const snapshot = parse(source), found = snapshot.fields.filter(field => field.text === word);
  assert.equal(found.length, 1, `fields named ${word}`);
  return planEdit(snapshot, { kind: "replace", id: found[0].id, from, to, text })?.source ?? null;
}
const type = (source, word, at, text) => edit(source, word, at, at, text);

const makecell = String.raw`\begin{tabular}{lc}
\hline
Model & \makecell{Estimate\\(SE)} \\
\hline
OLS & \makecell[c]{0.42\\(0.05)} \\
\hline
\end{tabular}`;
const thead = String.raw`\begin{tabular}{lcc}
\hline
\thead{Model} & \thead{Estimate\\(SE)} & \thead{N} \\
\hline
OLS & 0.42 & 1200 \\
\hline
\end{tabular}`;

for (const newline of ["\n", "\r\n"]) test(`the documented calls expose each line and keep their syntax ${newline.length}`, () => {
  const native = text => text.replaceAll("\n", newline);
  assert.deepEqual(texts(native(makecell)), ["Model", "Estimate", "(SE)", "OLS", "0.42", "(0.05)"]);
  assert.deepEqual(texts(native(thead)), ["Model", "Estimate", "(SE)", "N", "OLS", "0.42", "1200"]);
  assert.deepEqual(texts(native(table(String.raw`\makecell[l]{Left-aligned\\second line} \\`))), ["Left-aligned", "second line"]);
  assert.deepEqual(texts(native(table(String.raw`\thead[l]{Left header\\with two lines} \\`))), ["Left header", "with two lines"]);
  // Both lines belong to one cell, with the separator between them as an object.
  assert.deepEqual(parse(native(makecell)).blocks[0].children.map(line => line.children.length), [2, 2]);
  assert.deepEqual(inlineAt(native(makecell), 0, 1).map(item => [item.kind, item.text]), [["cell", "Estimate"], ["opaque", "\\\\"], ["cell", "(SE)"]]);
  let source = edit(native(makecell), "Estimate", 0, 8, "Coefficient");
  source = edit(source, "(0.05)", 1, 5, "0.06");
  source = type(source, "(SE)", 0, "x");
  assert.equal(source, native(makecell.replace("Estimate", "Coefficient").replace("(0.05)", "(0.06)").replace("(SE)", "x(SE)")));
  assert.equal(edit(native(thead), "N", 0, 1, "Obs"), native(thead.replace("{N}", "{Obs}")));
});

test("line ends, indentation and comments inside the call are layout", () => {
  for (const newline of ["\n", "\r\n"]) {
    const source = row("\\makecell*[tl]{% } first \\\\ &\n    Left \\\\[2pt] % gap\n    Right\n  }").replaceAll("\n", newline);
    assert.deepEqual(texts(source), ["X", "Left ", "Right"]);
    assert.deepEqual(inlineAt(source, 0, 1).map(item => item.text), ["Left ", "\\\\[2pt] ", "Right"]);
    assert.equal(edit(source, "Right", 0, 5, "Last"), source.replace("Right", "Last"));
  }
  assert.deepEqual(texts(row("\\makecell{A % } \\\\ &\n\\\\B}")), ["X", "A ", "B"]);
});

test("typed syntax is escaped and never adds a line or a cell", () => {
  const source = row(String.raw`\makecell{Estimate\\(SE)}`);
  const edited = type(source, "(SE)", 4, String.raw` & 5% \x`);
  assert.equal(edited, row(String.raw`\makecell{Estimate\\(SE) \& 5\% \textbackslash{}x}`));
  assert.deepEqual(texts(edited), ["X", "Estimate", "(SE) ", "\\&", " 5", "\\%", " ", "\\textbackslash{}", "x"]);
  assert.equal(parse(edited).blocks[0].children[0].children.length, 2);
  for (const char of ["(", ")", "]"]) {
    const typed = type(source, "(SE)", 0, char);
    assert.equal(typed, source.replace("(SE)", `${char}(SE)`));
    assert.deepEqual(texts(typed), ["X", "Estimate", `${char}(SE)`]);
  }
});

test("each separator refuses only what TeX would still read as its own", () => {
  const body = between => row(`\\thead{Head${between}Word}`);
  for (const [between, refused] of [
    ["\\\\", "*["], ["\\\\ ", "*["], ["\\\\\n  ", "*["], ["\\\\% note\n", "*["],
    ["\\\\*", "["], ["\\\\ *\n", "["],
    ["\\\\[2pt]", ""], ["\\\\*[2pt] ", ""], ["\\\\\n[2pt]\n", ""],
  ]) for (const char of ["[", "*"]) {
    const source = body(between), edited = type(source, "Word", 0, char);
    assert.deepEqual(texts(source), ["X", "Head", "Word"], between);
    if (refused.includes(char)) { assert.equal(edited, null, `${between}${char}`); continue; }
    assert.equal(edited, source.replace("Word", `${char}Word`), `${between}${char}`);
    assert.deepEqual(texts(edited), ["X", "Head", `${char}Word`]);
  }
  assert.equal(type(body("\\\\"), "Head", 0, "["), body("\\\\").replace("Head", "[Head"));
  for (const opener of ["[", "*"]) {
    const later = row(`\\thead{Head\\\\A ${opener}1 B}`), escaped = row(`\\thead{Head\\\\\\%${opener}x}`);
    assert.equal(edit(later, `A ${opener}1 B`, 0, 1, ""), null);
    assert.equal(edit(later, `A ${opener}1 B`, 0, 3, ""), row("\\thead{Head\\\\1 B}"));
    assert.equal(edit(escaped, "\\%", 0, 2, ""), null);
  }
});

test("an emptied line and an emptied call can be filled again", () => {
  for (const [source, word, emptied] of [
    [String.raw`\makecell{Estimate\\(SE)}`, "(SE)", String.raw`\makecell{Estimate\\}`],
    [String.raw`\makecell{Estimate\\(SE)}`, "Estimate", String.raw`\makecell{\\(SE)}`],
    [String.raw`\makecell{One\\Two\\Three}`, "Two", String.raw`\makecell{One\\\\Three}`],
    [String.raw`\thead{N}`, "N", String.raw`\thead{}`],
  ]) {
    const empty = edit(row(source), word, 0, word.length, "");
    assert.equal(empty, row(emptied));
    assert.equal(type(empty, "", 0, word), row(source));
  }
  assert.equal(type(row(String.raw`\makecell{Estimate\\}`), "", 0, "[x"), null);
});

test("Enter and joining are refused", () => {
  const snapshot = parse(makecell);
  for (const field of snapshot.fields) {
    assert.equal(planEdit(snapshot, { kind: "split", id: field.id, from: 1 }), null);
    assert.equal(planEdit(snapshot, { kind: "join", id: field.id, from: 0 }), null);
  }
});

test("copying stays inside the call until it crosses the edge", () => {
  const source = row(String.raw`\makecell[c]{Estimate\\(SE)}`), snapshot = parse(source), [x, estimate, se] = snapshot.fields;
  const separator = inlineAt(source, 0, 1)[1], object = { from: separator.from, to: separator.to };
  const copy = pieces => { const range = sourceRange(snapshot, pieces); return range && source.slice(range.from, range.to); };
  assert.equal(copy([{ id: estimate.id, from: 2, to: 5 }]), "tim");
  assert.equal(copy([{ id: se.id, from: 0, to: 4 }]), "(SE)");
  assert.equal(copy([{ id: estimate.id, from: 4, to: 8 }, object, { id: se.id, from: 0, to: 3 }]), String.raw`mate\\(SE`);
  assert.equal(copy([{ id: estimate.id, from: 0, to: 8 }, object, { id: se.id, from: 0, to: 4 }]), String.raw`Estimate\\(SE)`);
  assert.equal(copy([{ id: x.id, from: 0, to: 1 }, { id: estimate.id, from: 0, to: 2 }]), String.raw`X & \makecell[c]{Estimate\\(SE)}`);
});

test("nested commands follow the ordinary inline reader", () => {
  const snapshot = parse(row(String.raw`\thead{\textbf{A}\\B $x$}`));
  assert.deepEqual(snapshot.fields.map(field => [field.text, field.marks]), [["X", []], ["A", ["strong"]], ["B ", []]]);
});

test("a document's own definition keeps these cells protected", () => {
  const cells = row(String.raw`\makecell{A\\B}`), heads = row(String.raw`\thead{A\\B}`);
  for (const [definition, source] of [
    [String.raw`\newcommand{\makecell}[2][c]{#2}`, cells], [String.raw`\renewcommand\thead[1]{#1}`, heads],
    [String.raw`\def\makecell#1{#1}`, cells], [String.raw`\let\thead\relax`, heads],
  ]) assert.deepEqual(texts(`${definition}\n\n${source}`), ["X"], definition);
  assert.deepEqual(texts(String.raw`\renewcommand\theadfont{\bfseries}` + `\n\n${heads}`), ["X", "A", "B"]);
});

test("every other shape stays as it was", () => {
  for (const [cell, expected] of [
    [String.raw`\makecell{A\\B} note`, ["X", " note"]],
    [String.raw`\makecell[{{p{3cm}}}]{A\\B}`, ["X"]],
    [String.raw`\makecell{A & B}`, ["X"]],
    ["\\makecell{A\n\nB}", ["X"]],
    [String.raw`\makecell{A\\[B}`, ["X"]],
    [String.raw`\multicolumn{2}{c}{\thead{A\\B}}`, ["X"]],
    [String.raw`\multirowcell{2}{A\\B}`, ["X"]],
    [String.raw`\rothead{A\\B}`, ["X"]],
    [String.raw`\Gape[2pt]{\makecell{A\\B}}`, ["X"]],
  ]) assert.deepEqual(texts(row(cell)), expected, cell);
  for (const cell of [String.raw`\makecell{A\\B`, String.raw`\makecell{\begin{tabular}{l}A\end{tabular}}`])
    assert.deepEqual(parse(row(cell)).blocks.map(block => block.kind), ["opaque"], cell);
});

test("table floats and resized tables share the same cells", () => {
  const inner = row(String.raw`\makecell{A\\B}`);
  const float = body => `\\begin{table}\n\\caption{Title}\n${body}\n\\end{table}`;
  assert.deepEqual(texts(float(inner)), ["Title", "X", "A", "B"]);
  assert.deepEqual(texts(float(`\\resizebox{\\linewidth}{!}{%\n${inner}%\n}`)), ["Title", "X", "A", "B"]);
});
