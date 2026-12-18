import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { splitListItem } from "prosemirror-schema-list";
import { EditorState, TextSelection } from "prosemirror-state";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { latexItemGuard } from "../../web/src/lib/prosemirror-shared/latex-item-text.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

// Assertions compare strings only. Never pass ProseMirror objects to assert.
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const fresh = source => schema.nodeFromJSON(parse(source, "latex"));
const visible = doc => doc.textBetween(0, doc.content.size, "|", node => node.attrs.raw ?? node.attrs.value ?? "");
const list = (body, environment = "itemize") => `\\begin{${environment}}\n${body}\n\\end{${environment}}\n`;
const open = source => ({ source, state: EditorState.create({ schema, doc: fresh(source) }) });

function at(doc, needle) {
  let found = null;
  doc.descendants((node, pos) => {
    if (found == null && node.isText && node.text.includes(needle)) found = pos + node.text.indexOf(needle);
  });
  assert.notEqual(found, null, `missing ${needle}`);
  return found;
}

function atom(doc, type) {
  let found = null;
  doc.descendants((node, pos) => { if (found == null && node.type.name === type) found = pos; });
  assert.notEqual(found, null, `missing ${type}`);
  return found;
}

// The map comes from a fresh parse and the live state carries over, as in the editor.
function plan(session, transaction) {
  const after = session.state.apply(transaction);
  const map = createPositionMap(fresh(session.source), session.source, "latex");
  const result = planTransaction({
    before: session.state, after, source: session.source, format: "latex", map, transactions: [transaction],
  });
  return { after, result };
}

function edit(session, build, expected) {
  const transaction = build(session.state);
  const { after, result } = plan(session, transaction);
  assert.equal(result.reason, undefined);
  assert.equal(result.source, expected);
  const reparsed = fresh(expected);
  assert.equal(visible(reparsed), visible(after.doc));
  assert.equal(serialize(reparsed.toJSON(), "latex"), expected);
  session.source = expected;
  session.state = transactionChangesContextDefinition([transaction], "latex")
    ? after.apply(applyProjectionUpdate(after.tr, reparsed)) : after;
}

const insert = (text, needle, offset = 0) => state => state.tr.insertText(text, at(state.doc, needle) + offset);
const remove = needle => state => state.tr.delete(at(state.doc, needle), at(state.doc, needle) + needle.length);
const enterBefore = needle => state => {
  const selected = state.apply(state.tr.setSelection(TextSelection.create(state.doc, at(state.doc, needle))));
  let step = null;
  assert.equal(splitListItem(schema.nodes.list_item)(selected, tr => { step = tr.steps[0]; }), true);
  return state.tr.step(step);
};

for (const environment of ["itemize", "enumerate"]) {
  test(`typing a bracketed prefix one character at a time stays text in ${environment}`, () => {
    const session = open(list("\\item First\n\\item Second", environment));
    const start = at(session.state.doc, "First");
    let typed = "";
    for (const character of "[1] ") {
      const pos = start + typed.length;
      typed += character;
      edit(session, state => state.tr.insertText(character, pos),
        list(`\\item {}${typed}First\n\\item Second`, environment));
    }
    edit(session, insert(" more", "First", 5), list("\\item {}[1] First more\n\\item Second", environment));
  });
}

test("pasting a bracketed prefix and replacing the whole text stay text", () => {
  const pasted = open(list("\\item First"));
  edit(pasted, insert("[1] ", "First"), list("\\item {}[1] First"));
  edit(pasted, insert("A", "[1]"), list("\\item {}A[1] First"));

  const replaced = open(list("\\item First"));
  edit(replaced, state => state.tr.insertText("[1] text", at(state.doc, "First"), at(state.doc, "First") + 5), list("\\item {}[1] text"));
  edit(replaced, insert("!", "text", 4), list("\\item {}[1] text!"));
});

test("deleting the text before a bracket keeps the bracket as text", () => {
  const session = open(list("\\item A[1] x"));
  edit(session, remove("A"), list("\\item {}[1] x"));
  edit(session, insert("B", "[1]"), list("\\item {}B[1] x"));
});

test("Enter before a bracket creates an item that starts with text", () => {
  const last = open(list("\\item A[1] x"));
  edit(last, enterBefore("[1]"), list("\\item A\n\\item {}[1] x"));
  edit(last, insert("B", "[1]"), list("\\item A\n\\item {}B[1] x"));

  const middle = open(list("\\item A[1] x\n\\item Last"));
  edit(middle, enterBefore("[1]"), list("\\item A\n\\item {}[1] x\n\\item Last"));
  edit(middle, insert("!", "Last", 4), list("\\item A\n\\item {}[1] x\n\\item Last!"));
});

test("Enter before a bracket leaves a later item's own label alone", () => {
  const session = open(list("\\item A[1] x\n\\item[L] B"));
  edit(session, enterBefore("[1]"), list("\\item A\n\\item {}[1] x\n\\item[L] B"));
});

test("a new item that starts with a bracket stays text", () => {
  const session = open(list("\\item First"));
  edit(session, state => state.tr.insert(state.doc.firstChild.nodeSize - 1,
    schema.nodes.list_item.create(null, schema.nodes.paragraph.create(null, schema.text("[1] new")))),
  list("\\item First\n\\item {}[1] new"));
  edit(session, insert("er", "new", 3), list("\\item First\n\\item {}[1] newer"));

  const created = { type: "bullet_list", content: [{ type: "list_item", content: [{ type: "paragraph", content: [{ type: "text", text: "[x] y" }] }] }] };
  assert.equal(serialize({ type: "doc", content: [created] }, "latex"), "\\begin{itemize}\n\\item {}[x] y\n\\end{itemize}");
});

test("an item that starts with bold text needs the guard only outside the wrapper", () => {
  const inside = open(list("\\item \\textbf{First} x"));
  edit(inside, insert("[", "First"), list("\\item \\textbf{[First} x"));
  edit(inside, insert("1", "[First", 1), list("\\item \\textbf{[1First} x"));

  const unwrapped = open(list("\\item \\textbf{[1]} x"));
  edit(unwrapped, state => state.tr.removeMark(at(state.doc, "[1]"), at(state.doc, "[1]") + 3, schema.marks.strong), list("\\item {}[1] x"));
  edit(unwrapped, insert("2", "[1]", 2), list("\\item {}[12] x"));
});

test("a bracket typed before leading math, or left by deleting it, stays text", () => {
  for (const gap of [" ", ""]) {
    const typed = open(list(`\\item${gap}$x$ y`));
    edit(typed, state => state.tr.insertText("[", atom(state.doc, "math_inline")), list(`\\item${gap}{}[$x$ y`));
    edit(typed, insert("z", "y", 1), list(`\\item${gap}{}[$x$ yz`));
  }
  const deleted = open(list("\\item $x$[1] y"));
  edit(deleted, state => state.tr.delete(atom(state.doc, "math_inline"), atom(state.doc, "math_inline") + 1), list("\\item {}[1] y"));
  edit(deleted, insert("z", "y", 1), list("\\item {}[1] yz"));
});

test("a comment between the item command and its text does not hide the marker", () => {
  const session = open(list("\\item % note\nFirst"));
  edit(session, insert("[", "First"), list("\\item % note\n{}[First"));
  edit(session, insert("1", "[First", 1), list("\\item % note\n{}[1First"));
});

test("deleting the bracket keeps the item editable and splittable", () => {
  const session = open(list("\\item First"));
  edit(session, insert("[", "First"), list("\\item {}[First"));
  edit(session, remove("["), list("\\item {}First"));
  edit(session, enterBefore("st"), list("\\item {}Fir\n\\item st"));
});

test("existing labels and protected brackets stay byte-exact", () => {
  for (const item of ["\\item {[}x] y", "\\item {}[x] y", "\\item[label] y", "\\item [label] y", "\\item[] y"]) {
    const source = list(`${item}\n\\item Other`);
    const session = open(source);
    assert.equal(serialize(session.state.doc.toJSON(), "latex"), source);
    edit(session, insert("z", "y", 1), source.replace(" y", " yz"));
    edit(session, insert("!", "Other", 5), source.replace(" y", " yz").replace("Other", "Other!"));
  }
  assert.equal(visible(fresh(list("\\item [label] y"))), "label|y", "a space before the label is still a label");
});

test("a bracket anywhere else is written without a guard", () => {
  const later = open(list("\\item First"));
  edit(later, insert("[1]", "First", 5), list("\\item First[1]"));
  const labelled = open(list("\\item[Note:] The"));
  edit(labelled, insert("[", "The"), list("\\item[Note:] [The"));
  const paragraph = open("First.\n");
  edit(paragraph, insert("[", "First"), "[First.\n");
  const description = open(list("\\item[Rainfall] Monthly.", "description"));
  edit(description, insert("[", "Monthly"), list("\\item[Rainfall] [Monthly.", "description"));
});

test("an unlabelled description item declines instead of gaining a label", () => {
  const session = open(list("\\item[Rainfall] Monthly.\n\\item Yield", "description"));
  const { result } = plan(session, insert("[", "Yield")(session.state));
  assert.equal(typeof result.reason, "string");
});

test("a Beamer overlay list uses the same guard", () => {
  const frame = item => `\\begin{frame}{Results}\n\\begin{itemize}[<+->]\n${item}\n\\end{itemize}\n\\end{frame}\n`;
  const session = open(frame("\\item First"));
  edit(session, insert("[", "First"), frame("\\item {}[First"));
  edit(session, insert("1", "[First", 1), frame("\\item {}[1First"));
});

test("the guard follows TeX's search for an optional label", () => {
  const start = "\\begin{itemize}\n";
  for (const [before, text, expected] of [
    [`${start}\\item `, "[x]", "{}"],
    [`${start}\\item\n  `, "[x]", "{}"],
    [`${start}\\item % note\n`, " [x]", "{}"],
    [`${start}\\item\n\n`, "[x]", ""],
    [`${start}\\item {}`, "[x]", ""],
    [`${start}\\item[a] `, "[x]", ""],
    [`${start}\\item `, "x [y]", ""],
    [`${start}line\\\\item `, "[x]", ""],
    [`${start}% \\item\n`, "[x]", ""],
    ["\\begin{tablenotes}\n\\item ", "[x]", null],
  ]) assert.equal(latexItemGuard(before, text), expected, JSON.stringify(before + text));
});

test("only an edit that leaves a bracket first refreshes the live list", () => {
  const { state } = open(list("\\item First"));
  assert.equal(transactionChangesContextDefinition([insert("[", "First")(state)], "latex"), true);
  assert.equal(transactionChangesContextDefinition([insert("A", "First")(state)], "latex"), false);
  assert.equal(transactionChangesContextDefinition([insert("[", "First", 5)(state)], "latex"), false);
});
