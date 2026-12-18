import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { toggleMark } from "prosemirror-commands";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { scanNestedMarkWrappers } from "../../web/src/lib/prosemirror-shared/inline-scanner.js";
import { toggleStyle, withoutStyle } from "../../web/src/lib/prosemirror/style-toggle.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

// Estimate and escaped significance stars inside a superscript, from
// tools/syntax-inventory/constructs/typst/tables.yaml (typst.table.regression-stars).
const regression = String.raw`#table(
  columns: 2,
  stroke: none,
  [Income], [0.52#super[\*\*\*]],
  [], [(0.09)],
)`;

const singleStar = String.raw`#table(
  columns: 2,
  stroke: none,
  [Age], [0.03#super[\*]],
)`;

const subscript = String.raw`#table(
  columns: 2,
  stroke: none,
  [Water], [H#sub[2]O],
)`;

function parsed(source) {
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  let table = null, tablePos = null;
  doc.descendants((node, pos) => {
    if (!table && node.type.name === "table") { table = node; tablePos = pos; }
  });
  return { doc, table, tablePos, map: createPositionMap(doc, source, "typst") };
}

// Escaped stars are raw_inline atoms carrying the superscript mark.
function starAtoms(doc) {
  const found = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "raw_inline" && node.marks.some(mark => mark.type.name === "superscript")) found.push({ node, pos });
  });
  return found;
}

function textPos(doc, needle) {
  let found = null;
  doc.descendants((node, pos) => {
    if (!found && node.isText && node.text.includes(needle)) found = { from: pos + node.text.indexOf(needle), to: pos + node.text.indexOf(needle) + needle.length };
  });
  assert.ok(found, `expected directly editable text ${JSON.stringify(needle)}`);
  return found;
}

// Run one transaction against a fresh parse and return planTransaction's result.
function transact(source, build) {
  const context = parsed(source);
  const before = EditorState.create({ schema, doc: context.doc });
  const tr = build(before, context);
  return planTransaction({
    before,
    after: before.apply(tr),
    source,
    format: "typst",
    map: context.map,
    transactions: [tr],
  });
}

test("the estimate and the escaped stars of a regression cell parse as separate editable runs", () => {
  const { doc } = parsed(regression);
  const stars = starAtoms(doc);
  assert.equal(stars.length, 3);
  assert.deepEqual(stars.map(star => star.node.attrs.value), ["\\*", "\\*", "\\*"]);
  const paragraph = doc.resolve(stars[0].pos).parent;
  assert.equal(paragraph.child(0).text, "0.52");
  assert.equal(paragraph.childCount, 4);
});

test("editing the estimate leaves the superscript byte-exact", () => {
  const { doc } = parsed(regression);
  const range = textPos(doc, "0.52");
  const result = transact(regression, (before) => before.tr.insertText("0.53", range.from, range.to));
  assert.equal(result.source, regression.replace("0.52#super[", "0.53#super["));
});

test("deleting one star removes exactly its escaped source", () => {
  const { doc } = parsed(regression);
  const last = starAtoms(doc).at(-1);
  const result = transact(regression, (before) => before.tr.delete(last.pos, last.pos + last.node.nodeSize));
  assert.equal(result.source, regression.replace("#super[\\*\\*\\*]", "#super[\\*\\*]"));
});

test("adding a star at the end of the superscript writes an escaped star before the closing bracket", () => {
  const { doc } = parsed(regression);
  const last = starAtoms(doc).at(-1);
  const at = last.pos + last.node.nodeSize;
  const result = transact(regression, (before) => before.tr.insertText("*", at, at));
  assert.equal(result.source, regression.replace("#super[\\*\\*\\*]", "#super[\\*\\*\\*\\*]"));
});

test("a single escaped star keeps its wrapper and the estimate stays editable", () => {
  const { doc } = parsed(singleStar);
  assert.equal(starAtoms(doc).length, 1);
  const range = textPos(doc, "0.03");
  const result = transact(singleStar, (before) => before.tr.insertText("0.04", range.from, range.to));
  assert.equal(result.source, singleStar.replace("0.03#super[", "0.04#super["));
});

test("unedited regression and subscript tables round-trip byte for byte", () => {
  for (const source of [regression, singleStar, subscript]) {
    assert.equal(serialize(parse(source, "typst"), "typst"), source);
  }
});

test("a changed estimate serializes with the superscript spelled as written", () => {
  const json = parse(regression, "typst");
  let changed = false;
  const visit = node => {
    if (changed || !node || typeof node !== "object") return;
    if (node.type === "text" && node.text === "0.52") { node.text = "0.53"; changed = true; return; }
    for (const child of node.content || []) visit(child);
  };
  visit(json);
  assert.equal(changed, true);
  assert.equal(serialize(json, "typst"), regression.replace("0.52#super[", "0.53#super["));
});

const cell = content => `#table(\n  columns: 2,\n  [Income], [${content}],\n)`;
const superscript = schema.marks.superscript.create({ sourceOpen: "#super[", sourceClose: "]" });
const plainCases = [
  ["1", "1"],
  ["*", "\\*"],
];

// Follow the editor: plan against the live document, then reparse only when the editor would.
function follow(source, format) {
  const load = () => schema.nodeFromJSON(parse(source, format));
  let state = EditorState.create({ schema, doc: load() });
  return {
    stars: () => starAtoms(state.doc),
    apply(build, expected) {
      const tr = build(state.tr, starAtoms(state.doc), state);
      const after = state.apply(tr);
      const plan = planTransaction({
        before: state, after, source, format, map: createPositionMap(load(), source, format), transactions: [tr],
      });
      assert.equal(plan.reason, undefined);
      assert.equal(plan.source, expected);
      source = plan.source;
      state = after;
      if (transactionChangesContextDefinition([tr], format)) {
        const fresh = load();
        state = state.apply(applyProjectionUpdate(state.tr, fresh));
        assert.equal(state.doc.content.eq(fresh.content), true, "the live document matches a fresh parse");
      }
      assert.equal(state.doc.content.size, load().content.size, "live and parsed positions agree");
    },
  };
}
function session(content) {
  const edit = follow(cell(content), "typst");
  return { stars: edit.stars, apply: (build, expected) => edit.apply(build, cell(expected)) };
}

for (const [typed, native] of plainCases) {
  test(`typing ${typed} at every position among three stars writes it exactly there`, () => {
    const at = (index, expected) => session(String.raw`0.52#super[\*\*\*]`).apply((tr, stars) =>
      index < 3 ? tr.insert(stars[index].pos, schema.text(typed, [superscript])) : tr.insertText(typed, stars[2].pos + 1), expected);
    at(0, `0.52#super[${native}\\*\\*\\*]`);
    at(1, `0.52#super[\\*${native}\\*\\*]`);
    at(2, `0.52#super[\\*\\*${native}\\*]`);
    at(3, `0.52#super[\\*\\*\\*${native}]`);
  });

  test(`typing ${typed} without the superscript mark stays outside the wrapper`, () => {
    session(String.raw`0.52#super[\*\*\*]`).apply((tr, stars) => tr.insertText(typed, stars[0].pos), `0.52${native}#super[\\*\\*\\*]`);
    session(String.raw`0.52#super[\*\*\*]`).apply((tr, stars) =>
      tr.setStoredMarks([]).insertText(typed, stars[2].pos + 1), `0.52#super[\\*\\*\\*]${native}`);
  });

  test(`typing ${typed} next to a single star stays in its wrapper`, () => {
    session(String.raw`0.03#super[\*]`).apply((tr, stars) =>
      tr.insert(stars[0].pos, schema.text(typed, [superscript])), `0.03#super[${native}\\*]`);
    session(String.raw`0.03#super[\*]`).apply((tr, stars) => tr.insertText(typed, stars[0].pos + 1), `0.03#super[\\*${native}]`);
  });
}

test("a caret between two stars inherits the superscript and needs no explicit mark", () => {
  session(String.raw`0.52#super[\*\*\*]`).apply((tr, stars) => tr.insertText("*", stars[1].pos), String.raw`0.52#super[\*\*\*\*]`);
});

test("unmarked text between two stars is declined", () => {
  const result = transact(regression, (before, { doc }) => before.tr.setStoredMarks([]).insertText("x", starAtoms(doc)[1].pos));
  assert.ok(result.reason);
  assert.equal(result.source, undefined);
});

test("stars and digits typed in a row stay in one superscript", () => {
  const edit = session(String.raw`0.03#super[\*]`);
  const first = edit.stars()[0].pos;
  edit.apply(tr => tr.insertText("*", first + 1), String.raw`0.03#super[\*\*]`);
  edit.apply(tr => tr.insertText("*", first + 2), String.raw`0.03#super[\*\*\*]`);
  edit.apply(tr => tr.insertText("1", first + 3), String.raw`0.03#super[\*\*\*1]`);
  edit.apply(tr => tr.insertText("*", first + 4), String.raw`0.03#super[\*\*\*1\*]`);
  edit.apply(tr => tr.insertText("2", first + 1), String.raw`0.03#super[\*2\*\*1\*]`);
  edit.apply(tr => tr.insertText("3", first + 2), String.raw`0.03#super[\*23\*\*1\*]`);
  edit.apply(tr => tr.delete(first + 3, first + 4), String.raw`0.03#super[\*23\*1\*]`);
});

test("unmarked stars typed in a row after the superscript stay outside it", () => {
  const edit = session(String.raw`0.03#super[\*]`);
  const end = edit.stars()[0].pos + 1;
  edit.apply(tr => tr.setStoredMarks([]).insertText("*", end), String.raw`0.03#super[\*]\*`);
  edit.apply(tr => tr.insertText("*", end + 1), String.raw`0.03#super[\*]\*\*`);
});

test("every escape typed after a star keeps the superscript editable", () => {
  const edit = session(String.raw`0.03#super[\*]`);
  const first = edit.stars()[0].pos;
  let content = String.raw`\*`;
  for (const [index, typed] of ["#", "]", "[", "$", "@", "{", "}", "_", "\\", "*"].entries()) {
    content += `\\${typed}`;
    edit.apply(tr => tr.insertText(typed, first + 1 + index), `0.03#super[${content}]`);
    assert.equal(edit.stars().length, index + 2);
  }
});

test("replacing stars writes the typed text escaped in the same wrapper", () => {
  session(String.raw`0.52#super[\*\*\*]`).apply((tr, stars) =>
    tr.insertText("1", stars[1].pos, stars[1].pos + 1), String.raw`0.52#super[\*1\*]`);
  session(String.raw`0.52#super[\*\*\*]`).apply((tr, stars) =>
    tr.insertText("#", stars[1].pos, stars[1].pos + 1), String.raw`0.52#super[\*\#\*]`);
  session(String.raw`0.52#super[\*\*\*]`).apply((tr, stars) =>
    tr.insertText("*", stars[0].pos, stars[2].pos + 1), String.raw`0.52#super[\*]`);
});

test("replacing the estimate beside the stars escapes the typed text once", () => {
  const { from, to } = textPos(parsed(regression).doc, "0.52");
  for (const [typed, native] of [["0.6", "0.6"], ["[", "\\["], ["*", "\\*"], ["\\", "\\\\"]]) {
    const result = transact(regression, before => before.tr.insertText(typed, from, to));
    assert.equal(result.source, regression.replace("0.52#super[", () => `${native}#super[`));
  }
});

test("a plain cell and a rotated label escape typed markup once", () => {
  const income = textPos(parsed(regression).doc, "Income");
  assert.equal(transact(regression, before => before.tr.insertText("#", income.from, income.to)).source,
    regression.replace("[Income]", "[\\#]"));
  const rotated = cell("#rotate(-90deg, reflow: true)[Score]");
  const label = textPos(parsed(rotated).doc, "Score");
  assert.equal(transact(rotated, before => before.tr.insertText("#", label.from)).source, rotated.replace("[Score]", "[\\#Score]"));
});

test("deleting the middle star, then each remaining star, ends without a wrapper", () => {
  const edit = session(String.raw`0.52#super[\*\*\*]`);
  const drop = index => (tr, stars) => tr.delete(stars[index].pos, stars[index].pos + 1);
  edit.apply(drop(1), String.raw`0.52#super[\*\*]`);
  edit.apply(drop(0), String.raw`0.52#super[\*]`);
  edit.apply(drop(0), "0.52");
});

test("deleting the text beside a star, or all of a wrapper's text, leaves no empty wrapper", () => {
  for (const [content, text, expected] of [
    [String.raw`0.5#super[\*1]`, "1", String.raw`0.5#super[\*]`],
    ["0.5#super[1]", "1", "0.5"],
    [String.raw`*5*#super[\*]`, "5", String.raw`#super[\*]`],
  ]) {
    const { from, to } = textPos(parsed(cell(content)).doc, text);
    session(content).apply(tr => tr.delete(from, to), expected);
  }
});

test("removing the last star after a Typst expression keeps the next word out of its name", () => {
  const source = String.raw`A #n#super[\*]x b.`;
  const result = transact(source, (before, { doc }) => before.tr.delete(starAtoms(doc)[0].pos, starAtoms(doc)[0].pos + 1));
  assert.equal(result.source, "A #n;x b.");
});

test("removing the last star between a Typst expression and a parenthesis does not make a call", () => {
  const edit = follow(String.raw`A #n#super[\*](a) b.` + "\n\nAfter.\n", "typst");
  edit.apply((tr, stars) => tr.delete(stars[0].pos, stars[0].pos + 1), "A #n#super[](a) b.\n\nAfter.\n");
  edit.apply(tr => tr.insertText("s", textPos(tr.doc, "b.").from + 1), "A #n#super[](a) bs.\n\nAfter.\n");
  edit.apply(tr => tr.insertText("s", textPos(tr.doc, "After").to), "A #n#super[](a) bs.\n\nAfters.\n");
});

test("removing a lone punctuation escape takes its superscript along", () => {
  session(String.raw`0.5#super[\-]`).apply((tr, stars) => tr.delete(stars[0].pos, stars[0].pos + 1), "0.5");
});

test("unmarked characters typed in one batch after closing stars stay outside the wrapper", () => {
  for (const [before, after] of [["Estimate 0.5#super[\\*\\*]", ""], ["Estimate 0.5#super[\\*\\*]", " here."], ["Estimate 0.5#super[\\*\\*]", "\n\nAfter."]]) {
    const source = before + after;
    const result = transact(source, (state, { doc }) => state.tr.insert(starAtoms(doc).at(-1).pos + 1, schema.text("x")));
    assert.equal(result.source, `${before}x${after}`);
    const { doc, map } = parsed(source);
    const state = EditorState.create({ schema, doc });
    const end = starAtoms(doc).at(-1).pos + 1;
    const first = state.tr.insert(end, schema.text("x")), middle = state.apply(first);
    const second = middle.tr.insert(end + 1, schema.text("y"));
    const batch = planTransaction({ before: state, after: middle.apply(second), source, format: "typst", map, transactions: [first, second] });
    assert.equal(batch.source, `${before}xy${after}`);
  }
});

test("Enter between two stars and the join back keep every backslash", () => {
  const source = String.raw`Estimate 0.5#super[\*\*] here.`;
  const edit = follow(source, "typst");
  edit.apply((tr, stars) => tr.split(stars[1].pos), "Estimate 0.5#super[\\*]\n\n#super[\\*] here.");
  edit.apply((tr, stars) => tr.join(stars[0].pos + 2), source);
});

test("a paragraph started after closing stars or styled text stays outside the wrapper", () => {
  for (const [source, format] of [
    [String.raw`Estimate 0.5#super[\*\*]`, "typst"],
    ["Total *Price*", "typst"],
    ["Total \\textbf{Price}", "latex"],
  ]) {
    const doc = schema.nodeFromJSON(parse(source, format));
    const before = EditorState.create({ schema, doc });
    const end = doc.content.size;
    const pending = before.tr.insert(end, schema.nodes.paragraph.create({ format })).setMeta("pendingParagraph", { action: "create", format });
    const middle = before.apply(pending);
    const typed = middle.tr.insertText("New", end + 1);
    const result = planTransaction({ before, after: middle.apply(typed), source, format, map: createPositionMap(doc, source, format), transactions: [pending, typed] });
    assert.equal(result.source, `${source}\n\nNew`);
  }
});

test("punctuation escapes beside a star keep the superscript editable", () => {
  const content = String.raw`0.5#super[\-1\*]`;
  const { from, to } = textPos(parsed(cell(content)).doc, "1");
  session(content).apply(tr => tr.insertText("2", from, to), String.raw`0.5#super[\-2\*]`);
});

test("deleting all stars at once removes the wrapper too", () => {
  session(String.raw`0.52#super[\*\*\*]`).apply((tr, stars) => tr.delete(stars[0].pos, stars[2].pos + 1), "0.52");
});

test("the superscript command still removes and adds the wrapper around stars", () => {
  session(String.raw`0.52#super[\*\*\*]`).apply((tr, stars) =>
    tr.removeMark(stars[0].pos, stars[2].pos + 1, schema.marks.superscript), String.raw`0.52\*\*\*`);
  const { from } = textPos(parsed(cell(String.raw`0.52\*\*\*`)).doc, "0.52");
  session(String.raw`0.52\*\*\*`).apply(tr => tr.addMark(from + 4, from + 7, superscript), String.raw`0.52#super[\*\*\*]`);
});

test("superscript toggled on, off and on again over plain stars stays exact", () => {
  const edit = session(String.raw`0.52\*\*`);
  const { to } = textPos(parsed(cell(String.raw`0.52\*\*`)).doc, "0.52");
  edit.apply(tr => tr.addMark(to, to + 2, superscript), String.raw`0.52#super[\*\*]`);
  edit.apply(tr => tr.removeMark(to, to + 2, schema.marks.superscript), String.raw`0.52\*\*`);
  edit.apply(tr => tr.addMark(to, to + 2, superscript), String.raw`0.52#super[\*\*]`);
});

// [name, format, source, first bold text, bold size, bolded source]
const boldCases = [
  ["LaTeX cell", "latex", "\\begin{tabular}{ll}\nRate & 5\\% \\\\\n\\end{tabular}", "5", 2, ["5\\%", "\\textbf{5\\%}"]],
  ["LaTeX paragraph", "latex", "Rate 5\\% holds.", "5", 2, ["5\\%", "\\textbf{5\\%}"]],
  ["Typst cell", "typst", cell(String.raw`0.52#super[\*\*\*]`), "0.52", 7,
    [String.raw`0.52#super[\*\*\*]`, String.raw`*0.52#super[\*\*\*]*`]],
  ["Typst paragraph", "typst", String.raw`Estimate 0.52#super[\*\*\*] here.`, "0.52", 7,
    [String.raw`0.52#super[\*\*\*]`, String.raw`*0.52#super[\*\*\*]*`]],
];
for (const [name, format, block, needle, size, [plain, bold]] of boldCases) {
  test(`bolding text with an inline atom in a ${name} leaves later blocks editable`, () => {
    const source = `${block}\n\nAfter.\n`, bolded = source.replace(plain, () => bold);
    const edit = follow(source, format);
    edit.apply(tr => {
      const { from } = textPos(tr.doc, needle);
      return tr.addMark(from, from + size, schema.marks.strong.create());
    }, bolded);
    edit.apply(tr => {
      const { from, to } = textPos(tr.doc, "After");
      return tr.insertText("Later", from, to);
    }, bolded.replace("After", "Later"));
  });
}

const between = (left, right) => doc => [textPos(doc, left).to, textPos(doc, right).from];
const lastCell = doc => {
  let range = null;
  doc.descendants((node, pos) => { if (node.type.name === "table_cell") range = [pos + 2, pos + node.nodeSize - 2]; });
  return range;
};
// Press the editor's own Bold or Italic command on a range and commit what it dispatches.
const press = (edit, mark, format, range, expected) => edit.apply((_tr, _stars, state) => {
  const selected = state.apply(state.tr.setSelection(TextSelection.create(state.doc, ...range(state.doc))));
  let dispatched = null;
  toggleStyle(schema.marks[mark], format, toggleMark(schema.marks[mark]))(selected, tr => { dispatched = tr; });
  assert.equal(dispatched !== null, true, "the command dispatches a change");
  return dispatched;
}, expected);
const stars = String.raw`0.52#super[\*\*\*]`;
// [name, format, block with X for the text, text, range, bold, italic, both]
const pressCases = [
  ["LaTeX cell", "latex", "\\begin{tabular}{ll}\nRate & X \\\\\n\\end{tabular}", "5\\%", lastCell,
    "\\textbf{5\\%}", "\\emph{5\\%}", "\\textbf{\\emph{5\\%}}"],
  ["LaTeX prose", "latex", "Rate X holds.", "5\\%", between("Rate ", " holds"),
    "\\textbf{5\\%}", "\\emph{5\\%}", "\\textbf{\\emph{5\\%}}"],
  ["Typst cell", "typst", cell("X"), stars, lastCell, `*${stars}*`, `_${stars}_`, `*_${stars}_*`],
  ["Typst prose", "typst", "Estimate X here.", stars, between("Estimate ", " here"), `*${stars}*`, `_${stars}_`, `*_${stars}_*`],
  ...[
    ["one-star", "0.5\\*", "*0.5\\**", "_0.5\\*_", "*_0.5\\*_*"],
    ["trailing-underscore", "rate\\_", "*rate\\_*", "_rate\\__", "*_rate\\__*"],
  ].flatMap(([kind, plain, ...styled]) => [
    [`${kind} Typst cell`, "typst", cell("X"), plain, lastCell, ...styled],
    [`${kind} Typst prose`, "typst", "Estimate X here.", plain, between("Estimate ", " here"), ...styled],
  ]),
];
for (const [name, format, block, plain, range, bold, italic, both] of pressCases) {
  const source = text => `${block.replace("X", () => text)}\n\nAfter.\n`;

  for (const [command, mark, styled] of [["Bold", "strong", bold], ["Italic", "em", italic]]) {
    const rename = (edit, left, right, text) => edit.apply(tr => {
      const { from, to } = textPos(tr.doc, left);
      return tr.insertText(right, from, to);
    }, source(text).replace("After", right));

    test(`pressing ${command} once in a ${name} keeps later blocks editable`, () => {
      const edit = follow(source(plain), format);
      press(edit, mark, format, range, source(styled));
      rename(edit, "After", "Later", styled);
    });

    test(`pressing ${command} twice in a ${name} restores the source and keeps later blocks editable`, () => {
      const edit = follow(source(plain), format);
      press(edit, mark, format, range, source(styled));
      press(edit, mark, format, range, source(plain));
      press(edit, mark, format, range, source(styled));
      press(edit, mark, format, range, source(plain));
      rename(edit, "After", "Later", plain);
    });
  }

  test(`Bold, Italic, Bold in a ${name} leaves only the italic`, () => {
    const edit = follow(source(plain), format);
    press(edit, "strong", format, range, source(bold));
    press(edit, "em", format, range, source(both));
    press(edit, "strong", format, range, source(italic));
    press(edit, "em", format, range, source(plain));
  });
}

test("Bold over plain text beside a bold atom removes the bold and keeps the text", () => {
  const edit = follow("Rate \\textbf{5\\%} holds.\n\nAfter.\n", "latex");
  press(edit, "strong", "latex", doc => [textPos(doc, "Rate ").from, textPos(doc, " holds").to], "Rate 5\\% holds.\n\nAfter.\n");
});

test("Bold does nothing to a bold atom whose source would join the text around it", () => {
  for (const [source, format, left, right] of [
    ["A \\textbf{\\unknowncmd x} b.\n", "latex", "A ", " b"],
    [`Estimate *${stars}*(0.1) here.\n`, "typst", "Estimate ", "(0.1)"],
    ["A #n*(5\\*)* b.\n", "typst", "A ", " b"],
  ]) {
    const doc = schema.nodeFromJSON(parse(source, format));
    const state = EditorState.create({ schema, doc, selection: TextSelection.create(doc, left ? textPos(doc, left).to : 1, textPos(doc, right).from) });
    let dispatched = 0;
    const handled = toggleStyle(schema.marks.strong, format, toggleMark(schema.marks.strong))(state, () => { dispatched++; });
    assert.equal(handled, true);
    assert.equal(dispatched, 0);
  }
});

test("Bold is removed after a command that has all its arguments", () => {
  const source = "\\underline{5\\%} \\textbf{[0.1]} x.\n\nAfter.\n", plain = source.replace("\\textbf{[0.1]}", "[0.1]");
  const edit = follow(source, "latex"), range = doc => [textPos(doc, "[0.1]").from, textPos(doc, "[0.1]").to];
  press(edit, "strong", "latex", range, plain);
  edit.apply(tr => tr.insertText("X", textPos(tr.doc, "After").to), plain.replace("After", "AfterX"));
  press(edit, "strong", "latex", range, source.replace("After", "AfterX"));
});

test("a wrapper that must stay does not keep the rest of the selection bold", () => {
  for (const [source, format, expected, unwrapped] of [
    ["A *one* #n*(5\\*)* b.\n\nAfter.\n", "typst", "A one #n*(5\\*)* b.\n\nAfter.\n", "one"],
    ["A #n*(5)* *one* b.\n\nAfter.\n", "typst", "A #n*(5)* one b.\n\nAfter.\n", "one"],
    ["A \\textbf{\\foo x} \\textbf{one} b.\n\nAfter.\n", "latex", "A \\textbf{\\foo x} one b.\n\nAfter.\n", "one"],
  ]) {
    const edit = follow(source, format);
    press(edit, "strong", format, doc => [textPos(doc, "A ").from, textPos(doc, " b").to], expected);
    edit.apply(tr => tr.insertText("X", textPos(tr.doc, "After").to), expected.replace("After", "AfterX"));
    press(edit, "strong", format, doc => [textPos(doc, unwrapped).from, textPos(doc, unwrapped).to], source.replace("After", "AfterX"));
  }
});

test("Bold over a styled escape separates the text from a command before it", () => {
  for (const [source, format, left, expected] of [
    ["A #n*5\\** b.\n", "typst", "A ", "A #n;5\\* b.\n"],
    ["A \\foo\\textbf{Up 5\\%} b.\n", "latex", "A ", "A \\foo{}Up 5\\% b.\n"],
    ["\\noindent\\textbf{Up 5\\%} b.\n", "latex", null, "\\noindent Up 5\\% b.\n"],
  ]) {
    press(follow(source, format), "strong", format, doc => [left ? textPos(doc, left).to : 1, textPos(doc, " b").from], expected);
  }
});

test("Bold still unwraps after a separated command and after an escape", () => {
  press(follow("\\noindent \\textbf{Up 5\\%} b.\n", "latex"), "strong", "latex",
    doc => [1, textPos(doc, " b").from], "\\noindent Up 5\\% b.\n");
  press(follow("Costs \\$*0.5\\** now.\n", "typst"), "strong", "typst", between("Costs ", " now"), "Costs \\$0.5\\* now.\n");
});

test("markers inside raw text and math do not open a wrapper", () => {
  for (const source of ["`\\**` and *bold* end.\n", "$x\\**y$ and *bold* end.\n", "`a*b` and *bold* end.\n", "`a_b` and *bold* end.\n"]) {
    assert.equal(serialize(parse(source, "typst"), "typst"), source);
    const { doc } = parsed(source);
    assert.equal(doc.nodeAt(textPos(doc, "bold").from).marks.some(mark => mark.type.name === "strong"), true);
    follow(source, "typst").apply(tr => {
      const { from, to } = textPos(tr.doc, "bold");
      return tr.insertText("bald", from, to);
    }, source.replace("bold", "bald"));
  }
});

test("an unclosed backtick or dollar hides no later wrapper", () => {
  for (const source of ["A ` and *bold*", "Costs $5 and *bold*", "\\$5 and *bold* for \\$6", "$5\n and *bold* $6", "`$` and *bold* and $x$"]) {
    assert.equal(scanNestedMarkWrappers(source, "typst").map(item => source.slice(item.from, item.to)).join("|"), "*bold*");
  }
  assert.equal(scanNestedMarkWrappers("*a `x*y` $p*q$ b*", "typst").map(item => item.to - item.from).join("|"), "17");
});

test("an escaped marker beside a wrapper is text, and real double markers are not wrappers", () => {
  const wrappers = source => scanNestedMarkWrappers(source, "typst").map(item => source.slice(item.from, item.to)).join("|");
  for (const [source, expected] of [
    ["*0.5\\**", "*0.5\\**"], ["_a\\__", "_a\\__"], ["\\**bold*", "*bold*"], ["\\__it_", "_it_"], ["*a\\\\*", "*a\\\\*"],
    ["**", ""], ["***", ""], ["* a *", ""], ["*a**", ""], ["*a* *b*", "*a*|*b*"], ["*a**b*", "*a**b*"],
  ]) assert.equal(wrappers(source), expected);
});

test("styled text beside an escaped marker round-trips and stays editable", () => {
  for (const block of ["\\**bold*", cell("\\**bold*"), "*0.5\\**", cell("*0.5\\**")]) {
    assert.equal(serialize(parse(`${block}\n`, "typst"), "typst"), `${block}\n`);
  }
  follow("\\**bold*\n", "typst").apply(tr => {
    const { from, to } = textPos(tr.doc, "bold");
    return tr.insertText("bald", from, to);
  }, "\\**bald*\n");
});

test("only one wrapper around the whole atom counts as its style", () => {
  for (const [source, style, format, expected] of [
    ["\\textbf{a}\\textbf{b}", "strong", "latex", null],
    ["*a* b *c*", "strong", "typst", null],
    ["\\textbf{5\\%}", "em", "latex", null],
    ["\\textit{5\\%}", "em", "latex", "5\\%"],
    ["#strong[a\\*]", "strong", "typst", "a\\*"],
    ["#emph[a\\*]", "em", "typst", "a\\*"],
    ["\\textbf{\\emph{5\\%}}", "em", "latex", "\\textbf{5\\%}"],
  ]) assert.equal(withoutStyle(source, style, format), expected);
});

test("bold on and off again over a LaTeX line break restores the source", () => {
  const source = "Say One\\\\ two now.\n\nAfter.\n";
  const edit = follow(source, "latex");
  const range = doc => [textPos(doc, "One").from, textPos(doc, "two").to];
  edit.apply(tr => tr.addMark(...range(tr.doc), schema.marks.strong.create()), source.replace("One\\\\ two", "\\textbf{One\\\\ two}"));
  edit.apply(tr => tr.removeMark(...range(tr.doc), schema.marks.strong), source);
});

test("styling plain text does not ask for a reparse", () => {
  const { doc } = parsed(regression);
  const { from, to } = textPos(doc, "Income");
  const tr = EditorState.create({ schema, doc }).tr.addMark(from, to, schema.marks.strong.create());
  assert.equal(transactionChangesContextDefinition([tr], "typst"), false);
});

test("deleting across an inner mark's edge keeps the shared outer wrapper whole", () => {
  const content = "*Total #emph[net] income*";
  const { doc } = parsed(cell(content));
  const from = textPos(doc, "Total").from, net = textPos(doc, "net").from;
  const edit = session(content);
  edit.apply(tr => tr.delete(from + 2, net + 2), "*To#emph[t] income*");
  edit.apply(tr => tr.delete(from + 1, from + 3), "*T income*");
});

test("a second identical superscript stays a separate source atom", () => {
  const content = String.raw`0.52#super[\*\*]#super[\*]`;
  assert.equal(serialize(parse(cell(content), "typst"), "typst"), cell(content));
  assert.equal(session(content).stars().length, 2);
  session(content).apply((tr, stars) => tr.insertText("*", stars[1].pos + 1), String.raw`0.52#super[\*\*\*]#super[\*]`);
  session(content).apply((tr, stars) => tr.setStoredMarks([]).insertText("1", stars[1].pos + 1), String.raw`0.52#super[\*\*]1#super[\*]`);
  const { from, to } = textPos(parsed(cell(content)).doc, "0.52");
  session(content).apply(tr => tr.insertText("0.6", from, to), String.raw`0.6#super[\*\*]#super[\*]`);
});

test("typing between two separate styled wrappers is still declined", () => {
  const source = "A #text(fill: red)[#title()]#text(fill: red)[#title()] B";
  let second = null;
  parsed(source).doc.descendants((node, pos) => { if (node.type.name === "raw_inline") second = pos; });
  const result = transact(source, before => before.tr.insertText("x", second));
  assert.ok(result.reason);
  assert.equal(result.source, undefined);
});

test("a code-argument superscript is not a star run: its escapes are unstyled atoms in prose", () => {
  const source = cell(String.raw`0.52#super(\*\*\*)`);
  const { doc, table } = parsed(source);
  assert.equal(Boolean(table), true);
  assert.equal(starAtoms(doc).length, 0);
  const paragraph = doc.resolve(textPos(doc, "0.52").from).parent;
  assert.deepEqual(paragraph.content.content.map(node => node.isText ? node.text : node.attrs.value),
    ["0.52#super(", "\\*", "\\*", "\\*", ")"]);
  assert.equal(serialize(parse(source, "typst"), "typst"), source);
});

test("unterminated and code-generated superscripts fall back to exact source", () => {
  const cases = [
    String.raw`#table(
  columns: 2,
  [Income], [0.52#super[\*\*\*],
  [], [(0.09)],
)`,
    String.raw`#table(
  columns: 2,
  ..rows.map(row => ([Income], [0.52#super[\*\*\*]])).flatten(),
)`,
  ];
  for (const source of cases) {
    const { doc, table } = parsed(source);
    assert.equal(Boolean(table), false);
    assert.equal(starAtoms(doc).length, 0, "no superscript star is made editable");
    assert.equal(serialize(parse(source, "typst"), "typst"), source);
  }
});
