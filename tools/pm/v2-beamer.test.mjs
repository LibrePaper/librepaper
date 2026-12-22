import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const parse = source => parseDocument(source, "latex");
const texts = source => parse(source).fields.map(field => field.text.trim()).filter(Boolean);
const wrap = (name, body, args = "") => `\\begin{${name}}${args}\n${body}\n\\end{${name}}`;
const beamer = body => `\\documentclass{beamer}\n\\begin{document}\n${body}\n\\end{document}\n`;
const article = body => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
function edit(source, before, text, offset = 0, length = before.length) {
  const snapshot = parse(source), at = source.indexOf(before) + offset;
  const field = snapshot.fields.find(field => field.from <= at && field.to >= at + length);
  assert.ok(field, `no field for ${before}: ${source}`);
  return planEdit(snapshot, { kind: "replace", id: field.id, from: at - field.from, to: at - field.from + length, text });
}
const type = (source, before, text) => edit(source, before, text, 0, 0);

for (const newline of ["\n", "\r\n"]) test(`titles and bodies have exact fields and edits (${newline.length})`, () => {
  const lines = (...values) => values.join(newline);
  const source = lines("\\documentclass{beamer}", "\\begin{document}", "\\begin{frame}<2->[t]{Main title}{Second title}",
    "  Body text.", "  \\begin{block}<3->{Key finding}<4->", "    Block text.", "  \\end{block}", "\\end{frame}", "\\end{document}", "");
  assert.deepEqual(texts(source), ["Main title", "Second title", "Body text.", "Key finding", "Block text."]);
  assert.equal(edit(source, "Main title", "New & old").source, lines("\\documentclass{beamer}", "\\begin{document}",
    "\\begin{frame}<2->[t]{New \\& old}{Second title}", "  Body text.", "  \\begin{block}<3->{Key finding}<4->", "    Block text.",
    "  \\end{block}", "\\end{frame}", "\\end{document}", ""));
  assert.equal(edit(source, "Block text.", "Changed.").source, lines("\\documentclass{beamer}", "\\begin{document}",
    "\\begin{frame}<2->[t]{Main title}{Second title}", "  Body text.", "  \\begin{block}<3->{Key finding}<4->", "    Changed.",
    "  \\end{block}", "\\end{frame}", "\\end{document}", ""));
});

test("a cleared title can be filled again", () => {
  const cleared = edit(beamer(wrap("frame", "Body.", "{Title}")), "Title", "");
  assert.equal(cleared.source, beamer("\\begin{frame}{}\nBody.\n\\end{frame}"));
  assert.equal(type(cleared.source, "}\nBody.", "New").source, beamer("\\begin{frame}{New}\nBody.\n\\end{frame}"));
});

test("nested columns, blocks and lists are editable, without blank paragraphs for indentation", () => {
  const source = beamer(String.raw`\begin{frame}{Views}
  \begin{columns}[T]
    \begin{column}{0.48\textwidth}
      Left text.
      \begin{alertblock}{Caveat}
        \begin{itemize}[<+->]
          \item First point.
          \item<2-> Second point.
        \end{itemize}
      \end{alertblock}
    \end{column}
    \begin{column}[b]{0.48\textwidth}
      Right text.
    \end{column}
  \end{columns}
\end{frame}`);
  const snapshot = parse(source);
  assert.deepEqual(texts(source), ["Views", "Left text.", "Caveat", "First point.", "Second point.", "Right text."]);
  assert.equal(snapshot.fields.some(field => !field.text.trim()), false);
  assert.equal(edit(source, "Second point", "Later point").source, source.replace("Second point", "Later point"));
});

test("a split item repeats its whole marker", () => {
  const source = beamer("\\begin{itemize}\n\\item<2-> Alpha beta.\n\\end{itemize}"), snapshot = parse(source);
  const field = snapshot.fields.find(field => field.text.includes("Alpha"));
  assert.equal(field.text, "Alpha beta.");
  assert.equal(planEdit(snapshot, { kind: "split", id: field.id, from: 5 }).source,
    beamer("\\begin{itemize}\n\\item<2-> Alpha\n\\item<2->  beta.\n\\end{itemize}"));
});

test("commands and overlays stay protected around literal text", () => {
  const source = beamer(String.raw`\begin{frame}
  \frametitle<2>[Short]{Long title}
  A \alert<2>{key} \textbf<3>{bold} \hyperlink<4>{target}{jump} \only<5>{gone} \unknown{gone} end.\pause

  \onslide<6>{gone}
  \note<7>[item]{Say this.}
\end{frame}`);
  assert.deepEqual(texts(source), ["Long title", "A", "key", "bold", "jump", "end.", "Say this."]);
  assert.deepEqual(parse(source).fields.find(field => field.text === "bold").marks, []);
  for (const [before, text] of [["Long title", "Name"], ["key", "main"], ["bold", "strong"], ["jump", "go"], ["Say this", "Tell them"]])
    assert.equal(edit(source, before, text).source, source.replace(before, text));
});

test("code in a fragile frame is never editable", () => {
  for (const [name, args = ""] of [["verbatim"], ["lstlisting", "[language=R]"], ["minted", "{r}"], ["semiverbatim"]]) {
    const code = wrap(name, "mean(x)", args);
    assert.deepEqual(texts(beamer(wrap("frame", code, "[fragile]{Output}"))), ["Output"], name);
    // Opened in mid-line, the code would read as ordinary lines.
    assert.deepEqual(texts(beamer(wrap("frame", `Run ${code}`, "[fragile]{Output}"))), [], name);
  }
});

test("a title without literal text stays protected alone, a wrong shape protects everything", () => {
  assert.deepEqual(texts(beamer(wrap("frame", "Body.", "{\\insertsection}"))), ["Body."]);
  for (const source of [wrap("block", "Text."), wrap("column", "Text."), wrap("block", "<2- Text.", "{Title}"), wrap("frame", "Text.", "[t")])
    assert.deepEqual(texts(beamer(source)), [], source);
  const lone = wrap("frame", "  \\includegraphics{a.png}"), source = beamer(lone), at = source.indexOf(lone);
  assert.ok(parse(source).blocks.flatMap(block => [block, ...(block.children || [])])
    .some(block => block.kind === "opaque" && block.from === at && block.to === at + lone.length));
});

test("comments between and inside arguments are skipped", () => {
  const source = beamer("\\begin{frame}% {Fake}\n  [t]% note\n  {Title % }\n  more}% {Fake}\n  {Sub}\nBody.\n\\end{frame}");
  for (const value of [source, source.replaceAll("\n", "\r\n")]) assert.deepEqual(texts(value), ["Title", "more", "Sub", "Body."]);
});

test("text typed at the start of a body or item never becomes an argument", () => {
  const item = "\\begin{itemize}\n\\item Text.\n\\end{itemize}";
  for (const [source, refused] of [
    [beamer(wrap("frame", "  Text.")), "[<"], [beamer(wrap("frame", "  Text.", "{Title}")), ""],
    [beamer(wrap("block", "  Text.", "{Title}")), "<"], [beamer(wrap("block", "  Text.", "{Title}<2->")), ""],
    [beamer(wrap("columns", "Text.")), "[<"], [beamer(wrap("column", "Text.", "{3cm}")), "<"], [beamer(wrap("theorem", "Text.")), "[<"],
    [beamer(item), "[<"], [article(item), "["], [beamer(item.replace("\\item Text", "\\item\n  Text")), "[<"],
  ]) {
    for (const char of ["[", "<"]) {
      const expected = refused.includes(char) ? undefined : source.replace("Text.", `${char}Text.`);
      assert.equal(type(source, "Text.", char)?.source, expected, `${char} in ${source}`);
    }
    assert.equal(type(source, "Text.", "{").source, source.replace("Text.", "\\{Text."), source);
    assert.equal(edit(source, "Text.", "<[", 4, 0).source, source.replace("Text.", "Text<[."), source);
  }
});

test("block, frame and column are Beamer's only with evidence", () => {
  const block = wrap("block", "Text.", "{Title}");
  assert.deepEqual(texts(beamer(block)), ["Title", "Text."]);
  assert.deepEqual(texts(`\\usepackage{amsmath, beamerarticle}\n${block}`), ["Title", "Text."]);
  assert.deepEqual(texts(wrap("frame", block)), ["Title", "Text."]);
  for (const source of [block, article(block), article(wrap("frame", block)), `% \\documentclass{beamer}\n${block}`,
    beamer(block).replace("\n", "\n\\renewenvironment<>{block}[1]{}{}\n")])
    assert.deepEqual(texts(source), [], source);
  // Outside Beamer an angle bracket after an item is text.
  assert.deepEqual(texts(article("\\begin{itemize}\n\\item <p> opens.\n\\end{itemize}")), ["<p> opens."]);
});

test("figures and tables do not protect the prose around them", () => {
  const figure = "\\begin{figure}\n\\includegraphics{a.png}\n\\caption{Rain.}\n\\end{figure}";
  const table = "\\begin{tabularx}{\\textwidth}{lX}\na & b \\\\\n\\end{tabularx}";
  for (const source of [article(wrap("center", `Before.\n\n${figure}\n\nAfter.`)), beamer(wrap("frame", `Before.\n\n${figure}\n\nAfter.`))]) {
    assert.deepEqual(texts(source), ["Before.", "Rain.", "After."]);
    assert.equal(edit(source, "Rain", "Snow").source, source.replace("Rain", "Snow"));
    assert.equal(edit(source, "After", "Later").source, source.replace("After", "Later"));
  }
  assert.deepEqual(texts(article(wrap("center", `Before.\n\n${table}\n\nAfter.`))), ["Before.", "a", "b", "After."]);
  assert.deepEqual(texts(article(wrap("center", "See \\begin{figure}\nRaw words.\n\\end{figure}"))), []);
  assert.deepEqual(texts(article(wrap("center", `${figure}\n\nSee \\begin{mystery}\nRaw words.\n\\end{mystery}`))), []);
  assert.deepEqual(texts(article(wrap("center", "Before.\n\n\\begin{figure}\nSee \\begin{mystery}\nRaw words.\n\\end{mystery}\n\\end{figure}"))), ["Before."]);
});
