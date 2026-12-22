import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const names = ["compactitem", "compactenum", "compactdesc", "inparaitem", "inparaenum", "inparadesc", "asparaitem", "asparaenum", "asparadesc"];
for (const name of names) for (const nl of ["\n", "\r\n"]) test(`${name}: literal items keep their native envelope (${nl.length})`, () => {
  const label = name.endsWith("desc") ? "[\\textbf{Protected label}] " : "";
  let source = `\\begin{ltgexample}${nl}\\begin{${name}}[a)]${nl}  \\item${label ? "" : " "}${label}Repeated item.${nl}  \\item${label ? "" : " "}${label}Repeated \\emph{item}.${nl}\\end{${name}}${nl}\\end{ltgexample}${nl}${nl}Following.`;
  let parsed = parseDocument(source, "latex");
  assert.equal(parsed.fields.some(field => field.text.includes("Protected label")), false);
  assert.equal(parsed.fields.some(field => field.text.includes("a)")), false);
  const second = parsed.fields.find(field => field.text === "item" && field.marks.includes("em"));
  assert.ok(second);
  const plan = planEdit(parsed, { kind: "replace", id: second.id, from: 0, to: 4, text: "entry" });
  assert.equal(plan?.source, source.replace("\\emph{item}", "\\emph{entry}"));
  source = plan.source;
  parsed = parseDocument(source, "latex");
  const next = parsed.fields.find(field => field.text === "entry");
  const follow = planEdit(parsed, { kind: "replace", id: next.id, from: 5, to: 5, text: "X" });
  assert.equal(follow?.source, source.replace("\\emph{entry}", "\\emph{entryX}"));
  const fresh = parseDocument(follow.source, "latex"), after = fresh.fields.find(field => field.text.includes("Following."));
  assert.ok(after);
  assert.equal(planEdit(fresh, { kind: "replace", id: after.id, from: 0, to: 9, text: "Afterwards" })?.source, follow.source.replace("Following", "Afterwards"));
});
test("inparaenum items on one native line remain ordinal and independently editable", () => {
  const source = String.raw`\begin{inparaenum}\item First, \item second, \item third.\end{inparaenum}`;
  const parsed = parseDocument(source, "latex");
  assert.equal(parsed.fields.filter(field => field.kind === "item").length, 3);
  const field = parsed.fields.find(field => field.text.includes("second")), at = field.text.indexOf("second");
  assert.equal(planEdit(parsed, { kind: "replace", id: field.id, from: at, to: at + 6, text: "next" })?.source, source.replace("second", "next"));
});
test("unknown, redefined and malformed list forms stay protected", () => {
  for (const source of [
    String.raw`\begin{unknownitem}\item Secret.\end{unknownitem}`,
    String.raw`\begin{compactitem}[broken\item Secret.\end{compactitem}`,
    String.raw`\begin{compactitem}{unknown option}\item Secret.\end{compactitem}`,
    String.raw`\renewenvironment{compactitem}{}{}\begin{compactitem}\item Secret.\end{compactitem}`,
    String.raw`\begin{compactdesc}\item[broken Secret.\end{compactdesc}`,
  ]) assert.equal(parseDocument(source, "latex").fields.some(field => field.text.includes("Secret")), false);
});
