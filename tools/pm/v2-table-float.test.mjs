import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit, planParagraph } from "../../web/src/lib/prosemirror-v2/model.js";
import { planHeading } from "../../web/src/lib/prosemirror-v2/headings.js";
import { projection } from "../../web/src/lib/prosemirror-v2/projection.js";

const parse = source => parseDocument(source, "latex");
const texts = source => parse(source).fields.map(field => field.text);
function change(source, word, text) {
  const snapshot = parse(source), field = snapshot.fields.find(field => field.text.includes(word));
  assert.ok(field, `missing ${word}`);
  const from = field.text.indexOf(word);
  const plan = planEdit(snapshot, { kind: "replace", id: field.id, from, to: from + word.length, text });
  assert.ok(plan, `refused ${word}`);
  return plan.source;
}
function assertProtected(float, before = "") {
  const source = `${before}${float}`, snapshot = parse(source);
  const owner = snapshot.blocks.find(block => block.to === source.length);
  assert.equal(owner?.kind, "opaque", float);
  assert.equal(source.slice(owner.from, owner.to), float);
  assert.equal(snapshot.fields.some(field => field.to > owner.from), false, float);
}

const above = String.raw`\begin{table}[htbp]
  % Keep this note & its \\ bytes.
  \centering\small
  \caption[Short form]{Regression estimates for 50\% of cases.}
  \label{tab:kept}
  \begin{tabular}{l@{\quad}r} % columns
    \toprule
    Variable & Coef. \\
    \cmidrule(lr){1-2}
    Age & 0.03 \\[2pt]
    \bottomrule
  \end{tabular}%
\end{table}`;
const below = String.raw`\begin{table*}[H]
\begin{tabularx}{\textwidth}{lX}
Sample & Size \\
Full & 2400 \\
\end{tabularx}
\caption{Sample sizes.}\label{tab:below}
\end{table*}`;

test("a caption above its table gives a container in source order", () => {
  const [float, ...rest] = parse(above).blocks;
  assert.equal(rest.length, 0);
  assert.equal(float.kind, "container");
  assert.deepEqual([float.from, float.to], [0, above.length]);
  assert.deepEqual(float.children.map(child => child.kind), ["prose", "table"]);
  assert.equal(float.children[0].caption, true);
  assert.deepEqual(float.children[1].children.map(row => row.children.length), [2, 2]);
  assert.deepEqual(texts(above), ["Regression estimates for 50", "\\%", " of cases.", "Variable", "Coef.", "Age", "0.03"]);
});

test("a caption below its table stays below in table*", () => {
  const [float] = parse(below).blocks;
  assert.deepEqual(float.children.map(child => child.kind), ["table", "prose"]);
  assert.equal(float.children[1].caption, true);
  assert.deepEqual(texts(below), ["Sample", "Size", "Full", "2400", "Sample sizes."]);
});

for (const newline of ["\n", "\r\n"]) test(`caption and cell edits keep every other byte ${newline.length}`, () => {
  const native = text => `Before.\n\n${text}\n\nAfter.`.replaceAll("\n", newline);
  let source = change(native(above), "estimates", "results");
  assert.equal(source, native(above.replace("estimates", "results")));
  source = change(source, "Age", "Years");
  source = change(source, "0.03", "0.04");
  assert.equal(source, native(above.replace("estimates", "results").replace("Age", "Years").replace("0.03", "0.04")));
  source = change(native(below), "2400", "2500");
  source = change(source, "sizes", "counts");
  assert.equal(source, native(below.replace("2400", "2500").replace("sizes", "counts")));
});

test("every supported placement and table environment is editable", () => {
  for (const placement of ["", "[H]", "[htbp]", "[t!]"]) for (const [name, arguments_] of [
    ["tabular", "{lr}"], ["tabular", "[t]{lr}"], ["tabular*", String.raw`{\linewidth}{lr}`], ["tabularx", String.raw`{\linewidth}{lX}`], ["tabulary", String.raw`{\linewidth}{LR}`],
  ]) assert.deepEqual(texts(`\\begin{table}${placement}\n\\caption{Title}\n\\begin{${name}}${arguments_}\nA & B \\\\\n\\end{${name}}\n\\end{table}`), ["Title", "A", "B"]);
});

test("hostile characters are escaped and the float stays editable", () => {
  const typed = String.raw`50% & $x_1$ #2 {a} \b ~ ^`;
  const written = String.raw`50\% \& \$x\_1\$ \#2 \{a\} \textbackslash{}b \textasciitilde{} \textasciicircum{}`;
  for (const word of ["sizes", "Full"]) {
    const edited = change(below, word, typed);
    assert.equal(edited, below.replace(word, () => written));
    assert.deepEqual(parse(edited).blocks[0].children.map(child => child.kind), ["table", "prose"]);
    assert.deepEqual(parse(edited).blocks[0].children[0].children.map(row => row.children.length), [2, 2]);
    assert.equal(change(edited, "2400", "2500"), edited.replace("2400", "2500"));
  }
});

test("a caption never splits and never becomes a heading", () => {
  const figure = String.raw`\begin{figure}\includegraphics{a.png}\caption{Sample sizes.}\end{figure}`;
  for (const source of [below, figure]) {
    const snapshot = parse(source), field = snapshot.fields.find(field => field.text === "Sample sizes.");
    for (const from of [0, 6, 13]) assert.equal(planEdit(snapshot, { kind: "split", id: field.id, from }), null);
    assert.equal(planHeading(snapshot, { anchor: field.from, head: field.to }, 1), null);
  }
});

const tabular = String.raw`\begin{tabular}{lr}
Secret & 1 \\
\end{tabular}`;
const table = body => `\\begin{table}[htbp]\n${body}\n\\end{table}`;
test("anything outside the known float grammar keeps the whole float protected", () => {
  for (const body of [
    String.raw`\caption{A \unknown{computed} title}` + tabular,
    String.raw`\caption{Cost $x$}` + tabular,
    String.raw`\caption{One}\caption{Two}` + tabular,
    String.raw`\caption*{Title}` + tabular,
    String.raw`\caption{Title}`,
    tabular,
    `\\caption{Title}\n${tabular}\n${tabular}`,
    `\\caption{Title}\n\\begin{threeparttable}\n${tabular}\n\\end{threeparttable}`,
    `\\caption{Title}\n${tabular}\n\\begin{tablenotes}\n\\item Note\n\\end{tablenotes}`,
    `\\caption{Title}\n\\begin{minipage}{5cm}\n${tabular}\n\\end{minipage}`,
    `\\caption{Title}\n${tabular.replace("Secret", String.raw`\makecell{Secret\\Two}`)}`,
    `\\caption{Title}\n${tabular.replace("Secret", String.raw`\begin{minipage}{2cm}Secret\end{minipage}`)}`,
    `\\caption{Title}\n\\setlength{\\tabcolsep}{2pt}\n${tabular}`,
    `\\caption{Title}\n${tabular}\nLoose text`,
    `\\caption{Title}\n\\includegraphics{a.png}`,
    String.raw`\caption{Title}\begin{longtable}{l}Secret \\ \end{longtable}`,
    String.raw`\caption{Title}\begin{tblr}{l}Secret \\ \end{tblr}`,
  ]) assertProtected(table(body));
  assertProtected(table(`\\caption{Title}\n${tabular}`).replace("[htbp]", "[\\place]"));
});

test("a document that redefines the float's own syntax keeps it protected", () => {
  const float = table(`\\caption{Title}\n${tabular}`);
  assert.deepEqual(texts(float), ["Title", "Secret", "1"]);
  for (const definition of [
    String.raw`\renewcommand{\caption}[1]{Custom #1}`,
    String.raw`\renewcommand{\label}[1]{}`,
    String.raw`\renewenvironment{tabular}[1]{\begin{array}{#1}}{\end{array}}`,
    String.raw`\RenewDocumentEnvironment{table*}{m}{Start}{Stop}`,
  ]) assertProtected(float, `${definition}\n\n`);
});

test("partial rules hide their trim and columns in floats and plain tables", () => {
  const plain = String.raw`\begin{tabular}{lcc}
A & B & C \\
\cmidrule(lr){1-2} \cmidrule[1pt](l{2pt}){3-3}
D & E & F \\
\cline{2-3}
G & H & I \\
\end{tabular}`;
  const cells = ["A", "B", "C", "D", "E", "F", "G", "H", "I"];
  assert.deepEqual(texts(plain), cells);
  assert.deepEqual(texts(table(`\\caption{Title}\n${plain}`)), ["Title", ...cells]);
  assert.equal(change(plain, "D", "Delta"), plain.replace("D &", "Delta &"));
});

test("figures keep their own grammar", () => {
  const figure = body => `\\begin{figure}[ht]\n${body}\n\\end{figure}`;
  const image = String.raw`\includegraphics[width=0.5\textwidth]{a.png}`;
  const [block] = parse(figure(`\\centering\n\\caption[Short]{Plot title}\n\\label{fig:a}\n${image}`)).blocks;
  assert.equal(block.role, "figure");
  assert.equal(block.image.path, "a.png");
  assert.equal(block.image.width, "50%");
  assert.deepEqual(block.children.map(child => [child.kind, child.caption, child.inline.map(field => field.text)]), [["prose", true, ["Plot title"]]]);
  for (const body of [`\\small\n${image}\n\\caption{Title}`, `\\caption{Title}\n${tabular}`, `${image}\n\\caption{Title}\n${tabular}`]) assertProtected(figure(body));
});

const wide = String.raw`\begin{table}[htbp]
  \centering
  \caption{Wide table.}
  \resizebox{\linewidth}{!}{% keep this note
    \begin{tabular}{lr}
      \toprule
      Model & (1) \\
      \midrule
      Age & 0.03 \\
      \bottomrule
    \end{tabular}%
  }
\end{table}`;
const wideShell = String.raw`\begin{table}[htbp]
  \centering
  \caption{<>}
  \resizebox{\linewidth}{!}{% keep this note
    \begin{tabular}{lr}
      \toprule
      <> & <> \\
      \midrule
      <> & <> \\
      \bottomrule
    \end{tabular}%
  }
\end{table}`;
const scaled = String.raw`\resizebox{0.6\linewidth}{!}{\begin{tabular}{lc}
Small & table \\
\end{tabular}}`;
const scaledShell = String.raw`\resizebox{0.6\linewidth}{!}{\begin{tabular}{lc}
<> & <> \\
\end{tabular}}`;
/** Every native byte, with each editable field replaced by a mark. */
function shell(source) {
  let text = "", at = 0;
  for (const field of parse(source).fields) {
    assert.ok(field.from >= at, "fields overlap or are out of order");
    text += source.slice(at, field.from) + "<>"; at = field.to;
  }
  return text + source.slice(at);
}

for (const newline of ["\n", "\r\n"]) test(`a resized table exposes only its caption and cells ${newline.length}`, () => {
  const native = text => text.replaceAll("\n", newline), source = native(wide), alone = native(scaled);
  const [float, ...rest] = parse(source).blocks, [title, grid] = float.children;
  assert.equal(rest.length, 0);
  assert.deepEqual([float.role, float.from, float.to], ["table-float", 0, source.length]);
  assert.deepEqual([title.kind, title.caption, grid.kind], ["prose", true, "table"]);
  // The table block owns the wrapper, from the command to its closing brace.
  assert.equal(source.slice(grid.from, grid.to), source.slice(source.indexOf("\\resizebox"), source.lastIndexOf("}", source.indexOf("\\end{table}")) + 1));
  assert.deepEqual(texts(source), ["Wide table.", "Model", "(1)", "Age", "0.03"]);
  assert.equal(shell(source), native(wideShell));
  const [block, ...others] = parse(alone).blocks;
  assert.equal(others.length, 0);
  assert.deepEqual([block.kind, block.from, block.to], ["table", 0, alone.length]);
  assert.deepEqual(texts(alone), ["Small", "table"]);
  assert.equal(shell(alone), native(scaledShell));
});

for (const newline of ["\n", "\r\n"]) test(`edits inside a resized table keep every other byte ${newline.length}`, () => {
  const native = text => `Before.\n\n${text}\n\nAfter.`.replaceAll("\n", newline);
  let source = change(native(wide), "Age", "Years");
  assert.equal(source, native(wide.replace("Age", "Years")));
  source = change(source, "Wide", "Broad & 5%");
  assert.equal(source, native(wide.replace("Age", "Years").replace("Wide", String.raw`Broad \& 5\%`)));
  source = change(native(scaled), "Small", "Tiny");
  source = change(source, "table", "grid");
  assert.equal(source, native(scaled.replace("Small & table", "Tiny & grid")));
  assert.equal(change(source, "After", "Later"), native(scaled.replace("Small & table", "Tiny & grid")).replace("After", "Later"));
});

test("literal sizes, the star and comments around the arguments are accepted", () => {
  for (const sizes of ["{!}{4cm}", "{10.5pt}{!}", String.raw`{\textwidth}{.5\textheight}`, String.raw`{ 0.9\columnwidth }{!}`, "{5cm}% note\n  {!}"])
    for (const command of ["\\resizebox", "\\resizebox*"]) {
      const body = `${command}${sizes}{\n% own line }\n${tabular}\n}`;
      assert.deepEqual(texts(body), ["Secret", "1"], body);
      assert.deepEqual(texts(table(`${body}\n\\caption{Title}`)), ["Secret", "1", "Title"], body);
    }
});

test("any other wrapper stays one protected object, in a float and alone", () => {
  const resized = (sizes, body) => `\\resizebox${sizes}{%\n${body}%\n}`, fit = "{\\linewidth}{!}";
  for (const body of [
    resized(String.raw`{\dimexpr\linewidth-1cm}{!}`, tabular),
    resized(String.raw`{\mywidth}{!}`, tabular),
    resized("{wide}{!}", tabular),
    resized("{}{!}", tabular),
    resized(fit, ""),
    resized(fit, `${tabular}\n${tabular}`),
    resized(fit, `${tabular} Loose text`),
    resized(fit, `Loose text ${tabular}`),
    resized(fit, `\\small ${tabular}`),
    resized(fit, `${tabular}\\unknown{x}`),
    resized(fit, tabular.replace("Secret", String.raw`\makecell{Secret\\Two}`)),
    resized(fit, resized(fit, tabular)),
    `\\scalebox{0.8}{${tabular}}`,
  ]) {
    assertProtected(table(`\\caption{Title}\n${body}`));
    assertProtected(body);
  }
  assertProtected(table(`\\caption{Title}\n${resized(fit, tabular)}\n${tabular}`));
  for (const definition of [String.raw`\renewcommand{\resizebox}[3]{#3}`, String.raw`\renewenvironment{tabular}[1]{Start}{Stop}`]) {
    assertProtected(wide, `${definition}\n\n`);
    assertProtected(scaled, `${definition}\n\n`);
  }
});

test("Enter beside a resized float opens a paragraph outside it", () => {
  const source = `Before.\n\n${wide}\n\nAfter.`, snapshot = parse(source), from = source.indexOf("\\begin{table}"), to = from + wide.length;
  assert.equal(planParagraph(snapshot, { from, to, side: "after" })?.source, `Before.\n\n${wide}\n\n\n\nAfter.`);
  assert.equal(planParagraph(snapshot, { from, to, side: "before" })?.source, `Before.\n\n\n\n${wide}\n\nAfter.`);
});

const notesFloat = String.raw`\begin{table}[htbp]
  \centering
  \begin{threeparttable}
    \caption{Income by region\tnote{a}}
    \label{tab:income}
    \begin{tabular}{lr}
      \toprule
      Region & Income \\
      \midrule
      North\tnote{b} & 51.2 \\
      \bottomrule
    \end{tabular}
    \begin{tablenotes}
      \small
      \item[a] Income in thousands.
      \item[b] Includes the metro area.
      \item Plain note.
    \end{tablenotes}
  \end{threeparttable}
\end{table}`;
const alone = String.raw`\begin{threeparttable}
  \begin{tabular}{l}
    Row \\
  \end{tabular}
  \begin{tablenotes}
    \item Standard errors in parentheses.
  \end{tablenotes}
\end{threeparttable}`;
const trimmed = source => texts(source).map(text => text.trim());
const notes = String.raw`\begin{tablenotes}
\item Note.
\end{tablenotes}`;
const inside = (body, options = "") => `\\begin{table}[htbp]\n\\caption{Title}\n\\begin{threeparttable}${options}\n${body}\n\\end{threeparttable}\n\\end{table}`;

test("a threeparttable in a table exposes its caption, cells and note texts in source order", () => {
  const [float, ...rest] = parse(notesFloat).blocks;
  assert.equal(rest.length, 0);
  assert.deepEqual([float.role, float.from, float.to], ["table-float", 0, notesFloat.length]);
  assert.deepEqual(float.children.map(child => child.kind), ["prose", "table", "item", "item", "item"]);
  assert.deepEqual(trimmed(notesFloat), ["Income by region", "Region", "Income", "North", "51.2", "Income in thousands.", "Includes the metro area.", "Plain note."]);
  let at = float.from;
  for (const child of float.children) { assert.ok(child.from >= at && child.to >= child.from); at = child.to; }
  assert.ok(at <= float.to);
  for (const field of parse(notesFloat).fields) assert.doesNotMatch(field.text, /\\end\s*\{/);
  // Labels, size commands, \item and every mark stay in the bytes around the fields.
  assert.equal(shell(notesFloat).includes("\\item[a] <>"), true);
  assert.equal(shell(notesFloat).includes("\\tnote{a}"), true);
});

test("a threeparttable alone is one float, with or without a caption", () => {
  const [float] = parse(alone).blocks;
  assert.deepEqual([float.role, float.from, float.to], ["table-float", 0, alone.length]);
  assert.deepEqual(float.children.map(child => child.kind), ["table", "item"]);
  assert.deepEqual(trimmed(alone), ["Row", "Standard errors in parentheses."]);
  const captioned = alone.replace("\\begin{tabular}", "\\caption{Standalone}\n  \\begin{tabular}");
  assert.deepEqual(parse(captioned).blocks[0].children.map(child => child.kind), ["prose", "table", "item"]);
  assert.deepEqual(trimmed(captioned), ["Standalone", "Row", "Standard errors in parentheses."]);
  assert.deepEqual(trimmed(alone.replace("\\begin{threeparttable}", "\\begin{threeparttable}[b]")), ["Row", "Standard errors in parentheses."]);
  const center = `\\begin{center}\n${alone}\n\\end{center}`;
  assert.equal(parse(center).blocks[0].kind, "container");
  assert.deepEqual(trimmed(center), ["Row", "Standard errors in parentheses."]);
});

test("a tnote mark is protected in a caption and a cell, and the text around it is editable", () => {
  const [float] = parse(notesFloat).blocks, [caption, grid] = float.children;
  assert.deepEqual(caption.inline.map(field => [field.kind, field.text]), [["prose", "Income by region"], ["opaque", "\\tnote{a}"]]);
  const cell = grid.children[1].children[0];
  assert.deepEqual(cell.inline.map(field => field.text), ["North", "\\tnote{b}"]);
  assert.equal(change(notesFloat, "region", "area"), notesFloat.replace("region", "area"));
  assert.equal(change(notesFloat, "North", "South"), notesFloat.replace("North", "South"));
  const plain = `\\begin{table}\n\\caption{Title\\tnote{a}}\n${tabular}\n\\end{table}`;
  assert.deepEqual(texts(plain), ["Title", "Secret", "1"]);
  assertProtected(plain.replace("\\tnote{a}", "\\tnote{\\dagger}"));
});

for (const newline of ["\n", "\r\n"]) test(`note edits keep every other byte ${newline.length}`, () => {
  const native = text => `Before.\n\n${text}\n\nAfter.`.replaceAll("\n", newline);
  let source = change(native(notesFloat), "metro", "city");
  assert.equal(source, native(notesFloat.replace("metro", "city")));
  source = change(source, "Plain", "Plain & 5%");
  assert.equal(source, native(notesFloat.replace("metro", "city").replace("Plain", String.raw`Plain \& 5\%`)));
  assert.equal(change(native(alone), "Standard", "Robust"), native(alone.replace("Standard", "Robust")));
  assert.equal(change(native(alone), "Row", "Line"), native(alone.replace("Row", "Line")));
  // Enter splits an unlabelled note into two items; a labelled note refuses it.
  const snapshot = parse(native(notesFloat)), field = snapshot.fields.find(item => item.text.includes("Plain"));
  const split = planEdit(snapshot, { kind: "split", id: field.id, from: 5 });
  assert.equal(split?.source, native(notesFloat.replace("Plain note.", "Plain\n      \\item  note.")));
  const labelled = snapshot.fields.find(item => item.text.includes("thousands"));
  assert.equal(planEdit(snapshot, { kind: "split", id: labelled.id, from: 3 }), null);
  const cleared = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: field.text.length, text: "" });
  assert.equal(cleared?.source, native(notesFloat.replace("Plain note.", "")));
});

test("a typed bracket at the start of a note never becomes a label", () => {
  const snapshot = parse(notesFloat), field = snapshot.fields.find(item => item.text.includes("Plain"));
  assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 0, text: "[" }), null);
  assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 5, text: "[x]" }), null);
  assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 0, text: "x" })?.source, notesFloat.replace("Plain", "xPlain"));
  assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 2, to: 2, text: "[" })?.source, notesFloat.replace("Plain", "Pl[ain"));
});

test("Enter beside a float with notes opens a paragraph outside it", () => {
  const source = `Before.\n\n${notesFloat}\n\nAfter.`, snapshot = parse(source), from = source.indexOf("\\begin{table}"), to = from + notesFloat.length;
  assert.equal(planParagraph(snapshot, { from, to, side: "after" })?.source, `Before.\n\n${notesFloat}\n\n\n\nAfter.`);
  assert.equal(planParagraph(snapshot, { from, to, side: "before" })?.source, `Before.\n\n\n\n${notesFloat}\n\nAfter.`);
});

test("anything outside the threeparttable grammar keeps the whole float protected", () => {
  const nested = String.raw`\begin{itemize}\item x\end{itemize}`;
  for (const body of [
    inside(tabular),
    inside(`${tabular}\n${notes}\n${tabular}`),
    inside(`${tabular}\n${notes}\n${notes}`),
    inside(`${tabular}\n\\begin{measuredfigure}x\\end{measuredfigure}\n${notes}`),
    inside(`${tabular}\nLoose text\n${notes}`),
    inside(`\\unknown{x}\n${tabular}\n${notes}`),
    inside(`${notes}\n${tabular}`),
    inside(`\\begin{minipage}{5cm}\n${tabular}\n\\end{minipage}\n${notes}`),
    inside(`${tabular}\n${notes}`, "[x1]"),
    inside(`${tabular}\n${notes.replace("{tablenotes}\n", "{tablenotes}[width=5cm]\n")}`),
    inside(`${tabular}\n${notes.replace("Note.", `Note ${nested}`)}`),
    inside(`${tabular}\n${notes.replace("Note.", "One\n\n  Two")}`),
    inside(`${tabular}\n${notes.replace("Note.", "Note. % kept")}`),
    inside(`${tabular}\n${notes.replace("\\item", "Intro\n\\item")}`),
    inside(`${tabular}\n\\begin{tablenotes}\n\\end{tablenotes}`),
    inside(`\\caption{Second}\n${tabular}\n${notes}`),
    inside(`\\begin{threeparttable}\n${tabular}\n${notes}\n\\end{threeparttable}`),
  ]) assertProtected(body);
  assertProtected(alone.replace("\\begin{tabular}", "\\begin{tabular}{l}\nA \\\\\n\\end{tabular}\n\\begin{tabular}"));
  assertProtected(alone.replace("\\begin{tablenotes}", "\\unknown\n\\begin{tablenotes}"));
});

test("a document that redefines the notes syntax keeps the float protected", () => {
  assert.deepEqual(trimmed(notesFloat).slice(-1), ["Plain note."]);
  for (const definition of [
    String.raw`\renewcommand{\tnote}[1]{}`,
    String.raw`\renewcommand{\item}{}`,
    String.raw`\renewcommand{\caption}[1]{Custom #1}`,
    String.raw`\renewenvironment{tablenotes}{}{}`,
    String.raw`\renewenvironment{threeparttable}{}{}`,
  ]) {
    assertProtected(notesFloat, `${definition}\n\n`);
    if (!definition.includes("tnote")) assertProtected(alone, `${definition}\n\n`);
  }
  // Only floats that use the redefined command are affected.
  assert.deepEqual(trimmed(`\\renewcommand{\\tnote}[1]{}\n\n${alone}`), ["Row", "Standard errors in parentheses."]);
  assert.deepEqual(trimmed(`\\renewcommand{\\item}{}\n\n${table(`\\caption{Title}\n${tabular}`)}`), ["Title", "Secret", "1"]);
});

test("a literal item label in tablenotes is a reference and stays protected, unlike a description label", () => {
  const labels = parse(notesFloat).fields.filter(field => field.option);
  assert.equal(labels.length, 0);
  assert.equal(trimmed(notesFloat).some(text => text === "a" || text === "b"), false);
  const list = String.raw`\begin{description}
\item[a] Words.
\end{description}`;
  assert.deepEqual(parse(list).fields.filter(field => field.option).map(field => field.text), ["a"]);
});

const items = source => parse(source).blocks[0].children.filter(child => child.kind === "item");

test("a note label is protected, marks the end of a label, and adds no character", () => {
  const snapshot = parse(notesFloat), at = notesFloat.indexOf("[a]");
  assert.equal(snapshot.fields.some(field => field.from < at + 3 && field.to > at), false);
  const body = snapshot.fields.find(field => field.text.includes("thousands"));
  for (const [from, to] of [[-3, 0], [-3, 4], [-1, 1]]) assert.equal(planEdit(snapshot, { kind: "replace", id: body.id, from, to, text: "x" }), null);
  const [label] = items(notesFloat)[0].inline;
  assert.deepEqual([label.kind, label.text, label.optionEnd], ["opaque", "[a]", true]);
  const math = items(inside(`${tabular}\n\\begin{tablenotes}\n\\item $x$, then.\n\\end{tablenotes}`))[0].inline[0];
  assert.equal(math.kind, "opaque");
  assert.equal(math.optionEnd, undefined);
  const projected = projection(snapshot);
  let text = null, first = null;
  projected.doc.descendants(node => {
    if (node.isTextblock && node.attrs.kind === "item" && text == null) {
      text = node.textBetween(0, node.content.size, "", leaf => leaf.attrs.text);
      first = node.firstChild;
    }
  });
  assert.equal(text, `[a]${body.text}`);
  assert.deepEqual(first.marks.map(mark => mark.type.name), ["option_end"]);
});
