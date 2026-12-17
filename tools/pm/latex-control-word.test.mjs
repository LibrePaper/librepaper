import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";

const r = String.raw;
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const load = source => schema.nodeFromJSON(parse(source, "latex"));
const rawOf = node => node.attrs.raw ?? node.attrs.value;
const open = source => {
  assert.equal(serialize(parse(source, "latex"), "latex"), source, "unedited source round trips");
  return { source, state: EditorState.create({ schema, doc: load(source) }) };
};
// One string per textblock, with each inline atom shown as <native source>.
const shape = doc => {
  const blocks = [];
  doc.descendants(node => {
    if (!node.isTextblock) return true;
    let text = "";
    node.forEach(child => { text += child.isText ? child.text : `<${rawOf(child)}>`; });
    blocks.push(text);
    return false;
  });
  return blocks;
};
const plan = ({ source, state }, transactions, after) => planTransaction({
  before: state, after, source, format: "latex", map: createPositionMap(load(source), source, "latex"), transactions,
});
// Commit as the editor does: the live document stays unless the edit needs a reparse.
const commit = (context, build) => {
  const tr = build(context.state.tr);
  let state = context.state.apply(tr);
  const result = plan(context, [tr], state);
  assert.equal(result.reason, undefined);
  const fresh = load(result.source);
  if (transactionChangesContextDefinition([tr], "latex")) state = state.apply(applyProjectionUpdate(state.tr, fresh));
  assert.deepEqual(shape(state.doc), shape(fresh), "the live document matches a fresh parse");
  assert.equal(serialize(parse(result.source, "latex"), "latex"), result.source);
  return { source: result.source, state };
};

const atom = (doc, raw) => {
  let found = null;
  doc.descendants((node, pos) => {
    if (!found && node.isInline && !node.isText && rawOf(node) === raw) found = { from: pos, to: pos + node.nodeSize };
  });
  assert.ok(found, `expected atom ${raw}`);
  return found;
};
const text = (doc, value) => {
  let found = null;
  doc.descendants((node, pos) => {
    const at = node.isText ? node.text.indexOf(value) : -1;
    if (!found && at >= 0) found = { from: pos + at, to: pos + at + value.length };
  });
  assert.ok(found, `expected text ${JSON.stringify(value)}`);
  return found;
};
const typeAfterAtom = (raw, value) => tr => tr.insertText(value, atom(tr.doc, raw).to);
const typeAfterText = (before, value) => tr => tr.insertText(value, text(tr.doc, before).to);
const replace = (value, next) => tr => {
  const { from, to } = text(tr.doc, value);
  return next ? tr.insertText(next, from, to) : tr.delete(from, to);
};
const deleteAtom = raw => tr => {
  const { from, to } = atom(tr.doc, raw);
  return tr.delete(from, to);
};
const unbold = value => tr => {
  const { from, to } = text(tr.doc, value);
  return tr.removeMark(from, to, schema.marks.strong);
};

const figure = caption => `\\begin{figure}\n\\includegraphics{plot.png}\n\\caption{${caption}}\n\\end{figure}\n`;
const table = cell => `\\begin{tabular}{ll}\n${cell} & yes \\\\\nOther & no \\\\\n\\end{tabular}\n`;
const list = item => `\\begin{itemize}\n\\item ${item}\n\\item Next\n\\end{itemize}\n`;

// Each case lists consecutive edits with the exact source after each one.
const cases = [
  ["typing letters adds one terminator", "Done \\checkmark today.\n", [
    [typeAfterAtom(r`\checkmark`, "a"), "Done \\checkmark{}a today.\n"],
    [typeAfterText("a", "b"), "Done \\checkmark{}ab today.\n"],
    [typeAfterAtom(r`\checkmark{}`, "c"), "Done \\checkmark{}cab today.\n"],
  ]],
  ["a name at the end of a paragraph", "Set in \\LaTeX\n", [
    [typeAfterAtom(r`\LaTeX`, "s"), "Set in \\LaTeX{}s\n"],
    [typeAfterText("s", "!"), "Set in \\LaTeX{}s!\n"],
  ]],
  ["a rendered symbol", "Wait \\ldots now.\n", [
    [typeAfterAtom(r`\ldots`, "a"), "Wait \\ldots{}a now.\n"],
    [typeAfterText("a now", "s"), "Wait \\ldots{}a nows.\n"],
  ]],
  ["the at sign continues a scanned name", "Done \\checkmark today.\n", [
    [typeAfterAtom(r`\checkmark`, "@"), "Done \\checkmark{}@ today.\n"],
    [typeAfterText("@", "a"), "Done \\checkmark{}@a today.\n"],
  ]],
  ["pasting a word", "Done \\checkmark today.\n", [
    [typeAfterAtom(r`\checkmark`, "word"), "Done \\checkmark{}word today.\n"],
    [typeAfterText("word", "s"), "Done \\checkmark{}words today.\n"],
  ]],
  ["bold text brings its own command", "Done \\checkmark today.\n", [
    [tr => tr.insert(atom(tr.doc, r`\checkmark`).to, schema.text("a", [schema.marks.strong.create()])),
      "Done \\checkmark\\textbf{a} today.\n"],
    [typeAfterText("today", "s"), "Done \\checkmark\\textbf{a} todays.\n"],
  ]],
  ["a digit needs nothing until it is deleted before a letter", "Done \\checkmark today.\n", [
    [typeAfterAtom(r`\checkmark`, "1"), "Done \\checkmark1 today.\n"],
    [typeAfterText("1", "b"), "Done \\checkmark1b today.\n"],
    [replace("1", ""), "Done \\checkmark{}b today.\n"],
    [typeAfterText("b", "c"), "Done \\checkmark{}bc today.\n"],
  ]],
  ["punctuation needs nothing", "Done \\checkmark today.\n", [
    [typeAfterAtom(r`\checkmark`, ","), "Done \\checkmark, today.\n"],
    [typeAfterText(",", "a"), "Done \\checkmark,a today.\n"],
  ]],
  ["a typed space stays a plain space", "Done \\checkmark, today.\n", [
    [typeAfterAtom(r`\checkmark`, " "), "Done \\checkmark , today.\n"],
    [typeAfterAtom(r`\checkmark`, "a"), "Done \\checkmark{}a , today.\n"],
  ]],
  ["deleting the space before a word", "Done \\checkmark word here.\n", [
    [tr => tr.delete(atom(tr.doc, r`\checkmark`).to, text(tr.doc, "word").from), "Done \\checkmark{}word here.\n"],
    [typeAfterText("word", "s"), "Done \\checkmark{}words here.\n"],
  ]],
  ["deleting text up to a word", "Done \\checkmark, 12 word here.\n", [
    [replace(", 12 ", ""), "Done \\checkmark{}word here.\n"],
    [replace("word", "x"), "Done \\checkmark{}x here.\n"],
  ]],
  ["deleting an atom before a letter", "See \\checkmark$x$bar now.\n", [
    [deleteAtom("$x$"), "See \\checkmark{}bar now.\n"],
    [typeAfterText("bar", "s"), "See \\checkmark{}bars now.\n"],
  ]],
  ["replacing a selection that starts at the atom", "Done \\checkmark 12 here.\n", [
    [replace(" 12", "ok"), "Done \\checkmark{}ok here.\n"],
    [replace("ok", "no"), "Done \\checkmark{}no here.\n"],
  ]],
  ["replacing a selection that ends at the atom", "Done \\checkmark today.\n", [
    [replace("Done ", "So"), "So\\checkmark today.\n"],
    [typeAfterText("So", "x"), "Sox\\checkmark today.\n"],
  ]],
  ["removing bold after the atom", "Done \\checkmark\\textbf{word} ok.\n", [
    [unbold("word"), "Done \\checkmark{}word ok.\n"],
    [typeAfterText("word", "s"), "Done \\checkmark{}words ok.\n"],
  ]],
  ["an atom inside bold text ends in a brace", "Done \\textbf{\\checkmark} today.\n", [
    [typeAfterAtom(r`\textbf{\checkmark}`, "a"), "Done \\textbf{\\checkmark}a today.\n"],
    [typeAfterText("a", "b"), "Done \\textbf{\\checkmark}ab today.\n"],
  ]],
  ["a table cell", table(r`Yield \checkmark`), [
    [typeAfterAtom(r`\checkmark`, "a"), table(r`Yield \checkmark{}a`)],
    [tr => tr.insertText("b", atom(tr.doc, r`\checkmark{}`).to + 1), table(r`Yield \checkmark{}ab`)],
  ]],
  ["a caption", figure(r`Yield \checkmark`), [
    [typeAfterAtom(r`\checkmark`, "a"), figure(r`Yield \checkmark{}a`)],
    [typeAfterText("a", "b"), figure(r`Yield \checkmark{}ab`)],
  ]],
  ["a heading", "\\section{Done \\checkmark}\n", [
    [typeAfterAtom(r`\checkmark`, "a"), "\\section{Done \\checkmark{}a}\n"],
    [typeAfterText("a", "b"), "\\section{Done \\checkmark{}ab}\n"],
  ]],
  ["a list item", list(r`Done \checkmark`), [
    [typeAfterAtom(r`\checkmark`, "a"), list(r`Done \checkmark{}a`)],
    [typeAfterText("a", "b"), list(r`Done \checkmark{}ab`)],
  ]],
  ["an argument", "Done \\foo{x} today.\n", [
    [typeAfterAtom(r`\foo{x}`, "a"), "Done \\foo{x}a today.\n"],
    [typeAfterText("a", "b"), "Done \\foo{x}ab today.\n"],
  ]],
  ["a control symbol", "Up 5\\% today.\n", [
    [typeAfterAtom(r`\%`, "a"), "Up 5\\%a today.\n"],
    [typeAfterText("a", "b"), "Up 5\\%ab today.\n"],
  ]],
  ["an existing terminator", "Done \\checkmark{} today.\n", [
    [typeAfterAtom(r`\checkmark{}`, "a"), "Done \\checkmark{}a today.\n"],
    [replace("a", ""), "Done \\checkmark{} today.\n"],
  ]],
  ["a braced command", "Done {\\checkmark} today.\n", [
    [typeAfterText("}", "a"), "Done {\\checkmark}a today.\n"],
    [typeAfterAtom(r`\checkmark`, "b"), "Done {\\checkmark{}b}a today.\n"],
  ]],
  ["a line break command", "One\\newline$x$ two.\n", [
    [typeAfterAtom(r`\newline`, "a"), "One\\newline{}a$x$ two.\n"],
    [typeAfterText("a", "b"), "One\\newline{}ab$x$ two.\n"],
  ]],
  ["printbibliography", "See \\printbibliography today.\n", [
    [typeAfterAtom(r`\printbibliography`, "a"), "See \\printbibliography{}a today.\n"],
    [typeAfterText("a", "b"), "See \\printbibliography{}ab today.\n"],
  ]],
  ["a hidden noindent takes a space", "\\noindent\\textbf{Keywords:} yield.\n", [
    [unbold("Keywords:"), "\\noindent Keywords: yield.\n"],
    [typeAfterText("Keywords", "s"), "\\noindent Keywordss: yield.\n"],
  ]],
  ["a hidden item marker takes a space", "\\begin{itemize}\n\\item\\textbf{First} point\n\\item Next\n\\end{itemize}\n", [
    [unbold("First"), list("First point")],
    [typeAfterText("First", "s"), list("Firsts point")],
  ]],
];

for (const [name, source, edits] of cases) {
  test(`LaTeX control word: ${name}`, () => {
    let context = open(source);
    for (const [build, expected] of edits) {
      context = commit(context, build);
      assert.equal(context.source, expected);
    }
  });
}

test("the terminated command is read back as one atom followed by the text", () => {
  assert.deepEqual(shape(load("Done \\checkmark{}a today.\n")), [r`Done <\checkmark{}>a today.`]);
  assert.deepEqual(shape(load("Wait \\ldots{}a now.\n")), [r`Wait <\ldots{}>a now.`]);
  assert.deepEqual(shape(load("\\noindent Keywords: yield.\n")), ["Keywords: yield."]);
});

test("letters typed in one batch share one terminator", () => {
  const context = open("Done \\checkmark today.\n");
  const at = atom(context.state.doc, r`\checkmark`).to;
  const first = context.state.tr.insertText("a", at);
  const middle = context.state.apply(first);
  const second = middle.tr.insertText("b", at + 1);
  const result = plan(context, [first, second], middle.apply(second));
  assert.equal(result.reason, undefined);
  assert.equal(result.source, "Done \\checkmark{}ab today.\n");
});

test("a command shown as source text is edited as text", () => {
  const context = open("Rate \\tau here.\n");
  const tr = typeAfterText(r`\tau`, "s")(context.state.tr);
  assert.equal(plan(context, [tr], context.state.apply(tr)).source, "Rate \\taus here.\n");
});

test("re-rendering a changed block keeps the command and the letter apart", () => {
  const dropMath = node => ({
    ...node,
    ...(node.content ? { content: node.content.filter(child => child.type !== "math_inline").map(dropMath) } : {}),
  });
  for (const wrap of [value => `${value}\n`, value => `\\section{${value}}\n`, figure, table, list]) {
    const source = wrap(r`See \checkmark$x$bar`);
    assert.equal(serialize(dropMath(parse(source, "latex")), "latex"), wrap(r`See \checkmark{}bar`));
  }
});
