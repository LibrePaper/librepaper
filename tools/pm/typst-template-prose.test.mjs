import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

for (const eol of ["\n", "\r\n"]) test("literal template title and multiline abstract remain directly editable " + JSON.stringify(eol), () => {
  let source = `#import "template.typ": paper
#show: paper.with(
  title: [Rain and fields],
  abstract: [
    First abstract paragraph.

    Second abstract paragraph.
  ],
  authors: ((name: "Alex",),),
  bibliography: bibliography("refs.bib"),
)

= Introduction
Following prose.
`.replaceAll("\n", eol);
  const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
  for (const [needle, replacement] of [["Rain and fields", "Rain and crops"], ["First abstract", "Opening abstract"], ["Second abstract", "Later abstract"], ["Rain and crops", 'Rain "quoted" crops'], ["Opening abstract", "Opening * / / # abstract"], ["Later abstract", "Later // abstract"], ["Following prose.", "Following prose revised."]]) {
    const doc = schema.nodeFromJSON(parse(source, "typst"));
    assert.equal(serialize(doc.toJSON(), "typst"), source);
    const before = EditorState.create({ schema, doc });
    let from;
    doc.descendants((node, pos) => {
      if (node.isText && node.text.includes(needle)) from = pos + node.text.indexOf(needle);
    });
    assert.equal(typeof from, "number");
    const tr = before.tr.insertText(replacement, from, from + needle.length);
    const plan = planTransaction({ before, after: before.apply(tr), source, format: "typst",
      map: createPositionMap(doc, source, "typst"), transactions: [tr] });
    const escaped = needle === "Following prose." ? replacement : replacement.replace(/[\\#\[\]$*_`<>/@~]/g, character => "\\" + character);
    assert.equal(plan.source, source.replace(needle, escaped));
    source = plan.source;
  }
});

import { findMetadataTitle } from "../../web/src/lib/prosemirror/metadata-title.js";
import { typstFrontmatter } from "../../web/src/lib/prosemirror/typst-frontmatter.js";
test("template fields containing executable content retain protected fallback", () => {
  const source = '#show: paper.with(title: [#compute()], abstract: [#if flag [Generated]])';
  assert.equal(findMetadataTitle(source, "typst"), null);
  assert.equal(typstFrontmatter(source).length, 0);
});

test("literal title punctuation survives a round trip", () => {
  const source = "#show: paper.with(title: [Rain / clouds])\n\nAfter.\n";
  assert.equal(serialize(parse(source, "typst"), "typst"), source);
});
