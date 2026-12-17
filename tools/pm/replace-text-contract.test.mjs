import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";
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

const wrapperSpellings = {
  latex: { outer: [String.raw`\textbf{`, "}"], inner: [String.raw`\emph{`, "}"] },
  typst: { outer: ["*", "*"], inner: ["_", "_"] },
  markdown: { outer: ["**", "**"], inner: ["_", "_"] },
  quarto: { outer: ["**", "**"], inner: ["_", "_"] },
};
function expectedWrapper(at, format, nested) {
  const { outer, inner } = wrapperSpellings[format];
  const parent = { from: at, to: at + outer[0].length + prose.length + outer[1].length +
    (nested ? inner[0].length + inner[1].length : 0), open: outer[0], close: outer[1], parent: null };
  return nested ? { from: at + outer[0].length, to: parent.to - outer[1].length,
    open: inner[0], close: inner[1], parent } : parent;
}
function wrapperFixture(format, nested, eol) {
  const { outer, inner } = wrapperSpellings[format];
  const wrapped = outer[0] + (nested ? inner[0] : "") + prose + (nested ? inner[1] : "") + outer[1];
  const source = `Earlier Beforeword remains.\n\nMiddle context. ${comments[format]}\nContinued middle prose.\n\n${wrapped}\n\n${wrapped}\n\nAfter stays.\n`.replaceAll("\n", eol);
  return { source, wrapped, at: source.lastIndexOf(wrapped) };
}
function secondProse(doc) {
  const positions = [];
  doc.descendants((node, position) => {
    if (node.isText && node.text === prose) positions.push(position);
  });
  assert.equal(positions.length, 2, "two independently repeated marked runs exist");
  return positions[1];
}
function assertEdges(map, visual, at, format, nested) {
  const wrapper = expectedWrapper(at, format, nested);
  const chain = wrapper.parent ? [wrapper.parent, wrapper] : [wrapper];
  const starts = chain.map(item => ({ from: item.from, to: item.from + item.open.length,
    open: item.open, close: item.close, opening: true }));
  const ends = chain.slice().reverse().map(item => ({ from: item.to - item.close.length, to: item.to,
    open: item.open, close: item.close, opening: false }));
  assert.deepEqual(map.wrapperEdges(visual), starts, "opening delimiter tokens are in native order");
  assert.deepEqual(map.wrapperEdges(visual + prose.length), ends, "closing delimiter tokens are in native order");
  assert.deepEqual(map.wrapperEdges(visual + 1), [], "interior text has no delimiter edge");
}
function assertWrapper(map, from, at, format, nested) {
  assertEdges(map, from, at, format, nested);
  assert.deepEqual(map.wrapperAt(from, from + prose.length), expectedWrapper(at, format, nested));
  assert.equal(map.wrapperAt(from + 1, from + prose.length), null, "partial visual extent has no exact wrapper");
  assert.equal(map.wrapperAt(from, from + prose.length - 1), null);
  assert.equal(map.wrapperAt(from, from), null, "collapsed selection does not own a nonempty wrapper");
}

for (const format of ["latex", "typst", "markdown", "quarto"]) {
  for (const nested of [false, true]) {
    for (const eol of ["\n", "\r\n"]) {
      test(`${format}: entire repeated ${nested ? "nested" : "single"} wrapper deletion ${eol.length === 2 ? "CRLF" : "LF"}`, () => {
        const { source, wrapped, at } = wrapperFixture(format, nested, eol);
        const { doc, map } = snapshot(source, format);
        const from = secondProse(doc);
        assertWrapper(map, from, at, format, nested);
        const before = EditorState.create({ schema, doc, selection: TextSelection.create(doc, from, from + prose.length) });
        const transaction = before.tr.deleteSelection();
        const after = before.apply(transaction);
        const expected = source.slice(0, at) + source.slice(at + wrapped.length);
        for (const transactions of [[transaction], []]) {
          const plan = planTransaction({ before, after, source, format, map, transactions });
          assertPlan(plan, source, expected);
          const fresh = snapshot(expected, format);
          assert.equal(fresh.doc.textContent.includes(prose), true, "first repeated run survives");
          assert.equal(expected.includes(comments[format]), true, "hidden comment survives");
        }
      });

      test(`${format}: shifted map retains ${nested ? "nested" : "single"} wrapper ancestry ${eol.length === 2 ? "CRLF" : "LF"}`, () => {
        const { source, at } = wrapperFixture(format, nested, eol);
        let parses = 0, maps = 0;
        const cache = createSnapshotCache({
          parse(value) { parses++; return schema.nodeFromJSON(parse(value, format)); },
          map(doc, value) { maps++; return createPositionMap(doc, value, format); },
        });
        const base = cache.get(source);
        const originalFrom = secondProse(base.doc);
        assertWrapper(base.map, originalFrom, at, format, nested);
        const before = EditorState.create({ schema, doc: base.doc });
        const native = source.indexOf("Beforeword") + 4;
        const position = base.map.toVisual(native, 1);
        assert.equal(Number.isInteger(position), true);
        const transaction = before.tr.insertText("x", position);
        const after = before.apply(transaction);
        const nextSource = source.slice(0, native) + "x" + source.slice(native);
        const plan = { source: nextSource, changes: [{ from: native, to: native, expected: "", insert: "x" }] };
        const advanced = cache.advancePlainWordEdit({ source, plan, beforeDoc: before.doc, afterDoc: after.doc,
          format, transactions: [transaction] });
        assert.equal(advanced !== null, true, "prefix typing must exercise incremental mapping");
        assert.equal(parses, 1);
        assert.equal(maps, 1);
        assertWrapper(advanced.map, originalFrom + 1, at + 1, format, nested);
        const fresh = snapshot(nextSource, format);
        assert.deepEqual(advanced.map.wrapperAt(originalFrom + 1, originalFrom + 1 + prose.length),
          fresh.map.wrapperAt(originalFrom + 1, originalFrom + 1 + prose.length));
        assert.equal(JSON.stringify(advanced.map.spans), JSON.stringify(fresh.map.spans), "hidden comment spans shift exactly");
      });
    }
  }
}

for (const format of ["latex", "typst", "markdown", "quarto"]) {
  for (const side of ["opening", "closing"]) {
    test(`${format}: explicit strong insertion at ${side} formula boundary`, () => {
      const [open, close] = wrapperSpellings[format].outer;
      const style = open + "Alpha" + close;
      const formula = format === "latex" ? String.raw`\(x\)` : "$x$";
      const body = side === "opening" ? formula + style : style + formula;
      const source = `Before stays.\n\nMiddle context. ${comments[format]}\nContinued prose.\n\n${body}\n\nAfter stays.\n`;
      const { doc, map } = snapshot(source, format);
      let position = null, marks = null;
      doc.descendants((node, at) => {
        if (node.isText && node.text === "Alpha") {
          position = at + (side === "closing" ? node.text.length : 0);
          marks = node.marks;
        }
      });
      assert.equal(Number.isInteger(position), true, "styled text adjacent to the formula is editable");
      assert.equal(marks.some(mark => mark.type.name === "strong"), true);
      const native = source.indexOf("Alpha") + (side === "closing" ? "Alpha".length : 0);
      const tokenFrom = side === "opening" ? native - open.length : native;
      assert.deepEqual(map.wrapperEdges(position), [{ from: tokenFrom,
        to: tokenFrom + (side === "opening" ? open.length : close.length),
        open, close, opening: side === "opening" }]);
      const before = EditorState.create({ schema, doc, selection: TextSelection.create(doc, position) });
      // Explicit marks distinguish insertion into the style from insertion into
      // the adjacent formula atom, regardless of the boundary's association.
      const transaction = before.tr.replaceWith(position, position, schema.text("z", marks));
      const after = before.apply(transaction);
      for (const transactions of [[transaction], []]) {
        const plan = planTransaction({ before, after, source, format, map, transactions });
        const expected = source.slice(0, native) + "z" + source.slice(native);
        assertPlan(plan, source, expected);
        const fresh = snapshot(expected, format);
        const styledText = side === "opening" ? "zAlpha" : "Alphaz";
        let caret = null, freshMarks = null;
        fresh.doc.descendants((node, at) => {
          if (node.isText && node.text === styledText) {
            caret = at + (side === "opening" ? 1 : node.text.length);
            freshMarks = node.marks;
          }
        });
        assert.equal(Number.isInteger(caret), true, "reparsed styled target remains editable");
        assert.equal(freshMarks.some(mark => mark.type.name === "strong"), true);
        const followBefore = EditorState.create({ schema, doc: fresh.doc,
          selection: TextSelection.create(fresh.doc, caret) });
        const follow = followBefore.tr.replaceWith(caret, caret, schema.text("q", freshMarks));
        const followPlan = planTransaction({ before: followBefore, after: followBefore.apply(follow),
          source: expected, format, map: fresh.map, transactions: [follow] });
        const final = expected.slice(0, native + 1) + "q" + expected.slice(native + 1);
        assertPlan(followPlan, expected, final);
        snapshot(final, format);
      }
    });
  }
}
