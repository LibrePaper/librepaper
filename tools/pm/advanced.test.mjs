import assert from "node:assert/strict";
import test from "node:test";
import { parse, serialize } from "../../web/src/lib/prosemirror/core.js";

test("declared LaTeX theorem-like environments expose title and body and retain labels", () => {
  const source = String.raw`\documentclass{article}
\newtheorem{assumption}{Assumption}
\begin{document}
\begin{assumption}[Independence]
\label{ass:ind}
The original claim.
\end{assumption}
\end{document}`;
  const doc = parse(source, "latex");
  const block = doc.content.find(node => node.type === "container");
  assert.ok(block);
  assert.equal(block.attrs.environment, "assumption");
  assert.equal(block.attrs.title, "Independence");
  assert.equal(block.attrs.label, "ass:ind");
  assert.equal(serialize(doc, "latex"), source);
  const paragraph = block.content.find(node => node.type === "paragraph");
  paragraph.content = [{ type: "text", text: "The revised claim." }];
  assert.equal(serialize(doc, "latex"), source.replace("The original claim.", "The revised claim."));
});

test("Typst built-in block and a locally proven wrapper expose editable body text", () => {
  const source = String.raw`#let assumption(title, body) = block[
  #set text(weight: "bold")
  Assumption: #title
  #body
]

#assumption[Independence][
  The original claim.
]

#block(inset: 1em)[
  A built-in block body.
]`;
  const doc = parse(source, "typst");
  const custom = doc.content.find(node => node.type === "container" && node.attrs.environment === "assumption");
  assert.ok(custom);
  assert.equal(custom.attrs.title, "Independence");
  const plain = custom.content.find(node => node.type === "paragraph");
  plain.content = [{ type: "text", text: "The revised claim." }];
  assert.equal(serialize(doc, "typst"), source.replace("The original claim.", "The revised claim."));
  const builtin = doc.content.find(node => node.type === "container" && node.attrs.environment === "block");
  assert.ok(builtin);
  assert.equal(serialize(parse(source, "typst"), "typst"), source);
});

test("unproven Typst theorem-like functions stay protected source blocks", () => {
  const source = "#assumption[Independence][Unverified body]";
  const doc = parse(source, "typst");
  assert.equal(doc.content[0].type, "raw_block");
  assert.equal(serialize(doc, "typst"), source);
});
