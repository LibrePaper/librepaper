import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { exposeCommittedItemSpaces } from "../../web/src/lib/prosemirror-shared/latex-item-text.js";
import { exposeCommittedTableSpaces } from "../../web/src/lib/prosemirror/table-spaces.js";
import { escapedCharacter } from "../../web/src/lib/prosemirror/escaped-text.js";
import { applySourceChanges } from "../../web/src/lib/prosemirror-shared/native.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const formats = ["markdown", "quarto", "latex", "typst"];
const isMarkdown = format => format === "markdown" || format === "quarto";
const docFor = (source, format) => schema.nodeFromJSON(parse(source, format));
const wrap = (format, body, tail = "") => format === "latex"
  ? `\\begin{document}\nBefore.\n\n${body}\n\nAfter${tail}.\n\\end{document}\n`
  : `Before.\n\n${body}\n\nAfter${tail}.\n`;

const markdownEscapes = { "\\": "\\\\", "`": "\\`", "*": "\\*", "_": "\\_", "{": "\\{", "}": "\\}", "[": "\\[", "]": "\\]", "<": "\\<", ">": "\\>", "#": "\\#", "|": "\\|" };
const escapes = {
  markdown: markdownEscapes,
  quarto: markdownEscapes,
  latex: { "\\": "\\textbackslash{}", "{": "\\{", "}": "\\}", "%": "\\%", "#": "\\#", "&": "\\&", "_": "\\_", "$": "\\$", "~": "\\textasciitilde{}", "^": "\\textasciicircum{}" },
  typst: { "\\": "\\\\", "{": "\\{", "}": "\\}", "#": "\\#", "*": "\\*", "_": "\\_", "$": "\\$", "[": "\\[", "]": "\\]", "@": "\\@" },
};

/** Position of visible text inside one text block; an escape atom counts as its character. */
function at(doc, needle, format) {
  let found = null;
  doc.descendants((node, pos) => {
    if (found != null || !node.isTextblock) return;
    let line = "";
    node.forEach(child => { line += child.isText ? child.text : escapedCharacter(child, format) ?? "\ufffc"; });
    const index = line.indexOf(needle);
    if (index >= 0) found = pos + 1 + index;
  });
  assert.notEqual(found, null, `${format}: visible text ${JSON.stringify(needle)} exists`);
  return found;
}

// The ordering and checks of fromVisual in ProseMirrorPane.svelte: the new source, or null where the host refuses the plan.
function applyAsFromVisual(old, plan) {
  const changes = [...plan.changes].sort((a, b) => a.from - b.from);
  let end = -1;
  for (const change of changes) {
    if (change.from < end || change.to < change.from || old.slice(change.from, change.to) !== change.expected) return null;
    end = change.to;
  }
  const result = [...changes].sort((a, b) => b.from - a.from).reduce((text, change) =>
    text.slice(0, change.from) + change.insert + text.slice(change.to), old);
  return result === plan.source ? result : null;
}

// toDoc and exposeTrailingWhitespace in editor.js, with the committed document when there is one.
function exposeTrailingWhitespace(node, format, inTable = false) {
  const insideTable = inTable || ["table", "table_row", "table_cell"].includes(node.type);
  if (!insideTable && (node.type === "paragraph" || node.type === "heading" && format !== "latex")) {
    const trailing = String(node.attrs?.trailing ?? "");
    const visible = /^[ \t]+/.exec(trailing)?.[0] || "";
    if (visible) {
      node.attrs.trailing = trailing.slice(visible.length);
      node.content ||= [];
      node.content.push({ type: "text", text: visible });
    }
  }
  for (const child of node.content || []) exposeTrailingWhitespace(child, format, insideTable);
  return node;
}
function toDoc(source, format, committed = null) {
  const json = parse(source, format);
  if (committed) exposeCommittedTableSpaces(json, committed);
  if (committed && format === "latex") exposeCommittedItemSpaces(json, committed);
  return schema.nodeFromJSON(exposeTrailingWhitespace(json, format));
}

/**
 * Edits one document as the editor does: every map comes from a fresh parse of
 * the saved source, and the live state stays `before` for the next edit. The same
 * parse refreshes the live document where reconcileAfterCommit would.
 */
function session(format, body, preamble = "") {
  let tail = "";
  let source = preamble + wrap(format, body);
  let snapshot = toDoc(source, format);
  let state = EditorState.create({ schema, doc: snapshot });
  let last = null, undoable = null;
  const step = (edits, nextBody, label) => {
    const transactions = [edits].flat();
    const expected = preamble + wrap(format, nextBody, tail);
    const name = `${format}: ${label}`;
    const after = transactions.reduce((current, tr) => current.apply(tr), state);
    const result = planTransaction({
      before: state, after, source, format,
      map: createPositionMap(snapshot, source, format), transactions,
    });
    assert.equal(result.reason, undefined, `${name} is accepted`);
    assert.equal(result.source, expected, name);
    assert.equal(applyAsFromVisual(source, result), expected, `${name}: the host accepts the splices`);
    // Undo in the app reverses these source splices.
    let shift = 0;
    const inverse = [...result.changes].sort((a, b) => a.from - b.from).map(change => {
      const from = change.from + shift;
      shift += change.insert.length - change.expected.length;
      return { from, to: from + change.insert.length, expected: change.insert, insert: change.expected };
    });
    assert.equal(applySourceChanges(expected, inverse), source, `${name}: source undo`);
    const fresh = toDoc(expected, format, after.doc);
    assert.equal(serialize(docFor(expected, format).toJSON(), format), expected, `${name}: round trip`);
    undoable = { inverse, body };
    source = expected;
    snapshot = fresh;
    body = nextBody;
    last = transactions.at(-1);
    state = after;
    if (transactionChangesContextDefinition(transactions, format)) state = state.apply(applyProjectionUpdate(state.tr, fresh));
    assert.equal(state.doc.content.size, fresh.content.size, `${name}: live and parsed positions agree`);
  };
  const find = needle => at(state.doc, needle, format);
  return {
    get doc() { return state.doc; },
    reopen() { snapshot = toDoc(source, format); state = EditorState.create({ schema, doc: snapshot }); },
    type(text, after, next) { step(state.tr.insertText(text, find(after) + after.length), next, `type ${text} after ${after}`); },
    typeBefore(text, before, next) { step(state.tr.insertText(text, find(before)), next, `type ${text} before ${before}`); },
    /** Undo the last edit in the source, as the app does, and show the result. */
    undo() {
      source = applySourceChanges(source, undoable.inverse);
      body = undoable.body;
      snapshot = toDoc(source, format);
      state = state.apply(applyProjectionUpdate(state.tr, snapshot));
      assert.equal(state.doc.content.size, snapshot.content.size, `${format}: positions agree after undo`);
    },
    /** Type before a needle with the mark that the Bold command stores. */
    typeBold(text, before, next) { step(state.tr.insert(find(before), schema.text(text, [schema.mark("strong")])), next, `type bold ${text} before ${before}`); },
    /** Type with the marks of the text found, at an offset in it. */
    typeStyled(text, beside, offset, next) {
      const pos = find(beside);
      step(state.tr.insert(pos + offset, schema.text(text, state.doc.nodeAt(pos).marks)), next, `type styled ${text} in ${beside}`);
    },
    typePlain(text, after, next) { step(state.tr.insert(find(after) + after.length, schema.text(text)), next, `type plain ${text} after ${after}`); },
    backspace(after, next) { const to = find(after) + after.length; step(state.tr.delete(to - 1, to), next, `Backspace after ${after}`); },
    deleteForward(before, next) { const from = find(before); step(state.tr.delete(from, from + 1), next, `Delete before ${before}`); },
    typeOver(selected, text, next) { const from = find(selected); step(state.tr.insertText(text, from, from + selected.length), next, `type ${text} over ${selected}`); },
    remove(selected, next) { const from = find(selected); step(state.tr.delete(from, from + selected.length), next, `delete ${selected}`); },
    /** Type unstyled characters one by one in a single batch. */
    typePlainBatch(text, after, next) {
      const pos = find(after) + after.length, batch = [];
      let current = state;
      for (const [index, char] of [...text].entries()) {
        batch.push(current.tr.insert(pos + index, schema.text(char)));
        current = current.apply(batch.at(-1));
      }
      step(batch, next, `type plain ${text} after ${after} in one batch`);
    },
    /** Type text after a needle, then delete a range given relative to the caret before typing, in one batch. */
    typeAndDelete(text, after, [from, to], next) {
      const pos = find(after) + after.length, typed = state.tr.insertText(text, pos);
      step([typed, state.apply(typed).tr.delete(pos + from, pos + to)], next, `type ${text} after ${after} and delete`);
    },
    /** Edit the next block, which needs live and parsed positions to agree. */
    later() { const pos = find("After") + 5; tail += "x"; step(state.tr.insertText("x", pos), body, "edit the next block"); },
    /** Reverse the last transaction; calling it again redoes it. */
    reverse(next) { step(state.tr.step(last.steps[0].invert(last.docs[0])), next, "reverse the last edit"); },
  };
}

test("every escaped character can be typed, repeated and deleted straight away", () => {
  for (const format of formats) for (const [char, escape] of Object.entries(escapes[format])) {
    const edit = session(format, "Alpha beta.");
    edit.type(char, "Alpha", `Alpha${escape} beta.`);
    edit.backspace(`Alpha${char}`, "Alpha beta.");
    edit.type(char, "Alpha", `Alpha${escape} beta.`);
    edit.type("x", `Alpha${char}`, `Alpha${escape}x beta.`);
    edit.backspace(`Alpha${char}x`, `Alpha${escape} beta.`);
    edit.type(char, `Alpha${char}`, `Alpha${escape}${escape} beta.`);
    edit.backspace(`Alpha${char}${char}`, `Alpha${escape} beta.`);
    edit.backspace(`Alpha${char}`, "Alpha beta.");
  }
});

test("a_b deletes back to a", () => {
  for (const format of formats) {
    const edit = session(format, "Set a here.");
    edit.type("_", "Set a", "Set a\\_ here.");
    edit.type("b", "Set a_", "Set a\\_b here.");
    edit.backspace("Set a_b", "Set a\\_ here.");
    edit.backspace("Set a_", "Set a here.");
    edit.backspace("Set a", "Set  here.");
  }
});

test("the start and end of a paragraph behave like the middle", () => {
  for (const format of formats) for (const char of ["_", "#"]) {
    const edit = session(format, "Alpha beta");
    edit.typeBefore(char, "Alpha", `\\${char}Alpha beta`);
    edit.backspace(char, "Alpha beta");
    edit.type(char, "beta", `Alpha beta\\${char}`);
    edit.type(char, `beta${char}`, `Alpha beta\\${char}\\${char}`);
    edit.backspace(`beta${char}${char}`, `Alpha beta\\${char}`);
    edit.backspace(`beta${char}`, "Alpha beta");
  }
});

test("forward Delete and typing over a character just typed", () => {
  for (const format of formats) {
    const edit = session(format, "Alpha beta.");
    edit.type("_", "Alpha", "Alpha\\_ beta.");
    edit.deleteForward("_ beta", "Alpha beta.");
    edit.type("_", "Alpha", "Alpha\\_ beta.");
    edit.typeOver("_", "#", "Alpha\\# beta.");
    edit.typeOver("#", "x", "Alphax beta.");
    edit.type("_", "Alphax", "Alphax\\_ beta.");
    edit.typeOver("x_", "y", "Alphay beta.");
  }
});

test("an escape already in the source is deleted or replaced as one character", () => {
  for (const format of formats) {
    const edit = session(format, "One\\_ two.");
    edit.backspace("One_", "One two.");
    for (const [selected, typed, next] of [["_", "#", "One\\# two."], ["_", "_", "One\\_ two."], ["One_", "x", "x two."]]) {
      session(format, "One\\_ two.").typeOver(selected, typed, next);
    }
    // The live paragraph then holds both a parsed escape and a typed character.
    const mixed = session(format, "One\\_ two.");
    mixed.type("#", "two", "One\\_ two\\#.");
    mixed.backspace("One_", "One two\\#.");
    mixed.backspace("two#", "One two.");
    mixed.later();
  }
});

test("reversing and repeating the typed character and its deletion", () => {
  for (const format of formats) {
    const edit = session(format, "Alpha beta.");
    edit.type("_", "Alpha", "Alpha\\_ beta.");
    edit.reverse("Alpha beta.");
    edit.reverse("Alpha\\_ beta.");
    edit.backspace("Alpha_", "Alpha beta.");
    edit.reverse("Alpha\\_ beta.");
    edit.reverse("Alpha beta.");
    edit.type("_x#", "Alpha", "Alpha\\_x\\# beta.");
    edit.reverse("Alpha beta.");
    // Source undo loads the old source again, so the escape comes back parsed.
    edit.type("_", "Alpha", "Alpha\\_ beta.");
    edit.reopen();
    edit.backspace("Alpha_", "Alpha beta.");
  }
});

// escape-in-style.test.mjs covers LaTeX and Typst.
test("escapes inside Markdown bold text", () => {
  const bold = text => `A **${text}** end.`;
  for (const format of ["markdown", "quarto"]) for (const char of ["_", "*", "["]) {
    const escape = escapes[format][char];
    const edit = session(format, bold("bold"));
    edit.type(char, "bo", bold(`bo${escape}ld`));
    edit.backspace(`bo${char}`, bold("bold"));
    edit.type(char, "bo", bold(`bo${escape}ld`));
    edit.type("x", `bo${char}`, bold(`bo${escape}xld`));
    edit.backspace(`bo${char}x`, bold(`bo${escape}ld`));
    edit.reopen();
    edit.type("y", `bo${char}`, bold(`bo${escape}yld`));
    edit.reopen();
    edit.backspace(`bo${char}`, bold("boyld"));
    edit.later();
  }
});

test("a lone escape in Markdown bold text takes its wrapper along", () => {
  for (const format of ["markdown", "quarto"]) {
    const edit = session(format, "A **bold** end.");
    edit.typeOver("bold", "#", "A **\\#** end.");
    edit.backspace("A #", "A  end.");
    edit.later();
  }
});

test("a lone escape takes nested wrappers along", () => {
  for (const format of ["markdown", "quarto"]) for (const [open, close] of [["***", "***"], ["~~**", "**~~"]]) {
    const edit = session(format, `A ${open}bold${close} end.`);
    edit.typeOver("bold", "#", `A ${open}\\#${close} end.`);
    edit.backspace("A #", "A  end.");
    edit.later();
  }
  const inner = session("markdown", "A **all *bold* here** end.");
  inner.typeOver("bold", "#", "A **all *\\#* here** end.");
  inner.backspace("all #", "A **all  here** end.");
  inner.later();
});

test("a lone escape that fills a styled cell leaves an empty cell", () => {
  for (const format of ["markdown", "quarto"]) for (const [char, row, filled, cleared] of [
    ["#", "| **bold** | y |", "| **\\#** | y |", "|\x20\x20| y |"],
    ["|", "| **bold** | y |", "| **\\|** | y |", "|\x20\x20| y |"],
    ["#", "| ***bold*** | y |", "| ***\\#*** | y |", "|\x20\x20| y |"],
    // Without outer pipes, an empty end cell needs one to stay a column.
    ["#", "**bold** | y", "**\\#** | y", "| | y"],
    ["#", "x | **bold**", "x | **\\#**", "x | |"],
    ["#", "bold | y", "\\# | y", "| | y"],
  ]) {
    const table = text => `A | B\n--- | ---\n${text}`;
    const edit = session(format, table(row));
    edit.typeOver("bold", char, table(filled));
    edit.backspace(char, table(cleared));
    edit.later();
    const parsed = session(format, table(filled));
    parsed.backspace(char, table(cleared));
    parsed.later();
  }
  const table = text => `#table(\n  columns: 2,\n  [${text}], [two],\n)`;
  const edit = session("typst", table("#strike[word]"));
  edit.typeOver("word", "#", table(String.raw`#strike[\#]`));
  edit.backspace("#", table(""));
  edit.later();
  const parsed = session("typst", table(String.raw`#strike[\#]`));
  parsed.backspace("#", table(""));
  parsed.later();
});

test("a batch that types beside an escape and then deletes it", () => {
  for (const format of ["markdown", "quarto"]) {
    const both = session(format, "A **\\#** end.");
    both.typeAndDelete("x", "A #", [-1, 1], "A  end.");
    both.later();
    const escape = session(format, "A **\\#** end.");
    escape.typeAndDelete("x", "A #", [-1, 0], "A **x** end.");
    escape.later();
    const cell = session(format, "A | B\n--- | ---\n**\\#** | y");
    cell.typeAndDelete("x", "#", [-1, 1], "A | B\n--- | ---\n| | y");
    cell.later();
  }
  for (const format of formats) {
    const both = session(format, "A end.");
    both.type("_", "A", "A\\_ end.");
    both.typeAndDelete("x", "A_", [-1, 1], "A end.");
    both.later();
    const escape = session(format, "A end.");
    escape.type("_", "A", "A\\_ end.");
    escape.typeAndDelete("x", "A_", [-1, 0], "Ax end.");
    escape.later();
  }
});

test("an emptied wrapper stays where a command would take the text after it", () => {
  const latex = String.raw`Set \foo\textbf{Price}`, typst = "Set #foo*Price*";
  for (const [format, start, follower, cleared] of [
    ["latex", latex, "{x} here.", String.raw`Set \foo\textbf{}{x} here.`],
    ["latex", latex, "[x] here.", String.raw`Set \foo\textbf{}[x] here.`],
    ["latex", latex, "* here.", String.raw`Set \foo\textbf{}* here.`],
    ["typst", typst, "[x] here.", "Set #foo**[x] here."],
    ["typst", typst, "(x) here.", "Set #foo**(x) here."],
    ["typst", typst, ".x here.", "Set #foo**.x here."],
    // Letters get a separator, and a space needs none.
    ["latex", latex, "x here.", String.raw`Set \foo{}x here.`],
    ["latex", latex, " here.", String.raw`Set \foo here.`],
    ["typst", typst, "x here.", "Set #foo;x here."],
    ["typst", typst, " here.", "Set #foo here."],
    ["typst", "Set *Price*", "[x] here.", "Set [x] here."],
  ]) {
    const edit = session(format, start + follower);
    edit.remove("Price", cleared);
    edit.later();
  }
});

test("a command's blanks and earlier arguments do not hide the text it would take", () => {
  for (const [format, source, cleared] of [
    ["latex", String.raw`Set \foo \textbf{Price} [x] here.`, String.raw`Set \foo \textbf{} [x] here.`],
    ["latex", String.raw`Set \foo{a}\textbf{Price}[x] here.`, String.raw`Set \foo{a}\textbf{}[x] here.`],
    ["latex", String.raw`Set \foo{a} \textbf{Price} {x} here.`, String.raw`Set \foo{a} \textbf{} {x} here.`],
    ["typst", "Set #foo *Price* (net) here.", "Set #foo ** (net) here."],
    ["typst", "Set #foo(1) *Price* [x] here.", "Set #foo(1) ** [x] here."],
    // Nothing here would take the text, so the wrapper goes.
    ["latex", String.raw`Set \textbf{Price} [x] here.`, "Set\x20\x20[x] here."],
    ["latex", String.raw`Set \cite{a} \textbf{Price} [x] here.`, "Set \\cite{a}\x20\x20[x] here."],
    ["latex", String.raw`Set \foo \textbf{Price} here.`, "Set \\foo\x20\x20here."],
    ["typst", "Set *Price* (net) here.", "Set\x20\x20(net) here."],
    ["typst", "Set @foo *Price* (net) here.", "Set @foo\x20\x20(net) here."],
    ["typst", "Set #foo *Price* here.", "Set #foo\x20\x20here."],
  ]) {
    const edit = session(format, source);
    edit.remove("Price", cleared);
    edit.type("s", "here", cleared.replace("here", "heres"));
    edit.later();
  }
});

test("an emptied wrapper stays after a custom macro, whatever arguments it has", () => {
  for (const [definition, ...calls] of [
    ["", "\\foo*", "\\foo[o]{a}", "\\foo<1>{a}", "\\foo {a}"],
    ["\\newcommand{\\foo}{Foo}\n", "\\foo"],
    ["\\newcommand{\\foo}[1]{\\emph{#1}}\n", "\\foo x", "\\foo{a}"],
    ["\\renewcommand{\\foo}[2][o]{#1#2}\n", "\\foo[o]{a}"],
    ["\\def\\foo{Foo}\n", "\\foo"],
    ["\\def\\foo#1{#1}\n", "\\foo{a}"],
    ["\\NewDocumentCommand{\\foo}{}{Foo}\n", "\\foo"],
    ["\\NewDocumentCommand{\\foo}{s m}{#2}\n", "\\foo*{a}"],
  ]) for (const call of calls) {
    const edit = session("latex", `Set ${call}\\textbf{Price}[y] here.`, definition);
    edit.remove("Price", `Set ${call}\\textbf{}[y] here.`);
    edit.type("s", "here", `Set ${call}\\textbf{}[y] heres.`);
    edit.later();
  }
});

test("a longer selection leaves one wrapper where a command needs it", () => {
  for (const [format, source, selected, cleared] of [
    ["latex", String.raw`\foo$y$\textbf{Price}{x}`, "\ufffcPrice", String.raw`\foo\textbf{}{x}`],
    ["latex", String.raw`\foo \textbf{Price}$y$ [x]`, "Price\ufffc", String.raw`\foo \textbf{} [x]`],
    ["latex", String.raw`\foo\textbf{5\%}{x}`, "5%", String.raw`\foo\textbf{}{x}`],
    ["latex", String.raw`\foo\textbf{\%5}[x]`, "%5", String.raw`\foo\textbf{}[x]`],
    ["latex", String.raw`\foo\fbox{Price}{x}`, "Price", String.raw`\foo\fbox{}{x}`],
    ["latex", String.raw`\foo\textbf{a}\emph{b}[x]`, "ab", String.raw`\foo\textbf{}[x]`],
    ["latex", String.raw`\foo\textbf{5\%\emph{b}}{x}`, "5%b", String.raw`\foo\textbf{}{x}`],
    ["typst", "#foo$y$*Price*[x]", "\ufffcPrice", "#foo**[x]"],
  ]) {
    const edit = session(format, `Set ${source} here.`);
    edit.remove(selected, `Set ${cleared} here.`);
    edit.undo();
    edit.remove(selected, `Set ${cleared} here.`);
    edit.later();
  }
});

test("a deletion that would take one token of a wrapper that stays is declined", () => {
  for (const [format, body, selected] of [
    ["latex", String.raw`Set \foo\emph{z}{\bf a b} here.`, "za "],
    ["typst", "Set #emph[a *c*]z[x] here.", "cz"],
  ]) {
    const source = wrap(format, body), doc = toDoc(source, format), before = EditorState.create({ schema, doc });
    const from = at(doc, selected, format), tr = before.tr.delete(from, from + selected.length);
    const result = planTransaction({ before, after: before.apply(tr), source, format, map: createPositionMap(doc, source, format), transactions: [tr] });
    assert.equal(result.reason, "transaction-has-no-safe-native-mapping", `${format}: ${selected}`);
  }
});

test("Bold typed between an atom and styled text is saved as bold", () => {
  for (const [format, source, typed] of [
    ["latex", String.raw`$x$\textbf{bold}`, String.raw`$x$\textbf{sbold}`],
    ["latex", String.raw`$x$\emph{\textbf{bold}}`, String.raw`$x$\textbf{s}\emph{\textbf{bold}}`],
    ["typst", "$x$*bold*", "$x$*sbold*"],
    ["markdown", "$x$**bold**", "$x$**sbold**"],
    ["quarto", "$x$**bold**", "$x$**sbold**"],
  ]) {
    const edit = session(format, `Set ${source} here.`);
    edit.typeBold("s", "bold", `Set ${typed} here.`);
    if (typed.includes("sbold")) edit.typeStyled("t", "sbold", 1, `Set ${typed.replace("s", "st")} here.`);
    edit.later();
  }
});

test("deleting a needed wrapper's text character by character keeps the wrapper", () => {
  const edit = session("latex", String.raw`Set \foo{a}\textbf{Price}[x] here.`);
  for (let left = "Price"; left; left = left.slice(0, -1)) {
    edit.backspace(left, String.raw`Set \foo{a}\textbf{${left.slice(0, -1)}}[x] here.`);
  }
  edit.later();
});

test("styled text between two atoms is edited inside its wrapper", () => {
  for (const [format, left, open, close, right] of [
    ["latex", "\\cite{a}", "\\textbf{", "}", "\\cite{b}"], ["latex", "a\\\\", "\\emph{", "}", "$x$"],
    ["latex", "\\footnote{n}", "\\textbf{", "}", "$x$"], ["typst", "@key", "*", "*", "$x$"],
    ["markdown", "$x$", "**", "**", "$y$"], ["quarto", "$x$", "*", "*", "$y$"],
    ["latex", "\\foo", "\\textbf{", "}", "\\foo"], ["latex", "$x$", "\\textbf{\\emph{", "}}", "\\foo"],
    ["typst", "#foo", "*", "*", "#foo"], ["typst", "$x$", "_", "_", "#foo"],
  ]) {
    const line = text => `Set ${left}${open}${text}${close}${right} here.`;
    const edit = session(format, line("Price"));
    edit.deleteForward("Price", line("rice"));
    edit.typeStyled("P", "rice", 0, line("Price"));
    edit.typeStyled("s", "Price", 5, line("Prices"));
    edit.typeOver("Prices", "Cost", line("Cost"));
    edit.backspace("Cost", line("Cos"));
    // Two formulas side by side would read as display math.
    if (right !== "$y$") edit.remove("Cos", `Set ${left}${right} here.`);
    edit.later();
  }
});

test("unstyled characters typed in one batch after a typed escape all stay outside its wrapper", () => {
  for (const reopen of [false, true]) {
    const edit = session("latex", String.raw`A \fbox{50} end.`);
    edit.type("%", "A 5", String.raw`A \fbox{5\%0} end.`);
    edit.deleteForward("0 end", String.raw`A \fbox{5\%} end.`);
    if (reopen) edit.reopen();
    edit.typePlainBatch("xy", "5%", String.raw`A \fbox{5\%}xy end.`);
    edit.type("s", "end", String.raw`A \fbox{5\%}xy ends.`);
    edit.later();
  }
});

test("a styled escape atom follows the same rules after a command", () => {
  for (const [follower, cleared] of [[" here.", "Set #foo here."], ["x here.", "Set #foo;x here."], ["(x) here.", "Set #foo#strike[](x) here."]]) {
    const edit = session("typst", `Set #foo#strike[\\#]${follower}`);
    edit.backspace("#", cleared);
    edit.later();
  }
});

test("plain text beside a box that ends or starts with a typed escape stays outside it", () => {
  const ending = session("latex", String.raw`A \fbox{50} end.`);
  ending.type("%", "A 5", String.raw`A \fbox{5\%0} end.`);
  ending.deleteForward("0 end", String.raw`A \fbox{5\%} end.`);
  ending.typePlain("x", "5%", String.raw`A \fbox{5\%}x end.`);
  ending.later();
  ending.backspace("5%x", String.raw`A \fbox{5\%} end.`);
  ending.later();

  const starting = session("latex", String.raw`A \fbox{50} end.`);
  starting.typeOver("5", "%", String.raw`A \fbox{\%0} end.`);
  starting.typePlain("x", "A ", String.raw`A x\fbox{\%0} end.`);
  starting.later();
  starting.backspace("A x", String.raw`A \fbox{\%0} end.`);
  starting.later();
});

test("a boxed escape is deleted while its paragraph holds a typed escape", () => {
  const edit = session("latex", String.raw`A \fbox{50\%} of a end.`);
  edit.type("&", "of a", String.raw`A \fbox{50\%} of a\& end.`);
  edit.backspace("50%", String.raw`A \fbox{50} of a\& end.`);
  edit.later();
});

test("headings, list items and table cells", () => {
  const heading = { markdown: "# Alpha beta", quarto: "# Alpha beta", latex: "\\section{Alpha beta}", typst: "= Alpha beta" };
  const list = { markdown: "- one\n- two", quarto: "- one\n- two", latex: "\\begin{itemize}\n\\item one\n\\item two\n\\end{itemize}", typst: "- one\n- two" };
  const table = {
    markdown: "| A | B |\n| --- | --- |\n| one | two |", quarto: "| A | B |\n| --- | --- |\n| one | two |",
    latex: "\\begin{tabular}{ll}\none & two \\\\\nthree & four \\\\\n\\end{tabular}",
    typst: "#table(\n  columns: 2,\n  [one], [two],\n)",
  };
  for (const format of formats) {
    const cellCharacter = isMarkdown(format) ? "|" : format === "latex" ? "&" : "*";
    for (const [body, word, char] of [[heading[format], "Alpha", "_"], [list[format], "one", "_"], [table[format], "one", cellCharacter]]) {
      const escape = escapes[format][char];
      const edit = session(format, body);
      edit.type(char, word, body.replace(word, () => word + escape));
      edit.type(char, word + char, body.replace(word, () => word + escape + escape));
      edit.backspace(word + char + char, body.replace(word, () => word + escape));
      edit.backspace(word + char, body);
      edit.later();
    }
  }
});
