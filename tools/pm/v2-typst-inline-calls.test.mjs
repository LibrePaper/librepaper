import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const parse = source => parseDocument(source, "typst");
const visible = snapshot => snapshot.fields.map(field => field.value ?? field.text);
const newlines = ["\n", "\r\n"];
const native = (source, newline) => source.replaceAll("\n", newline);

/** The source ranges that the parse keeps: text fields, objects, and the syntax around call and wrapper bodies. */
function kept(snapshot) {
  const found = [];
  const visit = block => {
    if (block.kind === "opaque") found.push([block.from, block.to]);
    for (const extent of block.extents || []) found.push([extent.from, extent.bodyFrom], [extent.bodyTo, extent.to]);
    for (const item of block.inline || []) {
      found.push([item.from, item.to]);
      for (const extent of item.extents || []) found.push([extent.from, extent.bodyFrom], [extent.bodyTo, extent.to]);
    }
    (block.children || []).forEach(visit);
  };
  snapshot.blocks.forEach(visit);
  return found;
}
/** Every byte is a field, an object, call syntax, or white space between blocks. */
function assertCovered(source) {
  const seen = new Uint8Array(source.length);
  for (const [from, to] of kept(parse(source))) seen.fill(1, from, to);
  const missing = [...source].filter((_, at) => !seen[at]).join("");
  assert.equal(missing.trim(), "", `bytes outside every owner in ${JSON.stringify(source)}`);
}
/** Brackets balance once escapes are taken out. */
function balanced(source) {
  let depth = 0;
  for (const bracket of source.replace(/\\./gs, "").replace(/[^[\]]/g, "")) if ((depth += bracket === "[" ? 1 : -1) < 0) return false;
  return depth === 0;
}
/** Replace source[at, to) by `text` in the text field that holds it. Null when the plan is refused. */
function edit(source, at, text, to = at, op = { kind: "replace" }) {
  const snapshot = parse(source);
  const field = snapshot.fields.find(field => field.value == null && field.from <= at && to <= field.to);
  assert.ok(field, `nothing is editable at ${at} in ${JSON.stringify(source)}`);
  return planEdit(snapshot, { ...op, id: field.id, from: at - field.from, to: to - field.from, text });
}
const spliced = (source, at, text, to = at) => source.slice(0, at) + text + source.slice(to);

const fixture = "Before.\n\n#block(inset: 4pt)[\n  Outer text with [inner brackets] and a\n  #box(stroke: 0.5pt)[boxed [nested] part].\n]\n\nAfter.";

test("nested brackets in prose and in a call body are text, with the brackets kept in the source", () => {
  for (const newline of newlines) {
    const source = native(fixture, newline), snapshot = parse(source);
    assert.deepEqual(visible(snapshot), ["Before.", "  Outer text with [inner brackets] and a", "  ", "boxed [nested] part", ".", "After."]);
    assert.equal(snapshot.blocks.some(block => block.kind === "opaque"), false);
    assertCovered(source);
  }
  assert.deepEqual(visible(parse("Before [one [two] three] after.")), ["Before [one [two] three] after."]);
});

test("a text call in a sentence has an editable body; its arguments are not text", () => {
  const sentence = 'See #text(fill: red)[red text] and #underline[plain] then #box(stroke: 0.5pt)[boxed] and #link("https://a.org")[link]. End.';
  for (const newline of newlines) {
    const source = native(sentence, newline), snapshot = parse(source);
    assert.deepEqual(visible(snapshot), ["See ", "red text", " and ", "plain", " then ", "boxed", " and ", "link", ". End."]);
    const [call] = snapshot.fields[1].extents;
    assert.equal(source.slice(call.from, call.bodyFrom), "#text(fill: red)[");
    assert.equal(source.slice(call.bodyTo, call.to), "]");
    assert.equal(snapshot.fields.every(field => field.kind === "prose"), true);
    assertCovered(source);
    const at = source.indexOf("red text");
    assert.equal(edit(source, at, "dark", at + 3).source, spliced(source, at, "dark", at + 3));
  }
});

test("a call or link at the start of a line is a paragraph with an editable body", () => {
  for (const [source, expected] of [
    ["#box(width: 1cm)[boxed] after text.", ["boxed", " after text."]],
    ['#link("https://a.org")[home] page.', ["home", " page."]],
    ['#link(<intro>)[home [or] away]', ["home [or] away"]],
  ]) for (const newline of newlines) {
    const snapshot = parse(native(`${source}\n\nAfter.`, newline));
    assert.deepEqual(visible(snapshot), [...expected, "After."], source);
    assertCovered(native(source, newline));
  }
});

test("a link body over several lines is read through its last line", () => {
  const link = '#link("https://typst.app/home")[\n  Compose papers faster,\n  *with bold text* inside the link.\n]';
  for (const newline of newlines) {
    const source = native(`Before.\n\n${link}\n\nAfter.`, newline), snapshot = parse(source);
    assert.equal(snapshot.blocks.some(block => block.kind === "opaque"), false);
    assert.deepEqual(visible(snapshot), ["Before.", native("\n  Compose papers faster,\n  ", newline), "with bold text", native(" inside the link.\n", newline), "After."]);
    assert.deepEqual(snapshot.fields[2].marks, ["strong"]);
    assertCovered(source);
    const at = source.indexOf("papers");
    assert.equal(edit(source, at, "X", at + 6).source, spliced(source, at, "X", at + 6));
  }
  const tail = native('Before.\n\n#link("https://a.org")[\n  one\n  two] and more text.\n\nAfter.', "\n");
  assert.deepEqual(visible(parse(tail)), ["Before.", "\n  one\n  two", " and more text.", "After."]);
});

test("a body with a blank line or a block marker stays protected, as does anything chained after the call", () => {
  for (const [source, expected] of [
    ["Read #underline[one\n\ntwo] end.", ["Read ", " end."]],
    ["Read #underline[one\n- two] end.", ["Read ", " end."]],
    ["Read #underline[one\n= two] end.", ["Read ", " end."]],
    ["Read #underline[a].foo end.", ["Read ", " end."]],
    ["Read #underline[a][b] end.", ["Read ", " end."]],
    ["Read #underline[a](b) end.", ["Read ", " end."]],
    ["Read #custom[kept] end.", ["Read ", " end."]],
    ["Read #text(red) end.", ["Read ", " end."]],
    ["Read #text(fill: red).len() end.", ["Read ", " end."]],
    ['Read #link("a" + "b")[kept] end.', ["Read ", " end."]],
    ["Read #link[kept] end.", ["Read ", " end."]],
  ]) for (const newline of newlines) {
    const snapshot = parse(native(`${source}\n\nAfter.`, newline));
    assert.deepEqual(visible(snapshot), [...expected, "After."], source);
    assertCovered(native(source, newline));
  }
});

test("scripting lines keep their brackets and stay one object", () => {
  for (const source of ["#let x = [a [b] c]", "#set text(fill: red)", '#show link: it => [#it.body [x]]', "#let f(x) = text(x)[kept]"]) {
    const snapshot = parse(`${source}\n\nAfter.`);
    assert.equal(snapshot.blocks[0].kind, "opaque", source);
    assert.deepEqual(visible(snapshot), ["After."], source);
  }
});

test("brackets that do not balance, or that continue as a call, stay protected", () => {
  for (const [source, expected] of [
    ["Open [ here.", ["Open "]],
    ["Close ] here.", ["Close ", " here."]],
    ["See [x [y] now.", ["See "]],
    ["See [a](b) now.", ["See ", " now."]],
    ["Math $a[b$ then [x] end.", ["Math ", " then [x] end."]],
    ["Text [a /* ] */ b] end.", ["Text [a ", " b] end."]],
    ["Code `a]` then [x] end.", ["Code ", "a]", " then [x] end."]],
    ['A #text(font: "a]b")[x] b.', ["A ", "x", " b."]],
  ]) for (const newline of newlines) {
    assert.deepEqual(visible(parse(native(`${source}\n\nAfter.`, newline))), [...expected, "After."], source);
  }
});

test("a label after the call belongs to the call", () => {
  for (const newline of newlines) {
    const source = native("See #underline[x] <lab> end.", newline), snapshot = parse(source);
    assert.deepEqual(visible(snapshot), ["See ", "x", " end."]);
    assert.equal(snapshot.fields[1].extents[0].to, source.indexOf(" end."));
  }
});

test("table cells and figure captions read nested brackets as text", () => {
  assert.deepEqual(visible(parse("#table(columns: 1, [A [b] c])")), ["A [b] c"]);
  assert.deepEqual(visible(parse("#figure(image(\"a.png\"), caption: [Alpha [beta] gamma]) <fig>")), ["Alpha [beta] gamma"]);
});

test("a typed bracket is escaped, and a bracket is never deleted", () => {
  for (const newline of newlines) {
    const source = native(fixture, newline), at = source.indexOf("nested");
    for (const [typed, spelling] of [["[", "\\["], ["]", "\\]"], ["[]", "\\[\\]"], ["x", "x"]]) {
      const plan = edit(source, at + 2, typed);
      assert.equal(plan.source, spliced(source, at + 2, spelling), typed);
      assert.equal(balanced(plan.source), true, typed);
      assert.equal(visible(parse(plan.source)).join("").includes(`ne${typed}sted`), true, typed);
    }
    const open = source.indexOf("[nested]"), close = open + 7;
    for (const [from, to] of [[open, open + 1], [close, close + 1], [open - 2, open + 2], [close - 2, close + 2]]) {
      assert.equal(edit(source, from, "", to), null, `${from}-${to}`);
      assert.equal(edit(source, from, "Z", to), null, `${from}-${to}`);
    }
    // A whole pair, with or without its words, can go.
    for (const [from, to] of [[open, close + 1], [open - 1, close + 2], [open + 1, open + 7], [source.indexOf("boxed"), open - 1]]) {
      assert.equal(edit(source, from, "", to).source, spliced(source, from, "", to), `${from}-${to}`);
    }
    assert.equal(edit(source, open, "Z", close + 1).source, spliced(source, open, "Z", close + 1));
    const field = parse(source).fields.find(field => field.text === "boxed [nested] part");
    assert.equal(planEdit(parse(source), { kind: "replace", id: field.id, from: 0, to: field.text.length, text: "" }).source, spliced(source, field.from, "", field.to));
  }
});

test("an emptied body can be refilled and takes bold", () => {
  const source = "See #underline[x] end.", snapshot = parse(source), field = snapshot.fields[1];
  const emptied = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 1, text: "" });
  assert.equal(emptied.source, "See #underline[] end.");
  const again = parse(emptied.source);
  assert.deepEqual(visible(again), ["See ", "", " end."]);
  assert.equal(planEdit(again, { kind: "replace", id: again.fields[1].id, from: 0, to: 0, text: "Q" }).source, "See #underline[Q] end.");
  const red = parse("See #text(red)[red text] end.");
  const bold = planEdit(red, { kind: "mark", id: red.fields[1].id, from: 0, to: 3, mark: "strong" });
  assert.equal(bold.source, "See #text(red)[*red* text] end.");
  assert.equal(edit("See #text(red)[a [b] c] end.", 17, "", 20, { kind: "mark", mark: "strong" }).source, "See #text(red)[a *[b]* c] end.");
  assert.equal(edit("See #text(red)[a [b] c] end.", 15, "", 19, { kind: "mark", mark: "strong" }), null);
  assert.equal(edit("See #text(red)[a [b] c] end.", 18, "", 22, { kind: "mark", mark: "strong" }), null);
});

test("the existing styles and links keep their spelling", () => {
  const snapshot = parse('Read #strong[bold] and #emph[slant] and #link("https://a.org")[link] end.');
  assert.deepEqual(visible(snapshot), ["Read ", "bold", " and ", "slant", " and ", "link", " end."]);
  assert.deepEqual(snapshot.fields[1].marks, ["strong"]);
  assert.deepEqual(snapshot.fields[3].marks, ["em"]);
  assert.equal(snapshot.fields[5].extents.filter(extent => !extent.mark).length, 1);
});

test("Enter inside a call body is refused", () => {
  const source = "See #underline[some words] end.", snapshot = parse(source), field = snapshot.fields[1];
  assert.equal(planEdit(snapshot, { kind: "split", id: field.id, from: 4, to: 4 }), null);
});

test("a semicolon after the call ends it and is not text", () => {
  const source = "See #underline[x]; end.", snapshot = parse(source);
  assert.deepEqual(visible(snapshot), ["See ", "x", " end."]);
  assert.equal(snapshot.fields[1].extents[0].to, source.indexOf(" end."));
});

test("a list or heading marker at the start of a body keeps the call protected", () => {
  for (const body of ["- a", "+ a", "= Title", "/ term: x", "1. a", "  - a"]) {
    assert.deepEqual(visible(parse(`Read #underline[${body}] end.\n\nAfter.`)), ["Read ", " end.", "After."], body);
  }
});

test("a call that starts on the last line of a body and runs on is read whole", () => {
  const source = "Before.\n\nSee #underline[\n  one\n  two] and #box[\n  three] end.\n\nAfter.";
  assert.deepEqual(visible(parse(source)), ["Before.", "See ", "\n  one\n  two", " and ", "\n  three", " end.", "After."]);
  assertCovered(source);
});

const drawings = {
  "typst.image.fit": '#box(width: 4cm, height: 2cm, clip: true)[\n  #image("figure.png", width: 100%, height: 100%, fit: "cover")\n]',
  "typst.graphics.line-start-end": "#box(width: 4cm, height: 2cm)[\n  #line(start: (0pt, 0pt), end: (4cm, 2cm), stroke: 1pt + blue)\n]",
  "typst.graphics.chart-axis-placed-bars": "#let values = (30, 80, 55, 95)\n#box(width: 200pt, height: 110pt)[\n  #line(start: (0pt, 100pt), end: (200pt, 100pt))\n  #for (i, v) in values.enumerate() {\n    place(\n      bottom + left,\n      dx: i * 45pt + 10pt,\n      rect(width: 25pt, height: v * 1pt, fill: navy),\n    )\n  }\n]",
};
test("a box that holds only drawings and code is one protected object", () => {
  for (const [id, drawing] of Object.entries(drawings)) for (const newline of newlines) {
    const snapshot = parse(native(`${drawing}\n\nAfter.`, newline));
    assert.deepEqual(visible(snapshot), ["After."], id);
    assert.equal(snapshot.blocks.slice(0, -1).every(block => block.kind === "opaque"), true, id);
  }
  assert.deepEqual(visible(parse("A small #box(width: 2em, height: 1em, stroke: 0.5pt)[] square sits in the line.")), ["A small ", " square sits in the line."]);
  assert.deepEqual(visible(parse("Words #box(width: 1cm)[#line(length: 1cm)\n  #for i in (1, 2) { [x] }\n] end.")), ["Words ", " end."]);
});

const statements = ["#for i in (1, 2) { [x] }", "#while false { }", "#if true [a] else [b]", "#let y = 1;", "#set text(red);", "#show: it => it;",
  '#import "a.typ": b;', '#include "a.typ";', "#return 1;"];
test("control flow and definitions are never text, alone, beside words or in a sentence", () => {
  for (const statement of statements) for (const call of ["#box", "#text(red)"]) {
    assert.deepEqual(visible(parse(`Read ${call}[${statement}] end.`)), ["Read ", " end."], `${call} ${statement}`);
    assert.deepEqual(visible(parse(`Read ${call}[words ${statement} more] end.`)), ["Read ", "words ", " more", " end."], `${call} ${statement}`);
  }
  for (const statement of statements) assert.deepEqual(visible(parse(`Read ${statement} more.\n\nAfter.`)), ["Read ", " more.", "After."], statement);
});

test("a drawing beside words keeps the words, and a box that loses its words is protected", () => {
  assert.deepEqual(visible(parse("Read #box[#line(length: 1cm) caption words] end.")), ["Read ", " caption words", " end."]);
  const source = "See #box[word] end.", snapshot = parse(source);
  const emptied = planEdit(snapshot, { kind: "replace", id: snapshot.fields[1].id, from: 0, to: 4, text: "" });
  assert.equal(emptied.source, "See #box[] end.");
  assert.deepEqual(visible(parse(emptied.source)), ["See ", " end."]);
});

test("deeply nested calls are read in a single pass", () => {
  const nest = inner => `See ${"#text(red)[".repeat(60)}${inner}${"]".repeat(60)} end.`;
  assert.deepEqual(visible(parse(nest("word"))), ["See ", "word", " end."]);
  assert.deepEqual(visible(parse(nest("#line(length: 1cm)"))), ["See ", " end."]);
});

test("a link around only an image is protected, and an empty link is not", () => {
  assert.deepEqual(visible(parse('Read #box[ #link("u")[#image("a.png")] ] end.')), ["Read ", " end."]);
  assert.deepEqual(visible(parse('Read #link("u")[#image("a.png")] end.')), ["Read ", " end."]);
  assert.deepEqual(visible(parse('See #link("u")[] end.')), ["See ", "", " end."]);
});
