import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const markdown = { strong: ["**", "**"], em: ["*", "*"], nested: "**_target_**", doubled: "**__target__**" };
const formats = {
  latex: { strong: ["\\textbf{", "}"], em: ["\\emph{", "}"], nested: "\\textbf{\\emph{target}}", doubled: "\\textbf{\\textbf{target}}" },
  typst: { strong: ["*", "*"], em: ["_", "_"], nested: "*_target_*", doubled: "#strong[*target*]" },
  markdown, quarto: markdown,
};
const toggle = (source, format, mark) => {
  const snapshot = parseDocument(source, format), field = snapshot.fields.find(item => item.text.includes("target"));
  const from = field.text.indexOf("target");
  return { field, plan: planEdit(snapshot, { kind: "mark", id: field.id, from, to: from + 6, mark }) };
};
/** Every change is a deletion outside the field, so no interior byte is rewritten. */
const deletesOnlyDelimiters = ({ field, plan }, source) => {
  for (const change of plan.changes) {
    assert.equal(change.insert, "");
    assert.equal(change.expected, source.slice(change.from, change.to));
    assert.equal(change.to <= field.from || change.from >= field.to, true);
  }
};

for (const [format, native] of Object.entries(formats)) {
  for (const mark of ["strong", "em"]) {
    const [open, close] = native[mark], plain = "Alpha target.", marked = `Alpha ${open}target${close}.`;
    test(`${format}: ${mark} inserts only its two delimiters`, () => {
      assert.deepEqual(toggle(plain, format, mark).plan, {
        changes: [{ from: 6, to: 6, expected: "", insert: open }, { from: 12, to: 12, expected: "", insert: close }],
        source: marked, caret: 12 + open.length,
      });
    });
    test(`${format}: removing ${mark} deletes only its two delimiters`, () => {
      const end = 12 + open.length;
      assert.deepEqual(toggle(marked, format, mark).plan, {
        changes: [{ from: 6, to: 6 + open.length, expected: open, insert: "" }, { from: end, to: end + close.length, expected: close, insert: "" }],
        source: plain, caret: 12,
      });
    });
    test(`${format}: removing nested ${mark} keeps the other mark and the interior`, () => {
      const source = `Alpha ${native.nested}.`, result = toggle(source, format, mark);
      const other = parseDocument(result.plan.source, format).fields.find(item => item.text === "target");
      assert.deepEqual(other.marks, [mark === "strong" ? "em" : "strong"]);
      assert.equal(result.plan.changes.length, 2);
      deletesOnlyDelimiters(result, source);
    });
  }
  test(`${format}: removing a mark nested in itself deletes both pairs of delimiters`, () => {
    const source = `Alpha ${native.doubled}.`, result = toggle(source, format, "strong");
    assert.equal(result.plan.source, "Alpha target.");
    assert.equal(result.plan.changes.length, 4);
    deletesOnlyDelimiters(result, source);
  });
}
