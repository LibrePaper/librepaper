import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { typstFrontmatter } from "../../web/src/lib/prosemirror/typst-frontmatter.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = (source, format) => schema.nodeFromJSON(parse(source, format));

function titleText(doc) {
  const node = doc.child(0);
  assert.equal(node.type.name, "metadata_title");
  assert.equal(node.childCount, 1);
  return node.firstChild;
}

function changeTitle(source, format, replacement) {
  const doc = docFor(source, format);
  let found = null;
  doc.descendants((node, pos, parent) => {
    if (!found && node.isText && parent.type.name === "metadata_title") found = { from: pos, to: pos + node.nodeSize };
  });
  assert.ok(found, "metadata title text is directly editable");
  const map = createPositionMap(doc, source, format);
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.insertText(replacement, found.from, found.to);
  const result = planTransaction({ before: state, after: state.apply(transaction), source, format, map, transactions: [transaction] });
  return result.source;
}

function changeTitleAtom(source, replacement) {
  const doc = docFor(source, "markdown");
  let found = null;
  doc.descendants((node, pos, parent) => {
    if (!found && node.type.name === "raw_inline" && parent.type.name === "metadata_title") found = { node, pos };
  });
  assert.ok(found, "metadata title inline object is directly editable");
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.setNodeMarkup(found.pos, undefined, { ...found.node.attrs, value: replacement });
  const result = planTransaction({
    before: state, after: state.apply(transaction), source, format: "markdown",
    map: createPositionMap(doc, source, "markdown"), transactions: [transaction],
  });
  assert.equal(result.reason, undefined);
  return result.source;
}

function editMetadataField(source, kind, find, replacement) {
  const doc = docFor(source, "markdown");
  let found = null;
  doc.descendants((node, pos, parent) => {
    if (!found && node.isText && parent.type.name === "metadata_field" && parent.attrs.kind === kind) {
      const index = node.text.indexOf(find);
      if (index >= 0) found = { from: pos + index, to: pos + index + find.length };
    }
  });
  assert.ok(found, `metadata ${kind} text is directly editable`);
  const state = EditorState.create({ schema, doc });
  const transaction = state.tr.insertText(replacement, found.from, found.to);
  const result = planTransaction({
    before: state, after: state.apply(transaction), source, format: "markdown",
    map: createPositionMap(doc, source, "markdown"), transactions: [transaction],
  });
  assert.equal(result.reason, undefined);
  return result.source;
}

test("Quarto YAML titles are editable while quotes, comments, and metadata bytes stay intact", () => {
  const source = '---\ntitle: "Quarterly Report" # keep this note\nauthor: Ada\n---\n\nIntroduction.\n';
  const doc = docFor(source, "quarto");
  assert.equal(titleText(doc).text, "Quarterly Report");
  assert.equal(serialize(doc.toJSON(), "quarto"), source);
  assert.equal(changeTitle(source, "quarto", "Annual Report"), source.replace("Quarterly Report", "Annual Report"));
});

test("simple LaTeX and Typst metadata titles appear once and update in their native wrappers", () => {
  const latex = String.raw`\documentclass{article}
\title[Short]{A Simple Title}
\begin{document}
Body text.
\end{document}`;
  const latexDoc = docFor(latex, "latex");
  assert.equal(titleText(latexDoc).text, "A Simple Title");
  assert.equal(serialize(latexDoc.toJSON(), "latex"), latex);
  assert.equal(changeTitle(latex, "latex", "Edited Title"), latex.replace("A Simple Title", "Edited Title"));

  const typst = '#set document(title: "Typst Report", author: "Ada")\n\n= Body heading\n\nBody text.\n';
  const typstDoc = docFor(typst, "typst");
  assert.equal(titleText(typstDoc).text, "Typst Report");
  assert.equal(serialize(typstDoc.toJSON(), "typst"), typst);
  assert.equal(changeTitle(typst, "typst", "Revised Report"), typst.replace("Typst Report", "Revised Report"));
});

test("matching body heading prevents a duplicate metadata title header", () => {
  const source = '---\ntitle: "Same Title"\n---\n\n# Same Title\n\nBody.\n';
  const doc = docFor(source, "markdown");
  assert.equal(doc.child(0).type.name, "heading");
  assert.ok(!doc.content.content.some(block => block.type.name === "metadata_title"));
  assert.equal(serialize(doc.toJSON(), "markdown"), source);
});

test("editing an inline code object in a Markdown title preserves its YAML wrapper", () => {
  const source = '---\ntitle: "A *styled* title with `code`"\n---\n\nBody.\n';
  assert.equal(changeTitleAtom(source, "`term`"), source.replace("`code`", "`term`"));
});

test("a literal Markdown subtitle remains editable across its native line break", () => {
  const source = '---\ntitle: Report\nsubtitle: |\n  A literal subtitle\n  with a kept line break\n---\n\nBody.\n';
  const updated = editMetadataField(source, "subtitle", "kept", "retained");
  assert.equal(updated, source.replace("kept line break", "retained line break"));
  assert.ok(updated.includes("subtitle: |\n  A literal subtitle\n  with a retained line break"));
});

test("metadata title detection supports literal blocks and declines unsupported YAML forms", () => {
  const commentsOnly = '# title: "Not a title"\n\nBody.\n';
  const commentedLatex = String.raw`\documentclass{article}
% \title{Not a title}
\begin{document}
Body.
\end{document}`;
  const csharp = '---\ntitle: C# Project\n---\n\nBody.\n';
  const literal = '---\ntitle: |\n  Multi-line title\n---\n\nBody.\n';
  const complex = '---\ntitle: |\n  First paragraph\n\n  Second paragraph\n---\n\nBody.\n';
  assert.ok(!docFor(commentsOnly, "markdown").content.content.some(block => block.type.name === "metadata_title"));
  assert.ok(!docFor(commentedLatex, "latex").content.content.some(block => block.type.name === "metadata_title"));
  assert.equal(titleText(docFor(csharp, "quarto")).text, "C# Project");
  assert.equal(titleText(docFor(literal, "markdown")).text, "Multi-line title");
  assert.equal(serialize(docFor(literal, "markdown").toJSON(), "markdown"), literal);
  assert.equal(changeTitle(literal, "markdown", "Revised title"), literal.replace("Multi-line title", "Revised title"));
  assert.ok(!docFor(complex, "markdown").content.content.some(block => block.type.name === "metadata_title"));
});

test("Typst title mapping rejects nested, commented, quoted, duplicate, and computed arguments", () => {
  const cases = [
    '#set document(author: f(name: "Ada", title: "nested", age: 20))\n',
    '#set document(// title: "comment"\nauthor: "Ada")\n',
    '#set document(title: "one", title: "two")\n',
    '#set document(title: make-title())\n',
  ];
  for (const source of cases) assert.ok(!docFor(`${source}\nBody.\n`, "typst").content.content.some(block => block.type.name === "metadata_title"), source);
});

test("the article arkheion show wrapper exposes and edits its literal title", () => {
  const source = readFileSync(new URL("../../web/src/templates/article/typst/main.typ", import.meta.url), "utf8");
  const doc = docFor(source, "typst");
  assert.equal(titleText(doc).text, "{{title}}");
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const changed = changeTitle(source, "typst", "A revised study title");
  assert.equal(changed, source.replace('title: "{{title}}"', 'title: "A revised study title"'));
  const authors = typstFrontmatter(source).filter(field => field.kind === "author");
  assert.equal(authors.length, 1);
  assert.equal(authors[0].value, "{{author}}");
  assert.equal(source.slice(authors[0].from, authors[0].to), "{{author}}");
});

test("Typst title edits leave nested arguments and quoted strings intact", () => {
  const source = '#set document(author: f(name: "Ada", title: "nested", note: "x, y"), title: "Actual")\n\nBody.\n';
  assert.equal(changeTitle(source, "typst", "Updated"), source.replace("Actual", "Updated"));
});

test("Typst title and author metadata map escaped quotes and backslashes", () => {
  const source = '#set document(title: "A \\\"quoted\\\" title \\\\ path", author: "Ada \\\"A\\\" Writer")\n\nBody.\n';
  const doc = docFor(source, "typst");
  assert.equal(titleText(doc).text, 'A "quoted" title \\ path');
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.equal(changeTitle(source, "typst", 'A "new" title \\ path'), source.replace('A \\\"quoted\\\" title \\\\ path', 'A \\\"new\\\" title \\\\ path'));
  const wrapper = '#show: article.with(authors: ((name: "Ada \\"A\\" Writer",),))';
  const author = typstFrontmatter(wrapper).find(field => field.kind === "author");
  assert.equal(author.value, 'Ada "A" Writer');
  assert.equal(wrapper.slice(author.from, author.to), 'Ada \\\"A\\\" Writer');
});

for (const [format, quote] of [["markdown", '"'], ["quarto", "'"]]) {
  test(`${format}: title mark step and subsequent typing preserve quoted CRLF metadata`, () => {
    const source = `---\r\ntitle: ${quote}Quarterly Report${quote} # retained title comment\r\nsubtitle: Unchanged subtitle\r\nauthor: Ada\r\n---\r\n\r\nQuarterly Report remains in the body.\r\n`;
    const doc = docFor(source, format);
    let from = null;
    doc.descendants((node, position, parent) => {
      if (node.isText && parent.type.name === "metadata_title") from = position + node.text.indexOf("Report");
    });
    assert.equal(Number.isInteger(from), true);
    const before = EditorState.create({ schema, doc });
    const transaction = before.tr.addMark(from, from + "Report".length, schema.marks.strong.create());
    const plan = planTransaction({ before, after: before.apply(transaction), source, format,
      map: createPositionMap(doc, source, format), transactions: [transaction] });
    const native = source.indexOf("Report");
    assert.equal(plan.reason, undefined);
    assert.deepEqual(plan.changes, [{ from: native, to: native + 6, expected: "Report", insert: "**Report**" }]);
    const expected = source.slice(0, native) + "**Report**" + source.slice(native + 6);
    assert.equal(plan.source, expected, "only the selected title spelling changes");
    const fresh = docFor(expected, format);
    assert.equal(serialize(fresh.toJSON(), format), expected);
    let caret = null;
    fresh.descendants((node, position, parent) => {
      if (node.isText && parent.type.name === "metadata_title" && node.text === "Report") {
        assert.equal(node.marks.some(mark => mark.type.name === "strong"), true);
        caret = position + 3;
      }
    });
    assert.equal(Number.isInteger(caret), true);
    const nextBefore = EditorState.create({ schema, doc: fresh });
    const typed = nextBefore.tr.insertText("X", caret);
    const next = planTransaction({ before: nextBefore, after: nextBefore.apply(typed), source: expected, format,
      map: createPositionMap(fresh, expected, format), transactions: [typed] });
    const insertion = expected.indexOf("Report") + 3;
    assert.equal(next.reason, undefined);
    assert.deepEqual(next.changes, [{ from: insertion, to: insertion, expected: "", insert: "X" }]);
    const final = expected.slice(0, insertion) + "X" + expected.slice(insertion);
    assert.equal(next.source, final, "typing retains quotes, comments, sibling fields, body and CRLF");
    assert.equal(serialize(docFor(final, format).toJSON(), format), final);
  });
}
