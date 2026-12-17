import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
registerHooks({ resolve(specifier, context, next) {
  if (/^(?:prosemirror-|@codemirror\/)/.test(specifier)) throw new Error(`Native text command imported ${specifier}`);
  return next(specifier, context);
} });
const { parseDocument } = await import("../../web/src/lib/prosemirror-v2/parse.js");
const { planEdit } = await import("../../web/src/lib/prosemirror-v2/model.js");
const { sourceRange } = await import("../../web/src/lib/prosemirror-v2/clipboard.js");
const commands = ["textcolor[rgb]{0.2,0.3,0.4}", "colorbox{yellow!30}", "fcolorbox{red}{white}",
  "foreignlanguage{french}", "foreignquote{english}", "MakeUppercase", "MakeLowercase", "uppercase", "lowercase",
  "uline", "uuline", "uwave", "sout", "xout", "dashuline", "dotuline", "ul", "st", "hl", "so", "textquote"];
for (const command of commands) {
  test(`latex: literal ${command} content has exact native ownership`, () => {
    const call = `\\${command}{Repeated words}`, source = `Before ${call} and ${call} after.\n\nFollowing.`;
    const snapshot = parseDocument(source, "latex"), repeated = snapshot.fields.filter(field => field.text === "Repeated words");
    assert.equal(repeated.length, 2);
    const field = repeated[1], plan = planEdit(snapshot, { kind: "replace", id: field.id, from: 9, to: 14, text: "text" });
    const at = source.lastIndexOf("Repeated words"), expected = source.slice(0, at) + "Repeated text" + source.slice(at + 14);
    assert.equal(plan?.source, expected);
    assert.equal(plan?.changes.length, 1);
    const fresh = parseDocument(expected, "latex"), next = fresh.fields.find(field => field.text === "Repeated text");
    assert.equal(planEdit(fresh, { kind: "replace", id: next.id, from: 8, to: 8, text: "%" })?.source,
      expected.replace("Repeated text", "Repeated\\% text"));
    assert.equal(planEdit(fresh, { kind: "split", id: next.id, from: 4 }) === null, true);
    const tail = fresh.fields.find(field => field.text === " after.");
    const range = sourceRange(fresh, [{ id: next.id, from: 2, to: next.text.length }, { id: tail.id, from: 0, to: 3 }]);
    assert.equal(range.from, expected.lastIndexOf(`\\${command}{`));
    assert.equal(expected.slice(range.from, range.to), `\\${command}{Repeated text} af`);
  });
}
test("latex: computed bodies and overridden text commands stay protected", () => {
  for (const declaration of ["\\renewcommand{\\textcolor}[2]{#2}\n", "\\def\\textcolor#1#2{#2}\n", "\\let\\textcolor\\other\n"]) {
    const source = declaration + "Before \\textcolor{red}{Hidden words} after.";
    assert.equal(parseDocument(source, "latex").fields.some(field => field.text.includes("Hidden words")), false);
  }
  for (const body of ["\\unknown{Hidden words}", "$x+1$ Hidden words", "Hidden % comment\nwords", "{Hidden words}"]) {
    assert.equal(parseDocument(`Before \\colorbox{red}{${body}} after.`, "latex").fields.some(field => field.text.includes("Hidden")), false);
  }
});
test("latex: native quote objects can lead an editable prose paragraph", () => {
  const source = "\\textquotedblleft{}Literal words\\textquotedblright{} remain.\n\nFollowing.";
  const snapshot = parseDocument(source, "latex"), field = snapshot.fields.find(field => field.text === "Literal words");
  assert.equal(Boolean(field), true);
  assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 8, to: 13, text: "text" })?.source,
    source.replace("Literal words", "Literal text"));
});
