import assert from "node:assert/strict";
import test from "node:test";
import { Fragment, Schema, Slice } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { exposeBlankParagraphs, pendingBlankStays } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { exposeCommittedItemSpaces } from "../../web/src/lib/prosemirror/latex-item-text.js";
import { applySourceChanges } from "../../web/src/lib/prosemirror/native.js";
import { paragraphKeys } from "../../web/src/lib/prosemirror/paragraphs.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { exposeCommittedTableSpaces } from "../../web/src/lib/prosemirror/table-spaces.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const formats = ["latex", "typst", "markdown", "quarto"];

// Type and inline size of every text block and leaf block: what positions depend on.
function shape(doc) {
  const rows = [];
  doc.descendants(node => {
    if (node.isBlock && (node.isTextblock || node.isLeaf)) rows.push(`${node.type.name}:${node.content.size}`);
    return !node.isTextblock;
  });
  return rows.join("|");
}

// The checks of fromVisual in web/src/components/ProseMirrorPane.svelte. Returns null where it refuses the plan.
function applyAsFromVisual(old, plan) {
  const changes = [...plan.changes].sort((a, b) => a.from - b.from);
  let end = -1;
  for (const change of changes) {
    if (!Number.isInteger(change.from) || !Number.isInteger(change.to) || change.from < end || change.to < change.from ||
        change.to > old.length || old.slice(change.from, change.to) !== change.expected || typeof change.insert !== "string") return null;
    end = change.to;
  }
  const result = [...changes].sort((a, b) => b.from - a.from).reduce((text, change) =>
    text.slice(0, change.from) + change.insert + text.slice(change.to), old);
  return result === plan.source ? result : null;
}

// exposeTrailingWhitespace in editor.js, for the paragraphs used here.
function exposeTrailing(node) {
  if (node.type === "paragraph") {
    const trailing = String(node.attrs?.trailing ?? ""), visible = /^[ \t]+/.exec(trailing)?.[0] || "";
    if (visible) {
      node.attrs.trailing = trailing.slice(visible.length);
      (node.content ||= []).push({ type: "text", text: visible });
    }
  }
  for (const child of node.content || []) exposeTrailing(child);
}

/** Commits and refreshes as dispatchTransaction in editor.js. Tests place the caret after a refresh themselves. */
class Session {
  constructor(source, format) {
    Object.assign(this, { source, format, plugin: paragraphKeys({ format }), waiting: [] });
    this.state = EditorState.create({ schema, doc: this.load(), plugins: [this.plugin] });
    this.committed = this.state;
  }
  load() {
    const json = parse(this.source, this.format);
    exposeBlankParagraphs(json, this.committed?.doc);
    if (this.committed) {
      exposeCommittedTableSpaces(json, this.committed.doc);
      if (this.format === "latex") exposeCommittedItemSpaces(json, this.committed.doc);
    }
    exposeTrailing(json);
    return schema.nodeFromJSON(json);
  }
  dispatch(tr) {
    const old = this.state, applied = old.applyTransaction(tr);
    this.state = applied.state;
    if (!tr.docChanged) return this;
    if (pendingBlankStays(this.waiting, applied.transactions, old.doc, this.state.doc)) {
      this.committed = old;
      this.waiting = [];
    }
    this.waiting.push(...applied.transactions);
    if (tr.getMeta("pendingParagraph")?.action === "create") return this;
    const { waiting: transactions, format } = this;
    const plan = planTransaction({
      before: this.committed, after: this.state, source: this.source, format,
      map: createPositionMap(this.load(), this.source, format), transactions,
    });
    assert.equal(plan.reason, undefined, `${format}: declined after ${JSON.stringify(this.source)}`);
    assert.equal(applyAsFromVisual(this.source, plan), plan.source, `${format}: the host refused the plan`);
    let shift = 0;
    this.inverse = [...plan.changes].sort((a, b) => a.from - b.from).map(({ from, expected, insert }) => {
      const change = { from: from + shift, to: from + shift + insert.length, expected: insert, insert: expected };
      shift += insert.length - expected.length;
      return change;
    });
    assert.equal(applySourceChanges(plan.source, this.inverse), this.source, `${format}: the splices can be undone`);
    this.source = plan.source;
    this.committed = this.state;
    this.waiting = [];
    if (transactionChangesContextDefinition(transactions, format)) {
      this.state = this.state.applyTransaction(applyProjectionUpdate(this.state.tr, this.load())).state;
      this.committed = this.state;
    }
    return this;
  }
  caret(text, offset = 0) {
    let at = null;
    this.state.doc.descendants((node, pos) => {
      if (at == null && node.isText && node.text.includes(text)) at = pos + node.text.indexOf(text) + offset;
    });
    assert.notEqual(at, null, `missing ${text}`);
    return this.dispatch(this.state.tr.setSelection(TextSelection.create(this.state.doc, at)));
  }
  /** The caret in the first blank paragraph. */
  blank() {
    let at = null;
    this.state.doc.descendants((node, pos) => { if (at == null && node.type.name === "paragraph" && !node.childCount) at = pos + 1; });
    assert.notEqual(at, null, "missing a blank paragraph");
    return this.dispatch(this.state.tr.setSelection(TextSelection.create(this.state.doc, at)));
  }
  enter() {
    const session = this;
    const view = { composing: false, get state() { return session.state; }, dispatch: tr => session.dispatch(tr) };
    this.plugin.props.handleKeyDown.call(this.plugin, view, { key: "Enter" });
    assert.equal(this.waiting.length > 0, true, "Enter opened a blank paragraph");
    return this;
  }
  /** Undo in the app reverses the last source splices and loads the result. */
  undo() {
    this.source = applySourceChanges(this.source, this.inverse);
    this.committed = null;
    this.state = EditorState.create({ schema, doc: this.load(), plugins: [this.plugin] });
    this.committed = this.state;
    return this;
  }
  backspace() {
    const { from } = this.state.selection;
    return this.dispatch(this.state.tr.delete(from - 1, from));
  }
  keys(text, label) {
    for (const key of text) this.type(key).expect(this.source, `${label} key ${JSON.stringify(key)}`);
    return this;
  }
  type(text) {
    return this.dispatch(this.state.tr.insertText(text));
  }
  paste(line) {
    const blocks = Fragment.from(schema.nodes.paragraph.create(null, schema.text(line)));
    const slice = this.plugin.props.transformPasted.call(this.plugin, Slice.maxOpen(blocks), { state: this.state }, false);
    return this.dispatch(this.state.tr.replaceSelection(slice).setMeta("paste", true));
  }
  expect(source, label) {
    assert.equal(this.source, source, label);
    assert.equal(shape(this.state.doc), shape(this.load()), `${label}: live and parsed positions`);
    return this;
  }
}

const bold = (format, text) => format === "latex" ? `\\textbf{${text}}` : format === "typst" ? `*${text}*` : `**${text}**`;
const surround = omega => (format, inserted = null, newline = "\n") => [`First ${bold(format, "end")}`, ...(inserted == null ? [] : [inserted]), `${omega(format)} last.`, "Tail here."]
  .join(newline + newline) + newline;
const boldNeighbour = surround(format => bold(format, "Omega")), plainNeighbour = surround(() => "Omega");
// Both ways to open a blank paragraph between the first two. The next one starts with bold or with plain text.
const places = {
  after: [boldNeighbour, "end", 3],
  before: [boldNeighbour, "Omega", 0],
  "before plain text": [plainNeighbour, "Omega", 0],
};

// Escaped wherever it is typed.
const always = {
  latex: { "\\": "\\textbackslash{}", "{": "\\{", "}": "\\}", "%": "\\%", "#": "\\#", "&": "\\&", "_": "\\_", "$": "\\$", "~": "\\textasciitilde{}", "^": "\\textasciicircum{}" },
  typst: Object.fromEntries([..."\\{}#*_$[]@"].map(char => [char, `\\${char}`])),
  markdown: Object.fromEntries([..."\\`*_{}[]<>#|"].map(char => [char, `\\${char}`])),
};
always.quarto = always.markdown;
// Escaped only where they would open a list, a heading or another block.
const atStart = { latex: "", typst: "-+/=", markdown: "-+:~", quarto: "-+:~" };

for (const format of formats) for (const [place, [around, text, offset]] of Object.entries(places)) {
  const open = (format, newline) => new Session(around(format, null, newline), format).caret(text, offset).enter();
  const label = `${format} ${place}`;

  test(`${label}: a special first character is escaped and later edits still map`, () => {
    for (const [char, native] of Object.entries(always[format])) {
      const name = `${label} ${char}`;
      open(format).type(char).expect(around(format, native), name)
        .type("a").expect(around(format, `${native}a`), `${name} letter`)
        .type(char).expect(around(format, `${native}a${native}`), `${name} again`)
        .type("z").expect(around(format, `${native}a${native}z`), `${name} last`)
        .caret("Tail", 4).type("X").expect(around(format, `${native}a${native}z`).replace("Tail", "TailX"), `${name} elsewhere`);
    }
  });

  test(`${label}: a marker typed first stays prose`, () => {
    for (const char of atStart[format]) {
      open(format).type(char).expect(around(format, `\\${char}`), `${label} ${char}`)
        .type(" item").expect(around(format, `\\${char} item`), `${label} ${char} item`)
        .caret("Tail", 4).type("X").expect(around(format, `\\${char} item`).replace("Tail", "TailX"), `${label} ${char} elsewhere`);
    }
    for (const [text, typst, markdown] of [
      ["- item", "\\- item", "\\- item"], ["+ item", "\\+ item", "\\+ item"], ["= item", "\\= item", "= item"],
      ["# item", "\\# item", "\\# item"], ["1. item", "1\\. item", "1\\. item"], ["-item", "-item", "-item"], ["1.5 item", "1.5 item", "1.5 item"],
    ]) {
      const native = format === "typst" ? typst : format === "latex" ? text.replace("#", "\\#") : markdown;
      open(format).type(text).expect(around(format, native), `${label} ${text}`)
        .type("s").expect(around(format, `${native}s`), `${label} ${text} longer`);
    }
  });

  test(`${label}: a plain letter is unchanged`, () => {
    open(format).type("x").expect(around(format, "x"), label).type("yz").expect(around(format, "xyz"), label);
  });

  test(`${label}: pasted text is escaped once`, () => {
    for (const [line, latex, others] of [
      ["5% a_b #c", "5\\% a\\_b \\#c", "5% a\\_b \\#c"],
      ["- a_b", "- a\\_b", "\\- a\\_b"],
    ]) {
      const native = format === "latex" ? latex : others;
      open(format).paste(line).expect(around(format, native), `${label} ${line}`)
        .caret("Tail", 4).type("X").expect(around(format, native).replace("Tail", "TailX"), `${label} ${line} elsewhere`);
    }
  });

  test(`${label}: inline objects and wrappers keep their source`, () => {
    const session = open(format);
    const math = schema.nodes.math_inline.create({ value: "x_1", originalValue: "x_1", raw: "$x_1$", format });
    const nodes = [schema.text("a_b "), math, schema.text(" "), schema.text("c_d", [schema.marks.strong.create()])];
    let native = `a\\_b $x_1$ ${bold(format, "c\\_d")}`;
    if (format === "markdown" || format === "quarto") {
      nodes.push(schema.text(" "), schema.text("e_f", [schema.marks.code.create({ sourceOpen: "`", sourceClose: "`" })]));
      native += " `e_f`";
    }
    session.dispatch(session.state.tr.insert(session.state.selection.from, nodes));
    assert.equal(session.source, around(format, native), label);
  });

  test(`${label}: CRLF files keep their line endings`, () => {
    open(format, "\r\n").type("#").expect(around(format, "\\#", "\r\n"), label)
      .type("a").expect(around(format, "\\#a", "\r\n"), label);
  });
}

test("a special first character after Enter inside a container is escaped too", () => {
  for (const [format, source, char, expected] of [
    ["latex", "\\begin{theorem}\nAlpha\n\\end{theorem}\n", "\\", "\\begin{theorem}\nAlpha\n\n\\textbackslash{}\n\\end{theorem}\n"],
    ["typst", "#block[\n  Alpha\n]\n", "*", "#block[\n  Alpha\n\n  \\*\n]\n"],
    ["typst", "#block[\n  Alpha\n]\n", "-", "#block[\n  Alpha\n\n  \\-\n]\n"],
    ["markdown", "> Alpha\n", "*", "> Alpha\n>\n> \\*\n"],
    ["quarto", "::: {.card}\nAlpha\n:::\n", "-", "::: {.card}\nAlpha\n\n\\-\n:::\n"],
  ]) new Session(source, format).caret("Alpha", 5).enter().type(char).expect(expected, `${format} ${char}`);
});

test("a LaTeX line that holds only an escape written as a command is a paragraph", () => {
  for (const escape of ["\\textbackslash{}", "\\textasciitilde{}", "\\textasciicircum{}"]) {
    assert.equal(parse(`Alpha\n\n${escape}\n\nOmega\n`, "latex").content.map(node => node.type).join(), "paragraph,paragraph,paragraph");
  }
  assert.equal(parse("Alpha\n\n\\unknowncommand{}\n\nOmega\n", "latex").content.map(node => node.type).join(), "paragraph,raw_block,paragraph");
});

const prose = (inserted, omega = "Omega last.") => ["Alpha", ...(inserted == null ? [] : [inserted]), omega, "Tail here."].join("\n\n") + "\n";
const afterAlpha = format => new Session(prose(), format).caret("Alpha", 5).enter();
const elsewhere = (session, label) => {
  const { source } = session;
  session.caret("Tail", 4).type("X").expect(source.replace("Tail", "TailX"), `${label} elsewhere`);
};
const markerFormats = ["typst", "markdown", "quarto"];
// [keys, Typst source, Markdown source]
const markerKeys = [
  ["2. x", "2\\. x", "2\\. x"], ["2) x", "2) x", "2\\) x"], ["- x", "\\- x", "\\- x"], ["+ x", "\\+ x", "\\+ x"],
  ["# x", "\\# x", "\\# x"], ["= x", "\\= x", "= x"], ["/ x", "\\/ x", "/ x"],
];

for (const format of markerFormats) {
  test(`${format}: a marker typed key by key stays prose after Enter and before existing text`, () => {
    for (const [keys, typst, markdown] of markerKeys) {
      const native = format === "typst" ? typst : markdown;
      for (const [label, open, expected] of [
        [`${format} ${keys} after Enter`, () => afterAlpha(format), prose(native)],
        [`${format} ${keys} before text`, () => new Session(prose(), format).caret("Omega"), prose(null, `${native}Omega last.`)],
      ]) {
        elsewhere(open().keys(keys, label).expect(expected, label), label);
        // Undo the key that completes the marker, the space.
        const session = open().keys(keys.slice(0, -2), label), { source } = session;
        elsewhere(session.type(" ").undo().expect(source, `${label} undone`), `${label} undone`);
      }
    }
  });

  test(`${format}: an escaped marker is deleted as one character`, () => {
    for (const char of atStart[format]) {
      const label = `${format} ${char}`;
      const alone = afterAlpha(format).type(char);
      assert.equal(alone.source, prose(`\\${char}`), label);
      alone.backspace().expect(prose(""), `${label} Backspace`);
      const emptied = afterAlpha(format).type(char).backspace();
      elsewhere(emptied, `${label} emptied`);
      emptied.blank().type(char).expect(prose(`\\${char}`).replace("Tail", "TailX"), `${label} typed again`);
      elsewhere(alone.undo().expect(prose(`\\${char}`), `${label} undone`), `${label} undone`);

      const followed = afterAlpha(format).keys(`${char}x`, label).caret(`${char}x`, 1).backspace().expect(prose("x"), `${label} before x`);
      elsewhere(followed, label);
    }
    for (const marker of format === "typst" ? ["."] : [".", ")"]) {
      const label = `${format} 2${marker}`;
      const session = afterAlpha(format).paste(`2${marker} item`);
      assert.equal(session.source, prose(`2\\${marker} item`), label);
      const typed = afterAlpha(format).keys(`2${marker} item`, label).caret(`2${marker} item`, 2).backspace().expect(prose("2 item"), label);
      elsewhere(typed.caret("2 item", 1).type(marker).expect(prose(`2\\${marker} item`), `${label} again`).undo().expect(prose("2 item"), `${label} undone`), `${label} undone`);
    }
  });

  test(`${format}: a marker left at the start by a deletion or a replacement is escaped`, () => {
    const deleted = new Session(prose(null, "x- item"), format).caret("x- item", 1).backspace().expect(prose(null, "\\- item"), format);
    const { from } = deleted.caret("- item").state.selection;
    deleted.dispatch(deleted.state.tr.insertText("+", from, from + 1)).expect(prose(null, "\\+ item"), format);
    elsewhere(deleted, format);
  });
}

for (const format of markerFormats) {
  test(`${format}: a marker in an emptied paragraph, or in one that Enter left blank, is escaped once`, () => {
    const places = {
      emptied: () => {
        const session = new Session(prose("Word"), format).caret("Word"), { from } = session.state.selection;
        return session.dispatch(session.state.tr.delete(from, from + 4)).expect(prose(""), `${format} emptied`);
      },
      "left blank": () => {
        const session = afterAlpha(format);
        elsewhere(session, `${format} left blank`);
        return session.blank();
      },
    };
    for (const [place, open] of Object.entries(places)) {
      for (const [keys, typst, markdown] of [...markerKeys, ["=", "\\=", "="], ["*", "\\*", "\\*"]]) {
        const native = format === "typst" ? typst : markdown, label = `${format} ${keys} ${place}`;
        const expected = place === "emptied" ? prose(native) : prose(native).replace("Tail", "TailX");
        elsewhere(open().keys(keys, label).expect(expected, label), label);
        elsewhere(open().paste(keys).expect(expected, `${label} pasted`), `${label} pasted`);
      }
    }
  });

  test(`${format}: a marker in a blank paragraph after a final comment is escaped on its own line`, () => {
    const comment = format === "typst" ? "// note" : "<!-- note -->";
    for (const insert of ["keys", "paste"]) {
      const session = new Session(`Alpha\n\n${comment}`, format).caret("Alpha", 5).enter().caret("Alpha").type("X");
      session.blank()[insert]("- x", format).expect(`XAlpha\n\n${comment}\n\\- x`, `${format} ${insert}`);
      session.caret("XAlpha").type("Y").expect(`YXAlpha\n\n${comment}\n\\- x`, `${format} ${insert} elsewhere`);
    }
  });

  test(`${format}: a marker behind a leading space is escaped`, () => {
    for (const [marker, native] of [["-", "\\-"], ["+", "\\+"], ["2.", "2\\."]]) {
      const label = `${format} ${marker} behind a space`;
      const session = new Session(prose(`Word ${marker} item`), format).caret("Word"), { from } = session.state.selection;
      session.dispatch(session.state.tr.delete(from, from + 4)).expect(prose(` ${native} item`), label);
      elsewhere(session, label);
      const end = marker.length + 1;
      session.caret(` ${marker} item`, end).backspace()
        .expect(prose(` ${marker.slice(0, -1)} item`).replace("Tail", "TailX"), `${label} deleted`);
    }
  });
}

test("a marker in an emptied paragraph of a container is escaped", () => {
  const page = body => `::: {.card}\nAlpha\n\n${body}\n\nOmega\n:::\n\nTail here.\n`;
  const session = new Session(page("Word"), "quarto").caret("Word"), { from } = session.state.selection;
  session.dispatch(session.state.tr.delete(from, from + 4));
  elsewhere(session.keys("- x", "card").expect(page("\\- x"), "card"), "card");
});

test("a marker completed inside a container is escaped", () => {
  for (const [format, source, expected] of [
    ["typst", "#block[\n  Alpha\n]\n", "#block[\n  Alpha\n\n  2\\. x\n]\n"],
    ["markdown", "> Alpha\n", "> Alpha\n>\n> 2\\. x\n"],
    ["quarto", "::: {.card}\nAlpha\n:::\n", "::: {.card}\nAlpha\n\n2\\. x\n:::\n"],
  ]) {
    const session = new Session(`${source}\nTail here.\n`, format).caret("Alpha", 5).enter().type("2").type(".").type(" x");
    elsewhere(session.expect(`${expected}\nTail here.\n`, format), format);
  }
});

test("a typed number is not a marker", () => {
  for (const format of markerFormats) elsewhere(new Session(prose(), format).caret("Omega").keys("2.5 ", format).expect(prose(null, "2.5 Omega last."), format), format);
});

test("one transaction that types a special character in two plain Typst cells escapes both", () => {
  const source = "#table(\n  columns: 2,\n  [one], [two],\n)\n\nTail here.\n";
  const session = new Session(source, "typst"), ends = [];
  session.state.doc.descendants((node, pos) => { if (node.isText && ["one", "two"].includes(node.text)) ends.push(pos + 3); });
  session.dispatch(session.state.tr.insertText("_", ends[0]).insertText("_", ends[1] + 1));
  const both = source.replace("one", "one\\_").replace("two", "two\\_");
  elsewhere(session.expect(both, "two cells"), "two cells");
  session.caret("one_", 4).backspace().expect(both.replace("one\\_", "one").replace("Tail", "TailX"), "Backspace");
  elsewhere(session.undo(), "undone");
});
