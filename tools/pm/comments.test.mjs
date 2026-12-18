import assert from "node:assert/strict";
import { parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import test from "node:test";
import { projectComments, restoreComments } from "../../web/src/lib/prosemirror-shared/comments.js";

test("LaTeX inline and standalone comments hide their proper source ranges", () => {
  const source = "Before % inline note\nAfter\n  % standalone note\n\\verb|% literal| \\url{https://example.test/%20} \\% escaped";
  const projection = projectComments(source, "latex");
  assert.equal(projection.text, "Before After\n\\verb|% literal| \\url{https://example.test/%20} \\% escaped");
  assert.equal(projection.spans.length, 2);
  assert.equal(projection.toNative(projection.spans[0].at, -1), projection.spans[0].from);
  assert.equal(projection.toNative(projection.spans[0].at, 1), projection.spans[0].to);
  assert.equal(projection.toProjected(projection.spans[0].from + 3), projection.spans[0].at);
});

test("Typst comments preserve URLs, literals, and line endings with nested blocks", () => {
  const tick = String.fromCharCode(96);
  const source = "Before https://example.test/a//b and " + tick + "//literal" + tick + " \"/* string */\" // inline\n  // standalone\nLeft/* outer\n /* nested */\n done */right";
  const projection = projectComments(source, "typst");
  assert.equal(projection.text, "Before https://example.test/a//b and " + tick + "//literal" + tick + " \"/* string */\" \nLeftright");
  assert.equal(projection.spans.length, 3);
});

test("Markdown and Quarto comments stay out of code fences and inline code", () => {
  const tick = String.fromCharCode(96);
  const fence = tick.repeat(3);
  const source = "A <!-- hidden --> B and " + tick + "<!-- literal -->" + tick + ".\n\n<!-- standalone\ncomment -->\n\n" + fence + "{r, echo=TRUE}\nx <- \"<!-- code -->\" # executable cell\n" + fence + "\n";
  const projection = projectComments(source, "quarto");
  assert.equal(projection.text, "A  B and " + tick + "<!-- literal -->" + tick + ".\n\n\n" + fence + "{r, echo=TRUE}\nx <- \"<!-- code -->\" # executable cell\n" + fence + "\n");
});

test("Org comments hide comment lines but retain directives and source blocks", () => {
  const source = "# a comment\n#+TITLE: Keep title\n#+BEGIN_SRC latex\n% code comment remains\n#+END_SRC\n#+BEGIN_COMMENT\nprivate note\n#+END_COMMENT\nText";
  const projection = projectComments(source, "org");
  assert.equal(projection.text, "#+TITLE: Keep title\n#+BEGIN_SRC latex\n% code comment remains\n#+END_SRC\nText");
});

test("one edit restores comments on either side and rejects a crossing edit", () => {
  const source = "Alpha % keep me\n beta.";
  const projection = projectComments(source, "latex");
  assert.equal(restoreComments(projection, projection.text.replace("Alpha", "Omega")), source.replace("Alpha", "Omega"));
  assert.equal(restoreComments(projection, projection.text.replace("beta", "gamma")), source.replace("beta", "gamma"));
  assert.equal(restoreComments(projection, "Alha bta."), null);
  assert.equal(restoreComments(projection, projection.text), source);
});

test("Quarto front matter and executable fence options remain literal", () => {
  const tick = String.fromCharCode(96);
  const fence = tick.repeat(3);
  const source = "---\ntitle: \"<!-- data -->\"\n---\n" + fence + "{r, echo=FALSE, comment=\"<!-- option -->\"}\nx <- 1 # code\n" + fence + "\n<!-- prose comment -->\n";
  const projection = projectComments(source, "quarto");
  assert.equal(projection.text, "---\ntitle: \"<!-- data -->\"\n---\n" + fence + "{r, echo=FALSE, comment=\"<!-- option -->\"}\nx <- 1 # code\n" + fence + "\n");
});

test("core parse and serialization project comments without changing native source", () => {
  const source = "\\begin{document}\nAlpha % keep this\n beta.\n\\end{document}";
  const doc = parse(source, "latex");
  assert.equal(serialize(doc, "latex"), source);
  const paragraph = doc.content.find(node => node.type === "paragraph");
  const text = paragraph.content.find(node => node.type === "text");
  text.text = text.text.replace("Alpha", "Omega");
  assert.equal(serialize(doc, "latex"), source.replace("Alpha", "Omega"));
});

for (const format of ["markdown", "quarto"]) {
  for (const newline of ["\n", "\r\n"]) {
    test(`${format}: multiline comment contents never open fences or inline code (${JSON.stringify(newline)})`, () => {
      for (const inside of ["~~~", "```", "`", "``", "    indented code", "` <!-- nested-looking marker"]) {
        const source = `Before.\n\n<!-- start\n${inside}\nend -->\n\nHello <!-- secret --> end.`.replaceAll("\n", newline);
        const projection = projectComments(source, format);
        assert.equal(projection.spans.length, 2);
        assert.equal(projection.text.includes("secret"), false);
        assert.equal(projection.text.includes("start"), false);
        assert.equal(serialize(parse(source, format), format), source);
      }
    });
    test(`${format}: closing-line suffix resumes code and comment scanning (${JSON.stringify(newline)})`, () => {
      const source = "Before <!-- start\n~~~ `\nend --> `<!-- literal -->` <!-- hidden --> after.\n\n~~~\n<!-- fenced literal -->\n~~~\n\nTail <!-- final secret -->.".replaceAll("\n", newline);
      const projection = projectComments(source, format);
      assert.equal(projection.spans.length, 3);
      assert.equal(projection.text.includes("`<!-- literal -->`"), true);
      assert.equal(projection.text.includes("<!-- fenced literal -->"), true);
      assert.equal(projection.text.includes("hidden"), false);
      assert.equal(projection.text.includes("final secret"), false);
      assert.equal(serialize(parse(source, format), format), source);
    });
  }
}
