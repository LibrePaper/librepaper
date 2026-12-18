import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { escapedCharacter } from "../../web/src/lib/prosemirror/escaped-text.js";
import { applySourceChanges, escapeNativeText } from "../../web/src/lib/prosemirror-shared/native.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = (source, format) => schema.nodeFromJSON(parse(source, format));
const wrap = (format, body, tail = "") => format === "latex"
  ? `\\begin{document}\nBefore.\n\n${body}\n\nAfter${tail}.\n\\end{document}\n`
  : `Before.\n\n${body}\n\nAfter${tail}.\n`;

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

/**
 * Edits one document as the editor does: every map comes from a fresh parse of
 * the saved source, and the live state stays `before` for the next edit.
 */
function session(format, body, newline = "\n") {
  const write = (text, tail) => wrap(format, text, tail).replaceAll("\n", newline);
  const undone = [];
  let tail = "", savedTail = "";
  let source = write(body, tail);
  let state = EditorState.create({ schema, doc: docFor(source, format) });
  const step = (tr, nextBody, label) => {
    const expected = write(nextBody, tail);
    const name = `${format}: ${label}`;
    const after = state.apply(tr);
    const result = planTransaction({
      before: state, after, source, format,
      map: createPositionMap(docFor(source, format), source, format), transactions: [tr],
    });
    assert.equal(result.reason, undefined, `${name} is accepted`);
    assert.equal(result.source, expected, name);
    // Undo in the app reverses these source splices.
    let shift = 0;
    const inverse = [...result.changes].sort((a, b) => a.from - b.from).map(change => {
      const from = change.from + shift;
      shift += change.insert.length - change.expected.length;
      return { from, to: from + change.insert.length, expected: change.insert, insert: change.expected };
    });
    assert.equal(applySourceChanges(expected, inverse), source, `${name}: source undo`);
    const fresh = docFor(expected, format);
    assert.equal(serialize(fresh.toJSON(), format), expected, `${name}: round trip`);
    undone.push({ source, body, tail: savedTail, inverse });
    source = expected;
    body = nextBody;
    savedTail = tail;
    state = after;
    if (transactionChangesContextDefinition([tr], format)) state = state.apply(applyProjectionUpdate(state.tr, fresh));
    assert.equal(state.doc.content.size, fresh.content.size, `${name}: live and parsed positions agree`);
  };
  const find = needle => at(state.doc, needle, format);
  return {
    /** Reverse the last edit's splices and show the result as the editor does. */
    undo() {
      const last = undone.pop();
      source = applySourceChanges(source, last.inverse);
      assert.equal(source, last.source, `${format}: undo`);
      ({ body, tail } = last);
      savedTail = tail;
      const fresh = docFor(source, format);
      state = state.apply(applyProjectionUpdate(state.tr, fresh));
      assert.ok(state.doc.content.eq(fresh.content), `${format}: the undone document matches a fresh parse`);
    },
    reopen() { state = EditorState.create({ schema, doc: docFor(source, format) }); },
    type(text, after, next) { step(state.tr.insertText(text, find(after) + after.length), next, `type ${text} after ${after}`); },
    typePlain(text, after, next) { step(state.tr.insert(find(after) + after.length, schema.text(text)), next, `type plain ${text} after ${after}`); },
    backspace(after, next) { const to = find(after) + after.length; step(state.tr.delete(to - 1, to), next, `Backspace after ${after}`); },
    deleteForward(before, next) { const from = find(before); step(state.tr.delete(from, from + 1), next, `Delete before ${before}`); },
    typeOver(selected, text, next) { const from = find(selected); step(state.tr.insertText(text, from, from + selected.length), next, `type ${text} over ${selected}`); },
    /** Edit the next block, which needs live and parsed positions to agree. */
    later() { const pos = find("After") + 5; tail += "x"; step(state.tr.insertText("x", pos), body, "edit the next block"); },
  };
}

// [format, wrapper, escaped characters]
const styles = [
  ["latex", text => `\\textbf{${text}}`, ["%", "_", "&"]],
  ["latex", text => `\\emph{${text}}`, ["%"]],
  ["typst", text => `*${text}*`, ["#", "["]],
  ["typst", text => `_${text}_`, ["#"]],
  ["typst", text => `#strong[${text}]`, ["#"]],
];

test("escapes inside bold and italic text", () => {
  for (const [format, style, chars] of styles) for (const char of chars) {
    const line = text => `A ${style(text)} end.`;
    const edit = session(format, line("bold"));
    edit.type(char, "bo", line(`bo\\${char}ld`));
    edit.backspace(`bo${char}`, line("bold"));
    edit.type(char, "bo", line(`bo\\${char}ld`));
    edit.type("x", `bo${char}`, line(`bo\\${char}xld`));
    edit.backspace(`bo${char}x`, line(`bo\\${char}ld`));
    edit.reopen();
    edit.type("y", `bo${char}`, line(`bo\\${char}yld`));
    edit.reopen();
    edit.backspace(`bo${char}`, line("boyld"));
    edit.later();
  }
  const edit = session("latex", String.raw`A \textbf{bold} end.`);
  edit.type("\\", "bo", String.raw`A \textbf{bo\textbackslash{}ld} end.`);
  edit.backspace("bo\\", String.raw`A \textbf{bold} end.`);
  edit.later();
});

test("bold text ending in an escape keeps its wrapper", () => {
  const body = String.raw`Rate \textbf{50\%} here.`;
  const edit = session("latex", body);
  edit.type("x", "50%", String.raw`Rate \textbf{50\%x} here.`);
  edit.backspace("50%x", body);
  edit.typePlain("x", "50%", String.raw`Rate \textbf{50\%}x here.`);
  edit.backspace("50%x", body);
  edit.backspace("50%", String.raw`Rate \textbf{50} here.`);
  edit.later();
});

test("plain text beside a wrapper that ends or starts with a typed escape stays outside it", () => {
  for (const [format, open, close, char] of [["latex", "\\textbf{", "}", "%"], ["typst", "*", "*", "#"]]) {
    const ending = session(format, `A ${open}50${close} end.`);
    ending.type(char, "A 5", `A ${open}5\\${char}0${close} end.`);
    ending.deleteForward("0 end", `A ${open}5\\${char}${close} end.`);
    ending.typePlain("x", `5${char}`, `A ${open}5\\${char}${close}x end.`);
    ending.later();
    ending.backspace(`5${char}x`, `A ${open}5\\${char}${close} end.`);
    ending.later();

    const starting = session(format, `A ${open}50${close} end.`);
    starting.typeOver("5", char, `A ${open}\\${char}0${close} end.`);
    starting.typePlain("x", "A ", `A x${open}\\${char}0${close} end.`);
    starting.later();
    starting.backspace("A x", `A ${open}\\${char}0${close} end.`);
    starting.later();
  }
});

test("an escape alone in a wrapper can be extended and deleted", () => {
  for (const [format, style, [char]] of styles) {
    const line = text => `A ${style(text)} end.`;
    const edit = session(format, line("bold"));
    edit.typeOver("bold", char, line(`\\${char}`));
    edit.later();
    edit.type("5", `A ${char}`, line(`\\${char}5`));
    edit.later();
    edit.backspace(`A ${char}5`, line(`\\${char}`));
    edit.backspace(`A ${char}`, "A  end.");
    edit.later();

    const parsed = session(format, line(`\\${char}`));
    parsed.type("5", `A ${char}`, line(`\\${char}5`));
    parsed.later();
    const deleted = session(format, line(`\\${char}`));
    deleted.backspace(`A ${char}`, "A  end.");
    deleted.later();
  }
  const nested = session("latex", String.raw`A \textbf{\emph{\%}} end.`);
  nested.backspace("A %", "A  end.");
  nested.later();
});

test("a styled escape is deleted while its paragraph holds a typed escape", () => {
  for (const [format, style, [char]] of styles) {
    const edit = session(format, `A ${style(`50\\${char}`)} of a end.`);
    edit.type(char, "of a", `A ${style(`50\\${char}`)} of a\\${char} end.`);
    edit.backspace(`50${char}`, `A ${style("50")} of a\\${char} end.`);
    edit.later();
  }
});

test("a styled escape in a cell is editable", () => {
  for (const [format, body, char] of [
    ["latex", "\\begin{tabular}{ll}\n\\textbf{a\\_b} & two \\\\\n\\end{tabular}", "_"],
    ["latex", "\\begin{table}\n\\caption{Rates}\n\\begin{tabular}{ll}\n\\textbf{a\\_b} & two \\\\\n\\end{tabular}\n\\end{table}", "_"],
    ["typst", "#table(\n  columns: 2,\n  [*a\\#b*], [two],\n)", "#"],
    ["typst", "#grid(columns: 2, align: center, [*a\\#b*], [two])", "#"],
    ["typst", "#stack(dir: ltr, spacing: 1em, [*a\\#b*], [two])", "#"],
  ]) {
    const edit = session(format, body);
    const typed = body.replace(`a\\${char}b`, `a\\${char}xb`);
    edit.type("x", `a${char}`, typed);
    edit.type("x", "two", typed.replace("two", "twox"));
    edit.later();
  }
});

const cells = (environment, first, second = "Note") => `\\begin{${environment}}{ll}\n${first} & ${second} \\\\\n\\end{${environment}}`;

test("5% typed in a bold cell lets the next cell change, and both edits undo", () => {
  const body = cells("tabular", String.raw`\textbf{Price}`), typed = cells("tabular", String.raw`\textbf{Pri5\%ce}`);
  for (const keys of [["5%"], ["5", "%"]]) {
    const edit = session("latex", body);
    edit.type(keys[0], "Pri", keys.length === 1 ? typed : typed.replace("\\%", ""));
    if (keys.length > 1) edit.type("%", "Pri5", typed);
    edit.type("X", "Note", typed.replace("Note", "NoteX"));
    edit.undo();
    for (const _key of keys) edit.undo();
    edit.type("X", "Note", body.replace("Note", "NoteX"));
    edit.later();
  }
});

const specials = [..."%&_#${}\\~^"];
const styledPlaces = {
  "bold prose": text => `A \\textbf{${text}} with Note end.`,
  "nested prose": text => `A \\textbf{\\emph{${text}}} with Note end.`,
  "a bold cell": text => cells("tabular", `\\textbf{${text}}`),
  "an emphasised cell": text => cells("tabular", `\\emph{${text}}`),
  "an italic cell": text => cells("tabular", `\\textit{${text}}`),
  "a nested cell": text => cells("tabular", `\\textbf{\\emph{${text}}}`),
  "a bold longtable cell": text => cells("longtable", `\\textbf{${text}}`),
  "a bold makecell": text => cells("tabular", `\\makecell{\\textbf{${text}}}`),
};
for (const [place, line] of Object.entries(styledPlaces)) for (const newline of ["\n", "\r\n"]) {
  test(`special characters in ${place} stay editable${newline === "\n" ? "" : " with CRLF"}`, () => {
    for (const char of specials) {
      const native = escapeNativeText(char, "latex");
      const elsewhere = (edit, text) => {
        edit.type("X", "Note", line(text).replace("Note", "NoteX"));
        edit.undo();
        edit.later();
      };
      const once = session("latex", line("Price"), newline);
      once.type(`5${char}`, "Pri", line(`Pri5${native}ce`));
      elsewhere(once, `Pri5${native}ce`);
      once.backspace(`Pri5${char}`, line("Pri5ce"));
      once.later();

      const keys = session("latex", line("Price"), newline);
      keys.type("5", "Pri", line("Pri5ce"));
      keys.type(char, "Pri5", line(`Pri5${native}ce`));
      keys.backspace(`Pri5${char}`, line("Pri5ce"));
      keys.type(char, "Pri5", line(`Pri5${native}ce`));
      keys.type("x", `Pri5${char}`, line(`Pri5${native}xce`));
      elsewhere(keys, `Pri5${native}xce`);
    }
  });
}

test("a cell written out again keeps one wrapper around its escapes", () => {
  const body = text => cells("tabular", `\\textbf{a\\%b\\textbackslash{}c} ${text} d`);
  const edit = session("latex", body("$x$"));
  edit.typeOver("\ufffc", "7", body("7"));
  edit.later();
});

test("wrappers that lock around an escape in a cell leave later edits possible", () => {
  for (const [open, close] of [["\\underline{", "}"], ["{\\bf ", "}"]]) {
    const edit = session("latex", cells("tabular", `${open}Price${close}`));
    edit.type("5%", "Pri", cells("tabular", `${open}Pri5\\%ce${close}`));
    edit.type("X", "Note", cells("tabular", `${open}Pri5\\%ce${close}`, "NoteX"));
    edit.later();
  }
});

test("5% typed in a wrapper leaves later edits possible, in a cell and in prose", () => {
  const places = [text => cells("tabular", text), text => `A ${text} with Note end.`];
  for (const place of places) for (const newline of ["\n", "\r\n"]) for (const wrapper of [
    "\\textbf{Price\nper unit}", "\\emph{Price\nper unit}", "\\textbf{Price\\, net\nper unit}",
    "\\underline{Price}", "\\texttt{Price}", "\\textcolor{red}{Price}", "{\\bf Price}",
  ]) {
    const edit = session("latex", place(wrapper), newline);
    const typed = place(wrapper.replace("Price", "Pri5\\%ce"));
    edit.type("5%", "Pri", typed);
    edit.type("X", "Note", typed.replace("Note", "NoteX"));
    edit.undo();
    edit.undo();
    edit.type("X", "Note", place(wrapper).replace("Note", "NoteX"));
    edit.later();
  }
});

test("bold over two lines shows an escape as source and leaves later edits possible", () => {
  for (const newline of ["\n", "\r\n"]) {
    const typed = session("latex", cells("tabular", "\\textbf{Price\nper unit}"), newline);
    typed.type("5%", "Pri", cells("tabular", "\\textbf{Pri5\\%ce\nper unit}"));
    typed.type("x", "Pri5\\%", cells("tabular", "\\textbf{Pri5\\%xce\nper unit}"));
    typed.later();

    const dashes = session("latex", cells("tabular", "\\textbf{5\\%\nper unit}"), newline);
    dashes.type("--", "per", cells("tabular", "\\textbf{5\\%\nper-- unit}"));
    dashes.type("X", "Note", cells("tabular", "\\textbf{5\\%\nper-- unit}", "NoteX"));
    dashes.undo();
    dashes.undo();
    dashes.later();

    const space = session("latex", cells("tabular", "\\textbf{Price\\, net\n5\\% more}"), newline);
    space.typeOver("\\,", "", cells("tabular", "\\textbf{Price net\n5\\% more}"));
    space.type("X", "Note", cells("tabular", "\\textbf{Price net\n5\\% more}", "NoteX"));
    space.undo();
    space.undo();
    space.later();
  }
});

test("only an escape typed in a locking wrapper refreshes the document", () => {
  for (const [wrapper, text, refreshes] of [
    ["\\underline{Price}", "x", false], ["\\underline{Price}", "%", true],
    ["\\textbf{Price}", "%", false], ["\\textbf{Price\nper unit}", "x", false], ["\\textbf{Price\nper unit}", "%", true], ["Price", "%", false],
  ]) {
    const doc = docFor(wrap("latex", `A ${wrapper} end.`), "latex");
    const tr = EditorState.create({ schema, doc }).tr.insertText(text, at(doc, "Price", "latex") + 3);
    assert.equal(transactionChangesContextDefinition([tr], "latex"), refreshes, `${text} in ${wrapper}`);
  }
});
