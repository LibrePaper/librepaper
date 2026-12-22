import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
const opaque = blocks => blocks.flatMap(block => [...(block.kind === "opaque" ? [block] : []),
  ...(block.inline || []).filter(item => item.kind === "opaque"), ...opaque(block.children || [])]);
for (const nl of ["\n", "\r\n"]) test(`opaque ranges hide only overlapping LaTeX comments (${nl.length})`, () => {
  const source = `% preceding${nl}\\unknown{A% inner${nl}B}${nl}${nl}\\unknown{C}${nl}${nl}% following${nl}Tail.`;
  const parsed = parseDocument(source, "latex"), nodes = opaque(parsed.blocks);
  const first = nodes.find(node => source.slice(node.from, node.to).startsWith("\\unknown{A"));
  assert.ok(first);
  assert.equal(first.text, String.raw`\unknown{AB}` + nl);
  assert.equal(source.slice(first.from, first.to), `\\unknown{A% inner${nl}B}${nl}`);
  const next = nodes.find(node => source.slice(node.from, node.to) === String.raw`\unknown{C}` + nl);
  assert.ok(next);
  assert.equal(next.text, String.raw`\unknown{C}` + nl, "adjacent external comments do not clip native endpoints");
  assert.ok(parsed.fields.some(field => field.text.includes("Tail.")));
});
test("comment intervals at object boundaries neither leak nor swallow visible bytes", () => {
  const source = "Before /* preceding */#unknown([A/* one *//* two */B])/* following */ after.\n\nTail.";
  const parsed = parseDocument(source, "typst"), object = opaque(parsed.blocks).find(node => node.text.includes("unknown"));
  assert.ok(object);
  assert.equal(object.text, "#unknown([AB])");
  assert.equal(source.slice(object.from, object.to), "#unknown([A/* one *//* two */B])");
  assert.ok(parsed.fields.some(field => field.text === "Tail."));
});
test("declarations inside comments do not shadow real textual arguments", () => {
  for (const nl of ["\n", "\r\n"]) {
    const source = `% \\renewcommand{\\textbf}[1]{#1}${nl}\\textbf{Visible}${nl}${nl}Following.`;
    const parsed = parseDocument(source, "latex"), field = parsed.fields.find(field => field.text === "Visible");
    assert.ok(field);
    assert.deepEqual(field.marks, ["strong"]);
    const live = parseDocument(`% preceding${nl}\\renewcommand{\\textbf}[1]{#1}${nl}\\textbf{Secret}`, "latex");
    assert.equal(live.fields.some(field => field.text.includes("Secret")), false, "declaration exactly after a comment remains active");
  }
});
test("many ordered comments and opaque blocks preserve exact independent text", () => {
  const source = Array.from({ length: 80 }, (_, index) => `% before ${index}\n\\unknown{A${index}% hidden\nB${index}}`).join("\n\n");
  const nodes = opaque(parseDocument(source, "latex").blocks).filter(node => node.text.startsWith("\\unknown"));
  assert.equal(nodes.length, 80);
  for (let index = 0; index < nodes.length; index++) assert.equal(nodes[index].text, `\\unknown{A${index}B${index}}${index < nodes.length - 1 ? "\n" : ""}`);
});
