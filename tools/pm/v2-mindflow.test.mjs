import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";
const objects = blocks => blocks.flatMap(block => [...(block.kind === "opaque" ? [block] : []), ...objects(block.children || [])]);
function replace(source, word, text) {
  const parsed = parseDocument(source, "latex"), field = parsed.fields.find(field => field.text.includes(word));
  assert.ok(field, `missing literal note ${word}`);
  const from = field.text.indexOf(word);
  const plan = planEdit(parsed, { kind: "replace", id: field.id, from, to: from + word.length, text });
  assert.ok(plan);
  assert.equal(plan.source, source.replace(word, text));
  return plan.source;
}
for (const nl of ["\n", "\r\n"]) test(`mindflow prose edits retain exact native environment (${nl.length})`, () => {
  const source = ["\\begin{ltgexample}", "\\begin{mindflow}", "This is a small note.", "", "Another \\emph{literal} note.", "\\end{mindflow}", "\\end{ltgexample}", "", "Following."].join(nl);
  let edited = replace(source, "small", "brief");
  edited = replace(edited, "brief", "short");
  edited = replace(edited, "literal", "authored");
  replace(edited, "Following", "Afterwards");
  const field = parseDocument(edited, "latex").fields.find(field => field.text === "authored");
  assert.deepEqual(field.marks, ["em"]);
});
test("comments in mindflow stay hidden and exact native source survives edits", () => {
  const source = "\\begin{mindflow}\nVisible % hidden\nLater note.\n\\end{mindflow}\n\nFollowing.";
  const parsed = parseDocument(source, "latex");
  assert.equal(parsed.fields.some(field => field.text.includes("hidden")), false);
  replace(source, "Later", "Next");
});
for (const definition of [String.raw`\newenvironment{mindflow}{}{}`, String.raw`\renewenvironment{mindflow}{}{}`,
  String.raw`\NewDocumentEnvironment{mindflow}{}{}{}`, String.raw`\RenewDocumentEnvironment{mindflow}{}{}{}`]) {
  test(`${definition}: overridden environment remains protected`, () => {
    const source = definition + "\n" + String.raw`\begin{mindflow}` + "\nSecret note.\n" + String.raw`\end{mindflow}` + "\n\nFollowing.";
    const parsed = parseDocument(source, "latex");
    assert.equal(parsed.fields.some(field => field.text.includes("Secret")), false);
    assert.ok(objects(parsed.blocks).some(block => source.slice(block.from, block.to).includes("\\begin{mindflow}")));
    replace(source, "Following", "Afterwards");
  });
}
test("unknown note environment and code-only mindflow do not gain editable text", () => {
  for (const source of [String.raw`\begin{unknownnote}Secret\end{unknownnote}`,
    "\\begin{mindflow}\n\\begin{verbatim}\nSecret\n\\end{verbatim}\n\\end{mindflow}"]) {
    const parsed = parseDocument(source, "latex");
    assert.equal(parsed.fields.some(field => field.text.includes("Secret")), false);
  }
});
