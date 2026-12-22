import assert from "node:assert/strict";
import test from "node:test";
import { literalInclude } from "../../src/lib/compiler-visual/source/includes.js";
import { parseDocument } from "../../src/lib/compiler-visual/source/parse.js";

test("literal include blocks retain their exact directive source range", () => {
  for (const [format, directive, path] of [
    ["latex", "\\input{sections/rendering.tex}", "sections/rendering.tex"],
    ["typst", '#include "sections/rendering.typ"', "sections/rendering.typ"],
    ["quarto", "{{< include sections/rendering.qmd >}}", "sections/rendering.qmd"],
  ]) {
    const source = directive + "\n";
    const block = parseDocument(source, format).blocks.find(block => block.include);
    assert.equal(block?.include, path, format);
    assert.equal(source.slice(block.from, block.to), directive, format);
  }
  assert.deepEqual(literalInclude('#+include: "sections/rendering.org"', "org"), { path: "sections/rendering.org", command: null });
});

test("fenced, commented, dynamic and non-local directives get no preview", () => {
  for (const [format, source] of [
    ["quarto", "```\n{{< include example.qmd >}}\n```"],
    ["typst", '// #include "example.typ"'],
    ["typst", '#include "../example.typ"'],
    ["latex", "\\input{\\filename}"],
    ["latex", "\\renewcommand{\\input}[1]{ignored}\n\\input{example.tex}"],
  ]) {
    const snapshot = parseDocument(source, format);
    assert.equal(snapshot.blocks.some(block => block.include), false);
    for (const block of snapshot.blocks.filter(block => block.kind === "opaque")) {
      assert.equal(source.slice(block.from, block.to), block.text);
    }
  }
});
