import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

for (const [format, source] of [
  ["latex", String.raw`\documentclass{article}
\begin{document}
\section{Intro}

Keyboard editable prose here.% desktop hidden note
\textbf{marked text} follows.

\end{document}
`],
  ["typst", "= Intro\n\nKeyboard editable prose here./* desktop hidden note */ *marked text* follows.\n"],
  ["markdown", "# Intro\n\nKeyboard editable prose here.<!-- desktop hidden note --> **marked text** follows.\n"],
  ["quarto", "# Intro\n\nKeyboard editable prose here.<!-- desktop hidden note --> **marked text** follows.\n"],
]) test(`${format}: typing at comment/mark edge and afterward preserves hidden source`, () => {
  const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
  let current = source;
  for (const [needle, typed] of [["here.", "!"], ["here.!", "y"], ["marked text", "x"]]) {
    const doc = schema.nodeFromJSON(parse(current, format));
    const before = EditorState.create({ schema, doc });
    let at;
    doc.descendants((node, pos) => {
      if (node.isText && node.text.includes(needle)) at = pos + node.text.indexOf(needle) + needle.length;
    });
    assert.equal(typeof at, "number");
    const tr = before.tr.insertText(typed, at);
    const plan = planTransaction({ before, after: before.apply(tr), source: current, format,
      map: createPositionMap(doc, current, format), transactions: [tr] });
    assert.equal(plan.reason, undefined);
    const expected = format === "latex" || needle === "marked text"
      ? current.replace(needle, needle + typed)
      : needle === "here."
        ? current.replace(format === "typst" ? "*/" : "-->", ending => ending + typed)
        : current.replace(format === "typst" ? "*/!" : "-->!", ending => ending + typed);
    assert.equal(plan.source, expected);
    current = plan.source;
    if (needle === "marked text") {
      let styled = false;
      const reparsed = schema.nodeFromJSON(parse(current, format));
      reparsed.descendants(node => {
        if (node.isText && node.text.includes("marked textx") && node.marks.some(mark => mark.type.name === "strong")) styled = true;
      });
      assert.equal(styled, true, "the inserted character stays inside the existing bold wrapper");
    }
  }
});

test("LaTeX: explicitly bold typing after a hidden comment belongs inside the wrapper", () => {
  const source = "Plain% note\n\\textbf{bold} text";
  const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const before = EditorState.create({ schema, doc });
  const at = 1 + "Plain".length;
  const tr = before.tr.insert(at, schema.text("X", doc.resolve(at).nodeAfter.marks));
  const plan = planTransaction({ before, after: before.apply(tr), source, format: "latex",
    map: createPositionMap(doc, source, "latex"), transactions: [tr] });
  assert.equal(plan.source, source.replace("{bold}", "{Xbold}"));
});
