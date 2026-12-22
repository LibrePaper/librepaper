import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const parse = source => parseDocument(source, "typst");
const visible = snapshot => snapshot.fields.map(field => field.value ?? field.text);
const figure = caption => `#figure(image("a.png"), caption: [${caption}]) <fig>`;

/** Insert `text` at `at`, and require that the plan writes exactly `spelling` there. */
function type(source, at, text, spelling = text) {
  const snapshot = parse(source);
  const field = snapshot.fields.find(field => field.value == null && field.from <= at && field.to >= at);
  assert.ok(field, `nothing is editable at ${at} in ${source}`);
  const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: at - field.from, to: at - field.from, text });
  assert.ok(plan, `${text} was refused in ${source}`);
  assert.equal(plan.source, source.slice(0, at) + spelling + source.slice(at));
  return plan.source;
}

const bodies = {
  figure: figure("Alpha target beta"),
  "figure with a comment": '#figure(\n  image("a.png", width: 40%),\n  caption: [Alpha target beta], // note )\n)',
  "figure with a code body": '#figure(\n  raw("print(1 + 1)", lang: "python"),\n  caption: [Alpha target beta],\n  supplement: [Fig.],\n)',
  context: "#context [\n  Now: #counter(heading).at(<intro>) \\\n  Alpha target beta\n]",
  place: "#place(top + right, float: true)[Alpha target beta]",
  "nested place": "#place(bottom)[\n  #rect(width: 100%)[Alpha target beta]\n]",
  block: "#block[\nAlpha target beta\n]",
  quote: "#quote(block: true, attribution: [A (b])[Alpha target beta]",
  text: "#text(size: 9pt)[Alpha target beta]",
  strong: "#strong[Alpha target beta]",
  emph: "Read #emph[Alpha target beta] here.",
  "table cell": "#table(columns: 2, [Alpha target beta], [Other])",
};
// The text field that holds the typed place. A paragraph on its own line keeps that line's indentation.
const fieldText = { context: "  Alpha target beta" };
const typed = [["(", "("], [")", ")"], ['"', '"'], ["{", "\\{"], ["}", "\\}"], ["[", "\\["], ["]", "\\]"],
  ["(a", "(a"], ["b)", "b)"], [":)", ":)"], [":(", ":("], ["(c)", "(c)"]];

for (const [name, body] of Object.entries(bodies)) for (const newline of ["\n", "\r\n"]) {
  test(`${name}: typed punctuation is text and the body stays editable ${newline.length}`, () => {
    const source = `Before.\n\n${body}\n\nAfter.`.replaceAll("\n", newline), at = source.indexOf("target") + 3;
    assert.ok(visible(parse(source)).includes(fieldText[name] ?? "Alpha target beta"));
    for (const [text, spelling] of typed) {
      const next = type(source, at, text, spelling), joined = visible(parse(next)).join("");
      assert.ok(joined.includes(`Alpha tar${text}get beta`), `${text}: ${joined}`);
      assert.ok(joined.endsWith("After."), text);
      const last = type(next, at + spelling.length + 1, "x");
      assert.ok(visible(parse(last)).join("").includes(`Alpha tar${text}gxet beta`), text);
    }
  });
}
test("a context body is split at its call and its line break, and nothing native is text", () => {
  for (const newline of ["\n", "\r\n"]) {
    const source = `Before.\n\n${bodies.context}\n\nAfter.`.replaceAll("\n", newline), snapshot = parse(source);
    assert.deepEqual(visible(snapshot), ["Before.", "  Now: ", " ", "  Alpha target beta", "After."]);
    const body = snapshot.blocks[1], call = body.children[0].inline[1];
    assert.equal(source.slice(body.from, body.to), bodies.context.replaceAll("\n", newline));
    assert.equal(call.kind, "opaque");
    assert.equal(source.slice(call.from, call.to), "#counter(heading).at(<intro>)");
  }
});
test("an opening parenthesis can be followed by its closing one", () => {
  let source = figure("Alpha target beta");
  const at = source.indexOf("target");
  source = type(source, at, "(");
  source = type(source, at + 7, ")");
  assert.equal(source, figure("Alpha (target) beta"));
  assert.deepEqual(visible(parse(source)), ["Alpha (target) beta"]);
});
test("a whole body can become one punctuation character", () => {
  for (const [text, spelling] of typed) for (const wrap of [figure, body => `#block[\n${body}\n]`, body => `#context [${body}]`]) {
    const source = wrap("Alpha"), snapshot = parse(source), field = snapshot.fields[0];
    const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 5, text });
    assert.equal(plan.source, wrap(spelling));
    assert.equal(visible(parse(plan.source)).join(""), text);
  }
});

test("only markup syntax counts inside a caption", () => {
  for (const [caption, expected] of [
    ["a) first case", ["a) first case"]],
    ["(open", ["(open"]],
    ["fine :)", ["fine :)"]],
    ['5" wide', ['5" wide']],
    ["a {b} c", ["a ", " c"]],
    ["a } b", ["a ", " b"]],
    ["see [b) c] end", ["see [b) c] end"]],
    ["see [b [(c] d] end", ["see [b [(c] d] end"]],
    ["a \\] b) \\[ c", ["a ", "]", " b) ", "[", " c"]],
    ["see `]` b) end", ["see ", "]", " b) end"]],
    ["see ```]``` b) end", ["see ", " b) end"]],
    ["let $]$ b) end", ["let ", " b) end"]],
    ['let $x "$]" y$ b) end', ["let ", " b) end"]],
    ["a /* ] ) */ b) end", ["a ", " b) end"]],
    ["so #emph[x) y] end", ["so ", "x) y", " end"]],
    ['see #link("a)b")[x) y] end', ["see ", "x) y", " end"]],
    ['see #f("]", (1, ")"))[b) c] end', ["see ", " end"]],
  ]) {
    const source = figure(caption), snapshot = parse(`${source}\n\nAfter.`);
    assert.equal(snapshot.blocks[0].kind, "container", caption);
    assert.equal(snapshot.blocks[0].to, source.length, caption);
    assert.deepEqual(visible(snapshot), [...expected, "After."], caption);
  }
});
test("comments, code statements and links do not move the end of a body", () => {
  for (const newline of ["\n", "\r\n"]) for (const caption of [
    "a // ] (\n b) end",
    "#set text(red); b) end",
    '#let x = "]"\n b) end',
    '#if x == "]" [b) c] else { "]" } d) end',
    "#for x in (1, 2) [(#x] d) end",
    "#context counter(page).display() d) end",
    'a #context { let x = "]"; [b) c] } d) end',
    "see https://x.org/a)b end",
    "see https://x.org/a//b (end",
    "see (https://x.org/a) end",
  ]) {
    const source = figure(caption).replaceAll("\n", newline), snapshot = parse(`${source}${newline}${newline}After.`);
    assert.equal(snapshot.blocks[0].kind, "container", caption);
    assert.equal(snapshot.blocks[0].to, source.length, caption);
    assert.equal(snapshot.fields.at(-1).text, "After.", caption);
  }
});
test("literal parentheses in an unknown call do not protect what follows", () => {
  for (const call of ["#custom[a) b]", '#custom[5" b]', "#custom(note: [(a])[\n  b) c\n]"]) {
    const snapshot = parse(`${call}\n\nAfter.`);
    assert.equal(snapshot.blocks[0].kind, "opaque", call);
    assert.deepEqual(visible(snapshot), ["After."], call);
  }
});
test("malformed bodies stay protected", () => {
  for (const source of [figure("a $x b"), figure("a `x b"), figure("a [b"), figure("a #f(x] b"), figure("a] b"), figure("a /* b"),
    '#figure(image("a.png"}, caption: [a])', '#figure(image("a.png), caption: [a])', "#block(fill: (red)[a", "#context [a"]) {
    const snapshot = parse(`${source}\n\nAfter.`);
    assert.equal(snapshot.blocks[0].kind, "opaque", source);
    assert.equal(snapshot.fields.some(field => field.from < source.length), false, source);
  }
  assert.deepEqual(visible(parse("Read #emph[a $x b] end.")), ["Read "]);
});
test("table cells keep their rules", () => {
  assert.deepEqual(visible(parse('#table(columns: 2, [a) b], [(c], [5" d], [e `]` f])')), ["a) b", "(c", '5" d', "e ", "]", " f"]);
  for (const cell of ["[#set text(red); B]", "[A) #f(x]", "[$x]"]) assert.equal(parse(`#table(columns: 1, ${cell})`).fields.length, 0, cell);
});
