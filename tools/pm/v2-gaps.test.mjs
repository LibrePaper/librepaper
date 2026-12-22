import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

// Each block with its kind. `line` marks blocks whose native range includes
// the newline of their last line; the others end before it.
const line = true;
const blocks = {
  latex: [
    ["\\begin{verbatim}\nkept\n\\end{verbatim}", "opaque"],
    ["\\begin{equation}\nx^2\n\\end{equation}", "opaque"],
    ["\\begin{figure}\n\\includegraphics{plot}\n\\end{figure}", "opaque"],
    ["\\begin{theorem}\nInside.\n\\end{theorem}", "container"],
    ["\\begin{itemize}\n\\item One\n\\end{itemize}", "container"],
    ["\\begin{tabular}{ll}\na & b\n\\end{tabular}", "table"],
    ["\\[x^2\\]", "opaque"],
    ["$$x^2$$", "opaque"],
    ["$$\nx^2\n$$", "opaque"],
    ["\\newcommand{\\kept}{word}", "opaque"],
    ["\\maketitle", "opaque", line],
  ],
  typst: [
    ["```text\nkept\n```", "opaque"],
    ["$ x^2 $", "opaque"],
    ["$ x^2 $ <eq:one>", "opaque"],
    ["#table(columns: 2, [A], [B])", "table"],
    ["#block[\nInside.\n]", "container"],
    ["#figure(rect(), caption: [Caption.])", "container"],
    ["#let kept = 1", "opaque", line],
    ["#unknown[Kept]", "opaque", line],
  ],
  markdown: [
    ["```text\nkept\n```", "opaque"],
    ["~~~\nkept\n~~~", "opaque"],
    ["$$x^2$$", "opaque"],
    ["$$\nx^2\n$$", "opaque"],
    ["\\begin{align}\nx^2\n\\end{align}", "opaque"],
    ["<div>kept</div>", "opaque"],
    ["![Caption](plot.png)", "container"],
    ["::: {.note}\nInside.\n:::", "container"],
    ["| A | B |\n|---|---|\n| 1 | 2 |", "table", line],
    ["***", "opaque", line],
  ],
  quarto: [
    ["```{r}\nx <- 1\n```", "opaque"],
    ["```{r}\n#| fig-cap: \"Caption\"\nplot(x)\n```", "container"],
    ["{{< video kept.mp4 >}}", "opaque"],
    ["$$\nx^2\n$$", "opaque"],
    ["::: {.callout-note}\nInside.\n:::", "container"],
    ["![Caption](plot.png){#fig-one}", "container"],
  ],
};
const comments = { latex: "% Note", typst: "// Note", markdown: "<!-- Note -->", quarto: "<!-- Note -->" };
// Newlines between a block and the next paragraph, and the empty paragraphs they make.
const gaps = [[1, 0], [2, 0], [3, 1], [4, 1], [5, 2]];
// The same at the end of the file, where a blank last line is a place to type.
const ends = [[0, 0], [1, 0], [2, 1], [3, 2]];

const empties = snapshot => snapshot.blocks.filter(block => block.kind === "prose" && block.inline.every(item => item.kind !== "opaque" && !item.text.trim()));
const fieldOf = (snapshot, text) => snapshot.fields.find(field => field.text === text);
const native = (text, newline) => text.replaceAll("\n", newline);

for (const format of Object.keys(blocks)) for (const newline of ["\n", "\r\n"]) {
  const name = `${format} ${newline.length}`;
  test(`${name}: an ordinary paragraph sets the number of empty paragraphs`, () => {
    for (const [count, expected] of gaps) assert.equal(empties(parseDocument("Before." + newline.repeat(count) + "After.", format)).length, expected, String(count));
    for (const [count, expected] of ends) assert.equal(empties(parseDocument("Before." + newline.repeat(count), format)).length, expected, `end ${count}`);
  });
  for (const [text, kind, ownsLine] of blocks[format]) {
    const object = native(text, newline), head = "Before." + newline.repeat(2) + object;
    const owned = (snapshot, hasNewline) => {
      const block = snapshot.blocks.find(item => item.from === 7 + 2 * newline.length);
      assert.equal(block?.kind, kind);
      assert.equal(snapshot.source.slice(block.from, block.to), object + (ownsLine && hasNewline ? newline : ""));
    };
    test(`${name}: blank lines after ${JSON.stringify(text)}`, () => {
      for (const [count, expected] of gaps) {
        const snapshot = parseDocument(head + newline.repeat(count) + "After.", format);
        assert.equal(empties(snapshot).length, expected, String(count));
        assert.equal(Boolean(fieldOf(snapshot, "After.")), true);
        owned(snapshot, true);
      }
      for (const [count, expected] of ends) {
        const snapshot = parseDocument(head + newline.repeat(count), format);
        assert.equal(empties(snapshot).length, expected, `end ${count}`);
        owned(snapshot, count > 0);
      }
    });
    test(`${name}: trailing spaces and comments after ${JSON.stringify(text)}`, () => {
      for (const tail of ["  ", "  " + newline, "  " + newline.repeat(2) + "After."]) {
        assert.equal(empties(parseDocument(head + tail, format)).length, 0, JSON.stringify(tail));
      }
      for (const [before, after, expected] of [[1, 1, 0], [2, 2, 0], [3, 2, 1], [2, 3, 1]]) {
        const snapshot = parseDocument(head + newline.repeat(before) + comments[format] + newline.repeat(after) + "After.", format);
        assert.equal(empties(snapshot).length, expected, `${before}, ${after}`);
      }
    });
    test(`${name}: edits in the empty paragraph after ${JSON.stringify(text)}`, () => {
      const separated = head + newline.repeat(2) + "After.", snapshot = parseDocument(separated, format);
      const split = planEdit(snapshot, { kind: "split", id: fieldOf(snapshot, "After.").id, from: 0 });
      assert.equal(split?.source, head + newline.repeat(4) + "After.");
      const fresh = parseDocument(split.source, format), [empty] = empties(fresh);
      assert.equal(empty.from, head.length + 2 * newline.length);
      assert.equal(empty.to, empty.from);
      assert.equal(planEdit(fresh, { kind: "replace", id: empty.inline[0].id, from: 0, to: 0, text: "Middle" })?.source,
        head + newline.repeat(2) + "Middle" + newline.repeat(2) + "After.");
      assert.equal(planEdit(fresh, { kind: "join", id: fieldOf(fresh, "After.").id })?.source, separated);
    });
  }
}
for (const format of ["markdown", "quarto"]) for (const newline of ["\n", "\r\n"]) {
  test(`${format} ${newline.length}: blank lines after front matter`, () => {
    for (const [text, kind] of [["---\ntoc: true\n---", "opaque"], ["---\ntitle: Old\n---", "container"]]) {
      const object = native(text, newline);
      for (const [count, expected] of gaps) {
        const snapshot = parseDocument(object + newline.repeat(count) + "After.", format);
        assert.equal(empties(snapshot).length, expected, String(count));
        assert.equal(snapshot.blocks[0].kind, kind);
        assert.equal(snapshot.source.slice(snapshot.blocks[0].from, snapshot.blocks[0].to), object);
      }
      for (const [count, expected] of ends) assert.equal(empties(parseDocument(object + newline.repeat(count), format)).length, expected, `end ${count}`);
    }
  });
}
test("the end of a block's last line adds no paragraph inside a container", () => {
  for (const [format, source] of [["latex", "\\begin{quote}\n$$x^2$$ \n\\end{quote}"], ["typst", "#block[\n$ x^2 $ \n]"],
    ["markdown", "::: {.note}\n$$x^2$$ \n:::"], ["quarto", "::: {.note}\n$$x^2$$ \n:::"]]) {
    const [container] = parseDocument(source, format).blocks;
    assert.deepEqual(container.children.map(block => block.kind), ["opaque"], format);
  }
});
