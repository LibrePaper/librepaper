import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";
import { typstTokenAt } from "../../web/src/lib/compiler-visual/source/typst.js";

function objects(snapshot) {
  const result = [];
  const visit = block => {
    if (block.kind === "opaque") result.push(block);
    for (const item of block.inline || []) if (item.kind === "opaque") result.push(item);
    for (const child of block.children || []) visit(child);
  };
  snapshot.blocks.forEach(visit);
  return result;
}
function editable(snapshot, text) {
  const at = snapshot.source.indexOf(text);
  assert.equal(at >= 0, true);
  const field = snapshot.fields.find(field => field.from <= at && field.to >= at + text.length);
  assert.equal(Boolean(field), true, `${text}: independent literal target remains editable`);
  return { at, field };
}
function protects(snapshot, text) {
  const at = snapshot.source.indexOf(text), to = at + text.length;
  assert.equal(at >= 0, true);
  assert.equal(snapshot.fields.some(field => field.from < to && field.to > at), false, `${text}: native syntax is not a prose field`);
  assert.equal(objects(snapshot).some(owner => owner.from <= at && owner.to >= to), true, `${text}: complete object is protected`);
}
function editAfter(source) {
  let snapshot = parseDocument(source, "typst");
  for (const [needle, insert] of [["After", "X"], ["AfterX", "Y"]]) {
    const { at, field } = editable(snapshot, needle);
    const offset = at + needle.length;
    const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: offset - field.from, to: offset - field.from, text: insert });
    assert.equal(Boolean(plan), true);
    assert.equal(plan.source, source.slice(0, offset) + insert + source.slice(offset));
    assert.equal(JSON.stringify(plan.changes), JSON.stringify([{ from: offset, to: offset, expected: "", insert }]));
    source = plan.source;
    snapshot = parseDocument(source, "typst");
  }
}

for (const eol of ["\n", "\r\n"]) {
  test(`Typst chained and contextual calls retain punctuation and following prose ${eol.length}`, () => {
    for (const native of ["#(7 + 4)", "#clock.today().display()", "#context meter(page).display()", "#word;", "@chapter[Section]"]) {
      const source = `Before ${native}. After prose.`.replaceAll("\n", eol);
      const snapshot = parseDocument(source, "typst");
      protects(snapshot, native);
      assert.equal(objects(snapshot).some(owner => snapshot.source.slice(owner.from, owner.to) === native), true);
      editable(snapshot, ". After prose.");
      editAfter(source);
    }
  });
  test(`Typst multiline math and labels remain one native owner ${eol.length}`, () => {
    for (const native of ["$ q &= r \\\n &approx s $ <result>", '$ cases(\n  3 "yes",\n  4 "no",\n) $\n<case-label>', "$ q // comment\n + r /* second */ $ <sum>"]) {
      const source = `Before prose.\n\n${native}\n\nAfter prose.`.replaceAll("\n", eol);
      const snapshot = parseDocument(source, "typst"), spelling = native.replaceAll("\n", eol);
      protects(snapshot, spelling);
      assert.equal(objects(snapshot).some(owner => source.slice(owner.from, owner.to) === spelling), true);
      editAfter(source);
    }
  });
  test(`Typst inline multiline invocation protects its entire body ${eol.length}`, () => {
    const native = '#place(\n  right,\n  text(size: 7pt)[A generated note],\n)';
    const source = `Before prose.${native}\nAfter prose.`.replaceAll("\n", eol);
    const snapshot = parseDocument(source, "typst");
    protects(snapshot, native.replaceAll("\n", eol));
    editable(snapshot, "Before prose.");
    editAfter(source);
  });
}

test("Typst labels, list indentation and term separators do not become prose", () => {
  const source = "= Scope <scope>\n<next-label>\n- First point <first>\n\n  Continued item prose.\n/ Term: Definition prose.\n  Continued definition.\nAfter prose.";
  const snapshot = parseDocument(source, "typst");
  for (const target of ["Scope", "First point", "Continued item prose.", "Term", "Definition prose.", "Continued definition."]) editable(snapshot, target);
  for (const hidden of ["<scope>", "<next-label>", "<first>", "/ "]) {
    const at = source.indexOf(hidden);
    assert.equal(snapshot.fields.some(field => field.from < at + hidden.length && field.to > at), false);
  }
  const colon = source.indexOf(":");
  assert.equal(snapshot.fields.some(field => field.from <= colon && field.to > colon), false);
  editAfter(source);
});
test("Typst cell list markers remain structural while cell prose stays editable", () => {
  const source = "#table(columns: 2, [Tasks], [\n  - Write\n  - Check\n], [Owner], [Jo])\n\nAfter prose.";
  const snapshot = parseDocument(source, "typst");
  for (const target of ["Tasks", "Write", "Check", "Owner", "Jo"]) editable(snapshot, target);
  for (const at of [source.indexOf("- Write"), source.indexOf("- Check")]) {
    assert.equal(snapshot.fields.some(field => field.from < at + 2 && field.to > at), false);
  }
  editAfter(source);
});
test("Typst shorthands decode without exposing spelling or disturbing literal neighbors", () => {
  const snapshot = parseDocument("Inter-?national 10--20---brief... Figure~2. After prose.", "typst");
  assert.equal(snapshot.fields.map(field => field.value ?? field.text).join(""), "Inter\u00adnational 10–20—brief… Figure\u00a02. After prose.");
  editAfter(snapshot.source);
});
test("Typst literal link bodies and existing nested styles remain directly editable", () => {
  const source = "Before #link(<scope>)[introduction] and #strong[bold #emph[inner] tail]. After prose.";
  const snapshot = parseDocument(source, "typst");
  for (const target of ["Before", "introduction", "bold", "inner", "tail", "After prose."]) editable(snapshot, target);
  const inner = editable(snapshot, "inner").field;
  assert.equal(JSON.stringify(inner.marks), JSON.stringify(["strong", "em"]));
  editAfter(source);
});
test("Typst scanner respects its limit and unmatched tokens cannot swallow following paragraphs", () => {
  assert.equal(typstTokenAt("#item()[Later]", 0, 7).to, 7);
  assert.equal(typstTokenAt("$unfinished\nAfter prose.", 0, 24), null);
  assert.equal(typstTokenAt("#call(unfinished\nAfter prose.", 0, 29), null);
  for (const prefix of ["Before `#call(` text.", "Before `$unfinished` text.", "Before #call(", "$unfinished"]) {
    editAfter(prefix + "\n\nAfter prose.");
  }
});
test("typed URLs and escaped dollars retain the established literal editing policy", () => {
  const snapshot = parseDocument(String.raw`Read https://example.test/guide and pay \$7. After prose.`, "typst");
  editable(snapshot, "https://example.test/guide");
  assert.equal(snapshot.fields.some(field => field.value === "$" && field.text === String.raw`\$`), true);
  editAfter(snapshot.source);
});
