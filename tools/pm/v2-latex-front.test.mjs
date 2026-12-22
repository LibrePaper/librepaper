import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const visible = snapshot => snapshot.fields.map(field => field.value ?? field.text).join(" ");
function replace(source, before, text) {
  const parsed = parseDocument(source, "latex"), field = parsed.fields.find(field => field.text.includes(before));
  assert.ok(field, `missing literal ${before}`);
  const from = field.text.indexOf(before);
  const plan = planEdit(parsed, { kind: "replace", id: field.id, from, to: from + before.length, text });
  assert.ok(plan, `refused literal ${before}`);
  assert.equal(plan.source, source.replace(before, text));
  return plan.source;
}

test("class metadata shares exact literal argument ownership", () => {
  const source = String.raw`\title[Short]{Rain and \emph{fields}}
\author[lab]{Jane Doe\inst{1} \and John Roe}
\affil[lab]{Example University}
\address{Harbor Road}{Lisbon}{Portugal}
\setkomavar{subject}{Your application}
\cvitemwithcomment{Software}{Python}{advanced}
\cventry{2019--2024}{Research fellow}{Institute}{City}{}{Studied rainfall.}

Following.`;
  const parsed = parseDocument(source, "latex"), text = visible(parsed);
  for (const needle of ["Rain and", "fields", "Jane Doe", "John Roe", "Example University", "Harbor Road", "Lisbon", "Portugal", "Your application", "Software", "Python", "advanced", "Research fellow", "Studied rainfall.", "Following."]) assert.ok(text.includes(needle), needle);
  assert.equal(parsed.fields.some(field => field.text === "fields" && field.marks.includes("em")), true);
  for (const hidden of ["Short", "lab", "subject", "inst", "cvitem"]) assert.equal(text.includes(hidden), false, hidden);
  const edited = replace(source, "fields", "crops");
  const second = replace(edited, "crops", "harvests");
  replace(second, "Following", "Afterwards");
});

test("front matter and literal abstract remain independently editable", () => {
  const source = String.raw`\begin{frontmatter}
\title{Rainfall}
\author[cor1]{Jane Doe}
\cortext[cor1]{Corresponding author}
\begin{abstract}
First paragraph.

Second \textbf{paragraph}.
\end{abstract}
\begin{keyword}
sampling \sep bias
\end{keyword}
\end{frontmatter}

Following.`;
  for (const word of ["Rainfall", "Jane", "Corresponding", "First", "paragraph", "sampling", "bias", "Following"])
    replace(source, word, "Changed");
});

test("run-in and class headings keep following text editable", () => {
  const source = String.raw`\chapter*{Background}
\section[Short]{Methods}
\paragraph{Data.} We use rainfall records.
\subparagraph{Sensitivity.} Estimates remain stable.
\addsec{Results}
Following.`;
  for (const word of ["Background", "Methods", "Data", "rainfall", "Sensitivity", "Estimates", "Results", "Following"]) replace(source, word, "Changed");
  assert.equal(visible(parseDocument(source, "latex")).includes("Short"), false);
});

test("unknown, malformed and redefined calls retain protected arguments", () => {
  for (const call of [String.raw`\unknown{Secret}`, String.raw`\title[broken{Secret}`, String.raw`\title{Secret`, String.raw`\renewcommand{\title}[1]{#1}\title{Secret}`]) {
    const parsed = parseDocument(call, "latex");
    assert.equal(visible(parsed).includes("Secret"), false);
  }
  const source = String.raw`\title{Visible % hidden closing brace }
continued}

Following.`;
  const parsed = parseDocument(source, "latex");
  assert.equal(visible(parsed).includes("hidden closing"), false);
  assert.ok(visible(parsed).includes("continued"));
  assert.ok(visible(parsed).includes("Following."));
});
