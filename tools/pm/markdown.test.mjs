import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const markdown = `---
title: "A paper"
author: Ada
format:
  html:
    toc: true
---

# Introduction

This is **important** prose beside an image ![chart](figures/chart.png "Chart") and inline math $x + 1$.

## Methods

- first item
- second item

\`\`\`{r, echo=FALSE, fig-width=7}
mean(c(1, 2, 3))
\`\`\`
`;

const quarto = `---
title: "Quarto paper"
format: html
execute:
  echo: false
---

# Results

The **estimated effect** is $\\tau = 0.4$.

![Estimated effect](figures/effect.png){width=78%}

\`\`\`{python, echo=FALSE}
print("kept as code")
\`\`\`
`;

function pmDoc(source, format) {
  return schema.nodeFromJSON(parse(source, format));
}

function editText(doc, needle, replacement) {
  let from;
  doc.descendants((node, position) => {
    if (node.isText && from === undefined) {
      const offset = node.text.indexOf(needle);
      if (offset >= 0) from = position + offset;
    }
  });
  assert.notEqual(from, undefined, `text not found in ProseMirror document: ${needle}`);
  const tr = new Transform(doc);
  tr.replaceWith(from, from + needle.length, schema.text(replacement, doc.resolve(from + 1).marks()));
  return tr.doc;
}

test("Markdown and Quarto round trip YAML, blocks, images, and math", () => {
  for (const [format, source] of [["markdown", markdown], ["quarto", quarto]]) {
    const doc = pmDoc(source, format);
    doc.check();
    assert.equal(serialize(doc.toJSON(), format), source);
    let heading = false, raw = false;
    doc.descendants(node => { heading ||= node.type.name === "heading"; raw ||= node.type.name === (format === "quarto" ? "quarto_cell" : "raw_block"); });
    assert(heading);
    assert(raw);
  }
});

test("editing prose preserves YAML, fenced options, and neighboring source", () => {
  for (const [format, source, needle, replacement] of [
    ["markdown", markdown, "important", "useful"],
    ["quarto", quarto, "estimated effect", "measured effect"],
  ]) {
    const doc = pmDoc(source, format);
    const changed = editText(doc, needle, replacement);
    const output = serialize(changed.toJSON(), format);
    assert.equal(output, source.replace(needle, replacement));
    assert(output.includes("echo=FALSE") || output.includes("echo: false"));
    assert(output.includes("figures/"));
    assert.equal(serialize(schema.nodeFromJSON(parse(output, format)).toJSON(), format), output);
  }
});

test("Quarto styled spans keep nested emphasis editable and preserve native spelling", () => {
  for (const [source, needle] of [
    ["A [**bold**]{.underline} label.", "bold"],
    ["A [*quiet emphasis* and **bold detail**]{.custom-style} label.", "bold detail"],
    ["A [**first**]{.underline}[**second**]{.underline} labels.", "second"],
  ]) {
    const doc = pmDoc(source, "quarto");
    let nested = false;
    doc.descendants(node => {
      if (!node.isText) return;
      const marks = node.marks.map(mark => mark.type.name);
      if (marks.includes("underline") || marks.includes("span")) nested ||= marks.some(name => name === "strong" || name === "em");
    });
    assert.equal(nested, true, "the inner emphasis is a regular editable mark inside the styled span");
    assert.equal(serialize(doc.toJSON(), "quarto"), source);
    const changed = editText(doc, needle, "clear");
    assert.equal(serialize(changed.toJSON(), "quarto"), source.replace(needle, "clear"));
    assert.equal(serialize(schema.nodeFromJSON(parse(serialize(changed.toJSON(), "quarto"), "quarto")).toJSON(), "quarto"), source.replace(needle, "clear"));
  }
});

test("inserting a paragraph keeps front matter and fenced code intact", () => {
  for (const [format, source, after, paragraph] of [
    ["markdown", markdown, "This is **important** prose beside an image ![chart](figures/chart.png \"Chart\") and inline math $x + 1$.", "An inserted paragraph."],
    ["quarto", quarto, "The **estimated effect** is $\\tau = 0.4$.", "A new interpretation."],
  ]) {
    const doc = pmDoc(source, format);
    let position;
    doc.forEach((node, offset) => {
      if (node.type.name === "paragraph" && node.textContent.startsWith(after.replaceAll("*", "").slice(0, 16))) position = offset + node.nodeSize;
    });
    assert.notEqual(position, undefined);
    const inserted = schema.nodes.paragraph.create(null, schema.text(paragraph));
    const tr = new Transform(doc);
    tr.insert(position, inserted);
    const changed = tr.doc;
    const output = serialize(changed.toJSON(), format);
    assert(output.includes(after + "\n\n" + paragraph + "\n"));
    assert(output.includes("title:"));
    assert(output.includes("print(\"kept as code\")") || output.includes("mean(c(1, 2, 3))"));
    assert.equal(serialize(schema.nodeFromJSON(parse(output, format)).toJSON(), format), output);
  }
});

test("Markdown and Quarto inline syntax stays atomic and survives surrounding edits", () => {
  const fixtures = [
    ["markdown", "##   Header ###\r\n\r\nBefore `**code** @not-a-citation` and ``a `tick` inside``. [click **label**](https://example.org/a_(b)?x=1&y=2 \"title, punctuation\") [@doe2020; -@smith_2021, pp. 3–5] and @jones2022.\r\n\r\n+  list item\r\n03)  ordered item\r\n"],
    ["quarto", "---\ntitle: Inline fidelity\n---\n\n##   Header ###\n\nBefore `**code** @not-a-citation` and ``a `tick` inside``. [click **label**](https://example.org/a_(b)?x=1&y=2 \"title, punctuation\") [@doe2020; -@smith_2021, pp. 3–5] and @jones2022. {{< meta project.title >}} {{% var sample %}}\n\n+  list item\n03)  ordered item\n"],
  ];
  for (const [format, source] of fixtures) {
    const doc = pmDoc(source, format);
    const rawValues = [];
    doc.descendants(node => { if (node.type.name === "raw_inline") rawValues.push(node.attrs.value); });
    for (const token of [
      "`**code** @not-a-citation`",
      "``a `tick` inside``",
      "[@doe2020; -@smith_2021, pp. 3–5]",
      "@jones2022",
    ]) assert(rawValues.includes(token), `${format} should keep ${token} as one raw inline atom`);
    const linked = [];
    doc.descendants(node => {
      if (node.isText && node.marks.some(mark => mark.type.name === "link")) linked.push(node);
    });
    const formatted = linked.find(node => node.text === "label");
    assert(formatted, `${format} exposes formatted link label as editable text`);
    assert(formatted.marks.some(mark => mark.type.name === "strong"));
    const linkMark = formatted.marks.find(mark => mark.type.name === "link");
    assert.equal(linkMark.attrs.destination, "https://example.org/a_(b)?x=1&y=2");
    assert.equal(linkMark.attrs.title, '"title, punctuation"');
    if (format === "quarto") {
      assert(rawValues.includes("{{< meta project.title >}}"));
      assert(rawValues.includes("{{% var sample %}}"));
    }

    for (const [needle, replacement] of [["Header", "Retitled"], ["Before", "After"], ["list item", "list entry"], ["ordered item", "renumbered item"]]) {
      const changed = editText(doc, needle, replacement);
      assert.equal(serialize(changed.toJSON(), format), source.replace(needle, replacement), `${format} edit of ${needle} should preserve every other byte`);
    }
  }
});
