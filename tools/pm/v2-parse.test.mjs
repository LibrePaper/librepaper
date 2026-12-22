import "./v2-native-core.mjs";
import assert from "node:assert/strict";
import test from "node:test";
const { parseDocument } = await import("../../web/src/lib/compiler-visual/source/parse.js");
const { planEdit } = await import("../../web/src/lib/compiler-visual/source/model.js");

const styled = {
  latex: String.raw`\textbf{Alpha \emph{Beta} tail}`,
  typst: "*Alpha _Beta_ tail*",
  markdown: "**Alpha _Beta_ tail**",
  quarto: "**Alpha _Beta_ tail**",
};
const container = (format, text) => format === "latex" ? `\\begin{theorem}\n${text}\n\\end{theorem}`
  : format === "typst" ? `#block[\n${text}\n]` : `::: {#theorem}\n\n${text}\n\n:::`;
const table = (format, text) => format === "latex" ? `\\begin{tabular}{ll}\n${text}&${text}\\\\\n\\end{tabular}`
  : format === "typst" ? `#table(columns: 2, [${text}], [${text}])` : `|${text}|${text}|\n|---|---|`;
for (const format of Object.keys(styled)) {
  test(`${format}: literal fields retain exact source, nested marks and ordinals`, () => {
    const comment = format === "latex" ? "% Hidden\n" : format === "typst" ? "// Hidden\n" : "<!-- Hidden -->\n";
    const source = comment + container(format, styled[format]) + "\n\n" + table(format, styled[format]);
    const parsed = parseDocument(source, format);
    assert.equal(parsed.source, source);
    assert.equal(parsed.fields.filter(field => field.text === "Beta").length, 3);
    for (const field of parsed.fields) {
      assert.equal(source.slice(field.from, field.to), field.text);
      assert.equal(field.text.includes("Hidden"), false);
      if (field.text === "Beta") assert.deepEqual(field.marks, ["strong", "em"]);
    }
    assert.equal(new Set(parsed.fields.map(field => field.id)).size, parsed.fields.length);
    assert.deepEqual(parseDocument(source, format).fields, parsed.fields);
  });
  test(`${format}: a space and next character remain literal at the same field`, () => {
    let source = "Tail";
    for (const insertion of [" ", "x"]) {
      const parsed = parseDocument(source, format), field = parsed.fields[0];
      assert.equal(field.to, source.length);
      source = source.slice(0, field.to) + insertion + source.slice(field.to);
    }
    assert.equal(parseDocument(source, format).fields[0].text, "Tail x");
    assert.equal(parseDocument("", format).fields[0].text, "");
  });
  test(`${format}: unknown constructs, math and escapes stay protected`, () => {
    const syntax = format === "latex" ? String.raw`\unknown{Secret}` : format === "typst" ? "#unknown([Secret])" : "[Label](destination)";
    const parsed = parseDocument(`Before ${syntax} $Secret$ \\* after.`, format);
    assert.equal(parsed.fields.some(field => /Secret|destination/.test(field.text)), false);
    if (format === "markdown" || format === "quarto") assert.equal(parsed.fields.some(field => field.text === "Label"), true);
  });
}
test("LaTeX document body recurses while preamble stays opaque", () => {
  const parsed = parseDocument("\\documentclass{article}\n\\begin{document}\n\\textbf{Body}\n\\end{document}", "latex");
  assert.equal(parsed.fields.some(field => field.text === "article"), false);
  assert.deepEqual(parsed.fields.find(field => field.text === "Body").marks, ["strong"]);
});
test("marker-only items retain an empty editable field", () => {
  for (const format of ["typst", "markdown", "quarto"]) assert.equal(parseDocument("- ", format).fields[0].text, "");
});
test("malformed and empty tables remain bounded without editable syntax", () => {
  for (const source of ["#table(", "#table(columns: 2, [A]", "#table()"])
    assert.equal(parseDocument(source, "typst").fields.length, 0);
  for (const format of ["markdown", "quarto"]) {
    assert.equal(parseDocument("|\n|---|\n|", format).fields.length, 0);
  }
});
test("unsupported multiline programs remain opaque", () => {
  const latex = parseDocument("\\newcommand{\\secret}{\nHidden program\n}\n\nVisible.", "latex");
  assert.equal(latex.fields.some(field => /Hidden program/.test(field.text)), false);
  assert.equal(latex.fields.some(field => field.text === "Visible."), true);
  const typst = parseDocument('#let secret = {\n"Hidden program"\n}\n\nFollowing.', "typst");
  assert.equal(typst.fields.some(field => field.text.includes("Hidden program")), false);
  assert.equal(typst.fields.some(field => field.text === "Following."), true);
});
for (const format of ["latex", "typst", "markdown", "quarto"]) test(`${format}: headings retain literal text and trailing space`, () => {
  const source = format === "latex" ? "\\section{Heading }" : format === "typst" ? "= Heading " : "# Heading ";
  const parsed = parseDocument(source, format), field = parsed.fields[0];
  assert.equal(field.kind, "heading");
  assert.equal(field.text, "Heading ");
  assert.equal(parsed.blocks[0].from, 0);
  assert.equal(parsed.blocks[0].to, source.length);
});

test("Typst parser retains visible text after bounded preamble", () => {
  const source = `#set document(title: "Hidden title")
#let assumption(title, body) = block[
  #set text(weight: "bold")
  Assumption: #title
  #body
]

= Identification

We study how assignment changes outcomes.`;
  const parsed = parseDocument(source, "typst");
  assert.equal(parsed.fields.some(field => field.kind === "heading" && field.text === "Identification"), true);
  assert.equal(parsed.fields.some(field => field.text.startsWith("We study how assignment")), true);
  assert.equal(parsed.fields.some(field => field.text.includes("Hidden title")), false);
  assert.equal(parsed.fields.some(field => field.text.includes("Assumption: #title")), false);
});
test("quoted delimiters do not end Typst program protection", () => {
  const source = `#let text = {
  "]}"
}

Following.`;
  const parsed = parseDocument(source, "typst");
  assert.equal(parsed.fields.some(field => field.text === "Following."), true);
  assert.equal(parsed.fields.some(field => field.text.includes(']}')), false);
  assert.equal(parseDocument(`#let text = {
Unterminated`, "typst").fields.length, 0);
});
for (const format of ["latex", "typst", "markdown", "quarto"]) test(`${format}: split at paragraph end leaves an editable empty field`, () => {
  for (const newline of ["\n", "\r\n"]) {
    const source = "Tail " + newline.repeat(2), parsed = parseDocument(source, format);
    assert.equal(parsed.fields[0].text, "Tail ");
    assert.equal(parsed.fields.at(-1).text, "");
    const empty = parsed.fields.at(-1), next = source.slice(0, empty.from) + " New " + source.slice(empty.to);
    assert.equal(parseDocument(next, format).fields.at(-1).text, " New ");
  }
});
test("starred LaTeX heading retains exact wrapper", () => {
  const source = String.raw`\section*{Heading }`, parsed = parseDocument(source, "latex");
  assert.equal(parsed.fields[0].text, "Heading ");
  assert.equal(source.slice(parsed.fields[0].from, parsed.fields[0].to), "Heading ");
});
for (const format of ["latex", "typst", "markdown", "quarto"]) test(`${format}: wrapper ownership remains exact through consecutive edits`, () => {
  let source = styled[format];
  for (const word of ["Beta", "New", "Again"]) {
    const field = parseDocument(source, format).fields.find(field => field.text === word);
    assert.equal(Boolean(field), true);
    assert.equal(field.source, source);
    assert.deepEqual(field.extents.map(extent => extent.mark), ["strong", "em"]);
    for (const wrapper of field.extents) {
      assert.equal(wrapper.from <= wrapper.bodyFrom && wrapper.bodyFrom <= field.from, true);
      assert.equal(wrapper.to >= wrapper.bodyTo && wrapper.bodyTo >= field.to, true);
      assert.equal(source.slice(wrapper.from, wrapper.bodyFrom).length > 0, true);
      assert.equal(source.slice(wrapper.bodyTo, wrapper.to).length > 0, true);
    }
    source = source.slice(0, field.from) + (word === "Beta" ? "New" : "Again") + source.slice(field.to);
  }
});
for (const [format, source] of [["latex", String.raw`\textbf{}`], ["typst", "#strong[]"]]) test(`${format}: empty named wrapper owns a literal insertion point`, () => {
  const field = parseDocument(source, format).fields[0];
  assert.equal(field.text, "");
  assert.deepEqual(field.marks, ["strong"]);
  assert.deepEqual(field.extents, [{ mark: "strong", from: 0, to: source.length, bodyFrom: field.from, bodyTo: field.to }]);
  const refilled = source.slice(0, field.from) + "New" + source.slice(field.to);
  assert.equal(parseDocument(refilled, format).fields[0].text, "New");
});
for (const format of ["typst", "markdown", "quarto"]) test(`${format}: malformed or escaped markers do not acquire wrappers`, () => {
  const stars = format === "typst" ? "***Broken***" : "****Broken****";
  for (const source of [stars, "_ spaced _", String.raw`\*Hidden\*`, "word_name_word"]) {
    assert.equal(parseDocument(source, format).fields.some(field => field.extents.some(extent => extent.mark)), false, source);
  }
});
for (const format of ["markdown", "quarto"]) test(`${format}: triple asterisks have independently removable marks`, () => {
  for (const [first, second, remainingSource] of [["em", "strong", "**Word**"], ["strong", "em", "*Word*"]]) {
    const combined = parseDocument("***Word***", format), field = combined.fields[0];
    assert.equal(field.text, "Word");
    assert.deepEqual(field.marks, ["em", "strong"]);
    const firstRemoval = planEdit(combined, { kind: "mark", id: field.id, from: 0, to: 4, mark: first });
    assert.equal(firstRemoval?.source, remainingSource);
    const remaining = parseDocument(firstRemoval.source, format), remainingField = remaining.fields[0];
    assert.deepEqual(remainingField.marks, [second]);
    const secondRemoval = planEdit(remaining, { kind: "mark", id: remainingField.id, from: 0, to: 4, mark: second });
    assert.equal(secondRemoval?.source, "Word");
  }
});
test("LaTeX comment braces do not end named wrappers", () => {
  const source = "Before \\textbf{Alpha % hidden }\nBeta} after.";
  const fields = parseDocument(source, "latex").fields;
  assert.equal(fields.some(field => field.text.includes("hidden")), false);
  assert.equal(fields.some(field => field.extents.some(extent => extent.mark)), false, "a line-bounded parse must not claim a multiline wrapper");
  assert.equal(fields.some(field => field.text.includes("Beta")), true, "literal text after the comment remains accessible");
});

test("source provenance does not duplicate the document in serialized fields", () => {
  const source = "Before **Alpha** after.", parsed = parseDocument(source, "markdown");
  for (const field of parsed.fields) {
    assert.equal(field.source, source);
    assert.equal(Object.keys(field).includes("source"), false);
  }
  assert.equal(JSON.stringify(parsed.fields).includes('"source"'), false);
});
