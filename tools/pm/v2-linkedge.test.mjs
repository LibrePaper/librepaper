import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const visible = snapshot => snapshot.fields.map(field => field.value ?? field.text).join("");
function insert(source, format, native, text) {
  const snapshot = parseDocument(source, format);
  const field = snapshot.fields.find(field => field.from <= native && field.to >= native && field.value == null);
  assert.equal(Boolean(field), true, "independent insertion target is directly editable");
  const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: native - field.from, to: native - field.from, text });
  assert.equal(Boolean(plan), true);
  for (const change of plan.changes) assert.equal(source.slice(change.from, change.to), change.expected);
  return plan;
}
for (const format of ["markdown", "quarto"]) {
  test(`${format}: invalid whitespace destinations retain literal prose and punctuation`, () => {
    for (const spelling of ["[text](see the appendix)", "![text](see the appendix)", '[text](path "unclosed title)', "[text](path trailing)"]) {
      const source = `Before ${spelling} after.`;
      const snapshot = parseDocument(source, format);
      assert.equal(visible(snapshot), source);
      const at = source.indexOf("appendix") >= 0 ? source.indexOf("appendix") + 3 : source.indexOf("path") + 2;
      const plan = insert(source, format, at, "X");
      assert.equal(plan.source, source.slice(0, at) + "X" + source.slice(at));
      assert.equal(visible(parseDocument(plan.source, format)), plan.source);
    }
  });
  test(`${format}: native destinations and all title delimiters survive label edits`, () => {
    for (const target of [
      "guide.pdf", 'guide.pdf "Read more"', "guide.pdf 'A ) title'", "guide.pdf (Read more)",
      "<guide with spaces.pdf> \"Read more\"", "guide(v2).pdf", String.raw`guide\ with\ spaces.pdf`, ' "Only a title"',
    ]) {
      const source = `Before [manual](${target}){.kept} after.`;
      const snapshot = parseDocument(source, format);
      assert.equal(visible(snapshot), "Before manual after.");
      const at = source.indexOf("manual") + 3;
      const plan = insert(source, format, at, "X");
      assert.equal(plan.source, source.slice(0, at) + "X" + source.slice(at));
      assert.equal(visible(parseDocument(plan.source, format)), "Before manXual after.");
    }
  });
  test(`${format}: exclamation before a link is escaped without creating an image`, () => {
    for (const link of ['[manual](guide.pdf "Title")', "[manual][reference]"]) {
      const source = `Before ${link} after.`;
      const at = source.indexOf("[");
      const plan = insert(source, format, at, "!");
      const expected = source.slice(0, at) + String.raw`\!` + source.slice(at);
      assert.equal(plan.source, expected);
      assert.equal(JSON.stringify(plan.changes), JSON.stringify([{ from: at, to: at, expected: "", insert: String.raw`\!` }]));
      const fresh = parseDocument(expected, format);
      assert.equal(visible(fresh), "Before !manual after.");
      assert.equal(fresh.blocks.some(block => block.role === "figure"), false);
      const nextAt = expected.indexOf("manual") + 2;
      const follow = insert(expected, format, nextAt, "X");
      assert.equal(follow.source, expected.slice(0, nextAt) + "X" + expected.slice(nextAt));
      assert.equal(visible(parseDocument(follow.source, format)), "Before !maXnual after.");
    }
  });
  test(`${format}: unrelated exclamation and invalid link-like prose are not overescaped`, () => {
    for (const source of ["Before after.", "Before [text](see the appendix) after."]) {
      const at = "Before ".length;
      const plan = insert(source, format, at, "!");
      assert.equal(plan.source, source.slice(0, at) + "!" + source.slice(at));
    }
  });
}
