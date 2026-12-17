import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const prose = "Repeated word stays.";
const marked = {
  latex: String.raw`\textbf{Repeated word stays.}`,
  typst: "*Repeated word stays.*",
  markdown: "**Repeated word stays.**",
  quarto: "**Repeated word stays.**",
};
const comments = {
  latex: "% Hidden comment stays exactly.",
  typst: "// Hidden comment stays exactly.",
  markdown: "<!-- Hidden comment stays exactly. -->",
  quarto: "<!-- Hidden comment stays exactly. -->",
};
function fixture(format, kind) {
  const text = marked[format];
  let body;
  if (kind === "container") {
    body = format === "latex" ? `\\begin{theorem}[Kept title]\\label{thm:kept}\n${text}\n\n${text}\n\\end{theorem}`
      : format === "typst" ? `#quote(block: true)[\n${text}\n\n${text}\n]`
        : format === "quarto" ? `::: {#thm-kept}\n\n${text}\n\n${text}\n\n:::`
          : `> ${text}\n>\n> ${text}`;
  } else {
    body = format === "latex" ? `\\begin{tabular}{ll}\n${text}&${text}\\\\\n\\end{tabular}`
      : format === "typst" ? `#table(columns: 2, [${text}], [${text}])`
        : `|${text}|${text}|\n|---|---|\n|Other|Value|`;
  }
  const source = `Before stays.\n\n${comments[format]}\n\n${body}\n\n${comments[format]}\n\nAfter stays.\n`;
  return format === "latex" ? `\\documentclass{article}\n\\begin{document}\n${source}\\end{document}\n` : source;
}
function snapshot(source, format) {
  const doc = schema.nodeFromJSON(parse(source, format));
  assert.equal(serialize(doc.toJSON(), format), source, "native source roundtrips exactly");
  return { doc, map: createPositionMap(doc, source, format), state: EditorState.create({ schema, doc }) };
}
function assertPlan(plan, source, expected) {
  assert.equal(plan.reason, undefined, "native edit is accepted");
  assert.equal(plan.changes.length > 0, true, "edit produces actual guarded source changes");
  let written = source;
  for (const change of [...plan.changes].sort((a, b) => b.from - a.from)) {
    assert.equal(Number.isInteger(change.from) && Number.isInteger(change.to), true);
    assert.equal(change.from >= 0 && change.to >= change.from && change.to <= source.length, true);
    assert.equal(source.slice(change.from, change.to), change.expected, "guard matches original bytes");
    written = written.slice(0, change.from) + change.insert + written.slice(change.to);
  }
  assert.equal(written, expected, "applying guarded edits changes only the intended native text");
  assert.equal(plan.source, expected, "source preserves wrappers, comments, whitespace and the first repeated instance");
}

for (const format of ["latex", "typst", "markdown", "quarto"]) {
  for (const kind of ["container", "table cell"]) {
    for (const eol of ["\n", "\r\n"]) {
      test(`${format} ${kind}: ReplaceText paths agree ${eol.length === 2 ? "CRLF" : "LF"}`, () => {
        const source = fixture(format, kind).replaceAll("\n", eol);
        const second = source.indexOf(prose, source.indexOf(prose) + prose.length);
        assert.equal(second >= 0, true);
        const native = second + "Repeated wo".length;
        const expected = source.slice(0, native) + "xy" + source.slice(native);
        const { doc, map } = snapshot(source, format);
        const occurrences = [];
        doc.descendants((node, pos) => {
          if (node.isText && node.text === prose) {
            assert.equal(node.marks.some(mark => mark.type.name === "strong"), true, "target prose is actually marked");
            occurrences.push(pos + "Repeated wo".length);
          }
        });
        assert.equal(occurrences.length, 2, "both independently repeated targets are editable");
        const visual = occurrences[1];
        const before = EditorState.create({ schema, doc, selection: TextSelection.create(doc, visual) });
        assert.equal(map.toVisual(native, 1), visual);
        assert.equal(map.toSource(visual, 1), native);
        for (const mode of ["single step", "no-step diff", "two-step batch"]) {
          const first = before.tr.insertText(mode === "two-step batch" ? "x" : "xy", visual);
          const middle = before.apply(first);
          const secondStep = mode === "two-step batch" ? middle.tr.insertText("y", visual + 1) : null;
          const after = secondStep ? middle.apply(secondStep) : middle;
          const transactions = mode === "no-step diff" ? [] : secondStep ? [first, secondStep] : [first];
          assert.equal(after.selection.from, visual + 2, `${mode}: actual transaction caret follows inserted text`);
          assert.equal(after.selection.to, visual + 2);
          const plan = planTransaction({ before, after, source, format, map, transactions });
          assertPlan(plan, source, expected);
          const fresh = snapshot(expected, format);
          const caret = native + 2;
          const freshVisual = fresh.map.toVisualCaret(caret, 1);
          assert.equal(freshVisual, visual + 2, `${mode}: reparsed caret retains its visual position`);
          assert.equal(fresh.map.toSource(freshVisual, 1), caret, `${mode}: reparsed caret owns exact native boundary`);
          const follow = fresh.state.tr.insertText("z", freshVisual);
          const followPlan = planTransaction({ before: fresh.state, after: fresh.state.apply(follow),
            source: expected, format, map: fresh.map, transactions: [follow] });
          const final = expected.slice(0, caret) + "z" + expected.slice(caret);
          assertPlan(followPlan, expected, final);
          const finalSnapshot = snapshot(final, format);
          assert.equal(finalSnapshot.map.toSource(finalSnapshot.map.toVisualCaret(caret + 1, 1), 1), caret + 1);
        }
      });
    }
  }
}
