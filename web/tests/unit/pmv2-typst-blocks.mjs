import assert from "node:assert/strict";
import { test } from "node:test";
import { typstHasTemplate, typstRenderable, typstSetupPrefix } from "../../src/lib/prosemirror-v2/typst-blocks.js";

const object = (source, extra = {}) => ({ source, format: "typst", inline: false, presentation: null, ...extra });

test("the setup prefix collects imports, lets, sets and shows in order", () => {
  const source = [
    '#import "@preview/note:1.0.0": note',
    "#let question(body) = block(body)",
    "#set text(size: 11pt)",
    "#show heading: set text(blue)",
    "",
    "Some prose.",
    "",
    "#question[Why?]",
    "",
  ].join("\n");
  assert.equal(
    typstSetupPrefix(source),
    [
      '#import "@preview/note:1.0.0": note',
      "#let question(body) = block(body)",
      "#set text(size: 11pt)",
      "#show heading: set text(blue)",
      "",
    ].join("\n"),
  );
});

test("includes are never replayed", () => {
  const source = '#include "chapter.typ"\n#set page(width: 10cm)\n\nText.\n';
  assert.equal(typstSetupPrefix(source), "#set page(width: 10cm)\n");
});

test("a block only inherits setup rules that precede it", () => {
  const source = "#let greet() = [One]\n\n#greet()\n\n#let greet() = [Two]\n\n#greet()";
  const firstCall = source.indexOf("#greet()");
  const secondCall = source.lastIndexOf("#greet()");
  assert.equal(typstSetupPrefix(source, null, firstCall), "#let greet() = [One]\n");
  assert.equal(typstSetupPrefix(source, null, secondCall), "#let greet() = [One]\n#let greet() = [Two]\n");
  assert.equal(typstSetupPrefix(source), "#let greet() = [One]\n#let greet() = [Two]\n");
});

test("a document without setup rules has an empty prefix", () => {
  assert.equal(typstSetupPrefix("Just text.\n\n= Heading\n"), "");
});

test("a whole-document template show rule is detected and the other shows are not", () => {
  const template = '#show: article.with(title: "A")\n';
  assert.equal(typstHasTemplate(template), true);
  assert.equal(typstHasTemplate(typstSetupPrefix("#show: article.with(title: \"A\")\n\nBody.\n")), true);
  assert.equal(typstHasTemplate("#show heading: set text(blue)\n"), false);
  assert.equal(typstHasTemplate(""), false);
});

test("function calls at block level are drawn", () => {
  assert.equal(typstRenderable(object("#question[What is 2 + 2?]")), true);
  assert.equal(typstRenderable(object("#example[\n  Multi-line\n]")), true);
  assert.equal(typstRenderable(object('#figure(image("a.png"), caption: [A])')), true);
  assert.equal(typstRenderable(object("#note [Spaced body]")), true);
  assert.equal(typstRenderable(object("#mod.definition(\"Term\")[Body]")), true);
  assert.equal(typstRenderable(object("#tpl.with(color: red)")), true);
});

test("setup rules, bibliography, includes, code, math, inline and annotated objects stay source", () => {
  assert.equal(typstRenderable(object("#set text(size: 11pt)")), false);
  assert.equal(typstRenderable(object("#show: article.with(title: \"A\")")), false);
  assert.equal(typstRenderable(object("#let f(x) = x")), false);
  assert.equal(typstRenderable(object('#import "lib.typ": *')), false);
  assert.equal(typstRenderable(object('#include "a.typ"')), false);
  assert.equal(typstRenderable(object('#bibliography("refs.bib")')), false);
  assert.equal(typstRenderable(object("```python\nprint(1)\n```")), false);
  assert.equal(typstRenderable(object("$ x^2 $")), false);
  assert.equal(typstRenderable(object("#question[x]", { inline: true })), false);
  assert.equal(typstRenderable(object("#question[x]", { presentation: "preamble" })), false);
  assert.equal(typstRenderable(object("#question[x]", { format: "latex" })), false);
  assert.equal(typstRenderable(object("plain text")), false);
  assert.equal(typstRenderable(object("#(1 + 2)")), false);
});
