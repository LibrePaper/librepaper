import assert from "node:assert/strict";
import test from "node:test";
import { extractOutline } from "../../src/lib/outline.js";
import { canMoveSections, planSectionMove, sectionRange, siblingTarget } from "../../src/lib/outline-move.js";
import { loadOrgSyntaxForTests } from "../helpers/org-syntax.mjs";
import { loadTypstSyntaxForTests } from "../helpers/typst-syntax.mjs";

await loadOrgSyntaxForTests();
await loadTypstSyntaxForTests();

// Apply edits (refering to the original source) from the end backwards.
function apply(source, edits) {
  let out = source;
  for (const edit of [...edits].sort((a, b) => b.from - a.from)) {
    out = out.slice(0, edit.from) + edit.insert + out.slice(edit.to);
  }
  return out;
}

// Plan a move, apply it and check that the moved heading line starts at plan.from.
function move(source, format, target, index) {
  const headings = extractOutline(source, format);
  const plan = planSectionMove(source, format, headings, index, target);
  assert.ok(plan, "expected a move plan");
  const result = apply(source, plan.edits);
  const headingLine = source.slice(headings[index].from).split(/\r?\n/u)[0];
  assert.ok(result.slice(plan.from).startsWith(headingLine), `moved heading not at plan.from: ${headingLine}`);
  return { result, plan };
}

test("canMoveSections accepts the movable formats only", () => {
  for (const format of ["markdown", "Md", "quarto", "QMD", "typst", "typ", "latex", "tex", "org"]) {
    assert.equal(canMoveSections(format), true, format);
  }
  for (const format of ["html", "htm", "", undefined, "txt"]) {
    assert.equal(canMoveSections(format), false, String(format));
  }
});

test("markdown: moving the second section before the first", () => {
  const source = "# Title\n\n## Alpha\n\nalpha text\n\n## Beta\n\nbeta text\n";
  const headings = extractOutline(source, "markdown");
  const plan = planSectionMove(source, "markdown", headings, 2, 1);
  const result = apply(source, plan.edits);
  assert.equal(result, "# Title\n\n## Beta\n\nbeta text\n\n## Alpha\n\nalpha text\n\n");
  assert.ok(result.slice(plan.from).startsWith("## Beta"));
  assert.equal(plan.from, source.indexOf("## Alpha"));
});

test("markdown: moving the first section to the end", () => {
  const source = "# Title\n\n## Alpha\n\nalpha text\n\n## Beta\n\nbeta text\n";
  const headings = extractOutline(source, "markdown");
  const plan = planSectionMove(source, "markdown", headings, 1, headings.length);
  const result = apply(source, plan.edits);
  assert.equal(result, "# Title\n\n## Beta\n\nbeta text\n\n## Alpha\n\nalpha text\n\n");
  assert.ok(result.slice(plan.from).startsWith("## Alpha"));
});

test("markdown: a section moves with its subsections", () => {
  const source = "## A\n\na\n\n### A1\n\na1\n\n## B\n\nb\n";
  const headings = extractOutline(source, "markdown");
  assert.deepEqual(sectionRange(source, "markdown", headings, 0), { from: 0, to: source.indexOf("## B") });

  const toEnd = planSectionMove(source, "markdown", headings, 0, headings.length);
  const result = apply(source, toEnd.edits);
  assert.equal(result, "## B\n\nb\n\n## A\n\na\n\n### A1\n\na1\n\n");
  assert.ok(result.slice(toEnd.from).startsWith("## A\n\na\n\n### A1"));

  const before = move(source, "markdown", 0, 2).result;
  assert.equal(before, "## B\n\nb\n\n## A\n\na\n\n### A1\n\na1\n\n");
});

test("markdown: dropping onto itself, its child or the heading after it is a no-op", () => {
  const source = "## A\n\na\n\n### A1\n\na1\n\n## B\n\nb\n";
  const headings = extractOutline(source, "markdown");
  assert.equal(planSectionMove(source, "markdown", headings, 0, 0), null);
  assert.equal(planSectionMove(source, "markdown", headings, 0, 1), null);
  assert.equal(planSectionMove(source, "markdown", headings, 0, 2), null);
});

test("markdown without a trailing newline keeps lines well formed", () => {
  const source = "# One\n\nfirst\n\n# Two\n\nsecond";
  const up = move(source, "markdown", 0, 1);
  assert.equal(up.result, "# Two\n\nsecond\n\n# One\n\nfirst\n\n");

  // Moving the first section to the end adds the missing line break first.
  const down = move(source, "markdown", 2, 0);
  assert.equal(down.result, "# Two\n\nsecond\n\n# One\n\nfirst\n\n");
});

test("markdown with CRLF line endings", () => {
  const source = "# One\r\nx\r\n# Two\r\ny\r\n";
  const headings = extractOutline(source, "markdown");
  const plan = planSectionMove(source, "markdown", headings, 1, 0);
  assert.equal(apply(source, plan.edits), "# Two\r\ny\r\n\r\n# One\r\nx\r\n");
  assert.equal(plan.from, 0);
});

test("latex: a section moved above the first keeps the bibliography and end in place", () => {
  const source = [
    "\\documentclass{article}",
    "\\begin{document}",
    "\\section{Intro}",
    "intro",
    "\\section{Methods}",
    "methods",
    "\\section{Results}",
    "results",
    "\\bibliography{refs}",
    "\\end{document}",
    "",
  ].join("\n");
  const headings = extractOutline(source, "latex");
  assert.deepEqual(headings.map((h) => h.title), ["Intro", "Methods", "Results"]);

  const plan = planSectionMove(source, "latex", headings, 2, 0);
  const result = apply(source, plan.edits);
  assert.equal(result, [
    "\\documentclass{article}",
    "\\begin{document}",
    "\\section{Results}",
    "results",
    "\\section{Intro}",
    "intro",
    "\\section{Methods}",
    "methods",
    "\\bibliography{refs}",
    "\\end{document}",
    "",
  ].join("\n"));
  assert.ok(result.indexOf("\\section{Results}") < result.indexOf("\\bibliography{refs}"));
  assert.ok(result.slice(plan.from).startsWith("\\section{Results}"));
});

test("latex: moving the first section to the end goes before the bibliography", () => {
  const source = [
    "\\documentclass{article}",
    "\\begin{document}",
    "\\section{Intro}",
    "intro",
    "\\section{Methods}",
    "methods",
    "\\section{Results}",
    "results",
    "\\bibliography{refs}",
    "\\end{document}",
    "",
  ].join("\n");
  const headings = extractOutline(source, "latex");
  const plan = planSectionMove(source, "latex", headings, 0, headings.length);
  const result = apply(source, plan.edits);
  assert.equal(result, [
    "\\documentclass{article}",
    "\\begin{document}",
    "\\section{Methods}",
    "methods",
    "\\section{Results}",
    "results",
    "\\section{Intro}",
    "intro",
    "\\bibliography{refs}",
    "\\end{document}",
    "",
  ].join("\n"));
  assert.ok(result.slice(plan.from).startsWith("\\section{Intro}"));
});

test("org: basic moves", () => {
  const source = "#+TITLE: Notes\n* One\nbody\n** One.A\nbody\n* Two\nbody\n";
  const headings = extractOutline(source, "org");
  assert.deepEqual(headings.map((h) => [h.title, h.level]), [["One", 1], ["One.A", 2], ["Two", 1]]);

  const up = planSectionMove(source, "org", headings, 2, 0);
  assert.equal(apply(source, up.edits), "#+TITLE: Notes\n* Two\nbody\n* One\nbody\n** One.A\nbody\n");

  const down = planSectionMove(source, "org", headings, 0, headings.length);
  assert.equal(apply(source, down.edits), "#+TITLE: Notes\n* Two\nbody\n* One\nbody\n** One.A\nbody\n");
});

test("typst: basic moves", async () => {
  const source = "= One\nbody\n== One.A\nbody\n= Two\nbody\n";
  const headings = extractOutline(source, "typst");
  assert.deepEqual(headings.map((h) => [h.title, h.level]), [["One", 1], ["One.A", 2], ["Two", 1]]);

  const up = planSectionMove(source, "typst", headings, 2, 0);
  assert.equal(apply(source, up.edits), "= Two\nbody\n= One\nbody\n== One.A\nbody\n");

  const down = planSectionMove(source, "typst", headings, 0, headings.length);
  assert.equal(apply(source, down.edits), "= Two\nbody\n= One\nbody\n== One.A\nbody\n");
});

test("typst: the end bound is the bibliography call", () => {
  const source = "= A\nx\n= B\nx\n#bibliography(\"refs.bib\")\n";
  const headings = extractOutline(source, "typst");
  const plan = planSectionMove(source, "typst", headings, 0, headings.length);
  assert.equal(apply(source, plan.edits), "= B\nx\n= A\nx\n#bibliography(\"refs.bib\")\n");
});

test("siblingTarget up and down", () => {
  // T(1) A(2) A1(3) A2(3) B(2) B1(3) C(2)
  const source = "# T\n## A\n### A1\n### A2\n## B\n### B1\n## C\n";
  const headings = extractOutline(source, "markdown");
  assert.equal(headings.length, 7);

  assert.equal(siblingTarget(headings, 4, "up"), 1);
  assert.equal(siblingTarget(headings, 6, "up"), 4);
  assert.equal(siblingTarget(headings, 1, "up"), null, "the only level-2 heading under the title has no sibling above");
  assert.equal(siblingTarget(headings, 0, "up"), null);
  assert.equal(siblingTarget(headings, 2, "up"), null, "first child");

  assert.equal(siblingTarget(headings, 1, "down"), 6, "A moves past B, so before C");
  assert.equal(siblingTarget(headings, 4, "down"), headings.length, "last sibling moves to the end");
  assert.equal(siblingTarget(headings, 6, "down"), null);
  assert.equal(siblingTarget(headings, 2, "down"), 4, "first child moves past its sibling");
  assert.equal(siblingTarget(headings, 3, "down"), null, "last child has no sibling below");

  assert.equal(siblingTarget(headings, 1, "sideways"), null);
  assert.equal(siblingTarget(headings, 99, "up"), null);
});

test("html is not movable", () => {
  const source = "<h1>A</h1>\n<h1>B</h1>\n";
  const headings = extractOutline(source, "html");
  assert.equal(headings.length, 2);
  assert.equal(canMoveSections("html"), false);
  assert.equal(planSectionMove(source, "html", headings, 1, 0), null);
});

test("invalid indexes and targets return null", () => {
  const source = "# A\n\n# B\n";
  const headings = extractOutline(source, "markdown");
  assert.equal(planSectionMove(source, "markdown", headings, 5, 0), null);
  assert.equal(planSectionMove(source, "markdown", headings, -1, 0), null);
  assert.equal(planSectionMove(source, "markdown", headings, 0, 3), null);
  assert.equal(planSectionMove(source, "markdown", headings, 0, 0.5), null);
  assert.equal(sectionRange(source, "markdown", headings, 9), null);
});

test("org: a hidden COMMENT headline at the same level ends the section above", () => {
  const source = "* A\na\n* COMMENT notes\nn\n* B\nb\n";
  const headings = extractOutline(source, "org");
  assert.deepEqual(headings.map((h) => h.title), ["A", "B"]);
  assert.deepEqual(sectionRange(source, "org", headings, 0), { from: 0, to: source.indexOf("* COMMENT") });

  const { result } = move(source, "org", headings.length, 0);
  assert.equal(result, "* COMMENT notes\nn\n* B\nb\n* A\na\n");
});

test("markdown: an indented heading moves with its line and plan.from points at the #", () => {
  const source = "# Title\n\n# A\na\n\n  # B\nb\n";
  const headings = extractOutline(source, "markdown");
  assert.equal(source.slice(headings[2].from, headings[2].from + 3), "# B");
  const { result, plan } = move(source, "markdown", 1, 2);
  assert.equal(result, "# Title\n\n  # B\nb\n\n# A\na\n\n");
  assert.equal(plan.from, result.indexOf("# B"));
  assert.ok(result.slice(plan.from).startsWith("# B"));
});

test("markdown: a heading inside a blockquote is refused, as a mover or as a drop target", () => {
  const source = "# Title\n\n> # Q\n> quoted\n\n# A\na\n";
  const headings = extractOutline(source, "markdown");
  const qIndex = headings.findIndex((h) => h.from === source.indexOf("# Q"));
  const aIndex = headings.findIndex((h) => h.from === source.indexOf("# A"));
  assert.ok(qIndex >= 0, "the blockquote heading is in the outline");
  assert.ok(aIndex >= 0);
  assert.equal(planSectionMove(source, "markdown", headings, qIndex, aIndex), null);
  assert.equal(planSectionMove(source, "markdown", headings, qIndex, headings.length), null);
  assert.equal(planSectionMove(source, "markdown", headings, aIndex, qIndex), null, "dropping onto a blockquote heading");
});

const LATEX_PREAMBLE = ["\\documentclass{article}", "\\begin{document}"];

test("latex: sections stay on their side of \\appendix", () => {
  const source = [
    ...LATEX_PREAMBLE,
    "\\section{A}",
    "a",
    "\\section{B}",
    "b",
    "\\appendix",
    "\\section{C}",
    "c",
    "\\end{document}",
    "",
  ].join("\n");
  const headings = extractOutline(source, "latex");
  assert.deepEqual(headings.map((h) => h.title), ["A", "B", "C"]);

  // A body section moved to the end lands before \appendix, at the end of the main body.
  const { result } = move(source, "latex", headings.length, 0);
  assert.equal(result, [
    ...LATEX_PREAMBLE,
    "\\section{B}",
    "b",
    "\\section{A}",
    "a",
    "\\appendix",
    "\\section{C}",
    "c",
    "\\end{document}",
    "",
  ].join("\n"));

  // The last body section is already at the end of the body.
  assert.equal(planSectionMove(source, "latex", headings, 1, headings.length), null);
  // Dropped on the first appendix section, a body section goes to the end of
  // the body, as when it is moved to the end.
  assert.equal(move(source, "latex", 2, 0).result, result);
  // The appendix section is already at the end.
  assert.equal(planSectionMove(source, "latex", headings, 2, headings.length), null);
});

test("latex: with two appendix sections, the first moves to the end of the appendix", () => {
  const source = [
    ...LATEX_PREAMBLE,
    "\\section{A}",
    "a",
    "\\section{B}",
    "b",
    "\\appendix",
    "\\section{C}",
    "c",
    "\\section{D}",
    "d",
    "\\end{document}",
    "",
  ].join("\n");
  const headings = extractOutline(source, "latex");
  const { result } = move(source, "latex", headings.length, 2);
  assert.equal(result, [
    ...LATEX_PREAMBLE,
    "\\section{A}",
    "a",
    "\\section{B}",
    "b",
    "\\appendix",
    "\\section{D}",
    "d",
    "\\section{C}",
    "c",
    "\\end{document}",
    "",
  ].join("\n"));
});

test("markdown: a moved paragraph does not join an underlined heading", () => {
  const source = "Alpha\n=====\n\nalpha\n\nBeta\n====\n\nbeta\n";
  const headings = extractOutline(source, "markdown");
  assert.deepEqual(headings.map((h) => h.title), ["Alpha", "Beta"]);
  const plan = planSectionMove(source, "markdown", headings, 1, 0);
  const result = apply(source, plan.edits);
  assert.equal(result, "Beta\n====\n\nbeta\n\nAlpha\n=====\n\nalpha\n\n");
  assert.deepEqual(extractOutline(result, "markdown").map((h) => h.title), ["Beta", "Alpha"]);
});

test("markdown: a section ends at the line start of a blockquote heading", () => {
  const source = "# A\na\n> # Quoted\n> q\n# B\nb\n";
  const headings = extractOutline(source, "markdown");
  assert.deepEqual(headings.map((h) => h.title), ["A", "Quoted", "B"]);
  const { result } = move(source, "markdown", headings.length, 0);
  assert.equal(result, "> # Quoted\n> q\n# B\nb\n\n# A\na\n\n");
  const lines = result.split("\n");
  assert.ok(lines.includes("> # Quoted"));
  assert.ok(lines.includes("> q"));
});

test("markdown: removing a section does not join the paragraph above to the next heading", () => {
  const source = "Intro\n# A\nBody\n\nB\n=====\n";
  const headings = extractOutline(source, "markdown");
  assert.deepEqual(headings.map((h) => h.title), ["A", "B"]);
  const { result, plan } = move(source, "markdown", headings.length, 0);
  assert.equal(result, "Intro\n\nB\n=====\n\n# A\nBody\n\n");
  assert.deepEqual(extractOutline(result, "markdown").map((h) => h.title), ["B", "A"]);
  assert.ok(result.slice(plan.from).startsWith("# A"));
});

test("latex: moving the first body section down past \\appendix goes to the end of the body", () => {
  const source = [
    ...LATEX_PREAMBLE,
    "\\section{A}",
    "a",
    "\\section{B}",
    "b",
    "\\appendix",
    "\\section{C}",
    "c",
    "\\end{document}",
    "",
  ].join("\n");
  const headings = extractOutline(source, "latex");
  const target = siblingTarget(headings, 0, "down");
  assert.equal(target, 2);
  const { result } = move(source, "latex", target, 0);
  assert.equal(result, [
    ...LATEX_PREAMBLE,
    "\\section{B}",
    "b",
    "\\section{A}",
    "a",
    "\\appendix",
    "\\section{C}",
    "c",
    "\\end{document}",
    "",
  ].join("\n"));

  // Moving B down onto C is already where it is.
  assert.equal(planSectionMove(source, "latex", headings, 1, 2), null);
});

test("latex: a body section is refused before a second appendix section", () => {
  const source = [
    ...LATEX_PREAMBLE,
    "\\section{A}",
    "a",
    "\\section{B}",
    "b",
    "\\appendix",
    "\\section{C}",
    "c",
    "\\section{D}",
    "d",
    "\\end{document}",
    "",
  ].join("\n");
  const headings = extractOutline(source, "latex");
  assert.deepEqual(headings.map((h) => h.title), ["A", "B", "C", "D"]);
  assert.equal(planSectionMove(source, "latex", headings, 0, 3), null);
});
