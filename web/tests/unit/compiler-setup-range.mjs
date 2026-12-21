import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupRange } from "../../src/lib/compiler-visual/setup-range.js";
import { loadTypstSyntax } from "../../src/lib/typst-language/module.js";

test("LaTeX setup range ends at the real document environment", () => {
  const source = "% \\begin{document}\n\\documentclass{article}\n\\begin{document}\nBody\n";
  assert.deepEqual(setupRange("latex", source), { from: 0, to: source.lastIndexOf("\\begin{document}") - 1 });
});
test("LaTeX comments do not become the document marker", () => {
  const source = "\\documentclass{article}\n% \\begin{document}\n\\usepackage{x}\n\\begin { document }\nBody";
  assert.deepEqual(setupRange("latex", source), { from: 0, to: source.indexOf("\\begin { document }") - 1 });
});
test("LaTeX chapter text without a document environment has no setup range", () => assert.equal(setupRange("latex", "\\chapter{Included}\nText\n"), null));
await loadTypstSyntax(readFileSync(new URL("../../wasm/typst-syntax.wasm", import.meta.url)));
test("Typst setup range contains consecutive top-level setup commands", () => {
  const source = "// header\n#let x = 1\n#set text(size: 11pt)\n#show heading: set text(weight: 700)\n\n= A heading\n#lorem(10)\n";
  assert.deepEqual(setupRange("typst", source), { from: 0, to: source.indexOf("\n\n= A heading") });
});
test("Typst prose and lorem are not setup", () => {
  assert.equal(setupRange("typst", "#lorem(10)\n"), null);
  assert.equal(setupRange("typst", '#include "chapter.typ"'), null);
  assert.deepEqual(setupRange("typst", "#let x = 1\nHello\n#let y = 2\n"), { from: 0, to: 10 });
});
