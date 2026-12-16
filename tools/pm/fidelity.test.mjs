import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { undo, redo, history } from "prosemirror-history";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";

const root = new URL("../../", import.meta.url);
const schema = new Schema({nodes: nodeSpecs, marks: markSpecs});
const fixtures = [
  ["LaTeX tutorial", "docs/examples/tutorial-latex/librepaper.tex", "latex"],
  ["LaTeX template", "web/src/templates/article/latex/main.tex", "latex"],
  ["LaTeX paper corpus", "tools/test/latex/corpus/paper/main.tex", "latex"],
  ["Typst tutorial", "docs/examples/tutorial-typst/librepaper.typ", "typst"],
  ["Typst template", "web/src/templates/article/typst/main.typ", "typst"],
  ["Typst book corpus", "web/src/templates/book/typst/chapters/01-introduction.typ", "typst"],
];

test("real project files preserve bytes until a supported edit", async t => {
 for (const [name,path,format] of fixtures) {
  await t.test(name, async () => {
   const source=await readFile(new URL(path, root),"utf8");
   const doc=schema.nodeFromJSON(parse(source,format));
   assert.equal(serialize(doc.toJSON(),format),source);
   doc.check();
  });
 }
});

function edit(doc, needle, replacement) {
  let start;
  doc.descendants((n, pos) => {
    if (n.isText && n.text.includes(needle)) start = pos + n.text.indexOf(needle);
  });
  assert.notEqual(start, undefined, needle);
  const state = EditorState.create({doc, plugins: [history()]});
  return state.apply(state.tr.insertText(replacement, start, start + needle.length));
}

test("native wrappers, hard wraps, labels, comments and CRLF survive editing", () => {
  for (const [format, source] of [
    ["latex", "\\section*[Short]{Original}\\label{stable}\r\nBody.\r\n\r\n"],
    ["latex", "A hard-wrapped \\textit{Original\r\nphrase} stays intact. % note\r\n\r\nNext.\r\n"],
    ["typst", "=   Original\n\nBody."],
    ["typst", "A #strong[Original] phrase. // comment\n\nNext."],
  ]) {
    const doc = schema.nodeFromJSON(parse(source, format));
    const after = edit(doc, "Original", "Updated");
    assert.equal(serialize(after.doc.toJSON(), format), source.replace("Original", "Updated"));
  }
});

test("legacy LaTeX font groups remain visual marks with original spelling", () => {
  for (const command of ["bf", "it", "em", "bfseries", "itshape"]) {
    const source = `Before {\\${command}  legacy words} after.`;
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    assert.equal(serialize(doc.toJSON(), "latex"), source);
    const mark = doc.firstChild.child(1).marks[0];
    assert.equal(mark.attrs.sourceOpen, `{\\${command}  `);
    const after = edit(doc, "legacy", "updated");
    assert.equal(serialize(after.doc.toJSON(), "latex"), source.replace("legacy", "updated"));
  }
});

test("nested legacy font groups stay in native source", () => {
  const source = String.raw`Before {\bf outer {\it inner}} after.`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(doc.firstChild.type.name, "raw_block");
  assert.equal(serialize(doc.toJSON(), "latex"), source);
});

test("tutorial phrase edits preserve surrounding native source and undo redo", async () => {
 for (const [path, format] of [
  ["docs/examples/tutorial-latex/librepaper.tex", "latex"],
  ["docs/examples/tutorial-typst/librepaper.typ", "typst"],
 ]) {
  const source = await readFile(new URL(path, root), "utf8");
  const doc = schema.nodeFromJSON(parse(source, format));
  const text = "Source and preview";
  const replacement = "Source and rendered output";
  const expected = source.replace(text, replacement);
  const after = edit(doc, text, replacement);
  assert.equal(serialize(after.doc.toJSON(), format), expected);
  assert.equal(serialize(schema.nodeFromJSON(parse(expected, format)).toJSON(), format), expected);
  let state = after;
  assert(undo(state, tr => { state = state.apply(tr); }));
  assert.equal(serialize(state.doc.toJSON(), format), source);
  assert(redo(state, tr => { state = state.apply(tr); }));
  assert.equal(serialize(state.doc.toJSON(), format), expected);
 }
});

test("custom macro fallback stays between editable paragraphs", () => {
 for (const [source, format, macro, changed] of [
  [String.raw`\begin{document}
First paragraph.
\mycustom{opaque argument}
Second paragraph.
\end{document}`, "latex", "\\mycustom{opaque argument}", "Revised paragraph."],
  ["First paragraph.\n\n#mycustom[opaque argument]\n\nSecond paragraph.", "typst", "#mycustom[opaque argument]", "Revised paragraph."],
 ]) {
  const doc = schema.nodeFromJSON(parse(source, format));
  assert.equal(doc.toJSON().content.filter(n => n.type === "raw_block").length, 1);
  const result = serialize(edit(doc, "First paragraph.", changed).doc.toJSON(), format);
  assert.equal(result, source.replace("First paragraph.", changed));
  assert(result.includes(macro));
  assert.equal(doc.lastChild.type.name, "paragraph");
 }
});

test("unrecognized multiline syntax stays together and editable as source", () => {
  for (const [format, raw] of [
    ["latex", "\\begin{custombox}[wide]\n\\foo{A}\n\n\\section{Nested}\n\\end{custombox}"],
    ["latex", "\\custom{\n  A {nested} argument\n\n  with paragraphs\n}"],
    ["typst", "#duplicate(\n  count: 2,\n)[\n= Nested\n\n#strong[Body]\n]"],
  ]) {
    const source = "Before.\n\n" + raw + "\n\nAfter.";
    const doc = schema.nodeFromJSON(parse(source, format));
    assert.equal(doc.childCount, 3);
    assert.equal(doc.child(1).type.name, "raw_block");
    assert.equal(doc.child(1).attrs.value.trim(), raw);
    assert.equal(serialize(edit(doc, "After", "Next").doc.toJSON(), format), source.replace("After", "Next"));
  }
});

// A unique token gives an expected native offset independent of the parser.
// Each edit starts from the same document so a failure names its exact target.
test("single text insertions in tracked papers change only the intended span", async t => {
  const names = execFileSync("git", ["ls-files", "-z", "*.tex", "*.typ"], {cwd: root, encoding: "utf8"}).split("\0").filter(Boolean);
  let edits = 0, editedFiles = 0;
  for (const file of names) {
    const source = await readFile(new URL(file, root), "utf8");
    const format = file.endsWith(".tex") ? "latex" : "typst";
    const doc = schema.nodeFromJSON(parse(source, format));
    doc.check();
    assert.equal(serialize(doc.toJSON(), format), source, file);
    const state = EditorState.create({doc});
    const start = edits;
    doc.descendants((node, pos) => {
      if (!node.isText) return;
      const token = node.text.match(/[a-zA-Z]{5,}/g)?.find(word =>
        source.includes(word) && source.indexOf(word) === source.lastIndexOf(word));
      if (!token) return;
      const offset = source.indexOf(token) + 2;
      const expected = source.slice(0, offset) + "ZZ" + source.slice(offset);
      const after = state.apply(state.tr.insertText("ZZ", pos + node.text.indexOf(token) + 2));
      assert.equal(serialize(after.doc.toJSON(), format), expected, file + " / " + token);
      edits++;
    });
    if (edits > start) editedFiles++;
  }
  assert(editedFiles > 0);
  t.diagnostic(`${edits} independent insertions across ${editedFiles} of ${names.length} files`);
});

test("article template edits in Introduction and Related work preserve all other source bytes", async t => {
  for (const [format, path, edits, preserved] of [
    ["latex", "web/src/templates/article/latex/main.tex", [
      ["Information theory", "Information science"],
      ["Early treatments of experimental design", "Foundational treatments of experimental design"],
    ], ["\\label{sec:introduction}", "\\label{sec:related}", "\\citep{shannon1948}", "\\citep{rubin1974}", "\\citep{efron1979}", "\\citep{breiman2001}"]],
    ["typst", "web/src/templates/article/typst/main.typ", [
      ["Information theory", "Information science"],
      ["Early treatments of experimental design", "Foundational treatments of experimental design"],
    ], ["<sec-introduction>", "<sec-related>", "@shannon1948", "@rubin1974", "@efron1979", "@breiman2001"]],
  ]) {
    await t.test(format, async () => {
      const source = await readFile(new URL(path, root), "utf8");
      for (const [needle, replacement] of edits) {
        assert(source.includes(needle), `${path}: missing edit target ${needle}`);
        const expected = source.replace(needle, replacement);
        const doc = schema.nodeFromJSON(parse(source, format));
        const after = edit(doc, needle, replacement);
        assert.equal(serialize(after.doc.toJSON(), format), expected, `${path}: editing ${needle} changed other source bytes`);
        for (const syntax of preserved) {
          assert(expected.includes(syntax), `${path}: expected native syntax ${syntax} to survive`);
        }
      }
    });
  }
});
