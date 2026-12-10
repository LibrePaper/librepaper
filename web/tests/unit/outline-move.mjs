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
  assert.equal(result, "# Title\n\n## Beta\n\nbeta text\n## Alpha\n\nalpha text\n\n");
  assert.ok(result.slice(plan.from).startsWith("## Beta"));
  assert.equal(plan.from, source.indexOf("## Alpha"));
});

test("markdown: moving the first section to the end", () => {
  const source = "# Title\n\n## Alpha\n\nalpha text\n\n## Beta\n\nbeta text\n";
  const headings = extractOutline(source, "markdown");
  const plan = planSectionMove(source, "markdown", headings, 1, headings.length);
  const result = apply(source, plan.edits);
  assert.equal(result, "# Title\n\n## Beta\n\nbeta text\n## Alpha\n\nalpha text\n\n");
  assert.ok(result.slice(plan.from).startsWith("## Alpha"));
});

test("markdown: a section moves with its subsections", () => {
  const source = "## A\n\na\n\n### A1\n\na1\n\n## B\n\nb\n";
  const headings = extractOutline(source, "markdown");
  assert.deepEqual(sectionRange(source, "markdown", headings, 0), { from: 0, to: source.indexOf("## B") });

  const toEnd = planSectionMove(source, "markdown", headings, 0, headings.length);
  const result = apply(source, toEnd.edits);
  assert.equal(result, "## B\n\nb\n## A\n\na\n\n### A1\n\na1\n\n");
  assert.ok(result.slice(toEnd.from).startsWith("## A\n\na\n\n### A1"));

  const before = move(source, "markdown", 0, 2).result;
  assert.equal(before, "## B\n\nb\n## A\n\na\n\n### A1\n\na1\n\n");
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
  assert.equal(up.result, "# Two\n\nsecond\n# One\n\nfirst\n\n");

  // Moving the first section to the end adds the missing line break first.
  const down = move(source, "markdown", 2, 0);
  assert.equal(down.result, "# Two\n\nsecond\n# One\n\nfirst\n\n");
});

test("markdown with CRLF line endings", () => {
  const source = "# One\r\nx\r\n# Two\r\ny\r\n";
  const headings = extractOutline(source, "markdown");
  const plan = planSectionMove(source, "markdown", headings, 1, 0);
  assert.equal(apply(source, plan.edits), "# Two\r\ny\r\n# One\r\nx\r\n");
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
