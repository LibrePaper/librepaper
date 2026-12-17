import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = (source, format) => schema.nodeFromJSON(parse(source, format));

function textRange(doc, text, occurrence = 0) {
  let found = null;
  let seen = 0;
  doc.descendants((node, pos) => {
    if (found || !node.isText) return;
    let offset = -1;
    let from = 0;
    while ((offset = node.text.indexOf(text, from)) !== -1) {
      if (seen++ === occurrence) {
        found = { from: pos + offset, to: pos + offset + text.length };
        return;
      }
      from = offset + Math.max(text.length, 1);
    }
  });
  assert.ok(found, `missing editable text ${JSON.stringify(text)} occurrence ${occurrence}`);
  return found;
}

function plannedSource(source, format, buildTransaction) {
  const doc = docFor(source, format);
  const before = EditorState.create({ schema, doc });
  const transaction = buildTransaction(before, doc);
  const after = before.apply(transaction);
  const result = planTransaction({
    before,
    after,
    source,
    format,
    map: createPositionMap(doc, source, format),
    transactions: [transaction],
  });
  assert.equal(typeof result.reason, "undefined", `${format}: planner rejected authorized inline edit: ${result.reason}`);
  return result.source;
}

function editText(source, format, target, occurrence, replacement) {
  return plannedSource(source, format, (state, doc) => {
    const range = textRange(doc, target, occurrence);
    return state.tr.insertText(replacement, range.from, range.to);
  });
}

function editInlineObject(source, format, value, replacement) {
  return plannedSource(source, format, (state, doc) => {
    let found = null;
    doc.descendants((node, pos) => {
      if (!found && node.type.name === "raw_inline" && node.attrs.value === value) found = { node, pos };
    });
    assert.ok(found, `${format}: missing inline object ${JSON.stringify(value)}`);
    return state.tr.setNodeMarkup(found.pos, undefined, { ...found.node.attrs, value: replacement });
  });
}

test("prose on both sides of LaTeX and Typst unknown inline objects stays exactly editable", () => {
  const latex = String.raw`\begin{document}
same \custom[wide]{outer {nested}} middle \other{kept} same
\end{document}`;
  assert.equal(editText(latex, "latex", "same", 0, "first"), latex.replace("same", "first"));
  assert.equal(editText(latex, "latex", "same", 1, "last"), latex.replace(/same(?!.*same)/, "last"));
  assert.equal(editInlineObject(latex, "latex", String.raw`\custom[wide]{outer {nested}}`, String.raw`\custom[wide]{revised {nested}}`),
    latex.replace(String.raw`\custom[wide]{outer {nested}}`, String.raw`\custom[wide]{revised {nested}}`));

  const typst = String.raw`same #mystery(outer([nested])) middle #other[kept] same`;
  assert.equal(editText(typst, "typst", "same", 0, "first"), typst.replace("same", "first"));
  assert.equal(editText(typst, "typst", "same", 1, "last"), typst.replace(/same(?!.*same)/, "last"));
  assert.equal(editInlineObject(typst, "typst", "#mystery(outer([nested]))", "#mystery(outer([revised]))"),
    typst.replace("#mystery(outer([nested]))", "#mystery(outer([revised]))"));
});

test("Markdown link and code atoms keep exact spelling when either neighboring span changes", () => {
  const source = "same [visible label](https://example.org/a_(b)) `code *literal*` middle [second](target) same";
  const expectedFirst = source.replace("same", "first");
  assert.equal(editText(source, "markdown", "same", 0, "first"), expectedFirst);
  const expectedLast = source.replace(/same(?!.*same)/, "last");
  assert.equal(editText(source, "markdown", "same", 1, "last"), expectedLast);
  assert.equal(editText(source, "markdown", "middle", 0, "between"), source.replace("middle", "between"));
});

test("adjacent Quarto shortcodes preserve both prose boundaries and object spelling", () => {
  const source = "Before {{< var dose >}}{{% include details.qmd %}} after.";
  assert.equal(editText(source, "quarto", "Before", 0, "Earlier"), source.replace("Before", "Earlier"));
  assert.equal(editText(source, "quarto", "after", 0, "later"), source.replace("after", "later"));
  assert.equal(editInlineObject(source, "quarto", "{{< var dose >}}", "{{< var amount >}}"),
    source.replace("{{< var dose >}}", "{{< var amount >}}"));
});

test("escaped delimiters and hidden comments remain exact around repeated prose edits", () => {
  const cases = [
    ["latex", String.raw`\begin{document}
same \% literal % hidden note
same
\end{document}`],
    ["typst", "same \\// literal // hidden note\nsame"],
    ["markdown", "same \\<!-- literal <!-- hidden note -->\nsame"],
    ["quarto", "same \\<!-- literal <!-- hidden note -->\nsame"],
  ];
  for (const [format, source] of cases) {
    const expected = source.replace("same", "first").replace(/same(?!.*same)/, "last");
    const once = editText(source, format, "same", 0, "first");
    assert.equal(once, source.replace("same", "first"), `${format}: first repeated target changes independently`);
    const twice = editText(once, format, "same", 0, "last");
    assert.equal(twice, expected, `${format}: later target edit preserves escaped delimiter and comment bytes`);
  }
});
