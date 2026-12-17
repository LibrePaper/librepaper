import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { scanStyleInline, safeTextLang } from "../../web/src/lib/prosemirror/styles.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function edit(source, target, replacement) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  let range = null;
  doc.descendants((node, pos) => {
    if (range || !node.isText) return;
    const at = node.text.indexOf(target);
    if (at >= 0) range = { from: pos + at, to: pos + at + target.length };
  });
  assert.ok(range, `editable LaTeX language text: ${target}`);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText(replacement, range.from, range.to);
  const result = planTransaction({ before, after: before.apply(tr), source, format: "latex",
    map: createPositionMap(doc, source, "latex"), transactions: [tr] });
  assert.equal(result.reason, undefined);
  assert.equal(serialize(parse(result.source, "latex"), "latex"), result.source);
  return result.source;
}

test("otherlanguage environments expose their paragraphs and retain the exact wrapper", () => {
  const source = "\\documentclass{article}\n\\usepackage[english,french]{babel}\n\\begin{document}\n\nBefore stays.\n\n\\begin{otherlanguage}{french}\nBonjour tout le monde. Ceci est un paragraphe.\n\\end{otherlanguage}\n\nAfter stays.\n\n\\end{document}\n";
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const language = doc.content.content.find(node => node.type.name === "container" && node.attrs.environment === "latex-layout-otherlanguage-french");
  assert.ok(language);
  assert.deepEqual(Array.from({ length: language.childCount }, (_, index) => language.child(index).textContent),
    ["Bonjour tout le monde. Ceci est un paragraphe."]);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.equal(edit(source, "paragraphe", "texte"), source.replace("paragraphe", "texte"));
});

test("polyglossia text commands are editable only for declared other languages", () => {
  const source = "\\documentclass{article}\n\\usepackage{polyglossia}\n\\setmainlanguage{english}\n\\setotherlanguage{french}\n\\begin{document}\n\nBefore stays.\n\nThe phrase \\textfrench{Bonjour tout le monde} is in French.\n\nAfter stays.\n\n\\end{document}\n";
  const wrapper = String.raw`\textfrench{Bonjour tout le monde}`;
  const span = scanStyleInline(wrapper, "latex", { latexOtherLanguages: new Set(["french"]) })
    .find(item => item.args === "lang:french");
  assert.ok(span);
  assert.equal(wrapper.slice(span.contentFrom, span.contentTo), "Bonjour tout le monde");
  assert.equal(safeTextLang(span.args), "french");
  assert.equal(scanStyleInline(String.raw`\textfrench{bonjour}`, "latex").length, 0);
  assert.equal(serialize(parse(source, "latex"), "latex"), source);
  assert.equal(edit(source, "Bonjour tout le monde", "Salut tout le monde"), source.replace("Bonjour tout le monde", "Salut tout le monde"));

  const commentedDeclaration = source.replace("\\setotherlanguage{french}", "%\\setotherlanguage{french}");
  const commentedDoc = schema.nodeFromJSON(parse(commentedDeclaration, "latex"));
  let languageMark = false;
  commentedDoc.descendants(node => {
    if (node.isText && node.text.includes("Bonjour")) languageMark ||= node.marks.some(mark => mark.type.name === "text_style");
  });
  assert.equal(languageMark, false);
});
