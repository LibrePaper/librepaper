import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// Install before importing adapters: no editor package may enter this graph.
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^(?:prosemirror-|@codemirror\/)/.test(specifier)) throw new Error(`Headless source edit imported ${specifier}`);
    return nextResolve(specifier, context);
  },
});
test.after(() => hook.deregister());
const { parse, serialize } = await import("../../web/src/lib/prosemirror/core.js");
const { replaceField, metadataFieldsFor, replaceText } = await import("../../web/src/lib/prosemirror/source-edit.js");
const { proseFields } = await import("../../web/src/lib/prosemirror/positions.js");

const sources = {
  latex: String.raw`\documentclass{article}
\title{Same}
\author{Same\and Same}
\begin{document}
Same

\begin{theorem}[Kept title]
Nested \textbf{bold \emph{italic} prose} stays.
\end{theorem}

\begin{tabular}{ll}
Cell&Value\\
Other&Two\\
\end{tabular}
\end{document}
`,
  typst: `#show: paper.with(title: "Same", authors: ("Same", "Same"))

Same

#quote(block: true)[Nested *bold _italic_ prose* stays.]

#table(columns: 2, [Cell], [Value], [Other], [Two])
`,
  markdown: `---
title: "Same"
subtitle: Same
author: Same
---

Same

> Nested **bold _italic_ prose** stays.

|Cell|Value|
|---|---|
|Other|Two|
`,
  quarto: `---
title: "Same"
subtitle: Same
date: Same
---

Same

::: {#thm-kept}

Nested **bold _italic_ prose** stays.

:::

|Cell|Value|
|---|---|
|Other|Two|
`,
};
function nodes(doc, predicate) {
  const found = [];
  const visit = node => {
    if (predicate(node)) found.push(node);
    for (const child of node.content || []) visit(child);
  };
  visit(doc);
  return found;
}
function parsed(source, format) {
  const doc = parse(source, format);
  assert.equal(serialize(doc, format), source);
  assert.equal(nodes(doc, node => node.type === "table").length, 1, "real table adapter is loaded");
  assert.equal(nodes(doc, node => node.type === "text" && node.marks?.length >= 2).length > 0, true,
    "real nested styled prose is parsed");
  return doc;
}
function request(source, format, node, text) {
  const field = { type: node.type, attrs: node.attrs };
  const range = metadataFieldsFor(source, format)(field.type, field.attrs);
  assert.equal(Boolean(range), true, "parsed field resolves to its native owner");
  assert.equal(range.value, "Same");
  return { source, format, field, from: range.from, to: range.to, oldText: range.value, text, value: text };
}
function apply(request, insert = request.text) {
  const edit = replaceField(request);
  assert.equal(edit !== null, true, "supported literal edit produces a native splice");
  assert.deepEqual(edit, { from: request.from, to: request.to,
    expected: request.source.slice(request.from, request.to), insert });
  return request.source.slice(0, edit.from) + edit.insert + request.source.slice(edit.to);
}

for (const [format, source] of Object.entries(sources)) {
  test(`${format}: headless metadata uses parsed identity rather than matching body text`, () => {
    const doc = parsed(source, format);
    const title = nodes(doc, node => node.type === "metadata_title");
    assert.equal(title.length, 1);
    const change = request(source, format, title[0], "Renamed");
    for (const invalid of [
      { ...change, oldText: "Stale" },
      { ...change, from: change.from + 1 },
      { ...change, to: change.to + 1 },
      { ...change, from: source.indexOf("\nSame\n") + 1, to: source.indexOf("\nSame\n") + 5 },
    ]) assert.equal(replaceField(invalid), null, "stale text or a different native owner is refused");
    let next = apply(change);
    let fresh = parsed(next, format);
    assert.equal(nodes(fresh, node => node.type === "metadata_title")[0].content[0].text, "Renamed");
    assert.equal(next.includes("\nSame\n"), true, "identical body prose remains untouched");
    const kinds = ["latex", "typst"].includes(format) ? ["author"]
      : format === "markdown" ? ["subtitle", "author"] : ["subtitle", "date"];
    const repeated = nodes(fresh, node => node.type === "metadata_field" && kinds.includes(node.attrs.kind));
    assert.equal(repeated.length, 2, "two independently indexed identical fields are projected");
    const second = request(next, format, repeated[1], "Other");
    assert.equal(second.from > metadataFieldsFor(next, format)(repeated[0].type, repeated[0].attrs).from, true);
    next = apply(second);
    fresh = parsed(next, format);
    assert.equal(nodes(fresh, node => node.type === "metadata_field" && kinds.includes(node.attrs.kind))
      .map(node => node.content.map(child => child.text || "").join("")).join("|"), "Same|Other");
  });

  test(`${format}: headless field escaping remains exact or safely declines`, () => {
    const title = nodes(parsed(source, format), node => node.type === "metadata_title")[0];
    const value = format === "latex" ? "50%" : 'A "quote" \\ path';
    const change = request(source, format, title, value);
    if (format !== "typst") assert.equal(replaceField(change), null, "unsupported native escape stays protected");
    else {
      const next = apply(change, String.raw`A \"quote\" \\ path`);
      const fresh = parsed(next, format);
      assert.equal(nodes(fresh, node => node.type === "metadata_title")[0].content[0].text, value);
    }
  });
}

const proseText = node => node.type === "text" ? node.text
  : (node.content || []).map(proseText).join("");
const literal = "Repeated bold word é 😀 tail stays.";
function proseSource(format, table) {
  const inner = "word é 😀";
  const styled = format === "latex" ? `Repeated \\textbf{bold \\emph{${inner}} tail} stays.`
    : format === "typst" ? `Repeated *bold _${inner}_ tail* stays.`
      : `Repeated **bold _${inner}_ tail** stays.`;
  const body = table ? format === "latex" ? `\\begin{tabular}{ll}\n${styled}&${styled}\\\\\n\\end{tabular}`
    : format === "typst" ? `#table(columns: 2, [${styled}], [${styled}])`
      : `|${styled}|${styled}|\n|---|---|\n|Other|Value|`
    : format === "latex" ? `\\begin{theorem}[Kept title]\\label{thm:kept}\n${styled}\n\n${styled}\n\\end{theorem}`
      : format === "typst" ? `#quote(block: true)[\n${styled}\n\n${styled}\n]`
        : format === "quarto" ? `::: {#thm-kept}\n\n${styled}\n\n${styled}\n\n:::`
          : `> ${styled}\n>\n> ${styled}`;
  const comment = format === "latex" ? "% Hidden source stays."
    : format === "typst" ? "// Hidden source stays." : "<!-- Hidden source stays. -->";
  const source = `Before stays.\n\n${comment}\n\n${body}\n\n${comment}\n\nAfter stays.\n`;
  return { source: format === "latex" ? `\\documentclass{article}\n\\begin{document}\n${source}\\end{document}\n` : source, styled };
}
function ownedProse(source, format, expectedText) {
  const doc = parse(source, format);
  assert.equal(serialize(doc, format), source);
  const fields = [...proseFields(doc, source, format)];
  const matches = fields.filter(field => proseText(field.node) === expectedText);
  for (const field of matches) {
    assert.equal(field.path.every(index => Number.isInteger(index) && index >= 0), true);
    let node = doc;
    for (const index of field.path) node = node.content[index];
    assert.equal(node === field.node, true, "ordinal path identifies the actual parsed paragraph");
  }
  return matches;
}

for (const format of ["latex", "typst", "markdown", "quarto"]) {
  for (const table of [false, true]) {
    test(`${format}: headless repeated ${table ? "cell" : "container paragraph"} literal replacement`, () => {
      let { source, styled } = proseSource(format, table);
      const fields = ownedProse(source, format, literal);
      assert.equal(fields.length, 2, "both identical nested styled paragraphs have native owners");
      assert.notEqual(JSON.stringify(fields[0].path), JSON.stringify(fields[1].path));
      const field = fields[1];
      assert.equal(source.slice(field.from, field.to), styled, "paragraph native bounds include its inline delimiters");
      const from = literal.indexOf("word");
      const native = source.indexOf("word", source.indexOf("word") + 4);
      const value = "word é 😀";
      const runs = field.runs.filter(run => run.value === value);
      assert.equal(runs.length, 1, "nested literal subrun is independently described");
      const parsedRun = field.node.content.find(node => node.type === "text" && node.text === value);
      assert.equal(Boolean(parsedRun), true);
      assert.deepEqual(runs[0], { value, visual: from, start: native, end: native + value.length,
        offsets: null, marks: parsedRun.marks });
      assert.deepEqual(runs[0].marks.map(mark => mark.type).sort(), ["em", "strong"],
        "run retains both nested formatting marks as JSON");
      for (const run of field.runs) {
        assert.equal(run.start >= field.from && run.end <= field.to && run.end >= run.start, true);
        assert.equal(source.slice(run.start, run.end), run.value, "literal run has exact absolute native bounds");
        assert.equal(literal.slice(run.visual, run.visual + run.value.length), run.value,
          "visual run offsets are paragraph-local UTF-16");
      }
      const insertion = { source, format, field, from: from + 2, to: from + 2, oldText: "", text: "X" };
      assert.deepEqual(replaceText(insertion), { from: native + 2, to: native + 2, expected: "", insert: "X" });
      const changedRun = source.slice(0, native + 3) + "m" + source.slice(native + 4);
      assert.equal(replaceText({ ...insertion, source: changedRun }), null,
        "insertion rejects a same-length stale run even when its own byte guard is empty");
      const request = { source, format, field, from, to: from + 4, oldText: "word", text: "words" };
      assert.equal(replaceText({ ...request, oldText: "stale" }), null);
      const staleSource = source.slice(0, native) + "worm" + source.slice(native + 4);
      assert.equal(replaceText({ ...request, source: staleSource }), null, "stale native bytes invalidate the old field");
      for (const split of [literal.indexOf("é") + 1, literal.indexOf("😀") + 1]) {
        assert.equal(replaceText({ ...request, from: split, to: split, oldText: "", text: "x" }), null,
          "combining and surrogate interiors cannot be edited");
      }
      const edit = replaceText(request);
      assert.deepEqual(edit, { from: native, to: native + 4, expected: "word", insert: "words" });
      const expected = source.slice(0, native) + "words" + source.slice(native + 4);
      source = source.slice(0, edit.from) + edit.insert + source.slice(edit.to);
      assert.equal(source, expected, "only the second repeated native run changes");
      const freshFields = ownedProse(source, format, literal.replace("word", "words"));
      assert.equal(freshFields.length, 1);
      assert.equal(JSON.stringify(freshFields[0].path), JSON.stringify(field.path), "reparse retains second-field ordinal");
      const follow = replaceText({ source, format, field: freshFields[0], from, to: from + 5, oldText: "words", text: "term" });
      assert.deepEqual(follow, { from: native, to: native + 5, expected: "words", insert: "term" });
      const final = source.slice(0, follow.from) + follow.insert + source.slice(follow.to);
      assert.equal(final, expected.slice(0, native) + "term" + expected.slice(native + 5));
      assert.equal(ownedProse(final, format, literal.replace("word", "term")).length, 1);
      assert.equal(ownedProse(final, format, literal).length, 1, "first identical instance survives both edits");
    });
  }
}
