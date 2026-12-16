import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { safeTextStyle, scanStyleInline } from "../../web/src/lib/prosemirror/styles.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function textWith(source, value, format = "latex") {
  const doc = schema.nodeFromJSON(parse(source, format));
  let result = null;
  doc.descendants(node => {
    if (!result && node.isText && node.text.includes(value)) result = node;
  });
  assert.ok(result, `editable text exists: ${value}`);
  return { doc, node: result };
}

function editText(source, value, replacement) {
  const { doc } = textWith(source, value);
  let from = null;
  doc.descendants((node, pos) => {
    if (from == null && node.isText) {
      const offset = node.text.indexOf(value);
      if (offset >= 0) from = pos + offset;
    }
  });
  assert.notEqual(from, null);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, from, from + value.length);
  const after = before.apply(transaction);
  const result = planTransaction({ before, after, source, format: "latex", map: createPositionMap(doc, source, "latex"), transactions: [transaction] });
  assert.equal(result.reason, undefined);
  return result.source;
}

test("LaTeX ulem and soul underline and strike forms preserve editable text", () => {
  const source = String.raw`\uline{single}, \uuline{double}, \uwave{wavy}, \sout{12}, \xout{13}, \st{the old sentence}, and \ul{key result}.`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  for (const [value, type, open, variant] of [
    ["single", "underline", String.raw`\uline{`, null],
    ["double", "underline", String.raw`\uuline{`, "double"],
    ["wavy", "underline", String.raw`\uwave{`, "wavy"],
    ["12", "strike", String.raw`\sout{`, null],
    ["13", "strike", String.raw`\xout{`, "cross"],
    ["the old sentence", "strike", String.raw`\st{`, null],
    ["key result", "underline", String.raw`\ul{`, null],
  ]) {
    const { node } = textWith(source, value);
    const mark = node.marks.find(item => item.type.name === type);
    assert.ok(mark, value);
    assert.equal(mark.attrs.sourceOpen, open);
    assert.equal(mark.attrs.variant, variant);
  }
  assert.equal(editText(source, "single", "solo"), source.replace("single", "solo"));
  const adjacent = String.raw`\uline{one}\uline{two}`;
  assert.equal(serialize(parse(adjacent, "latex"), "latex"), adjacent);
});

test("textls tracking, nested textnormal and csquotes textquote stay directly editable", () => {
  const source = String.raw`The title is \textbf{bold \textnormal{except here}}. \textls[150]{Results} is spaced. \textquote{rainfall matters}.`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const normal = textWith(source, "except here").node.marks.find(mark => mark.type.name === "normal");
  assert.ok(normal);
  assert.equal(normal.attrs.sourceOpen, String.raw`\textnormal{`);
  const tracked = textWith(source, "Results").node.marks.find(mark => mark.type.name === "text_style");
  assert.ok(tracked);
  assert.equal(tracked.attrs.sourceOpen, String.raw`\textls[150]{`);
  assert.deepEqual(safeTextStyle(tracked.attrs.args), { letterSpacing: "0.15em" });
  assert.ok(textWith(source, "rainfall matters").node.marks.some(mark => mark.type.name === "enquote"));
  assert.equal(editText(source, "except here", "except now"), source.replace("except here", "except now"));
  assert.equal(editText(source, "Results", "Findings"), source.replace("Results", "Findings"));
  assert.equal(editText(source, "rainfall matters", "rainfall counts"), source.replace("rainfall matters", "rainfall counts"));
});

test("unsupported textls options and multiline wrappers stay native", () => {
  assert.equal(scanStyleInline(String.raw`\textls[wide]{Results}`, "latex").length, 0);
  assert.equal(scanStyleInline(String.raw`\textls[150]{Results` + "\n" + "next}", "latex").length, 0);
});
