import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

for (const sigil of ["#", "@"]) {
  test(`Typst escaped ${sigil} stays literal through consecutive typing and reparse`, () => {
    let source = "Start X.", caret = 6;
    for (const text of sigil + "beta") {
      const snapshot = parseDocument(source, "typst"), owner = snapshot.fields.find(field => field.from <= caret && caret <= field.to);
      assert.equal(Boolean(owner), true);
      const local = caret - owner.from, plan = planEdit(snapshot, { kind: "replace", id: owner.id, from: local, to: local, text });
      assert.equal(plan !== null, true);
      source = plan.source; caret = plan.caret;
    }
    assert.equal(source, `Start \\${sigil}betaX.`);
    assert.equal(source.includes(";"), false);
    const fresh = parseDocument(source, "typst"), tail = fresh.fields.find(field => field.text.includes("betaX"));
    const at = tail.text.indexOf("X");
    assert.equal(planEdit(fresh, { kind: "replace", id: tail.id, from: at, to: at + 1, text: "Y" })?.source, `Start \\${sigil}betaY.`);
  });
  test(`Typst real ${sigil} token retains its terminator when following punctuation becomes a word`, () => {
    const source = `Read ${sigil}beta! after.`, snapshot = parseDocument(source, "typst"), owner = snapshot.fields.find(field => field.text.startsWith("!"));
    const separator = sigil === "#" ? ";" : "\\";
    assert.equal(planEdit(snapshot, { kind: "replace", id: owner.id, from: 0, to: 1, text: "x" })?.source, `Read ${sigil}beta${separator}x after.`);
  });
}
for (const [slashes, separated] of [[1, false], [2, true], [3, false], [4, true]]) {
  test(`Typst sigil escape parity with ${slashes} preceding native slashes`, () => {
    const source = "Read " + "\\".repeat(slashes) + "#beta! after.", snapshot = parseDocument(source, "typst");
    const owner = snapshot.fields.find(field => field.text.includes("!")), at = owner.text.indexOf("!");
    assert.equal(planEdit(snapshot, { kind: "replace", id: owner.id, from: at, to: at + 1, text: "x" })?.source,
      source.replace("!", (separated ? ";" : "") + "x"));
  });
}

const seamEdit = (source, token, text, remove = false) => {
  const snapshot = parseDocument(source, "typst"), seam = source.indexOf(token) + token.length;
  const field = snapshot.fields.find(field => field.from <= seam && field.to > seam);
  assert.ok(field, "following whitespace is an editable literal field");
  const at = seam - field.from;
  return planEdit(snapshot, { kind: "replace", id: field.id, from: at, to: at + Number(remove), text });
};
const visible = source => parseDocument(source, "typst").fields.map(field => field.value ?? field.text).join("");
for (const [token, tail] of [["@smith", "now."], ["@smith.", "More."], ["@smith:", "now."], ["#name.", "More."], ["#name", "now."], ["#name", "(p. 4)"], ['#link("a")[book]', "(p. 4)"]]) {
  test(`Typst whitespace deletion cannot absorb ${tail} after ${token}`, () => {
    const source = `Read ${token} ${tail}`, plan = seamEdit(source, token, "", true);
    if (plan === null) return;
    assert.equal(plan.source.slice(5, 5 + token.length), token, "reference/call spelling is retained");
    assert.equal(visible(plan.source).includes(tail), true, "the complete tail stays visible after reparse");
    assert.deepEqual(plan.changes.map(change => source.slice(change.from, change.to)), plan.changes.map(change => change.expected));
  });
}
for (const token of ["#name", '#link("a")[book]']) test(`Typst opening parenthesis at ${token} seam cannot become call syntax`, () => {
  const source = `Read ${token} (p. 4)`, plan = seamEdit(source, token, "(");
  if (plan === null) return;
  assert.equal(plan.source.slice(5, 5 + token.length), token);
  assert.equal(visible(plan.source).includes("( (p. 4)"), true, "typed parenthesis and original tail remain literal");
});
for (const token of ["@smith", "#name", '#link("a")[book]']) for (const text of [" ", "!"]) test(`Typst benign ${JSON.stringify(text)} remains editable after ${token}`, () => {
  const source = `Read ${token} now.`, plan = seamEdit(source, token, text);
  assert.ok(plan);
  assert.equal(plan.source.slice(5, 5 + token.length), token);
  assert.equal(visible(plan.source).includes(text + " now."), true);
});
