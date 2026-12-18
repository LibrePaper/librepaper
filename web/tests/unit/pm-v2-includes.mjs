import assert from "node:assert/strict";
import test from "node:test";
import { includedSource } from "../../src/lib/prosemirror-v2/includes.js";
import { parseDocument } from "../../src/lib/prosemirror-v2/parse.js";
import { projection } from "../../src/lib/prosemirror-v2/projection.js";

test("literal includes project as one owner of the original directive", () => {
  for (const [format, directive, path, main] of [
    ["latex", "\\input{sections/rendering.tex}", "sections/rendering.tex", "main.tex"],
    ["typst", '#include "sections/rendering.typ"', "sections/rendering.typ", "main.typ"],
    ["quarto", "{{< include sections/rendering.qmd >}}", "sections/rendering.qmd", "main.qmd"],
  ]) {
    const source = directive + "\n";
    const snapshot = parseDocument(source, format);
    const { doc, objects } = projection(snapshot);
    assert.equal(snapshot.fields.length, 0, format);
    assert.equal(doc.firstChild.attrs.include, path, format);
    const { from, to } = objects.get(doc.firstChild.attrs.owner);
    assert.equal(source.slice(from, to), directive);
    const project = { main, texts: { [path]: "first" } };
    assert.equal(includedSource(project, path, format), "first");
    project.texts[path] = "replacement";
    assert.equal(includedSource(project, path, format), "replacement");
    delete project.texts[path];
    assert.equal(includedSource(project, path, format), null);
  }
});

test("fenced, commented, dynamic and non-local directives get no preview", () => {
  for (const [format, source] of [
    ["quarto", "```\n{{< include example.qmd >}}\n```"],
    ["typst", '// #include "example.typ"'],
    ["typst", '#include "../example.typ"'],
    ["latex", "\\input{\\filename}"],
    ["latex", "\\renewcommand{\\input}[1]{ignored}\n\\input{example.tex}"],
  ]) {
    const { doc } = projection(parseDocument(source, format));
    doc.descendants(node => assert.equal(node.attrs.include ?? null, null));
  }
  assert.equal(includedSource({ main: "main.typ", texts: { "main.typ": "self" } }, "main.typ", "typst"), null);
  assert.equal(includedSource({ main: "chapters/main.typ", texts: { "chapters/a.typ": "nested" } }, "a.typ", "typst"), "nested");
});
