import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";
import { planHeading } from "../../web/src/lib/prosemirror-v2/headings.js";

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
    `\\caption{Title}\n\\resizebox{\\linewidth}{!}{%\n${tabular}%\n}`,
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
