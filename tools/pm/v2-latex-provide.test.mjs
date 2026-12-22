import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

function opaqueSpelling(snapshot) {
  const values = [];
  const visit = blocks => { for (const block of blocks) {
    if (block.kind === "opaque") values.push(snapshot.source.slice(block.from, block.to));
    if (block.inline) visit(block.inline);
    if (block.children) visit(block.children);
  } };
  visit(snapshot.blocks);
  return values;
}

test("xparse provide and renewed environment declarations cannot swallow following document prose", () => {
  const declarations = [String.raw`\ProvideDocumentCommand{\station}{m}{#1}`,
    String.raw`\newenvironment{wrapper}{(}{)}`,
    String.raw`\RenewDocumentEnvironment{wrapper}{}{[}{]}`];
  const source = `\\documentclass{article}\n${declarations.join("\n")}\n\n\\begin{document}\n\nBefore prose.\n\n\\station{Rain} remains \\begin{wrapper}native\\end{wrapper}.\n\nAfter prose.\n\n\\end{document}\n`;
  let snapshot = parseDocument(source, "latex");
  for (const declaration of declarations) assert.equal(opaqueSpelling(snapshot).includes(declaration), true);
  for (const text of ["#1", "native"]) assert.equal(snapshot.fields.some(field => field.text.includes(text)), false);
  let expected = source;
  for (const word of ["Before", "After", "Before"]) {
    const field = snapshot.fields.find(field => field.text.includes(word));
    assert.ok(field);
    const offset = field.text.indexOf(word) + word.length;
    const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: offset, to: offset, text: "X" });
    expected = expected.replace(word, word + "X");
    assert.equal(plan?.source, expected);
    snapshot = parseDocument(plan.source, "latex");
    for (const declaration of declarations) assert.equal(opaqueSpelling(snapshot).includes(declaration), true);
  }
});

for (const verb of ["New", "Renew", "Provide"]) {
  test(`${verb}DocumentEnvironment owns multiline bodies with unmatched bracket literals`, () => {
    const declaration = `\\${verb}DocumentEnvironment{wrapper}{}\n{[}\n{]}`;
    const source = `Before prose.\n\n${declaration}\n\nAfter prose.`;
    const snapshot = parseDocument(source, "latex");
    assert.equal(opaqueSpelling(snapshot).includes(declaration), true);
    assert.equal(snapshot.fields.some(field => field.text.includes("Before prose.")), true);
    assert.equal(snapshot.fields.some(field => field.text.includes("After prose.")), true);
  });
}

test("provided command arity stays protected and comments cannot define it", () => {
  const source = String.raw`\ProvideDocumentCommand{\station}{m}{#1}
Text \station R remains prose.`;
  const snapshot = parseDocument(source, "latex");
  assert.equal(opaqueSpelling(snapshot).includes(String.raw`\station R`), true);
  assert.equal(snapshot.fields.some(field => field.text.includes("remains prose.")), true);
  const commented = parseDocument("% " + source, "latex");
  assert.equal(commented.fields.some(field => field.text.includes("R remains prose.")), true);
});
