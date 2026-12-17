import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";

const styles = {
  latex: ["\\textbf{", "}", "\\%", "\\(x+1\\)", "\\href{https://example.test}{Link}"],
  typst: ["#strong[", "]", "\\#", "$x+1$", "#link(\"https://example.test\")[Link]"],
  markdown: ["**", "**", "\\*", "$x+1$", "[Link](https://example.test)"],
  quarto: ["**", "**", "\\*", "$x+1$", "[Link](https://example.test)"],
};
function apply(snapshot, operation, expected) {
  const plan = planEdit(snapshot, operation);
  assert.equal(plan !== null, true);
  assert.equal(plan.source, expected);
  assert.equal(plan.changes.length, 1);
  const change = plan.changes[0];
  assert.equal(snapshot.source.slice(change.from, change.to), change.expected);
  assert.equal(snapshot.source.slice(0, change.from) + change.insert + snapshot.source.slice(change.to), expected);
  return parseDocument(expected, snapshot.format);
}
for (const [format, [open, close, escape, math, link]] of Object.entries(styles)) {
  for (const newline of ["\n", "\r\n"]) {
    test(`${format}: multi-field prose split and join preserve native inline spelling (${JSON.stringify(newline)})`, () => {
      const body = `Before ${open}Bold${close} ${math} ${escape} ${link} after.`;
      const source = `Earlier.${newline}${newline}${body}${newline}${newline}Later.${newline}`;
      const snapshot = parseDocument(source, format);
      const owner = snapshot.fields.find(field => field.text === "Before ");
      assert.equal(Boolean(owner), true);
      const expected = source.replace("Before ", `Bef${newline}${newline}ore `);
      const fresh = apply(snapshot, { kind: "split", id: owner.id, from: 3 }, expected);
      const right = fresh.fields.find(field => field.text === "ore ");
      assert.equal(Boolean(right), true);
      apply(fresh, { kind: "join", id: right.id }, source);
      const tail = snapshot.fields.find(field => field.text === " after.");
      assert.equal(Boolean(tail), true);
      apply(snapshot, { kind: "split", id: tail.id, from: 0 }, source.replace(" after.", `${newline}${newline} after.`));
    });
    test(`${format}: simple native style closes and reopens at an interior split`, () => {
      const source = `Before ${open}Boldword${close} after.${newline}`;
      const snapshot = parseDocument(source, format), owner = snapshot.fields.find(field => field.text === "Boldword");
      const expected = source.replace("Boldword", `Bold${close}${newline}${newline}${open}word`);
      const fresh = apply(snapshot, { kind: "split", id: owner.id, from: 4 }, expected);
      const right = fresh.fields.find(field => field.text === "word");
      assert.equal(Boolean(right), true);
      const plan = planEdit(fresh, { kind: "replace", id: right.id, from: 0, to: 4, text: "next" });
      assert.equal(plan?.source, expected.replace("word", "next"));
    });
  }
  test(`${format}: hidden separators and linked label interiors decline structural edits`, () => {
    const source = `Before ${link} after.`;
    const snapshot = parseDocument(source, format), label = snapshot.fields.find(field => field.link);
    if (label) assert.equal(planEdit(snapshot, { kind: "split", id: label.id, from: 1 }) === null, true);
    const comment = format === "latex" ? "% retained\n" : format === "typst" ? "// retained\n" : "<!-- retained -->\n";
    const hidden = parseDocument(`Before.\n\n${comment}\nAfter.`, format);
    const after = hidden.fields.find(field => field.text === "After.");
    assert.equal(Boolean(after), true);
    assert.equal(planEdit(hidden, { kind: "join", id: after.id }) === null, true);
  });
}

for (const environment of ["document", "theorem"]) {
  test(`latex: native ${environment} body permits paragraph split and join`, () => {
    const prefix = environment === "document" ? "\\documentclass{article}\n" : "";
    const source = `${prefix}\\begin{${environment}}\nBefore \\textbf{Bold} after.\n\nFollowing.\n\\end{${environment}}\n`;
    const snapshot = parseDocument(source, "latex"), owner = snapshot.fields.find(field => field.text === "Before ");
    assert.equal(Boolean(owner), true);
    const expected = source.replace("Before ", "Bef\n\nore ");
    const fresh = apply(snapshot, { kind: "split", id: owner.id, from: 3 }, expected);
    const right = fresh.fields.find(field => field.text === "ore ");
    assert.equal(Boolean(right), true);
    apply(fresh, { kind: "join", id: right.id }, source);
    const marked = snapshot.fields.find(field => field.text === "Bold");
    apply(snapshot, { kind: "split", id: marked.id, from: 2 }, source.replace("Bold", "Bo}\n\n\\textbf{ld"));
  });
}

test("latex: nested structural edits cannot remove a hidden native prefix", () => {
  const source = "\\begin{document}\nBefore.\n\n% retained\nAfter.\n\\end{document}\n";
  const snapshot = parseDocument(source, "latex"), after = snapshot.fields.find(field => field.text === "After.");
  assert.equal(Boolean(after), true);
  assert.equal(planEdit(snapshot, { kind: "join", id: after.id }) === null, true);
});
