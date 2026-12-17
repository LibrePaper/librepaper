import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { paragraphKeys } from "../../web/src/lib/prosemirror/paragraphs.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = (source, format) => schema.nodeFromJSON(parse(source, format));
const typeNames = doc => {
  const names = [];
  doc.descendants(node => { if (node.isBlock) names.push(node.type.name); });
  return names;
};

/** A live document that is reparsed only where the editor does it; each plan maps from a fresh parse of its source. */
function open(source, format) {
  const plugin = paragraphKeys({ format });
  const session = { source, state: EditorState.create({ schema, doc: docFor(source, format), plugins: [plugin] }) };
  const dispatch = tr => {
    const before = session.state;
    session.state = before.apply(tr);
    if (!tr.docChanged) return;
    const map = createPositionMap(docFor(session.source, format), session.source, format);
    const result = planTransaction({ before, after: session.state, source: session.source, format, map, transactions: [tr] });
    assert.equal(result.reason, undefined, session.source);
    assert.equal(new Set(result.changes.map(change => change.from)).size, result.changes.length, "the app refuses two changes at one offset");
    session.source = result.source;
    const fresh = docFor(session.source, format);
    assert.deepEqual(typeNames(session.state.doc), typeNames(fresh), session.source);
    if (transactionChangesContextDefinition([tr], format)) session.state = session.state.apply(applyProjectionUpdate(session.state.tr, fresh));
  };
  const caret = (text, offset = 0) => {
    let at = null;
    session.state.doc.descendants((node, pos) => {
      if (at == null && node.isText && node.text.includes(text)) at = pos + node.text.indexOf(text) + offset;
    });
    assert.notEqual(at, null, `missing ${text}`);
    dispatch(session.state.tr.setSelection(TextSelection.create(session.state.doc, at)));
  };
  session.enter = (text, offset = 0) => {
    caret(text, offset);
    plugin.props.handleKeyDown.call(plugin, { composing: false, get state() { return session.state; }, dispatch }, { key: "Enter" });
  };
  session.type = (after, text) => {
    caret(after, after.length);
    dispatch(session.state.tr.insertText(text));
  };
  return session;
}

const markdownStarts = [["- beta", "\\- beta"], ["+ beta", "\\+ beta"], [": beta", "\\: beta"], ["2. beta", "2\\. beta"], ["2) beta", "2\\) beta"], ["(2) beta", "(2\\) beta"], ["* beta", "\\* beta"], ["# beta", "\\# beta"], ["> beta", "\\> beta"]];
const starts = {
  latex: [["- beta", "- beta"], ["2. beta", "2. beta"]],
  typst: [["- beta", "\\- beta"], ["+ beta", "\\+ beta"], ["/ beta", "\\/ beta"], ["= beta", "\\= beta"], ["2. beta", "2\\. beta"]],
  markdown: markdownStarts,
  quarto: markdownStarts,
};
const places = {
  latex: [["", "", "\n"], ["\\begin{theorem}\n", "", "\n\\end{theorem}\n"]],
  typst: [["", "", "\n"], ["#block[\n", "  ", "\n]\n"]],
  markdown: [["", "", "\n"], ["", "> ", "\n"], ["::: {.note}\n", "", "\n:::\n"]],
  quarto: [["", "", "\n"], ["::: {.card}\n", "", "\n:::\n"]],
};

test("Enter before a marker escapes it, and later edits still map", () => {
  for (const [format, rows] of Object.entries(starts)) for (const [before, prefix, after] of places[format]) for (const [start, escaped] of rows) {
    const build = text => `${before}${prefix}${text}${after}\nAfter stays.\n`;
    const session = open(build(`Alpha ${start}`), format);
    session.enter(start);
    const split = `Alpha\n${prefix.trimEnd()}\n${prefix}${escaped}`;
    assert.equal(session.source, build(split), format);
    session.type("beta", "X");
    assert.equal(session.source, build(`${split}X`), format);
    session.type("After", "Y");
    assert.equal(session.source, build(`${split}X`).replace("After", "AfterY"), format);
  }
});

test("Enter before text that is no marker adds no escape", () => {
  for (const format of ["typst", "markdown", "quarto"]) for (const start of ["-beta", "+5 beta", "2.5 beta", "word beta"]) {
    const session = open(`Alpha ${start}\n`, format);
    session.enter(start);
    assert.equal(session.source, `Alpha\n\n${start}\n`, format);
  }
});

test("dashes before a word stay dashes, and a Markdown rule is escaped", () => {
  for (const format of ["typst", "markdown", "quarto"]) for (const [before, prefix, after] of places[format]) {
    const rule = format === "typst" ? "" : "\\";
    for (const [start, written] of [
      ["-- beta", "-- beta"], ["--- beta", "--- beta"],
      ["--", "--"], ["---", `${rule}---`], ["- -", "\\- -"], ["- - -", "\\- - -"],
    ]) {
      const build = text => `${before}${prefix}${text}${after}\nAfter stays.\n`;
      const session = open(build(`Alpha ${start}`), format);
      session.enter("Alpha ", 6);
      const split = build(`Alpha\n${prefix.trimEnd()}\n${prefix}${written}`);
      assert.equal(session.source, split, `${format} ${start}`);
      session.type("After", "Y");
      assert.equal(session.source, split.replace("After", "AfterY"), `${format} ${start}`);
    }
  }
});

/** Serialize a parsed document after changing one word, as the block fallback does. */
function rewrite(source, format, from, to) {
  const json = docFor(source, format).toJSON();
  let changed = 0;
  const visit = node => {
    if (node.type === "text" && node.text.includes(from)) { node.text = node.text.replace(from, to); changed++; }
    node.content?.forEach(visit);
  };
  visit(json);
  assert.equal(changed, 1, `${format}: one text node holds ${from} in ${source}`);
  return serialize(json, format);
}

test("serializing an edited block keeps the escape at a paragraph's start", () => {
  for (const format of ["markdown", "quarto"]) for (const block of [
    "\\- two beta\n",
    "> \\- two beta\n",
    "> Alpha\n>\n> 2\\. two beta\n",
    "> > \\- two beta\n",
    "> \\-- two beta\n",
    "> -- two beta\n",
    "> - \\- two beta\n",
    "- \\- two beta\n",
    "- one\n  - \\- two beta\n",
    "- \\- two beta\n  - one\n",
    "Term\n: \\- two beta\n",
    ...(format === "markdown" ? ["{.note}"] : ["{.callout-note}", "{.notes}", "{#thm-line}", "{.card}"])
      .map(attributes => `::: ${attributes}\n\\- two beta\n:::\n`),
  ]) {
    const source = `${block}\nAfter stays.\n`;
    const edited = rewrite(source, format, "beta", "gamma");
    assert.equal(edited, source.replace("beta", "gamma"), `${format} ${block}`);
    const session = open(edited, format);
    session.type("After", "X");
    assert.equal(session.source, edited.replace("After", "AfterX"), `${format} ${block}`);
  }
});

test("a Quarto div with an unrecognised class stays exact source", () => {
  const source = "::: {.note}\n\\- two beta\n:::\n\nAfter stays.\n";
  const doc = docFor(source, "quarto");
  assert.deepEqual(typeNames(doc), ["raw_block", "paragraph"]);
  assert.equal(doc.firstChild.attrs.value.trimEnd(), "::: {.note}\n\\- two beta\n:::");
  assert.equal(rewrite(source, "quarto", "After", "Later"), source.replace("After", "Later"));
});

test("an unedited paragraph never gains an escape", () => {
  for (const format of ["markdown", "quarto"]) for (const source of [
    "- 1. keep\n  - beta\n",
    "- 1. keep\n- beta\n",
    "> - 1. keep\n> - beta\n",
    "> : keep\n>\n> beta\n",
  ]) assert.equal(rewrite(source, format, "beta", "gamma"), source.replace("beta", "gamma"), `${format} ${source}`);
});

test("deleting a command at a paragraph's start leaves no backslash", () => {
  for (const [format, command, text] of [
    ["latex", "\\cite{smith}", "cites earlier work"],
    ["markdown", "\\alpha", "alpha rises"],
    ["quarto", "\\alpha", "alpha rises"],
  ]) {
    const json = docFor(`${command} ${text}\n\nAfter stays.\n`, format).toJSON();
    json.content[0].content = [{ type: "text", text }];
    assert.equal(serialize(json, format), `${text}\n\nAfter stays.\n`, format);
  }
});
