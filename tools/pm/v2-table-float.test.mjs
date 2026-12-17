import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit, planParagraph } from "../../web/src/lib/prosemirror-v2/model.js";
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
