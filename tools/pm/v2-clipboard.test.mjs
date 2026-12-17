import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { sourceRange } from "../../web/src/lib/prosemirror-v2/clipboard.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";

const fixtures = JSON.parse(await readFile(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url), "utf8"));
const spellings = {
  latex: { bold: ["\\textbf{", "}"], escape: "\\%", object: "\\cite{smith2020}", comment: "% kept note" },
  typst: { bold: ["*", "*"], escape: "\\#", object: "`x_y`", comment: "// kept note" },
  markdown: { bold: ["**", "**"], escape: "\\*", object: "`x_y`", comment: "<!-- kept note -->" },
  quarto: { bold: ["**", "**"], escape: "\\*", object: "`x_y`", comment: "<!-- kept note -->" },
};
const items = blocks => blocks.flatMap(block => block.kind === "opaque" ? [block]
  : [...(block.inline || []), ...items(block.children || [])]);
/** The pieces a visual selection of this native span would contain. */
const pieces = (snapshot, from, to) => items(snapshot.blocks).filter(item => Math.max(from, item.from) < Math.min(to, item.to)).map(item =>
  item.kind === "opaque" ? { from: item.from, to: item.to } : item.value != null ? { id: item.id, from: 0, to: item.text.length }
    : { id: item.id, from: Math.max(from, item.from) - item.from, to: Math.min(to, item.to) - item.from });
/** Copy from the start of `first` to the end of `last`. */
const copy = (source, format, first, last) => copyFrom(parseDocument(source, format), first, last);
const copyFrom = (snapshot, first, last = first) => {
  const { source } = snapshot, from = source.indexOf(first), to = source.indexOf(last, from) + last.length;
  assert.equal(from >= 0 && to >= from + first.length, true, `${first}..${last} is in the source`);
  const range = sourceRange(snapshot, pieces(snapshot, from, to));
  return range && source.slice(range.from, range.to);
};

for (const [format, { bold: [open, close], escape, object, comment }] of Object.entries(spellings)) {
  const bold = `${open}bold words${close}`;
  const source = `Alpha beta ${bold} rate ${escape} see ${object} end.\n\n${comment}\n\nGamma delta.`;
  test(`${format}: copied text is an exact native slice`, () => {
    assert.equal(copy(source, format, "pha"), "pha");
    assert.equal(copy(source, format, escape), escape);
    assert.equal(copy(source, format, "ate", "see"), `ate ${escape} see`);
    assert.equal(copy(source, format, object), object);
    assert.equal(copy(source, format, "see", "end"), `see ${object} end`);
    assert.equal(copy(source, format, "end", "Gamma"), `end.\n\n${comment}\n\nGamma`);
    const crlf = source.replaceAll("\n", "\r\n");
    assert.equal(copy(crlf, format, "end", "Gamma"), `end.\r\n\r\n${comment}\r\n\r\nGamma`);
  });
  test(`${format}: style delimiters travel together or not at all`, () => {
    assert.equal(copy(source, format, "bold words"), bold);
    assert.equal(copy(source, format, "words"), "words");
    assert.equal(copy(source, format, "bold"), "bold");
    assert.equal(copy(source, format, "beta", "bold"), `beta ${bold}`);
    assert.equal(copy(source, format, "words", "rate"), `${bold} rate`);
    assert.equal(copy(source, format, "beta", "rate"), `beta ${bold} rate`);
    const formula = `Pre ${open}$x$${close} post.`;
    assert.equal(copy(formula, format, "Pre", "$x$"), `Pre ${open}$x$${close}`, "a wrapper around only an object is still known");
    assert.equal(copy(formula, format, "$x$"), `${open}$x$${close}`);
    assert.equal(copy(formula, format, "post"), "post");
  });
  test(`${format}: deleting one whole styled field removes exactly the copied range`, () => {
    const snapshot = parseDocument(source, format), field = snapshot.fields.find(item => item.text === "bold words");
    const selected = { id: field.id, from: 0, to: field.text.length }, range = sourceRange(snapshot, [selected]);
    const plan = planEdit(snapshot, { ...selected, kind: "replace", text: "" });
    assert.deepEqual(plan.changes.map(({ from, to }) => ({ from, to })), [range]);
    assert.equal(plan.source, source.replace(bold, ""));
  });
}

test("nested styles in real fixtures grow one complete wrapper at a time", () => {
  for (const [id, first, last, expected] of [
    ["latex.inline.nested-marks", "very", "very", "\\emph{very}"],
    ["latex.inline.nested-marks", "very", "important", "\\textbf{\\emph{very} important}"],
    ["latex.inline.nested-marks", "ery", "impor", "\\emph{very} impor"],
    ["latex.inline.nested-marks", "important", "to the", "\\textbf{\\emph{very} important} to the"],
    ["latex.inline.nested-marks", "claim", "claim", "\\textbf{claim}"],
    ["markdown.emphasis.nested-marks", "strong", "strong", "**strong**"],
    ["markdown.emphasis.nested-marks", "Emphasis", "inside", "*Emphasis with **strong** inside*"],
    ["typst.marks.nested-strong-emph", "emphasised", "span", "_and emphasised_ span"],
    ["typst.marks.nested-strong-emph", "strong", "emphasised", "strong _and emphasised_"],
    ["typst.marks.nested-strong-emph", "strong", "span", "*strong _and emphasised_ span*"],
  ]) {
    const { source, format } = fixtures.find(fixture => fixture.id === id);
    assert.equal(copy(source, format, first, last), expected, `${id}: ${first}..${last}`);
  }
});

/**
 * A hand-built paragraph with `field.link`, which this module only consumes.
 * Parts are located in order; links and bolds are [whole, body] spellings.
 * Like the parser, protected objects get no `link`.
 */
const linked = (source, parts, links, bolds = []) => {
  const spans = pairs => pairs.map(([whole, body]) => {
    const from = source.indexOf(whole), bodyFrom = source.indexOf(body, from);
    assert.equal(from >= 0 && bodyFrom > from, true, `${whole} is in the source`);
    return { from, to: from + whole.length, bodyFrom, bodyTo: bodyFrom + body.length };
  });
  const linkSpans = spans(links), boldSpans = spans(bolds);
  let cursor = 0;
  const inline = parts.map((part, index) => {
    const { text, ...extra } = typeof part === "string" ? { text: part } : part, from = source.indexOf(text, cursor), to = from + text.length;
    assert.equal(from >= cursor, true, `${text} is in the source`);
    cursor = to;
    const inside = span => from >= span.bodyFrom && to <= span.bodyTo, link = linkSpans.find(inside);
    const item = { from, to, text, wrappers: boldSpans.filter(inside).map(span => ({ mark: "strong", ...span })), ...extra };
    return item.kind === "opaque" ? item : { id: `f${index}`, ...item,
      ...(link ? { link: { from: link.from, to: link.to, labelFrom: link.bodyFrom, labelTo: link.bodyTo } } : {}) };
  });
  return { source, fields: inline.filter(item => item.id), blocks: [{ kind: "prose", from: 0, to: source.length, inline }] };
};
const copies = (snapshot, cases) => {
  for (const [first, last, expected] of cases) assert.equal(copyFrom(snapshot, first, last), expected, `${snapshot.source}: ${first}..${last}`);
};

test("a link label is text, and crossing its edge takes the whole link", () => {
  const link = '[the paper](https://a.org/x "Title"){.cite}';
  copies(linked(`See ${link} now.`, ["See ", "the paper", " now."], [[link, "the paper"]]), [
    ["paper", "paper", "paper"], ["the paper", "the paper", "the paper"], ["See", "See", "See"],
    ["See", "the", `See ${link}`], ["paper", "now", `${link} now`], ["See", "now", `See ${link} now`],
  ]);
  copies(linked("A [one](u) and [two](v) end.", ["A ", "one", " and ", "two", " end."], [["[one](u)", "one"], ["[two](v)", "two"]]), [
    ["ne", "tw", "[one](u) and [two](v)"], ["one", "and", "[one](u) and"], ["and", "two", "and [two](v)"],
  ]);
});

test("several fields in one label stay text until an edge is crossed", () => {
  const label = "a \\* b $x$ c", link = `[${label}](u)`;
  copies(linked(`Go ${link} on.`, ["Go ", "a ", { text: "\\*", value: "*" }, " b ", { text: "$x$", kind: "opaque" }, " c", " on."], [[link, label]]), [
    ["\\*", "b", "\\* b"], ["b", "$x$", "b $x$"], ["a", "c", label],
    ["Go", "$x$", `Go ${link}`], ["$x$", "on", `${link} on`],
  ]);
});

test("links and bold grow together until nothing changes", () => {
  copies(linked("Go [**a** b](u) on.", ["Go ", "a", " b", " on."], [["[**a** b](u)", "**a** b"]], [["**a**", "a"]]), [
    ["a", "a", "**a**"], ["a", "b", "**a** b"], ["Go", "a", "Go [**a** b](u)"], ["b", "on", "[**a** b](u) on"],
  ]);
  copies(linked("Go [**a**](u) on.", ["Go ", "a", " on."], [["[**a**](u)", "**a**"]], [["**a**", "a"]]), [
    ["a", "a", "**a**"], ["a", "on", "[**a**](u) on"],
  ]);
  copies(linked("Go **see [a](u)** on.", ["Go ", "see ", "a", " on."], [["[a](u)", "a"]], [["**see [a](u)**", "see [a](u)"]]), [
    ["a", "a", "a"], ["ee", "a", "ee [a](u)"], ["see", "a", "**see [a](u)**"], ["a", "on", "**see [a](u)** on"],
  ]);
  copies(linked("Go **[a](u)** on.", ["Go ", "a", " on."], [["[a](u)", "a"]], [["**[a](u)**", "[a](u)"]]), [
    ["a", "a", "a"], ["Go", "a", "Go **[a](u)**"],
  ]);
});

test("links across CRLF blocks are copied whole", () => {
  const snapshot = linked("One [two](u).\r\n\r\nThree [four](v).", ["One ", "two", ".", "Three ", "four", "."],
    [["[two](u)", "two"], ["[four](v)", "four"]]);
  const [{ inline }] = snapshot.blocks;
  snapshot.blocks = [{ kind: "prose", inline: inline.slice(0, 3) }, { kind: "prose", inline: inline.slice(3) }];
  copies(snapshot, [["two", "Three", "[two](u).\r\n\r\nThree"], ["wo", "fo", "[two](u).\r\n\r\nThree [four](v)"]]);
});

test("unproven pieces have no range", () => {
  const snapshot = parseDocument("One \\* two.\n\nThree.", "markdown");
  const [one, escape, two] = snapshot.fields;
  const whole = field => ({ id: field.id, from: 0, to: field.text.length });
  assert.deepEqual(sourceRange(snapshot, [whole(one), whole(escape), whole(two)]), { from: 0, to: two.to });
  for (const refused of [[], [{ id: "f99", from: 0, to: 1 }], [{ id: one.id, from: 1, to: 1 }], [{ id: one.id, from: -1, to: 1 }],
    [{ id: one.id, from: 0, to: one.text.length + 1 }], [{ id: one.id, from: 0.5, to: 1 }], [{ id: escape.id, from: 0, to: 1 }],
    [whole(two), whole(one)], [whole(one), whole(one)], [{ from: null, to: null }], [{ from: 0, to: 999 }]]) {
    assert.equal(sourceRange(snapshot, refused), null, JSON.stringify(refused));
  }
});
