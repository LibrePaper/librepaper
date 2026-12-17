import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { findLatexMetadataFields, replaceLatexMetadataField } from "../../web/src/lib/prosemirror/latex-metadata.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

test("class metadata fields are top-level literal arguments and exclude author affiliations", () => {
  const source = String.raw`\newcommand{\fake}{\email{hidden@example.org}}
% \keywords{commented words}
\author{Ada Example\affiliation{Nested Institute}}
\email{ada@example.org}
\affiliation{Harbor Institute, Lisbon}
\keywords{sampling, bias}`;
  const fields = findLatexMetadataFields(source);
  assert.deepEqual(fields.map(field => [field.kind, field.value]), [
    ["author", "Ada Example"], ["email", "ada@example.org"],
    ["affiliation", "Harbor Institute, Lisbon"], ["keywords", "sampling, bias"],
  ]);
});

test("an emptied class metadata field keeps its native range for retyping", () => {
  const source = String.raw`\email{}`;
  const [field] = findLatexMetadataFields(source);
  assert.equal(field.value, "");
  assert.equal(source.slice(field.from, field.to), "");
});

test("author decorations and structured institute/address separators remain separate", () => {
  const source = String.raw`\author{Alex Morgan\inst{1}\affiliation{Harbor Institute} \and Jo Lee\inst{2}}
\institute{Harbor Institute \and Example University}
\address{Harbor Institute \\ Lisbon}`;
  const fields = findLatexMetadataFields(source);
  assert.deepEqual(fields.map(field => [field.kind, field.value]), [
    ["author", "Alex Morgan"], ["author", "Jo Lee"],
    ["institute", "Harbor Institute"], ["institute", "Example University"],
    ["address", "Harbor Institute"], ["address", "Lisbon"],
  ]);
});

test("authblk, elsarticle, acmart, and revtex literal author fields keep their command syntax", () => {
  const cases = [
    [String.raw`\author[1]{Jane Doe}
\author[2]{John Roe}
\affil[1]{Department of Economics, Example University}
\affil[2]{Institute for Climate, Other University}
\maketitle`, [
      ["author", "Jane Doe"], ["author", "John Roe"],
      ["affiliation", "Department of Economics, Example University"], ["affiliation", "Institute for Climate, Other University"],
    ]],
    [String.raw`\begin{frontmatter}
\title{Rainfall and Crop Yield}
\author{Jane Doe}
\ead{jane@example.org}
\end{frontmatter}`, [["author", "Jane Doe"], ["email", "jane@example.org"]]],
    [String.raw`\begin{frontmatter}
\title{Rainfall and Crop Yield}
\author[cor1]{Jane Doe}
\cortext[cor1]{Corresponding author}
\ead{jane@example.org}
\end{frontmatter}`, [["author", "Jane Doe"], ["author-note", "Corresponding author"], ["email", "jane@example.org"]]],
    [String.raw`\title{Rainfall and Crop Yield}
\author{Jane Doe}
\authornote{Corresponding author.}
\affiliation{Department of Economics, Example University}
\email{jane@example.org}
\date{\today}
\maketitle`, [["author", "Jane Doe"], ["author-note", "Corresponding author."], ["affiliation", "Department of Economics, Example University"], ["email", "jane@example.org"]]],
  ];
  for (const [source, expected] of cases) {
    const fields = findLatexMetadataFields(source);
    assert.deepEqual(fields.map(field => [field.kind, field.value]), expected);
    for (let index = 0; index < expected.length; index++) {
      const target = expected[index][1];
      const edited = replaceLatexMetadataField(source, index, `${target}X`);
      assert.equal(edited, source.replace(target, `${target}X`));
      assert.deepEqual(findLatexMetadataFields(edited).map(field => [field.kind, field.value]),
        expected.map(([kind, value], i) => [kind, i === index ? `${value}X` : value]));
    }
  }
});

test("class author fields remain visible and round-trip in preamble and frontmatter", () => {
  const sources = [
    String.raw`\documentclass{article}
\usepackage{authblk}
\author[1]{Jane Doe}
\author[2]{John Roe}
\affil[1]{Department of Economics, Example University}
\affil[2]{Institute for Climate, Other University}
\begin{document}
\maketitle
Body.
\end{document}`,
    String.raw`\documentclass{elsarticle}
\begin{document}
\begin{frontmatter}
\title{Rainfall and Crop Yield}
\author{Jane Doe}
\ead{jane@example.org}
\end{frontmatter}
\end{document}`,
    String.raw`\documentclass{acmart}
\title{Rainfall and Crop Yield}
\author{Jane Doe}
\authornote{Corresponding author.}
\begin{document}
\maketitle
Body.
\end{document}`,
    String.raw`\documentclass{revtex4-2}
\begin{document}
\title{Rainfall and Crop Yield}
\author{Jane Doe}
\affiliation{Department of Economics, Example University}
\email{jane@example.org}
\date{\today}
\maketitle
Body.
\end{document}`,
  ];
  for (const source of sources) {
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    assert.equal(serialize(doc.toJSON(), "latex"), source);
    const visible = [];
    doc.descendants(node => {
      if (node.isText) visible.push(node.text);
    });
    for (const phrase of ["Jane Doe", "Department of Economics, Example University", "jane@example.org", "Corresponding author."]) {
      if (source.includes(phrase)) assert(visible.join(" ").includes(phrase), `missing visible field: ${phrase}`);
    }
  }
});
test("LaTeX article authors render in order and edit only names before nested thanks", () => {
  const source = String.raw`\documentclass{article}
\title{Research}
\author{Ada Example\thanks{Department. \href{mailto:ada@example.org}{email}} \and Bob Writer}
\begin{document}
\maketitle
Body.
\end{document}`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.deepEqual(doc.content.content.filter(node => node.type.name === "metadata_field").map(node => node.textContent), ["Ada Example", "Bob Writer"]);
  assert.equal(doc.firstChild.type.name, "metadata_title");
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const target = "Ada Example";
  let range;
  doc.descendants((node, pos, parent) => {
    if (!range && node.isText && parent.type.name === "metadata_field" && node.text === target) range = { from: pos, to: pos + node.nodeSize };
  });
  assert(range);
  const map = createPositionMap(doc, source, "latex");
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.insertText("Ada Example ", range.from, range.to);
  const result = planTransaction({ before: state, after: state.apply(transaction), source, format: "latex", map, transactions: [transaction] });
  assert.equal(result.source, source.replace("Ada Example", "Ada Example "));
  assert(result.source.includes(String.raw`\thanks{Department. \href{mailto:ada@example.org}{email}}`));
});
