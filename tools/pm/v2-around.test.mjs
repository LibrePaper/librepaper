import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit, planParagraph } from "../../web/src/lib/prosemirror-v2/model.js";

// "◊" marks the caret in every expected document.
const blocks = {
  latex: ["\\begin{verbatim}\nkept\n\\end{verbatim}", "\\[x^2\\]", "\\maketitle"],
  typst: ["$ x^2 $", "#let kept = 1", "#unknown[Kept]"],
  markdown: ["```text\nkept\n```", "$$x^2$$", "***"],
  quarto: ["```{r}\nx <- 1\n```", "{{< video kept.mp4 >}}"],
};
const comments = { latex: "% Note", typst: "// Note", markdown: "<!-- Note -->", quarto: "<!-- Note -->" };
const crlf = text => text.replaceAll("\n", "\r\n");
const all = blocks => blocks.flatMap(block => [block, ...all(block.children || [])]);
const empties = snapshot => all(snapshot.blocks).filter(block => block.kind === "prose" && block.from === block.to);

const run = (format, source, object, side, last = false) => {
  const snapshot = parseDocument(source, format), from = last ? source.lastIndexOf(object) : source.indexOf(object);
  assert.notEqual(from, -1);
  return { snapshot, plan: planParagraph(snapshot, { from, to: from + object.length, side }) };
};
/** The exact insertion, one more empty paragraph, the same block, and typing that stays apart from its neighbors. */
function adds(format, source, object, side, expected, { whole = object, last = false } = {}) {
  for (const native of source.includes("\n") ? [text => text, crlf] : [text => text]) {
    const label = JSON.stringify([format, side, native(source)]), wanted = native(expected);
    const { snapshot, plan } = run(format, native(source), native(object), side, last);
    assert.equal(plan?.source, wanted.replace("◊", ""), label);
    assert.equal(plan.caret, wanted.indexOf("◊"), label);
    const [change, ...more] = plan.changes;
    assert.equal(more.length, 0, label);
    assert.deepEqual([change.to, change.expected, /^[\r\n]+$/.test(change.insert)], [change.from, "", true], label);
    const fresh = parseDocument(plan.source, format);
    assert.equal(empties(fresh).length, empties(snapshot).length + 1, label);
    assert.equal(all(fresh.blocks).some(block => plan.source.slice(block.from, block.to).replace(/\r?\n$/, "") === native(whole)), true, label);
    const field = fresh.fields.find(item => item.from === plan.caret && !item.text);
    assert.equal(planEdit(fresh, { kind: "replace", id: field?.id, from: 0, to: 0, text: "Middle" })?.source, wanted.replace("◊", "Middle"), label);
  }
}
/** An empty paragraph is already there, so only the caret moves. */
function moves(format, source, object, side, expected) {
  for (const native of [text => text, crlf]) {
    const { plan } = run(format, native(source), native(object), side), wanted = native(expected);
    assert.deepEqual(plan, { changes: [], source: native(source), caret: wanted.indexOf("◊") }, JSON.stringify([format, side, source]));
  }
}
const refuses = (format, source, object, sides = ["after", "before"]) => {
  for (const side of sides) assert.equal(run(format, source, object, side).plan, null, JSON.stringify([format, side, source]));
};

for (const [format, objects] of Object.entries(blocks)) for (const object of objects) {
  const name = `${format} ${JSON.stringify(object)}`, comment = comments[format];
  test(`${name}: a paragraph after`, () => {
    adds(format, `Before.\n\n${object}\n\nAfter.`, object, "after", `Before.\n\n${object}\n\n◊\n\nAfter.`);
    adds(format, `Before.\n${object}\nAfter.`, object, "after", `Before.\n${object}\n\n◊\n\nAfter.`);
  });
  test(`${name}: a paragraph before`, () => {
    adds(format, `Before.\n\n${object}\n\nAfter.`, object, "before", `Before.\n\n◊\n\n${object}\n\nAfter.`);
    adds(format, `Before.\n${object}\nAfter.`, object, "before", `Before.\n\n◊\n\n${object}\nAfter.`);
    adds(format, `${object}\n\nAfter.`, object, "before", `◊\n\n${object}\n\nAfter.`);
  });
  test(`${name}: the end of the file`, () => {
    adds(format, `Before.\n\n${object}`, object, "after", `Before.\n\n${object}\n\n◊`);
    adds(format, `Before.\n\n${object}\n`, object, "after", `Before.\n\n${object}\n\n◊`);
    moves(format, `Before.\n\n${object}\n\n`, object, "after", `Before.\n\n${object}\n\n◊`);
  });
  test(`${name}: alone in the file`, () => {
    adds(format, object, object, "after", `${object}\n\n◊`);
    adds(format, object, object, "before", `◊\n\n${object}`);
  });
  test(`${name}: between two blocks`, () => {
    const source = `${object}\n\n${object}`, expected = `${object}\n\n◊\n\n${object}`;
    adds(format, source, object, "after", expected);
    adds(format, source, object, "before", expected, { last: true });
  });
  test(`${name}: an existing empty paragraph is used`, () => {
    moves(format, `Before.\n\n${object}\n\n\n\nAfter.`, object, "after", `Before.\n\n${object}\n\n◊\n\nAfter.`);
    moves(format, `Before.\n\n\n\n${object}\n\nAfter.`, object, "before", `Before.\n\n◊\n\n${object}\n\nAfter.`);
  });
  test(`${name}: a neighboring comment keeps its bytes`, () => {
    adds(format, `Before.\n\n${object}\n${comment}\n\nAfter.`, object, "after", `Before.\n\n${object}\n\n◊\n\n${comment}\n\nAfter.`);
    adds(format, `Before.\n\n${comment}\n${object}\n\nAfter.`, object, "before", `Before.\n\n${comment}\n\n◊\n\n${object}\n\nAfter.`);
  });
}

test("text on the block's last line is never moved", () => {
  const code = "\\begin{verbatim}\nkept\n\\end{verbatim}";
  adds("latex", `${code} % Note\nAfter.`, code, "after", `${code} % Note\n\n◊\n\nAfter.`);
  adds("latex", `${code}  \n\nAfter.`, code, "after", `${code}  \n\n◊\n\nAfter.`);
  refuses("latex", `${code} tail\n\nAfter.`, code, ["after"]);
});
test("a Typst label on the next line stays with its block", () => {
  adds("typst", "#unknown[Kept]\n<kept>\n\nAfter.", "#unknown[Kept]", "after", "#unknown[Kept]\n<kept>\n\n◊\n\nAfter.");
});
test("a slice of a captioned cell or a figure adds beside the whole object", () => {
  for (const [format, whole, slice] of [
    ["quarto", "```{r}\n#| fig-cap: \"Caption\"\nplot(x)\n```", "plot(x)\n```"],
    ["quarto", "```{r}\n#| fig-cap: \"Caption\"\nplot(x)\n```", "```{r}\n#| fig-cap:"],
    ["markdown", "![Caption](plot.png)", "![Caption](plot.png)"],
    ["latex", "\\begin{figure}\n\\includegraphics{plot}\n\\caption{Words}\n\\end{figure}", "\\includegraphics{plot}"],
    ["typst", "#figure(image(\"plot.png\"), caption: [Words])", "image(\"plot.png\")"],
  ]) {
    const source = `Before.\n\n${whole}\n\nAfter.`;
    adds(format, source, slice, "after", `Before.\n\n${whole}\n\n◊\n\nAfter.`, { whole });
    adds(format, source, slice, "before", `Before.\n\n◊\n\n${whole}\n\nAfter.`, { whole });
  }
});
test("front matter takes a paragraph after it, never before", () => {
  const front = "---\ntoc: true\n---";
  for (const format of ["markdown", "quarto"]) {
    adds(format, `${front}\n\nAfter.`, front, "after", `${front}\n\n◊\n\nAfter.`);
    refuses(format, `${front}\n\nAfter.`, front, ["before"]);
    // Slices of front matter with an editable title are not a whole object.
    refuses(format, "---\ntitle: Old\nauthor:\n  name: Kept\n---\n\nAfter.", "author:\n  name: Kept");
  }
});
test("a LaTeX document body takes paragraphs like the top level", () => {
  const wrap = body => `\\documentclass{article}\n\\begin{document}${body}\\end{document}\n`;
  for (const object of blocks.latex) {
    for (const [body, side, expected] of [
      [`\nBefore.\n\n${object}\n\nAfter.\n`, "after", `\nBefore.\n\n${object}\n\n◊\n\nAfter.\n`],
      [`\nBefore.\n\n${object}\n\nAfter.\n`, "before", `\nBefore.\n\n◊\n\n${object}\n\nAfter.\n`],
      [`\n${object}\n`, "after", `\n${object}\n\n◊\n\n`],
      [`\n${object}\n\n`, "after", `\n${object}\n\n◊\n\n`],
      [`\n${object}\n`, "before", `\n\n◊\n\n${object}\n`],
    ]) adds("latex", wrap(body), object, side, wrap(expected));
    moves("latex", wrap(`\n${object}\n\n\n\nAfter.\n`), object, "after", wrap(`\n${object}\n\n◊\n\nAfter.\n`));
  }
});
test("a LaTeX preamble, the text after the document and an unclosed document refuse", () => {
  const source = "\\documentclass{article}\n\\newcommand{\\kept}{word}\n\\begin{document}\nBefore.\n\\end{document}\nIgnored.\n";
  for (const object of ["\\documentclass{article}", "\\newcommand{\\kept}{word}", "Ignored."]) refuses("latex", source, object);
  refuses("latex", "\\documentclass{article}\n\\begin{document}\n\\[x^2\\]\n", "\\documentclass{article}");
});
test("tables, containers, quotes and list items refuse", () => {
  refuses("latex", "\\begin{tabular}{ll}\na & b\n\\end{tabular}", "a & b");
  refuses("latex", "\\begin{quote}\n$$x^2$$\n\\end{quote}", "$$x^2$$");
  refuses("latex", "\\begin{itemize}\n\\item One $$x^2$$\n\\end{itemize}", "$$x^2$$");
  refuses("typst", "#block[\n$ x^2 $\n]", "$ x^2 $");
  for (const format of ["markdown", "quarto"]) {
    refuses(format, "| A | B |\n|---|---|\n| 1 | 2 |", "| 1 | 2 |");
    refuses(format, "::: {.note}\n$$x^2$$\n:::", "$$x^2$$");
    refuses(format, "> quote\n>     code\n> more", ">     code");
    refuses(format, "- item\n\n  $$x^2$$\n\n- other", "$$x^2$$");
  }
});
test("unclosed code and inline objects refuse", () => {
  refuses("markdown", "```text\nkept", "```text\nkept", ["after"]);
  refuses("markdown", "See $x^2$ here.", "$x^2$");
});
