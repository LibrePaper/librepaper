// A real conversion with the pinned weavon.wasm: a project with a nested main
// file, a relative image and a bibliography becomes Typst that cites it.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createConverter } from "../../src/lib/pandoc/worker.js";
import { loadOrgSyntaxForTests } from "../helpers/org-syntax.mjs";

// The Org pre-pass reads org.wasm's tree.
await loadOrgSyntaxForTests();
import { typstTree } from "../../src/lib/pandoc/typst.js";
import { orgLatexTree } from "../../src/lib/pandoc/latex.js";

const path = fileURLToPath(new URL("../../wasm/weavon.wasm", import.meta.url));

test("Weavon converts a nested Markdown project to Typst with a bibliography", { timeout: 300000 }, async (t) => {
  if (!existsSync(path)) return t.skip("web/wasm/weavon.wasm missing");
  const converter = await createConverter(readFileSync(path));
  const files = {
    "paper/main.md": "---\nbibliography: ../references.bib\n---\n\nSee @knuth84.\n\n![Pixel](img/pixel.png)\n",
    "paper/img/pixel.png": Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    "references.bib": "@book{knuth84, author = {Knuth, Donald}, title = {The TeXbook}, year = {1984}}\n",
  };
  const options = { from: "markdown", to: "typst", standalone: true, "input-files": ["paper/main.md"], "resource-path": ["paper"] };
  const { output } = await converter.convert(options, files);
  const text = new TextDecoder().decode(output);
  assert.ok(text.includes("#bibliography("), text);
  // A second conversion reuses the module and sees a fresh tree.
  const again = await converter.convert({ ...options, "input-files": ["paper/main.md"] }, files);
  assert.ok(again.output.length > 0);
  await assert.rejects(converter.convert({ ...options, "input-files": ["missing.md"] }, files), /missing\.md/);
});

test("Weavon converts an Org project to Typst with its links and equations resolved", { timeout: 300000 }, async (t) => {
  if (!existsSync(path)) return t.skip("web/wasm/weavon.wasm missing");
  const converter = await createConverter(readFileSync(path));
  const source = [
    "#+TITLE: Paper",
    "#+NAME: fig:one",
    "#+CAPTION: A table",
    "| a | b |",
    "|---+---|",
    "| 1 | 2 |",
    "",
    "* Methods",
    ":PROPERTIES:",
    ":CUSTOM_ID: methods",
    ":END:",
    "",
    "We fit the model, see [[#methods]] and [[#eq:one]].",
    "",
    "\\begin{equation}",
    "\\label{eq:one}",
    "y = \\beta x",
    "\\end{equation}",
    "",
    "As [cite:@fig:one] shows.",
    "",
  ].join("\n");
  const tree = { main: "paper/main.org", texts: { "paper/main.org": source }, assets: {} };
  const out = await typstTree(tree, { from: "org", run: converter.convert });
  const typst = out.texts[out.main];
  assert.ok(typst.includes("@fig:one"), typst);
  assert.ok(typst.includes("@methods"), typst);
  assert.ok(typst.includes("<eq:one>"), typst);
  assert.ok(typst.includes("$ "), typst);
  assert.ok(typst.includes("math.equation(numbering"), typst);
  assert.ok(!typst.includes("#link(<"), typst);
});

test("Weavon converts an Org project to LaTeX with citations, cross-references and the preamble", { timeout: 300000 }, async (t) => {
  if (!existsSync(path)) return t.skip("web/wasm/weavon.wasm missing");
  const converter = await createConverter(readFileSync(path));
  const source = [
    "#+TITLE: Paper",
    "#+LATEX_HEADER: \\newcommand{\\R}{\\mathbb{R}}",
    "#+BIBLIOGRAPHY: refs.bib",
    "#+NAME: fig:one",
    "#+CAPTION: A table",
    "| a | b |",
    "|---+---|",
    "| 1 | 2 |",
    "",
    "* Methods",
    ":PROPERTIES:",
    ":CUSTOM_ID: methods",
    ":END:",
    "",
    "We fit the model, see [[#methods]] and [[fig:one]], citing [cite:@knuth84].",
    "",
    "\\begin{align}",
    "y &= \\beta x",
    "\\end{align}",
    "",
  ].join("\n");
  const bib = "@book{knuth84, author = {Knuth, Donald}, title = {The TeXbook}, year = {1984}}\n";
  const tree = { main: "paper/main.org", texts: { "paper/main.org": source, "paper/refs.bib": bib }, assets: {} };
  const out = await orgLatexTree(tree, { run: converter.convert });
  const tex = out.texts[out.main];
  assert.ok(tex.includes("\\autocite{knuth84}"), tex);
  assert.ok(tex.includes("\\begin{align}"), tex);
  assert.ok(tex.includes("\\autoref{fig:one}"), tex);
  assert.ok(tex.includes("\\addbibresource"), tex);
  assert.ok(tex.includes("\\newcommand{\\R}"), tex);
  assert.ok(tex.includes("\\section{Methods}"), tex);
});

test("Weavon writes a Word file whose nested relative image is read from the project", { timeout: 300000 }, async (t) => {
  if (!existsSync(path)) return t.skip("web/wasm/weavon.wasm missing");
  const converter = await createConverter(readFileSync(path));
  const image = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), (character) => character.charCodeAt(0));
  const files = { "paper/main.md": "# Figure\n\n![Pixel](img/pixel.png)\n", "paper/img/pixel.png": image };
  const { output } = await converter.convert({ from: "markdown", to: "docx", standalone: true, "input-files": ["paper/main.md"], "resource-path": ["paper"] }, files);
  assert.equal(new TextDecoder().decode(output.slice(0, 2)), "PK");
  assert.ok(output.length > image.length, `${output.length} bytes`);
});

test("Weavon rejects a missing input file by name and still converts afterwards", { timeout: 300000 }, async (t) => {
  if (!existsSync(path)) return t.skip("web/wasm/weavon.wasm missing");
  const converter = await createConverter(readFileSync(path));
  const files = { "main.md": "# Hi\n" };
  await assert.rejects(converter.convert({ from: "markdown", to: "typst", "input-files": ["gone/main.md"] }, files), /gone\/main\.md/);
  const { output } = await converter.convert({ from: "markdown", to: "typst", "input-files": ["main.md"] }, files);
  assert.ok(new TextDecoder().decode(output).includes("Hi"));
});
