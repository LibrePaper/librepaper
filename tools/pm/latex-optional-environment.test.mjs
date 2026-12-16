import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const definition = String.raw`\newenvironment{caveat}[1][Caveat]
  {\par\medskip\noindent\textbf{#1.}\quad\itshape}
  {\par\medskip}`;

function sourceWith(use) {
  return `\\documentclass{article}\n${definition}\n\\begin{document}\n\n${use}\n\n\\end{document}\n`;
}

function editBody(source, title) {
  const json = parse(source, "latex");
  const doc = schema.nodeFromJSON(json);
  let container;
  doc.descendants(node => { if (!container && node.type.name === "container" && node.attrs.environment === "caveat") container = node; });
  assert.ok(container, "the declared environment should be projected as a container");
  const updated = container.toJSON();
  updated.content.at(-1).content[0].text = "Revised estimate.";
  if (title !== undefined) updated.content[0].content[0].text = title;
  const blocks = json.content.map(block => block.type === "container" ? updated : block);
  return serialize({ ...json, content: blocks }, "latex");
}

test("optional environment default title stays implicit during body edits", () => {
  const source = sourceWith(String.raw`\begin{caveat}
Estimates are unstable.
\end{caveat}`);
  const edited = editBody(source);
  assert.ok(edited.includes(String.raw`\begin{caveat}`));
  assert.ok(!edited.includes(String.raw`\begin{caveat}[Caveat]`));
  assert.ok(edited.includes("Revised estimate."));
});

test("optional environment explicit title and body remain editable", () => {
  const source = sourceWith(String.raw`\begin{caveat}[Small sample]
Estimates are unstable.
\end{caveat}`);
  const edited = editBody(source, "Limited sample");
  assert.ok(edited.includes(String.raw`\begin{caveat}[Limited sample]`));
  assert.ok(edited.includes("Revised estimate."));
  assert.ok(!edited.includes("Small sample"));
});
