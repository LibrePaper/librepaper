import assert from "node:assert/strict";
import test from "node:test";
import { Fragment, Schema, Slice } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { exposeBlankParagraphs } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { exposeCommittedItemSpaces } from "../../web/src/lib/prosemirror-shared/latex-item-text.js";
import { applySourceChanges } from "../../web/src/lib/prosemirror-shared/native.js";
import { paragraphKeys } from "../../web/src/lib/prosemirror/paragraphs.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { exposeCommittedTableSpaces } from "../../web/src/lib/prosemirror/table-spaces.js";

// Assertions compare strings only, never ProseMirror objects.
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const formats = ["latex", "typst", "markdown", "quarto"];
const bold = (format, text) => format === "latex" ? `\\textbf{${text}}` : format === "typst" ? `*${text}*` : `**${text}**`;
const tail = "\n\nTail here.\n";

/** Commits and refreshes as dispatchTransaction in editor.js. */
class Session {
  constructor(source, format) {
    Object.assign(this, { source, format, plugin: paragraphKeys({ format }) });
    this.open();
  }
  open() {
    this.committed = null;
    this.state = EditorState.create({ schema, doc: this.load(), plugins: [this.plugin] });
    this.committed = this.state;
  }
  load() {
    const json = parse(this.source, this.format), live = this.committed?.doc;
    exposeBlankParagraphs(json, live);
    if (live) {
      exposeCommittedTableSpaces(json, live);
      if (this.format === "latex") exposeCommittedItemSpaces(json, live);
    }
    return schema.nodeFromJSON(json);
  }
  dispatch(tr) {
    const { state, transactions } = this.state.applyTransaction(tr), { source, format } = this;
    this.state = state;
    if (!tr.docChanged) return this;
    const plan = planTransaction({
      before: this.committed, after: state, source, format, map: createPositionMap(this.load(), source, format), transactions,
    });
    assert.equal(plan.reason, undefined, `${format}: declined after ${JSON.stringify(source)}`);
    assert.equal(applySourceChanges(source, plan.changes), plan.source, `${format}: the splices give the source`);
    assert.equal(new Set(plan.changes.map(change => change.from)).size, plan.changes.length, `${format}: one splice for each offset`);
    this.previous = source;
    this.source = plan.source;
    this.committed = state;
    if (transactionChangesContextDefinition(transactions, format)) {
      this.state = state.applyTransaction(applyProjectionUpdate(state.tr, this.load())).state;
      this.committed = this.state;
    }
    return this;
  }
  /** Select `text`, or put the caret at `offset` in it. */
  select(text, offset = null) {
    let at = null;
    this.state.doc.descendants((node, pos) => {
      if (at == null && node.isText && node.text.includes(text)) at = pos + node.text.indexOf(text);
    });
    assert.notEqual(at, null, `missing ${text}`);
    const [from, to] = offset == null ? [at, at + text.length] : [at + offset, at + offset];
    return this.dispatch(this.state.tr.setSelection(TextSelection.create(this.state.doc, from, to)));
  }
  /** What doPaste of prosemirror-view dispatches for one paragraph. Runs are strings, [string] for bold, or [string, ...marks]. */
  paste(runs, paste = true) {
    const text = runs.map(run => Array.isArray(run)
      ? schema.text(run[0], (run.length > 1 ? run.slice(1) : ["strong"]).map(name => schema.marks[name].create())) : schema.text(run));
    const blocks = Fragment.from(schema.nodes.paragraph.create(null, text));
    const slice = this.plugin.props.transformPasted.call(this.plugin, Slice.maxOpen(blocks), { state: this.state }, false);
    const tr = this.state.tr.replaceSelection(slice);
    return this.dispatch(paste ? tr.setMeta("paste", true) : tr);
  }
  undo() {
    this.source = this.previous;
    this.open();
    return this;
  }
  get bold() {
    const texts = [];
    this.state.doc.descendants(node => { if (node.isText && node.marks.some(mark => mark.type.name === "strong")) texts.push(node.text); });
    return texts.join("|");
  }
}

/** The saved text, the bold text in the view, then undo, an edit elsewhere and its undo. */
function check(open, paste, expected, shown, label) {
  const undone = open(), { source } = undone;
  assert.equal(paste(undone).source, expected, label);
  assert.equal(undone.bold, shown, `${label}: bold text in the view`);
  assert.equal(undone.undo().source, source, `${label}: undo`);
  const session = paste(open()).select("Tail", 4);
  session.dispatch(session.state.tr.insertText("X"));
  assert.equal(session.source, expected.replace("Tail", "TailX"), `${label}: an edit elsewhere`);
  assert.equal(session.undo().source, expected, `${label}: undo of the edit elsewhere`);
  assert.equal(session.bold, shown, `${label}: bold text after undo`);
}
const mixed = ["a ", ["b"], " c"], spaced = ["a ", ["b"], " c "];

for (const format of formats) {
  const b = text => bold(format, text);
  const at = (source, text, offset) => () => new Session(source + tail, format).select(text, offset);
  const put = runs => session => session.paste(runs);

  test(`${format}: one pasted paragraph with bold keeps it in prose`, () => {
    check(at("One two.", "two", 0), put(spaced), `One a ${b("b")} c two.${tail}`, "b", "in plain text");
    check(at("One two four.", "two"), put(mixed), `One a ${b("b")} c four.${tail}`, "b", "over a selection");
    check(at(`One ${b("two")} four.`, "two"), put(mixed), `One a ${b("b")} c four.${tail}`, "b", "over a bold word");
    check(at(`One ${b("two")} four.`, " four", 0), put([" a ", ["b"], " c"]), `One ${b("two")} a ${b("b")} c four.${tail}`, "two|b", "beside bold");
    check(at(`One ${b("two three")} four.`, "three", 0), put(spaced),
      `One ${b("two")} a ${b("b")} c ${b("three")} four.${tail}`, "two|b|three", "inside bold");
  });

  test(`${format}: one pasted paragraph with bold keeps it in a heading, a cell and an emptied paragraph`, () => {
    const heading = { latex: text => `\\section{${text}}`, typst: text => `= ${text}` }[format] || (text => `# ${text}`);
    check(at(heading("One two"), "two", 0), put(spaced), heading(`One a ${b("b")} c two`) + tail, "b", "in a heading");
    const table = {
      latex: text => `\\begin{tabular}{ll}\n${text} & x \\\\\n\\end{tabular}`,
      typst: text => `#table(\n  columns: 2,\n  [${text}], [x],\n)`,
    }[format] || (text => `| H | K |\n| --- | --- |\n| ${text} | x |`);
    check(at(table("one two"), "two", 0), put(spaced), table(`one a ${b("b")} c two`) + tail, "b", "in a cell");
    const emptied = () => {
      const session = new Session(`Alpha\n\nWord${tail}`, format).select("Word");
      return session.dispatch(session.state.tr.deleteSelection());
    };
    check(emptied, put(mixed), `Alpha\n\na ${b("b")} c${tail}`, "b", "in an emptied paragraph");
  });

  test(`${format}: pasted runs are escaped once, and spaces stay outside the bold`, () => {
    check(at("One two.", "two", 0), put(["a_b ", ["c"], " d "]), `One a\\_b ${b("c")} d two.${tail}`, "c", "escapes");
    check(at("One two.", "two", 0), put(["a", [" b "], "c "]), `One a ${b("b")} c two.${tail}`, "b", "spaces");
  });

  test(`${format}: a marker pasted at a paragraph start with bold after it is escaped once`, () => {
    const emptied = () => {
      const session = new Session(`Alpha\n\nWord${tail}`, format).select("Word");
      return session.dispatch(session.state.tr.deleteSelection());
    };
    const markers = { latex: [], typst: [["1. ", "1\\. "], ["- ", "\\- "], ["= ", "\\= "]] }[format] ||
      [["1. ", "1\\. "], ["- ", "\\- "], ["+ ", "\\+ "], ["# ", "\\# "]];
    for (const [marker, native] of markers) {
      check(emptied, put([`${marker}Do `, ["this"], " now"]), `Alpha\n\n${native}Do ${b("this")} now${tail}`, "this", `${marker}in an emptied paragraph`);
      check(at("One two.", "One", 0), put([`${marker}a `, ["b"], " c "]), `${native}a ${b("b")} c One two.${tail}`, "b", `${marker}before text`);
    }
  });

  test(`${format}: one wrapper spans runs that share a mark`, () => {
    const strong = (left, em, right) => ({ latex: `\\textbf{${left}\\emph{${em}}${right}}`, typst: `*${left}_${em}_${right}*` }[format] || `**${left}_${em}_${right}**`);
    const em = (left, strong, right) => ({ latex: `\\emph{${left}\\textbf{${strong}}${right}}` }[format] || `_${left}${b(strong)}${right}_`);
    check(at("One two.", "two", 0), put([["see "], ["this", "strong", "em"], [" page "]]), `One ${strong("see ", "this", " page")} two.${tail}`, "see |this| page", "italic in bold");
    check(at("One two.", "two", 0), put([["see "], ["this", "strong", "em"], " "]), `One ${strong("see ", "this", "")} two.${tail}`, "see |this", "italic at the end of bold");
    check(at("One two.", "two", 0), put([["see ", "em"], ["this", "strong", "em"], [" page", "em"], " "]), `One ${em("see ", "this", " page")} two.${tail}`, "this", "bold in italic");
  });

  test(`${format}: bold inside a word is kept, or dropped in the view too`, () => {
    const typst = format === "typst";
    for (const paste of [true, false]) {
      check(at("One two.", "two", 0), session => session.paste(["a", ["b"], "c "], paste),
        `One ${typst ? "abc" : `a${b("b")}c`} two.${tail}`, typst ? "" : "b", paste ? "pasted" : "dropped");
    }
  });
}

test("styles pasted beside the blank edge of a wrapper are left out, without an empty wrapper", () => {
  const open = (format, source, text, offset) => () => new Session(source + tail, format).select(text, offset);
  const paste = session => session.paste(mixed);
  for (const [format, source, text, offset, expected, shown] of [
    ["latex", "\\textbf{Note: }x", "Note:", 5, "\\textbf{Note:a b c }x", "Note:a b c "],
    ["latex", "\\textbf{\\emph{Note: }}x", "Note:", 5, "\\textbf{\\emph{Note:a b c }}x", "Note:a b c "],
    ["latex", "x\\textbf{ Note} y", " Note", 1, "x\\textbf{ a b cNote} y", " a b cNote"],
    ["typst", "#strong[Note: ]x", "Note:", 5, "#strong[Note:a b c ]x", "Note:a b c "],
  ]) check(open(format, source, text, offset), paste, expected + tail, shown, source);
});

test("styles that do not fit a grid table column are left out", () => {
  const grid = cell => `+-----------+----------+\n| Name      | Notes    |\n+===========+==========+\n| ${cell.padEnd(10)}| A value  |\n+-----------+----------+`;
  for (const format of ["markdown", "quarto"]) {
    check(() => new Session(grid("one") + tail, format).select("one", 3), session => session.paste([" a ", ["b"], " c"]),
      grid("one a b c") + tail, "", `${format} too wide`);
    check(() => new Session(grid("k") + tail, format).select("k", 1), session => session.paste([" ", ["b"], " c"]),
      grid("k **b** c") + tail, "b", `${format} fits`);
  }
});

test("Markdown italic uses an underscore only where bold covers other text", () => {
  for (const format of ["markdown", "quarto"]) {
    const at = () => new Session(`One two.${tail}`, format).select("two", 0);
    check(at, session => session.paste([["x", "strong", "em"], " un", ["real", "em"], "ly "]), `One ***x*** un*real*ly two.${tail}`, "x", `${format} apart`);
    check(at, session => session.paste(["a", ["b", "strong", "em"], "c "]), `One a***b***c two.${tail}`, "b", `${format} the same text`);
  }
});

for (const format of formats) {
  test(`${format}: marker context and shared pasted wrappers survive a second edit`, () => {
    const runs = ["- ", ["lead "], ["core", "strong", "em"], [" tail"], " "];
    const shared = format === "latex" ? String.raw`\textbf{lead \emph{core} tail}`
      : format === "typst" ? "*lead _core_ tail*" : "**lead _core_ tail**";
    for (const start of [false, true]) {
      const open = () => new Session(`Anchor remains.${tail}`, format)
        .select(start ? "Anchor" : "remains", 0);
      const marker = start && format !== "latex" ? "\\- " : "- ";
      const inserted = marker + shared + " ";
      const expected = start ? `${inserted}Anchor remains.${tail}` : `Anchor ${inserted}remains.${tail}`;
      const label = `${format}: marker ${start ? "at paragraph start" : "inside prose"}`;
      check(open, session => session.paste(runs), expected, "lead |core| tail", label);
      const session = open().paste(runs);
      // Reopening forces the second ordinary edit to use newly parsed marks
      // and native bounds rather than the pasted transaction's document.
      session.open();
      session.select("remains", 3).dispatch(session.state.tr.insertText("X"));
      assert.equal(session.source, expected.replace("remains", "remXains"), `${label}: ordinary edit after reparse`);
      assert.equal(session.bold, "lead |core| tail", `${label}: adjacent runs retain their shared outer wrapper`);
    }
  });
}
