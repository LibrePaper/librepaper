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
const { replaceField, metadataFieldsFor } = await import("../../web/src/lib/prosemirror/source-edit.js");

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
