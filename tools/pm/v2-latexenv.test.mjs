import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const fixtures = new Map(JSON.parse(readFileSync(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url), "utf8"))
  .map(fixture => [fixture.id, fixture]));
const parse = source => parseDocument(source, "latex");
const texts = source => parse(source).fields.map(field => field.text).filter(text => text.trim());
const wrap = (name, body, args = "") => `\\begin{${name}}${args}\n${body}\n\\end{${name}}`;
const splice = (source, at, length, text) => source.slice(0, at) + text + source.slice(at + length);
function edit(source, at, length, text) {
  const snapshot = parse(source), field = snapshot.fields.find(field => field.from <= at && field.to >= at + length);
  assert.ok(field, `no field at ${at}: ${source}`);
  return planEdit(snapshot, { kind: "replace", id: field.id, from: at - field.from, to: at - field.from + length, text });
}

const examples = [
  ["latex.paragraphs-lists.flushright-environment", ["Written in March 2026"]],
  ["latex.paragraphs-lists.center-environment", ["Table of results", "Rainfall and yield, 2019"]],
  ["latex.paragraphs-lists.verse-environment", ["Rain falls on the field", "and the maize grows tall."]],
  ["latex.paragraphs-lists.minipage", ["Left column text.", "Right column text."]],
  ["latex.paragraphs-lists.columnbreak", ["First column text.", "Second column text."]],
  ["latex.layout.spacing-environment", ["Quoted passage with one and a half spacing."]],
  ["latex.layout.landscape", ["Wide results table", "Long table content goes here."]],
  ["latex.inline.otherlanguage", ["Bonjour", "paragraphe."]],
  ["latex.graphics.mdframed", ["A framed paragraph of text"]],
  ["latex.graphics.tcolorbox", ["The estimated effect"]],
  ["latex.theorem.definition-env", ["A group is a set", "with an associative operation."]],
  ["latex.theorem.proposition-corollary", ["The set of primes is infinite.", "There are arbitrarily large primes."]],
  ["latex.theorem.newtheorem-starred", ["The hypothesis cannot be dropped."]],
  ["latex.theorem.theorem-unnumbered-declared", ["The map is continuous."]],
  ["latex.theorem.exercise-env", ["Show that", "is irrational."]],
  ["latex.theorem.thmtools-declaretheorem", ["Every bounded monotone sequence converges."]],
];
for (const [id, targets] of examples) for (const newline of ["\n", "\r\n"]) test(`${id}: exact consecutive edits (${newline.length})`, () => {
  const fixture = fixtures.get(id), original = fixture.source.replaceAll("\n", newline);
  for (const field of parse(original).fields) {
    assert.equal(original.slice(field.from, field.to), field.text);
    for (const hidden of fixture.hidden) assert.equal(field.text.includes(hidden), false, hidden);
  }
  for (const target of targets) {
    const at = original.indexOf(target);
    let source = original, length = target.length;
    for (const text of ["Zebra", "Zebra X", "Z"]) {
      const expected = splice(source, at, length, text);
      assert.equal(edit(source, at, length, text)?.source, expected);
      source = expected; length = text.length;
    }
  }
});

test("a restated theorem and lone objects stay one protected object", () => {
  const restated = fixtures.get("latex.theorem.thmtools-restatable").source;
  assert.equal(texts(restated).some(text => text.includes("inequality")), false);
  for (const source of [wrap("center", "  \\includegraphics{a.png}\\\\\n  \\captionof{figure}{Caption.}"), wrap("definition", "\\[ x \\]")]) {
    const { blocks, fields } = parse(source);
    assert.deepEqual(blocks.map(({ kind, from, to }) => ({ kind, from, to })), [{ kind: "opaque", from: 0, to: source.length }]);
    assert.equal(fields.length, 0);
  }
});

for (const name of ["ltgexample", "LTXexample"]) test(`${name}: prose and inline code are editable while blocks and math are protected`, () => {
  const source = wrap(name, "Write \\textbf{bold} prose with \\verb|x_y| code.\n\\begin{verbatim}\nraw \\begin{code}\n\\end{code}\n\\end{verbatim}\n\\[ x \\]\n\\unknown{Secret}");
  assert.deepEqual(texts(source), ["Write ", "bold", " prose with ", "x_y", " code."]);
  const at = source.indexOf("bold");
  assert.equal(edit(source, at, 4, "strong").source, splice(source, at, 4, "strong"));
  assert.deepEqual(texts(wrap(name, "Prose.", "[width=5cm]")), ["Prose."]);
});

test("declared theorems become prose, whatever the declaration form", () => {
  const axiom = wrap("axiom", "Text.");
  for (const declaration of ["\\newtheorem{axiom}{Axiom}", "\\newtheorem{axiom}[theorem]{Axiom}", "\\newtheorem*{axiom}{Axiom}",
    "\\declaretheorem{axiom}", "\\declaretheorem[name={An [odd] Axiom}, style=plain]{axiom}"])
    assert.deepEqual(texts(`${declaration}\n\n${axiom}`), ["Text."], declaration);
  for (const inert of ["", "% \\newtheorem{axiom}{Axiom}", wrap("verbatim", "\\newtheorem{axiom}{Axiom}"),
    wrap("comment", "\\newtheorem{axiom}{Axiom}"), "\\newtheoremstyle{axiom}{}{}{}{}{}{}{}{}"])
    assert.deepEqual(texts(`${inert}\n\n${axiom}`), [], inert);
  const literalDeclaration = String.raw`\newtheorem{axiom}{Axiom}`;
  assert.deepEqual(texts(`\\verb|${literalDeclaration}|\n\n${axiom}`), [literalDeclaration]);
  assert.deepEqual(texts(`% \\begin{verbatim}\n\\newtheorem{axiom}{Axiom}\n\n${axiom}`), ["Text."]);
});

test("a name that the document turns into a code environment is protected", () => {
  for (const command of ["\\lstnewenvironment{example}[1][]{}{}", "\\newtcblisting{example}{}", "\\DefineVerbatimEnvironment{example}{Verbatim}{}"])
    assert.deepEqual(texts(`${command}\n\n${wrap("example", "x <- 1")}`), [], command);
});

test("arguments are skipped, and a wrong shape protects the environment", () => {
  for (const source of [
    wrap("theorem", "Text.", "[Named \\cite[p.~3]{key}]"), wrap("theorem", "Text.", "\n[Named {]} result]"),
    wrap("minipage", "Text.", "[t][3cm][c]{0.5\\textwidth}"), wrap("minipage", "Text.", "[t]% note\n  {0.5\\textwidth}"),
    wrap("multicols", "Text.", "{2}[\\section{Intro}]"), wrap("multicols*", "Text.", "{3}"), wrap("adjustwidth", "Text.", "{1cm}{1cm}"),
  ]) for (const value of [source, source.replaceAll("\n", "\r\n")]) assert.deepEqual(texts(value), ["Text."], value);
  for (const source of [wrap("minipage", "Text."), wrap("multicols", "Text.", "2"), wrap("spacing", "Text.", "{1.5"),
    wrap("adjustwidth", "Text.", "{1cm}"), wrap("remark", "Text.", "[Open")])
    assert.deepEqual(texts(`${source}\n\nAfter.`).filter(text => text !== "After."), [], source);
  assert.deepEqual(texts(wrap("center", "[Note] text.")), ["[Note] text."]);
});

test("code, math, drawings and unknown environments stay protected, also inside prose", () => {
  for (const [name, args = ""] of [["verbatim"], ["lstlisting", "[language=R]"], ["minted", "{r}"], ["Verbatim"], ["comment"], ["filecontents", "{a.tex}"],
    ["tikzpicture"], ["equation"], ["align*"], ["algorithm"], ["algorithmic"], ["mystery"]]) {
    const block = wrap(name, "secret words", args);
    assert.deepEqual(texts(`Before.\n\n${block}\n\nAfter.`), ["Before.", "After."], name);
    assert.deepEqual(texts(wrap("center", `Before.\n\n${block}\n\nAfter.`)), ["Before.", "After."], name);
    // Opened in mid-line, the body would read as ordinary lines.
    assert.deepEqual(texts(`${wrap("center", `See ${block}`)}\n\nAfter.`), ["After."], name);
  }
  assert.deepEqual(texts(wrap("center", "\\small\\begin{tabular}{ll}\na & b \\\\\n\\end{tabular}")), []);
  assert.deepEqual(texts(wrap("center", "\\begin{tabular}{ll}\na & b \\\\\n\\end{tabular}")), ["a", "b"]);
});

test("broken environments are protected up to their own closer", () => {
  assert.deepEqual(texts("Before.\n\n\\begin{center}\nInside."), ["Before."]);
  assert.deepEqual(texts("\\begin{center}\n\\begin{quote}\nInside.\n\\end{center}\n\\end{quote}\n\nAfter."), ["After."]);
  assert.deepEqual(texts(`${wrap("center", "Use \\verb|\\end{center}| here.")}\n\nAfter.`), ["After."]);
});

for (const [name, source] of [["one line", "\\begin{center}Hello there\\end{center}"], ["LF", wrap("remark", "Hello there")],
  ["CRLF", wrap("flushleft", "Hello there").replaceAll("\n", "\r\n")]]) test(`delimiters survive clearing and refilling: ${name}`, () => {
  const at = source.indexOf("Hello there");
  assert.deepEqual(texts(source), ["Hello there"]);
  const cleared = edit(source, at, 11, "");
  assert.equal(cleared.source, splice(source, at, 11, ""));
  const refilled = edit(cleared.source, at, 0, "New");
  assert.equal(refilled.source, splice(source, at, 11, "New"));
  assert.equal(edit(refilled.source, at + 3, 0, " text").source, splice(source, at, 11, "New text"));
});

test("a bracket typed where TeX expects an argument is refused", () => {
  for (const source of [wrap("remark", "Text."), wrap("multicols", "Text.", "{2}"), "\\begin{quote}Text.\\end{quote}"])
    assert.equal(edit(source, source.indexOf("Text."), 0, "["), null, source);
  for (const source of [wrap("remark", "Text.", "[Title]"), wrap("center", "Text."), wrap("quote", "Text.")]) {
    const at = source.indexOf("Text.");
    assert.equal(edit(source, at, 0, "[")?.source, splice(source, at, 0, "["), source);
    assert.equal(edit(source, at + 4, 0, "[1]")?.source, splice(source, at + 4, 0, "[1]"), source);
  }
});
