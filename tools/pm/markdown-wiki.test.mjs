import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { parseLinkAt } from "../../web/src/lib/prosemirror/links.js";
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
for (const format of ["markdown", "quarto"]) {
  for (const native of ["[[https://pandoc.org|Pandoc home]]", "[[Pandoc home|https://pandoc.org]]", "==Pandoc home=="]) {
    test(`${format} preserves native wrappers while editing ${native}`, () => {
      const source = `See ${native} for details.`;
      const doc = schema.nodeFromJSON(parse(source, format));
      assert.equal(doc.textContent, "See Pandoc home for details.");
      assert.equal(serialize(doc.toJSON(), format), source);
      let from = null;
      doc.descendants((node, pos) => { if (node.isText && node.text.includes("Pandoc home")) from = pos + node.text.indexOf("Pandoc home"); });
      assert.equal(Number.isInteger(from), true);
      const before = EditorState.create({ schema, doc });
      const transaction = before.tr.insertText("Pandoc documentation", from, from + "Pandoc home".length);
      const result = planTransaction({ before, after: before.apply(transaction), source, format, map: createPositionMap(doc, source, format), transactions: [transaction] });
      assert.equal(result.reason, undefined);
      assert.equal(result.source, source.replace("Pandoc home", "Pandoc documentation"));
    });
  }
}
test("ambiguous wikilinks stay outside the explicit URL projection", () => {
  for (const source of ["[[one|two]]", "[[https://a.org|https://b.org]]"]) {
    assert.equal(Boolean(parseLinkAt(source, 0, "markdown")), false);
  }
});

test("long equals runs and malformed highlight syntax remain literal", () => {
  for (const source of ["===long===", "====long====", "== leading==", "==trailing ==", "==unclosed", "+:===============+===============:+", "==a=b=="]) {
    const doc = schema.nodeFromJSON(parse(source, "markdown"));
    assert.equal(doc.textContent, source);
    assert.equal(serialize(doc.toJSON(), "markdown"), source);
  }
});

for (const native of ["[[https://pandoc.org|Pandoc home]]", "[[Pandoc home|https://pandoc.org]]"]) {
  for (const punctuation of ["|", "]"]) {
    test(`wikilink label accepts punctuation and a subsequent edit: ${native} ${punctuation}`, () => {
      let source = `See ${native} for details.`;
      const edit = insertion => {
        const doc = schema.nodeFromJSON(parse(source, "markdown"));
        let at = null;
        doc.descendants((node, pos) => {
          if (node.isText && node.text.includes("Pandoc home")) at = pos + node.text.indexOf("Pandoc home") + "Pandoc home".length;
        });
        assert.equal(Number.isInteger(at), true);
        const before = EditorState.create({ schema, doc });
        const transaction = before.tr.insertText(insertion, at);
        const plan = planTransaction({ before, after: before.apply(transaction), source, format: "markdown", map: createPositionMap(doc, source, "markdown"), transactions: [transaction] });
        assert.equal(plan.reason, undefined);
        source = plan.source;
        return schema.nodeFromJSON(parse(source, "markdown"));
      };
      assert.equal(edit(punctuation).textContent, `See Pandoc home${punctuation} for details.`);
      assert.equal(edit("!").textContent, `See Pandoc home!${punctuation} for details.`);
      assert.equal(source, `See ${native.replace("Pandoc home", `Pandoc home!\\${punctuation}`)} for details.`);
    });
  }
}

test("both native wrapper serializers encode decoded wikilink punctuation once", () => {
  for (const native of ["[[https://pandoc.org|Label]]", "[[Label|https://pandoc.org]]"]) {
    for (const ordered of [false, true]) {
      const json = parse(`See ${native}.`, "markdown");
      const label = json.content[0].content.find(node => node.type === "text" && node.text === "Label");
      assert.equal(Boolean(label), true);
      label.text = "A|B]C\\D";
      if (ordered) label.marks[0].attrs.sourceOrder = 0;
      const source = serialize(json, "markdown");
      assert.equal(source, `See ${native.replace("Label", "A\\|B\\]C\\\\D")}.`);
      assert.equal(schema.nodeFromJSON(parse(source, "markdown")).textContent, "See A|B]C\\D.");
    }
  }
});
