import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const parse = source => parseDocument(source, "latex");
const texts = source => parse(source).fields.map(field => field.text);
const cells = source => parse(source).blocks[0].children.map(row => row.children.map(cell => source.slice(cell.from, cell.to)));
/** Replace part of the one field whose native text is `word`; null when refused. */
function edit(source, word, from, to, text) {
  const snapshot = parse(source), found = snapshot.fields.filter(field => field.text === word);
  assert.equal(found.length, 1, `fields named ${word}`);
  return planEdit(snapshot, { kind: "replace", id: found[0].id, from, to, text })?.source ?? null;
}
const type = (source, word, at, text) => edit(source, word, at, at, text);
const tables = [["tabular", "{lr}"], ["tabulary", String.raw`{\linewidth}{L R}`], ["longtable", "{lr}"]];
const table = (name, spec, body) => `\\begin{${name}}${spec}\n${body}\n\\end{${name}}`;
const grid = String.raw`\hline
Source & Note \\
\hline
Survey & Weighted \\
Census & Complete \\`;

for (const newline of ["\n", "\r\n"]) for (const [name, spec] of tables) {
  const native = body => table(name, spec, body).replaceAll("\n", newline);
  test(`${name}: brackets typed in a cell are ordinary text ${newline.length}`, () => {
    for (const char of ["[", "]", "(", ")"]) for (const [word, at, written] of [
      // The first cell of the first row and of a row after \hline have no argument before them.
      ["Source", 0, `${char}Source`], ["Source", 3, `Sou${char}rce`], ["Source", 6, `Source${char}`],
      ["Survey", 0, `${char}Survey`], ["Weighted", 0, `${char}Weighted`], ["Weighted", 4, `Weig${char}hted`], ["Weighted", 8, `Weighted${char}`],
      ["Census", 3, `Cen${char}sus`], ["Census", 6, `Census${char}`],
    ]) {
      const edited = type(native(grid), word, at, char);
      assert.equal(edited, native(grid.replace(word, written)));
      assert.deepEqual(cells(edited).flat(), ["Source", "Note", "Survey", "Weighted", "Census", "Complete"].map(cell => cell === word ? written : cell));
      const again = edit(edited, "Complete", 0, 8, "Full");
      assert.equal(again, native(grid.replace(word, written).replace("Complete", "Full")));
      assert.equal(edit(again, written, 0, written.length, "Done"), native(grid.replace(word, "Done").replace("Complete", "Full")));
    }
  });
  test(`${name}: an opening bracket cannot become the argument of a row end ${newline.length}`, () => {
    const source = native(grid);
    for (const text of ["[", " [", "[2pt]", "[x"]) assert.equal(type(source, "Census", 0, text), null);
    assert.equal(edit(source, "Census", 0, 6, "[1]"), null);
    for (const char of ["]", "(", ")"]) assert.equal(type(source, "Census", 0, char), native(grid.replace("Census", `${char}Census`)));
    const later = native(grid.replace("Census", "A [1] B"));
    assert.equal(edit(later, "A [1] B", 0, 1, ""), null);
    assert.equal(edit(later, "A [1] B", 0, 2, ""), null);
    assert.equal(edit(later, "A [1] B", 0, 3, ""), native(grid.replace("Census", "1] B")));
  });
}

test("the first cell straight after the columns may start with a bracket", () => {
  for (const [name, spec] of tables) {
    const source = table(name, spec, String.raw`Alpha & 1 \\`);
    assert.equal(type(source, "Alpha", 0, "["), table(name, spec, String.raw`[Alpha & 1 \\`));
    assert.deepEqual(texts(table(name, spec, String.raw`[Alpha & 1 \\`)), ["[Alpha", "1"]);
  }
});

test("a bracket that closes in another cell or row joins nothing", () => {
  const source = table("tabular", "{lr}", String.raw`A [ & B ] \\
C ( & D \\
E & F ) \\`);
  assert.deepEqual(cells(source), [["A [", "B ]"], ["C (", "D"], ["E", "F )"]]);
  assert.equal(edit(source, "D", 0, 1, "G"), source.replace("D", "G"));
});

test("row ends and rules guard only while TeX still looks for an argument", () => {
  const body = between => table("tabular", "{lr}", `A & B ${between}Word & C \\\\`);
  for (const between of ["\\\\ ", "\\\\\n  ", "\\\\% note\n", "\\\\*\n", "\\\\\n\\midrule\n", "\\\\\n\\toprule ", "\\\\\n\\bottomrule\n", "\\\\[2pt]\n\\addlinespace\n"])
    assert.equal(type(body(between), "Word", 0, "["), null, between);
  for (const between of ["\\\\[2pt]\n", "\\\\*[2pt] ", "\\\\\n[2pt]\n", "\\\\\n\\hline\n", "\\\\\n\\midrule[1pt]\n", "\\\\\n\\addlinespace[2pt]\n"]) {
    const edited = type(body(between), "Word", 0, "[");
    assert.equal(edited, body(between).replace("Word", "[Word"), between);
    assert.deepEqual(texts(edited), ["A", "B", "[Word", "C"]);
  }
  const ruled = String.raw`\begin{tabular}{lr}
\toprule
Word & C \\
\end{tabular}`;
  assert.equal(type(ruled, "Word", 0, "["), null);
});

test("the star and space of a row end stay hidden across a line break", () => {
  const source = table("tabular", "{lr}", "A & B \\\\*\n[2pt]\nC & D \\\\");
  assert.deepEqual(texts(source), ["A", "B", "C", "D"]);
});

test("an empty first cell and an escape before a bracket are guarded too", () => {
  const empty = table("tabular", "{lr}", String.raw`A & B \\
 & C \\`);
  assert.equal(type(empty, "", 0, "["), null);
  assert.equal(type(empty, "", 0, "x"), empty.replace("\n & C", "\n x& C"));
  const escaped = table("tabular", "{lr}", String.raw`A & B \\
\%[x & C \\`);
  assert.equal(edit(escaped, "\\%", 0, 2, ""), null);
  assert.equal(edit(escaped, "\\%", 0, 2, "y"), escaped.replace("\\%", "y"));
});

test("braces and content before the cell text need no guard", () => {
  const grouped = table("tabular", "{lr}", String.raw`A & B \\
{Head} & C \\`);
  assert.equal(type(grouped, "Head", 0, "["), grouped.replace("Head", "[Head"));
  const math = table("tabular", "{lr}", String.raw`A & B \\
$x$ tail & C \\`);
  assert.equal(type(math, " tail", 0, "["), math.replace(" tail", "[ tail"));
});

test("optional arguments of commands stay protected", () => {
  const source = table("tabular", "{lr}", String.raw`A \cite[p. 2]{x} & B \\[2pt]
C & \shortstack[c]{D \\ E} \\`);
  assert.deepEqual(cells(source), [[String.raw`A \cite[p. 2]{x}`, "B"], ["C", String.raw`\shortstack[c]{D \\ E}`]]);
  assert.deepEqual(texts(source), ["A ", "B", "C"]);
});
