import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const visible = source => parseDocument(source, "latex").fields.map(field => field.value ?? field.text).join("");
function edit(source, word, replacement) {
  const snapshot = parseDocument(source, "latex"), field = snapshot.fields.find(field => field.text.includes(word));
  assert.ok(field, `missing literal ${word}`);
  const from = field.text.indexOf(word);
  const plan = planEdit(snapshot, { kind: "replace", id: field.id, from, to: from + word.length, text: replacement });
  assert.ok(plan, `refused literal ${word}`);
  assert.equal(plan.source, source.replace(word, replacement));
  return plan.source;
}
for (const object of [String.raw`\LaTeX{}`, String.raw`\TeX`, String.raw`\LuaLaTeX{}`, String.raw`\Zcref{sec:kept}`, String.raw`\zcref{sec:kept}`, String.raw`\Cref{sec:kept}`, String.raw`\ref{sec:kept}`]) test(`${object}: leading native object keeps following prose editable`, () => {
  const source = `${object} automatically processes words.\n\nFollowing.`;
  const first = edit(source, "automatically", "reliably");
  const second = edit(first, "reliably", "carefully");
  edit(second, "Following", "Afterwards");
  assert.equal(visible(source).includes("sec:kept"), false);
  assert.equal(visible(source).includes(object), false);
});
for (const name of ["todo", "TODO", "fixme", "FIXME", "placeholder"]) test(`${name}: literal note words and nested marks retain exact native wrappers`, () => {
  const source = `\\${name}[FA]{Add a \\emph{citation} here.}\n\nFollowing.`;
  const first = edit(source, "citation", "reference");
  const second = edit(first, "reference", "source");
  edit(second, "Following", "Afterwards");
  assert.equal(visible(source).includes("FA"), false);
  const field = parseDocument(source, "latex").fields.find(field => field.text === "citation");
  assert.deepEqual(field.marks, ["em"]);
});
test("unknown, malformed and overridden calls never acquire editable arguments", () => {
  for (const source of [String.raw`\unknown{Secret}`, String.raw`\LaTeXevil{Secret}`, String.raw`\todo[broken{Secret}`,
    String.raw`\todo{Secret`, String.raw`\Zcref{Secret`, String.raw`\renewcommand{\todo}[1]{#1}\todo{Secret}`,
    String.raw`\newcommand{\FIXME}[1]{#1}\FIXME{Secret}`, String.raw`\def\placeholder#1{#1}` + "\n" + String.raw`\placeholder{Secret}`,
    String.raw`\let\todo\unknown` + "\n" + String.raw`\todo{Secret}`, String.raw`\renewcommand{\LaTeX}{Secret}\LaTeX{} following`,
  ]) assert.equal(visible(source).includes("Secret"), false);
});
test("comments in a literal note remain hidden while later prose stays editable", () => {
  const source = "\\todo{Visible % hidden }\ncontinued.}\n\nFollowing.";
  assert.equal(visible(source).includes("hidden"), false);
  edit(source, "continued", "revised");
  edit(source, "Following", "Afterwards");
});
