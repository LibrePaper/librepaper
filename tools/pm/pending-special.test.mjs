import assert from "node:assert/strict";
import test from "node:test";
import { Fragment, Schema, Slice } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { exposeBlankParagraphs, pendingBlankStays } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { exposeCommittedItemSpaces } from "../../web/src/lib/prosemirror-shared/latex-item-text.js";
import { applySourceChanges } from "../../web/src/lib/prosemirror-shared/native.js";
import { paragraphKeys } from "../../web/src/lib/prosemirror/paragraphs.js";
import { spellsText } from "../../web/src/lib/prosemirror/escaped-text.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";
import { exposeCommittedTableSpaces } from "../../web/src/lib/prosemirror/table-spaces.js";
import { coverTypstBareUrls } from "../../web/src/lib/prosemirror/typst-inline-objects.js";
import { exposeCommittedUrls } from "../../web/src/lib/prosemirror/typst-urls.js";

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
    this.snapshots = createSnapshotCache({ parse: value => this.load(value), map: (doc, value) => createPositionMap(doc, value, format) });
    this.state = EditorState.create({ schema, doc: this.snapshots.get(source).doc, plugins: [this.plugin] });
    this.committed = this.state;
  }
  /** toDoc in editor.js: only the current source is adapted to the committed view. */
  load(value = this.source) {
    const json = parse(value, this.format), live = value === this.source ? this.committed?.doc : null;
    exposeBlankParagraphs(json, live);
    if (live) {
      if (this.format === "typst") exposeCommittedUrls(json, live);
      exposeCommittedTableSpaces(json, live);
      if (this.format === "latex") exposeCommittedItemSpaces(json, live);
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
      this.snapshots.clear();
    }
    this.waiting.push(...applied.transactions);
    if (tr.getMeta("pendingParagraph")?.action === "create") return this;
    const { waiting: transactions, format } = this;
    const plan = planTransaction({
      before: this.committed, after: this.state, source: this.source, format,
      map: this.snapshots.get(this.source).map, transactions,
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
    this.snapshots.advancePlainWordEdit({ source: this.source, plan, beforeDoc: this.committed.doc, afterDoc: this.state.doc, format, transactions });
    if (plan.source === this.source) this.snapshots.clear();
    this.source = plan.source;
    this.committed = this.state;
    this.waiting = [];
    if (transactionChangesContextDefinition(transactions, format)) {
      this.state = this.state.applyTransaction(applyProjectionUpdate(this.state.tr, this.snapshots.get(this.source).doc)).state;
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
    this.state = EditorState.create({ schema, doc: this.snapshots.get(this.source).doc, plugins: [this.plugin] });
    this.committed = this.state;
    return this;
  }
  /** Change the `length` characters after `offset` in the text. */
  change(text, offset, length, edit) {
    const { from } = this.caret(text, offset).state.selection;
    return this.dispatch(edit(this.state.tr, from, from + length));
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
    assert.equal(shape(this.state.doc), shape(this.snapshots.get(this.source).doc), `${label}: live and cached positions`);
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
const elsewhereAndReopened = (session, label) => {
  elsewhere(session, label);
  elsewhere(new Session(session.source, session.format), `${label} reopened`);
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

test("slashes typed in Typst text do not start a comment", () => {
  for (const [keys, native] of [
    ["a // b", "a /\\/ b"], ["a//b", "a/\\/b"], ["a /// b", "a /\\// b"], ["a /* b", "a /\\* b"], ["a/b", "a/b"],
    ["see https://", "see https://"], ["ftp://a.org", "ftp:/\\/a.org"],
  ]) {
    elsewhere(afterAlpha("typst").keys(keys, keys).expect(prose(native), keys), keys);
    elsewhere(afterAlpha("typst").paste(keys).expect(prose(native), `${keys} pasted`), `${keys} pasted`);
    const heading = text => `== Title${text}\n\nTail here.\n`;
    elsewhere(new Session(heading(""), "typst").caret("Title", 5).type(` ${keys}`).expect(heading(` ${native}`), `${keys} title`), `${keys} title`);
  }
});

test("a link pasted into Typst text keeps its slashes", () => {
  const link = "see https://a.org/b//c now";
  elsewhere(afterAlpha("typst").paste(link).expect(prose(link), link), link);
});

test("an edit beside a slash, bold text or a comment in Typst keeps both", () => {
  const page = text => `${text}\n\nTail here.\n`;
  for (const [source, find, offset, edit, expected] of [
    ["a *bold* b", "a ", 2, session => session.type("/"), "a \\/*bold* b"],
    ["a /b", "a /", 3, session => session.type("/"), "a /\\/b"],
    ["a /x/ b", "a /x/", 4, session => session.backspace(), "a /\\/ b"],
    ["a b // note", "a b", 3, session => session.type("/"), "a b/ // note"],
    ["a #link(\"https://a.org\")[one] b", " b", 2, session => session.type("c"), "a #link(\"https://a.org\")[one] bc"],
    ["a `x // y` b", " b", 2, session => session.type("/"), "a `x // y` b/"],
  ]) {
    const session = new Session(page(source), "typst").caret(find, offset);
    edit(session);
    assert.equal(session.source, page(expected), source);
    session.caret("Tail", 4).type("X");
    assert.equal(session.source, page(expected).replace("Tail", "TailX"), `${source} elsewhere`);
  }
});

test("slashes typed in a Typst table cell are escaped once", () => {
  const source = "#table(\n  columns: 2,\n  [one], [two],\n)\n\nTail here.\n";
  elsewhere(new Session(source, "typst").caret("one", 3).type("/").type("/").expect(source.replace("one", "one/\\/"), "cell"), "cell");
});

test("slashes beside equal raw text in Typst are still escaped", () => {
  const source = text => `a \`//\` b${text}\n\nTail here.\n`;
  elsewhere(new Session(source(""), "typst").caret(" b", 2).type("/").type("/").expect(source("/\\/"), "equal"), "equal");
});

// A place for a link: the source around it, the text before the caret, and the caret's offset in it.
const url = "https://a.org/b";
const linkPlaces = {
  prose: [text => `Alpha${text}\n\nTail here.\n`, "Alpha", 5],
  title: [text => `== Title${text}\n\nTail here.\n`, "Title", 5],
  "list row": [text => `- one${text}\n- two\n\nTail here.\n`, "one", 3],
  "table cell": [text => `#table(\n  columns: 2,\n  [one${text}], [two],\n)\n\nTail here.\n`, "one", 3],
};

/** Type a link one key at a time after `lead`; `source` gives the source for the text typed so far. */
function typeLink(session, link, source, label) {
  for (let length = 1; length <= link.length; length++) {
    session.type(link[length - 1]).expect(source(link.slice(0, length)), `${label}: ${link.slice(0, length)}`);
  }
  return session;
}

for (const [place, [source, text, offset]] of Object.entries(linkPlaces)) {
  const start = () => new Session(source(""), "typst").caret(text, offset);
  const typed = () => typeLink(start().type(" h"), url.slice(1), link => source(` h${link}`), place);
  const pasted = () => start().paste(`, ${url}`).expect(source(`, ${url}`), `${place} pasted`);

  test(`a Typst link in ${place} takes later edits`, () => {
    for (const [make, lead] of [[typed, " "], [pasted, ", "]]) {
      const label = `${place} ${make === typed ? "typed" : "pasted"}`, at = link => source(`${lead}${link}`);
      const after = () => make().caret(url, url.length);
      elsewhere(make(), label);
      elsewhere(after().type(" n").type("o").expect(at(`${url} no`), `${label} space`), `${label} space`);
      elsewhere(after().type(".").expect(at(`${url}.`), `${label} full stop`).type(" G").expect(at(`${url}. G`), `${label} next`), `${label} full stop`);
      elsewhere(make().caret(url, 10).type("x").expect(at("https://a.xorg/b"), `${label} inside`), `${label} inside`);
      elsewhere(make().caret(url, 10).backspace().expect(at("https://aorg/b"), `${label} deleted inside`), `${label} deleted inside`);
      const back = after();
      for (let length = url.length - 1; length > 0; length--) back.backspace().expect(at(url.slice(0, length)), `${label} Backspace ${length}`);
      elsewhere(back, `${label} Backspace`);
      elsewhere(after().type("c").undo().expect(at(url), `${label} undone`), `${label} undone`);
    }
  });
}

test("Enter after a typed Typst link opens a paragraph", () => {
  const session = typeLink(afterAlpha("typst"), url, prose, "link").enter().type("N");
  elsewhere(session.expect(prose(`${url}\n\nN`), "Enter"), "Enter");
});

test("text typed beside a Typst link that was already there keeps positions", () => {
  const source = text => `See ${text} now.\n\nTail here.\n`, open = () => new Session(source(url), "typst");
  elsewhere(open().caret(" now", 0).type("/").expect(source(`${url}/`), "after").type("c").expect(source(`${url}/c`), "after"), "after");
  elsewhere(open().caret("See ", 4).type("x").expect(source(`x${url}`), "before").type(" ").expect(source(`x ${url}`), "before"), "before");
  elsewhere(open().caret("See ", 4).type('"').expect(source(`"${url}`), "quote").caret(" now", 0).type('"').expect(source(`"${url}"`), "quoted"), "quoted");
});

test("no key of a Typst link adds a backslash, also after a bracket or a quote", () => {
  for (const link of ["http://a.org", "https://a.org/b//c"]) {
    for (const [open, nativeOpen, close, nativeClose] of [["", "", "", ""], ["(", "(", ")", ")"], ["[", "\\[", "]", "\\]"], ['"', '"', '"', '"'], ["'", "'", "'", "'"]]) {
      const label = `${open}${link}`, session = afterAlpha("typst");
      if (open) session.type(open).expect(prose(nativeOpen), label);
      typeLink(session, link, text => prose(nativeOpen + text), label);
      if (close) session.type(close).expect(prose(nativeOpen + link + nativeClose), `${label}${close}`);
      elsewhere(session, label);
    }
  }
});

test("an edit that breaks a Typst link keeps its slashes from opening a comment", () => {
  const link = "https://a.org//b", typed = () => typeLink(afterAlpha("typst"), link, prose, "link");
  elsewhere(typed().caret(link, 6).backspace().expect(prose("https/\\/a.org/\\/b"), "colon"), "colon");
  elsewhere(typed().caret(link, 10).type(" ").expect(prose("https://a. org/\\/b"), "space"), "space");
});

const markedLinks = ["https://doi.org/10.1/a_b", "https://a.org/p#results", "https://a.org/@name", "https://a.org/*x*_y_$z$"];

for (const [place, [source, text, offset]] of Object.entries(linkPlaces)) {
  test(`markers in a Typst link in ${place} stay bare`, () => {
    for (const link of markedLinks) {
      const start = () => new Session(source(""), "typst").caret(text, offset), at = native => source(`, ${native}`), label = `${place} ${link}`;
      const typed = typeLink(start().type(", h"), link.slice(1), native => at(`h${native}`), label);
      elsewhereAndReopened(typed, label);
      elsewhereAndReopened(start().paste(`, ${link} a_b`).expect(at(`${link} a\\_b`), `${label} pasted`), `${label} pasted`);
      const opened = new Session(at(link), "typst");
      elsewhere(opened.caret(`${text}, `, text.length + 2).type("x").expect(at(`x${link}`), `${label} before`), `${label} before`);
    }
  });
}

test("comment openers and markers in one Typst link stay bare in prose", () => {
  const link = "https://a.org/_b_c//#d(e)/*";
  elsewhereAndReopened(typeLink(afterAlpha("typst"), link, prose, link), link);
  elsewhereAndReopened(afterAlpha("typst").paste(link).expect(prose(link), `${link} pasted`), `${link} pasted`);
});

test("an edit that breaks a Typst link escapes its markers again", () => {
  const link = "https://a.org/a_b#c@d", escaped = "a\\_b\\#c\\@d";
  const typed = () => typeLink(afterAlpha("typst"), link, prose, "link"), pasted = () => afterAlpha("typst").paste(link).expect(prose(link), "pasted");
  for (const make of [typed, pasted]) {
    elsewhereAndReopened(make().caret(link, 14).type(" ").expect(prose(`https://a.org/ ${escaped}`), "space"), "space");
    elsewhereAndReopened(make().caret(link, 6).backspace().expect(prose(`https/\\/a.org/${escaped}`), "colon"), "colon");
    elsewhereAndReopened(make().caret(link, 18).type(" ").expect(prose("https://a.org/a_b# c\\@d"), "later"), "later");
    elsewhereAndReopened(make().caret(link, 8).type("{").expect(prose(`https://\\{a.org/${escaped}`), "brace"), "brace");
  }
});

test("markers in a Typst link do not pair with those of styled text, code or math after it", () => {
  for (const link of ["https://a.org/*b", "https://a.org/_b", "https://a.org/$b", "https://a.org/#b"]) {
    const source = text => `${text} and *bold*, _it_, $x$ and \`a_b https://a.org/_c\`.\n\nTail here.\n`;
    const session = new Session(source(link), "typst");
    const names = [];
    session.state.doc.firstChild.forEach(node => names.push(node.isText ? node.marks.map(mark => mark.type.name).join() : node.type.name));
    assert.equal(names.filter(name => ["strong", "em", "math_inline"].includes(name)).join(), "strong,em,math_inline", link);
    elsewhereAndReopened(session.caret(" and ", 0).type("/c").expect(source(`${link}/c`), link), link);
  }
});

/** Delete a range and type over it, each with undo, an edit elsewhere and a reopened file. */
function replaced(make, [text, offset, length], original, source, label) {
  for (const inserted of ["", "y"]) {
    const edited = () => make().change(text, offset, length, (tr, from, to) => inserted ? tr.insertText(inserted, from, to) : tr.delete(from, to))
      .expect(source(inserted), `${label} to "${inserted}"`);
    elsewhereAndReopened(edited(), label);
    elsewhereAndReopened(edited().undo().expect(original, `${label} undone`), `${label} undone`);
  }
}

test("a range of typed Typst text with escapes can be deleted and typed over", () => {
  for (const [keys, native, offset, length, left, right] of [
    ["a // b", "a /\\/ b", 2, 2, "a ", " b"], ["a /* b", "a /\\* b", 2, 2, "a ", " b"], ["a // c_d", "a /\\/ c\\_d", 2, 6, "a ", ""],
    ["- a_b c", "\\- a\\_b c", 0, 5, "", " c"], ["+ a_b c", "\\+ a\\_b c", 0, 5, "", " c"], ["= a_b c", "\\= a\\_b c", 0, 5, "", " c"],
    ["2. a_b c", "2\\. a\\_b c", 0, 6, "", " c"],
  ]) {
    const make = () => afterAlpha("typst").keys(keys, keys).expect(prose(native), keys);
    replaced(make, [keys, offset, length], prose(native), inserted => prose(left + inserted + right), keys);
  }
});

test("every character of a Typst link is text, and what follows the link is still read", () => {
  const inline = source => parse(`${source}\n`, "typst").content.map(block => (block.content || []).map(item => item.attrs?.value ?? item.type).join("|")).join("||");
  for (const char of "!#$%&*+,-./:;=?@_~'") {
    for (const next of ["x", "1", "(x)", "[x]"]) {
      const link = `https://a.org/b${char}${next}c`;
      assert.equal(inline(`See ${link} and $x$ now.`), `text|${link}|text|x|text`, link);
    }
  }
  assert.equal(inline('Go https://a.org/b #foo[x] end, "https://a.org/p#r".'), "text|https://a.org/b|text|#foo[x]|text|https://a.org/p#r|text");
  assert.equal(inline("Go https://a.org/b #foo[https://a.org/c] end."), "text|https://a.org/b|text|#foo[https://a.org/c]|text");
});

test("a Typst link after a hash sign and before a semicolon keeps its source", () => {
  const source = text => `See #https://a.org/b; now${text}.\n\nTail here.\n`;
  const session = new Session(source(""), "typst"), values = [];
  session.state.doc.firstChild.forEach(node => values.push(node.isText ? "text" : node.attrs.value));
  assert.equal(values.join("|"), "text|#https://a.org/b;|text");
  elsewhereAndReopened(session.caret(" now", 4).type("/").expect(source("/"), "slash").type("c").expect(source("/c"), "letter"), "semicolon");
});

/** Type a link after a space, also with nothing behind its slashes yet, and delete it again key by key. */
function typedAndDeleted(source, text, label) {
  const link = "https://a.org", typed = () => typeLink(new Session(source(""), "typst").caret(text, text.length).type(" ").expect(source(" "), `${label} space`),
    link, native => source(` ${native}`), label);
  elsewhereAndReopened(typed(), label);
  const session = typed();
  for (let length = link.length - 1; length >= 0; length--) session.backspace().expect(source(` ${link.slice(0, length)}`), `${label} Backspace ${length}`);
  elsewhere(session, `${label} Backspace`);
}

test("a half-typed Typst link hides no call or figure after it", () => {
  typedAndDeleted(text => `Alpha${text} #foo[x] end.\n\nTail here.\n`, "Alpha", "call");
  typedAndDeleted(text => `#figure(\n  table(columns: 2, [one], [two]),\n  caption: [Cap${text}],\n) <tab>\n\nTail here.\n`, "Cap", "table figure");
  typedAndDeleted(text => `#figure(\n  kind: "theorem",\n  supplement: [Theorem],\n  numbering: "1",\n  [Body${text} text.],\n) <thm>\n\nTail here.\n`, "Body", "theorem figure");
  assert.equal(coverTypstBareUrls("see: // https://a.org\nhttps:// #a"), "see: // https://a.org\nxxxxxxxx #a");
});

test("a Typst link in a paragraph with a label takes later edits", () => {
  typedAndDeleted(text => `Go now${text} <lab>\n\nTail here.\n`, "now", "label");
});

test("a dollar sign in a Typst link after a figure keeps the list whole", () => {
  const source = text => `- one\n  #figure(\n    image("a.svg", width: 50%),\n    caption: [Cap.],\n  )\n  See https://a.org/${text} here.\n\nTail here.\n`;
  elsewhereAndReopened(new Session(source(""), "typst").caret(" here", 0).type("$").expect(source("$"), "dollar").caret(" here", 0).type("x").expect(source("$x"), "letter"), "list");
});

test("Typst source spells a text only where its bare markers are text", () => {
  for (const [native, text, expected, before] of [
    ["/\\/", "//", true], ["a\\_b \\#", "a_b #", true], ["a_b \\#", "a_b #", true], ["https://a.org/_b \\#", "https://a.org/_b #", true],
    ["_b \\#", "_b #", true, "Go https://a.org/"], ["_b \\#", "_b #", false], ["*b* \\#", "*b* #", false], ["#b \\#", "#b #", false],
    ["$b$ \\#", "$b$ #", false], ["// \\#", "// #", false], ["[b] \\#", "[b] #", false],
    ["/* \\#", "/* #", false], ['"a//b" \\#', '"a//b" #', true],
  ]) assert.equal(spellsText(native, text, "typst", before), expected, `${before ?? ""}|${native}`);
});

test("Bold and a pasted link leave the escapes of Typst code and prose alone", () => {
  for (const text of ["Run `https://a.org/\\_b` now", "Go https://a.org/\\_b now"]) {
    const source = inserted => `${inserted}\n\nTail here.\n`, open = () => new Session(source(text), "typst");
    const bolded = () => {
      const session = open();
      return session.dispatch(session.state.tr.addMark(1, 1 + session.state.doc.firstChild.content.size, schema.marks.strong.create()))
        .expect(source(`*${text}*`), `${text} bold`);
    };
    elsewhereAndReopened(bolded(), `${text} bold`);
    elsewhereAndReopened(bolded().undo().expect(source(text), `${text} undone`), `${text} undone`);
    const link = " https://a.org/a_b", pasted = () => open().caret(" now", 4).paste(link).expect(source(text + link), `${text} pasted`);
    elsewhereAndReopened(pasted(), `${text} pasted`);
    replaced(pasted, [` now${link}`, 4, link.length], source(text + link), inserted => source(text + inserted), `${text} pasted`);
  }
});

test("a star or underscore that ends a Typst link does not pair with later styled text", () => {
  for (const [marker, mark] of [["*", "strong"], ["_", "em"]]) {
    const source = text => `x${text} ${marker}b${marker}\n\nTail here.\n`, link = `https://a.org/${marker}`;
    const pasted = () => new Session(source(""), "typst").caret("x", 1).paste(` ${link}. Then`).expect(source(` ${link}. Then`), `${marker} pasted`);
    const { lastChild } = pasted().state.doc.firstChild;
    assert.equal(`${lastChild.text}:${lastChild.marks.map(item => item.type.name).join()}`, `b:${mark}`);
    elsewhereAndReopened(pasted(), `${marker} pasted`);
    replaced(pasted, [link, 0, link.length], source(` ${link}. Then`), inserted => source(` ${inserted}. Then`), `${marker} pasted`);
  }
});
