import assert from "node:assert/strict";
import test from "node:test";
import { Fragment, Schema, Slice } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { htmlCellChange } from "../../web/src/lib/prosemirror/markdown-html-table.js";
import { tableNavigationPlugin, htmlTablePlugin } from "../../web/src/lib/prosemirror/table-plugins.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const plain = [
  "<table>",
  "<tr>",
  "<td>Raw</td>",
  "<td>cell</td>",
  "</tr>",
  "</table>",
].join("\n");

const attributed = [
  '<table class="grid" style="width: 50%">',
  "  <!-- kept -->",
  "  <thead>",
  '    <tr><th colspan="2" align="left">Head</th></tr>',
  "  </thead>",
  "  <tbody>",
  "    <tr><td>*x*</td><td>Tom &amp; Jerry</td></tr>",
  "  </tbody>",
  "</table>",
].join("\n");

function parsed(source, format = "markdown") {
  const doc = schema.nodeFromJSON(parse(source, format));
  let table = null, tablePos = null;
  doc.descendants((node, pos) => {
    if (!table && node.type.name === "table") { table = node; tablePos = pos; }
  });
  assert.ok(table, "literal HTML table is represented as an editable table");
  return { doc, table, tablePos, map: createPositionMap(doc, source, format) };
}

function edit(source, beforeText, afterText, format = "markdown") {
  const context = parsed(source, format);
  let range = null;
  context.doc.descendants((node, pos) => {
    if (!range && node.isText) {
      const offset = node.text.indexOf(beforeText);
      if (offset >= 0) range = { from: pos + offset, to: pos + offset + beforeText.length };
    }
  });
  assert.ok(range, `expected directly editable cell text ${JSON.stringify(beforeText)}`);
  const before = EditorState.create({ schema, doc: context.doc });
  const tr = before.tr.insertText(afterText, range.from, range.to);
  return planTransaction({
    before,
    after: before.apply(tr),
    source,
    format,
    map: context.map,
    transactions: [tr],
  });
}

// Forces block-level rendering. The stored source stays, because it restores the comments.
function unsourced(source, format = "markdown") {
  const doc = parse(source, format);
  return { ...doc, attrs: { ...doc.attrs, original: null } };
}

// Like the editor: committed edits keep the live document, each plan uses a map
// built from a fresh parse of the committed source, and declined transactions
// stay on screen and pending, so the next plan covers them too. `guarded` adds
// the editor's plugin for these tables.
function live(source, format = "markdown", guarded = true) {
  let state = EditorState.create({ schema, doc: schema.nodeFromJSON(parse(source, format)),
    plugins: guarded ? [htmlTablePlugin()] : [] });
  let committed = state, pending = [];
  const find = text => {
    let range = null;
    state.doc.descendants((node, pos) => {
      const offset = !range && node.isText ? node.text.indexOf(text) : -1;
      if (offset >= 0) range = { from: pos + offset, to: pos + offset + text.length };
    });
    assert.ok(range, `expected visible text ${JSON.stringify(text)}`);
    return range;
  };
  const editor = {
    get source() { return source; },
    get doc() { return state.doc; },
    get storedMarks() { return state.storedMarks?.length ?? 0; },
    // Several builders make one batch, as an input method composition does.
    apply(...builds) {
      const applied = [];
      for (const build of builds) {
        const result = state.applyTransaction(build(state.tr, find));
        state = result.state;
        applied.push(...result.transactions);
      }
      if (!applied.some(tr => tr.docChanged)) return { ignored: true };
      pending.push(...applied);
      const snapshot = schema.nodeFromJSON(parse(source, format));
      const plan = planTransaction({ before: committed, after: state, source, format,
        map: createPositionMap(snapshot, source, format), transactions: pending.slice() });
      if (!plan.reason) {
        committed = state;
        pending = [];
        source = plan.source;
      }
      return plan;
    },
    commits(...builds) {
      const plan = editor.apply(...builds);
      assert.equal(plan.reason, undefined);
      assert.equal(plan.source, source);
    },
    replace(text, insert) {
      editor.commits((tr, at) => tr.insertText(insert, at(text).from, at(text).to));
    },
    append(text, insert) {
      editor.commits((tr, at) => tr.insertText(insert, at(text).to));
    },
    declines(...builds) {
      const kept = source, plan = editor.apply(...builds);
      assert.equal(typeof plan.reason, "string");
      assert.equal(plan.source, undefined);
      assert.equal(source, kept);
    },
    // Compares plain values only: no edge spaces may be on screen when this runs.
    matchesParse() {
      const fresh = schema.nodeFromJSON(parse(source, format));
      assert.equal(state.doc.content.size, fresh.content.size);
      assert.equal(state.doc.textBetween(0, state.doc.content.size, "\n"), fresh.textBetween(0, fresh.content.size, "\n"));
    },
    ignores(build) {
      const text = state.doc.textContent, size = state.doc.content.size;
      assert.equal(editor.apply(build).ignored, true);
      assert.equal(state.doc.textContent, text);
      assert.equal(state.doc.content.size, size);
    },
  };
  return editor;
}

const strong = schema.marks.strong.create();
const unsupported = {
  mark: (tr, at) => tr.addMark(at("Rawx").from, at("Rawx").to, strong),
  boldInsertion: (tr, at) => tr.replaceWith(at("Rawx").to, at("Rawx").to, schema.text("bold", [strong])),
  boldReplacement: (tr, at) => tr.replaceWith(at("Rawx").from, at("Rawx").to, schema.text("bold", [strong])),
  hardBreak: (tr, at) => tr.insert(at("Rawx").to, schema.nodes.hard_break.create()),
  math: (tr, at) => tr.insert(at("Rawx").to, schema.nodes.math_inline.create({ value: "y", raw: "$y$" })),
};

test("literal HTML cells are plain text and typed markup is HTML-escaped", () => {
  const { table } = parsed(plain);
  assert.equal(table.attrs.environment, "markdown-html-table");
  assert.equal(table.child(0).child(1).textContent, "cell");

  assert.equal(edit(plain, "Raw", "Plain").source, plain.replace("Raw", "Plain"));
  assert.equal(edit(plain, "cell", "a & b <c>").source, plain.replace("cell", "a &amp; b &lt;c&gt;"));
});

test("Markdown emphasis in a raw HTML cell is literal text, not a mark", () => {
  const { table } = parsed(attributed);
  assert.equal(table.child(1).child(0).textContent, "*x*");
  assert.equal(table.child(1).child(0).child(0).child(0).marks.length, 0);
  assert.equal(edit(attributed, "*x*", "*y*").source, attributed.replace("*x*", "*y*"));
});

test("existing entities display decoded and stay exact when another part is edited", () => {
  const { table } = parsed(attributed);
  assert.equal(table.child(1).child(1).textContent, "Tom & Jerry");
  assert.equal(edit(attributed, "Jerry", "Tom").source, attributed.replace("Tom &amp; Jerry", "Tom &amp; Tom"));
});

test("header text is editable while tags, attributes and comments stay byte-exact", () => {
  const { table } = parsed(attributed);
  assert.equal(table.child(0).child(0).attrs.header, true);
  assert.equal(table.child(0).child(0).attrs.colspan, 2);
  assert.equal(edit(attributed, "Head", "Title").source, attributed.replace("Head", "Title"));
});

test("untouched literal HTML tables round-trip byte for byte", () => {
  assert.equal(serialize(unsourced(plain), "markdown"), plain);
  assert.equal(serialize(unsourced(attributed), "markdown"), attributed);
});

test("malformed or unsupported literal HTML falls back to exact source", () => {
  const cases = {
    unclosedCell: "<table>\n<tr>\n<td>Raw\n</tr>\n</table>",
    unclosedTable: "<table>\n<tr>\n<td>a</td>\n</tr>",
    script: "<table>\n<tr><td><script>x()</script></td></tr>\n</table>",
    nestedTable: "<table>\n<tr><td><table><tr><td>x</td></tr></table></td></tr>\n</table>",
    strayTextBetweenRows: "<table>\n<tr><td>a</td></tr>\nstray\n<tr><td>b</td></tr>\n</table>",
    childElement: "<table>\n<tr><td><b>bold</b></td></tr>\n</table>",
    unknownEntity: "<table>\n<tr><td>&nbsp;</td></tr>\n</table>",
  };
  for (const [name, source] of Object.entries(cases)) {
    const doc = schema.nodeFromJSON(parse(source, "markdown"));
    let hasTable = false;
    doc.descendants(node => { if (node.type.name === "table") hasTable = true; });
    assert.equal(hasTable, false, `${name}: falls back instead of becoming a table`);
    assert.equal(serialize(unsourced(source), "markdown"), source, `${name}: exact round trip`);
  }
});

test("consecutive edits on the live document each change only their own range", () => {
  const editor = live(`Before.\n\n${attributed}\n\nAfter.\n`);
  let expected = editor.source;
  const step = (from, to, run) => {
    run();
    expected = expected.replace(from, () => to);
    assert.equal(editor.source, expected);
  };
  step("Head", "Headx", () => editor.append("Head", "x"));
  step("Headx", "Headxy", () => editor.append("Headx", "y"));
  step("*x*", "*z*", () => editor.replace("*x*", "*z*"));
  step("Jerry", "Jerry &lt;", () => editor.append("Jerry", " <"));
  step("Tom", "Tim", () => editor.replace("Tom", "Tim"));
  step("After.", "After \\<b\\>.", () => editor.append("After", " <b>"));
});

test("a later edit in the same cell keeps the entities between the two edits", () => {
  const source = "<table>\n<tr><td>a &quot;b&quot; c</td></tr>\n</table>\n";
  const editor = live(source);
  editor.replace("a", "z");
  assert.equal(editor.source, source.replace("a &quot;", "z &quot;"));
  editor.replace("c", "y");
  assert.equal(editor.source, "<table>\n<tr><td>z &quot;b&quot; y</td></tr>\n</table>\n");
  editor.replace('"b"', "&");
  assert.equal(editor.source, "<table>\n<tr><td>z &amp; y</td></tr>\n</table>\n");
});

test("the planner declines marks, atoms and line breaks after an earlier edit", () => {
  const source = `${plain}\n`, edited = source.replace("Raw", "Rawx");
  const lineBreak = (tr, at) => tr.insertText("\n\nnext", at("Rawx").to);
  for (const build of [...Object.values(unsupported), lineBreak]) {
    const editor = live(source, "markdown", false);
    editor.append("Raw", "x");
    editor.declines(build);
    assert.equal(editor.source, edited);
  }
});

test("a pending declined mark blocks later edits until it is removed", () => {
  const editor = live(`${plain}\n\nAfter.\n`, "markdown", false);
  editor.append("Raw", "x");
  editor.declines(unsupported.mark);
  editor.declines((tr, at) => tr.insertText("!", at("After").to));
  editor.commits((tr, at) => tr.removeMark(at("Rawx").from, at("Rawx").to, strong));
  assert.equal(editor.source, `${plain}\n\nAfter!.\n`.replace("Raw", "Rawx"));
});

test("the editor ignores unsupported formatting, so later edits still save", () => {
  const source = `${plain}\n\nAfter.\n`;
  const editor = live(source);
  editor.append("Raw", "x");
  for (const build of Object.values(unsupported)) editor.ignores(build);
  editor.ignores((tr, at) => tr.setSelection(TextSelection.create(tr.doc, at("Rawx").to)).addStoredMark(strong));
  assert.equal(editor.storedMarks, 0);
  editor.append("Rawx", "y");
  editor.append("After", "!");
  assert.equal(editor.source, source.replace("Raw", "Rawxy").replace("After", "After!"));
  // Prose outside the table keeps its formatting.
  editor.commits((tr, at) => tr.addMark(at("After").from, at("After").to, strong));
  assert.equal(editor.source, source.replace("Raw", "Rawxy").replace("After.", "**After**!."));
});

const paste = (slice, after) => (tr, at) => {
  tr.setSelection(TextSelection.create(tr.doc, at(after).to));
  return tr.replaceSelection(htmlTablePlugin().props.transformPasted(slice, { state: tr }));
};

test("pasted content becomes one line of plain text in a literal HTML cell", () => {
  const paragraph = (...content) => schema.nodes.paragraph.create(null, content);
  const several = new Slice(Fragment.from([
    paragraph(schema.text("one")),
    paragraph(schema.text("two", [strong]), schema.nodes.hard_break.create(), schema.text("<b> "),
      schema.nodes.math_inline.create({ value: "y", raw: "$y$" })),
  ]), 1, 1);
  const single = new Slice(Fragment.from(paragraph(schema.text(" bold", [strong]))), 1, 1);
  const source = `${plain}\n\nAfter.\n`;
  for (const format of ["markdown", "quarto"]) {
    const editor = live(source, format);
    editor.commits(paste(several, "Raw"));
    const pasted = source.replace("Raw", "Rawone two &lt;b&gt; y");
    assert.equal(editor.source, pasted);
    editor.matchesParse();
    editor.append("After", "!");
    editor.commits(paste(single, "cell"));
    assert.equal(editor.source, pasted.replace("After", "After!").replace("cell", "cell bold"));
    editor.matchesParse();
  }
});

test("a paste outside a literal HTML table is not touched", () => {
  const doc = schema.nodeFromJSON(parse(`${plain}\n\nAfter.\n`, "markdown"));
  const slice = new Slice(Fragment.from(schema.nodes.paragraph.create(null, schema.text("bold", [strong]))), 1, 1);
  const selection = TextSelection.create(doc, doc.content.size - 1);
  assert.ok(htmlTablePlugin().props.transformPasted(slice, { state: { doc, selection } }) === slice);
});

test("a drop follows the drop point, not the caret", async () => {
  const doc = schema.nodeFromJSON(parse(`${plain}\n\nAfter.\n`, "markdown"));
  const slice = new Slice(Fragment.from(schema.nodes.paragraph.create(null, schema.text("bold", [strong]))), 1, 1);
  const plugin = htmlTablePlugin(), cell = 5, prose = doc.content.size - 1;
  const transform = caret => plugin.props.transformPasted(slice, { state: { doc, selection: TextSelection.create(doc, caret) } });
  const drop = pos => plugin.props.handleDOMEvents.drop({ posAtCoords: () => ({ pos, inside: -1 }) }, { clientX: 0, clientY: 0 });
  assert.equal(drop(prose), false);
  assert.ok(transform(cell) === slice, "dropped on prose with the caret in a cell");
  drop(cell);
  const plainText = transform(prose);
  assert.equal(plainText.content.textBetween(0, plainText.content.size), "bold");
  assert.equal(plainText.content.firstChild.marks.length, 0);
  await Promise.resolve();
  assert.ok(transform(prose) === slice, "a later paste uses the caret");
});

test("Enter in a literal HTML cell does nothing", () => {
  const doc = schema.nodeFromJSON(parse(plain, "markdown"));
  const state = EditorState.create({ schema, doc, selection: TextSelection.create(doc, 5) });
  let prevented = false, dispatched = false;
  const handled = tableNavigationPlugin().props.handleKeyDown(
    { state, composing: false, dispatch: () => { dispatched = true; } },
    { key: "Enter", preventDefault: () => { prevented = true; } },
  );
  assert.equal(handled, true);
  assert.equal(prevented, true);
  assert.equal(dispatched, false);
});

test("the transaction filter walks only the tables a transaction touches", () => {
  const doc = schema.nodeFromJSON(parse(`${plain}\n\nAfter.\n`, "markdown"));
  const state = EditorState.create({ schema, doc, plugins: [htmlTablePlugin()] });
  const table = doc.child(0), walk = table.descendants;
  let walks = 0;
  table.descendants = function (visit) { walks++; return walk.call(this, visit); };
  const typed = state.applyTransaction(state.tr.insertText("!", doc.content.size - 1));
  assert.equal(typed.transactions.length, 1);
  assert.equal(walks, 0);
  // A projection update replaces larger ranges and is accepted.
  const replaced = state.applyTransaction(state.tr.replaceWith(0, doc.content.size, doc.content));
  assert.equal(replaced.transactions.length, 1);
  assert.equal(walks, 1);
  const marked = state.applyTransaction(state.tr.addMark(4, 7, strong));
  assert.equal(marked.transactions.length, 0);
});

test("block markers typed on a cell's own line are written as exact references", () => {
  const lines = text => `<table>\n<tr><td>\n${text}\n</td><td>cell</td></tr>\n</table>\n`;
  const typed = [
    ["# ", "#&#32;"], ["- ", "-&#32;"], ["1. ", "1.&#32;"], ["(2) ", "(2)&#32;"], [": ", ":&#32;"],
    ["> ", "&gt; "], ["```", "``&#96;"], ["~~~", "~~&#126;"], [":::", "::&#58;"], ["$$", "$&#36;"],
    ["[a]: ", "[a]:&#32;"], ["#", "#"], ["-5", "-5"], ["1.5 ", "1.5 "],
  ];
  for (const format of ["markdown", "quarto"]) {
    for (const [text, native] of typed) {
      const whole = live(lines("Raw"), format);
      whole.commits((tr, at) => tr.insertText(text, at("Raw").from));
      assert.equal(whole.source, lines(`${native}Raw`));
      assert.equal(parsed(whole.source, format).table.child(0).child(0).textContent, `${text}Raw`);
      whole.append("cell", "s");
      assert.equal(whole.source, lines(`${native}Raw`).replace("cell", "cells"));

      const keys = live(lines("Raw"), format);
      for (const character of text) keys.commits((tr, at) => tr.insertText(character, at("Raw").from));
      assert.equal(keys.source, lines(`${native}Raw`));
    }
  }
  const deletion = live(lines("a- b"));
  deletion.commits((tr, at) => tr.delete(at("a- b").from, at("a- b").from + 1));
  assert.equal(deletion.source, lines("&#45; b"));
  const sameLine = live(plain);
  sameLine.commits((tr, at) => tr.insertText("# ", at("Raw").from));
  assert.equal(sameLine.source, plain.replace("Raw", "# Raw"));
});

test("a batch of insertions is checked as one change", () => {
  const source = "<table><tr><td>A & B</td></tr></table>";
  const insert = (text, after) => (tr, at) => tr.insertText(text, at(after).to);
  live(source).declines(insert("am", "A &"), insert("p;", "A &am"));
  const same = live(plain);
  same.commits(insert("w", "Raw"), insert("w", "Raww"));
  assert.equal(same.source, plain.replace("Raw", "Rawww"));
});

test("rendering a cell with formatting never returns the text from before the edit", () => {
  const editor = live(plain);
  editor.append("Raw", "x");
  const state = EditorState.create({ schema, doc: editor.doc });
  const { tablePos } = parsed(plain);
  // Table, row, cell and paragraph each open one position before the text.
  const textPos = tablePos + 4;
  const marked = state.tr.addMark(textPos, textPos + 4, strong).doc;
  assert.equal(serialize(marked.toJSON(), "markdown"), plain.replace("Raw", "Rawx"));
});

test("tables inside containers use HTML escaping", () => {
  const containers = [
    ["quarto", "::: {.callout-note}\n", "\n:::\n"],
    ["quarto", "::: {.column-margin}\n", "\n:::\n"],
    ["markdown", "::: {.box}\n", "\n:::\n"],
  ];
  const typed = [
    ["<", "&lt;"],
    ["&", "&amp;"],
    ["&lt;", "&amp;lt;"],
    ["<img src=x onerror=alert(1) >", "&lt;img src=x onerror=alert(1) &gt;"],
  ];
  for (const [format, open, close] of containers) {
    for (const [text, native] of typed) {
      const editor = live(open + plain + close, format);
      editor.append("Raw", text);
      assert.equal(editor.source, open + plain.replace("Raw", () => `Raw${native}`) + close);
      editor.replace("cell", text);
      assert.equal(editor.source, open + plain.replace("Raw", () => `Raw${native}`).replace("cell", () => native) + close);
    }
    const marked = live(open + plain + close, format, false);
    marked.append("Raw", "x");
    marked.declines(unsupported.mark);
    const guarded = live(open + plain + close, format);
    guarded.append("Raw", "x");
    guarded.ignores(unsupported.mark);
  }
});

test("an entity typed one character at a time stays literal text", () => {
  const editor = live(plain);
  let shown = "Raw";
  for (const character of "&lt;") {
    editor.append(shown, character);
    shown += character;
  }
  assert.equal(editor.source, plain.replace("Raw", "Raw&amp;lt;"));
  const bare = live("<table><tr><td>A & B</td></tr></table>");
  bare.declines((tr, at) => tr.insertText("amp;", at("A &").to));
});

test("a comment inside a cell stays exact", () => {
  const source = "<table>\n<tr><td>Raw<!-- kept --></td><td>cell</td></tr>\n</table>\n";
  const editor = live(source);
  editor.replace("Raw", "New <");
  assert.equal(editor.source, source.replace("Raw", "New &lt;"));
  editor.append("cell", "s");
  assert.equal(editor.source, source.replace("Raw", "New &lt;").replace("cell", "cells"));
});

test("a selected table can be deleted, before and after an edit", () => {
  const remove = editor => {
    let found = null;
    editor.doc.descendants((node, pos) => { if (node.type.name === "table") found = { pos, size: node.nodeSize }; });
    const plan = editor.apply(tr => tr.delete(found.pos, found.pos + found.size));
    assert.equal(plan.reason, undefined);
  };
  const untouched = live(`Before.\n\n${plain}\n\nAfter.\n`);
  remove(untouched);
  assert.equal(untouched.source, "Before.\n\nAfter.\n");

  const edited = live(`Before.\n\n${plain}\n\nAfter.\n`);
  edited.append("Raw", "x");
  remove(edited);
  assert.equal(edited.source, "Before.\n\nAfter.\n");

  const nested = live(`::: {.callout-note}\n${plain}\n:::\n`, "quarto");
  remove(nested);
  assert.equal(nested.source, "::: {.callout-note}\n:::\n");
});

test("CRLF line endings survive edits and comments", () => {
  const source = `Before.\n\n${attributed}\n\nAfter.\n`.replaceAll("\n", "\r\n");
  const editor = live(source);
  editor.replace("Jerry", "<Jerry>");
  editor.append("Head", "er");
  assert.equal(editor.source, source.replace("Jerry", "&lt;Jerry&gt;").replace("Head", "Header"));
});

test("emptying a cell that fills its own line leaves no blank line", () => {
  const wrap = cell => `<table>\n<tr><td>${cell}</td><td>cell</td></tr>\n</table>\n\nAfter.\n`;
  const cases = [
    ["\nRaw\n", "\n", "\nNew"],
    ["\n    Raw  \n  ", "\n  ", "\n  New"],
    ["\n<!-- kept -->\nRaw\n", "\n<!-- kept -->\n", "\n<!-- kept -->\nNew"],
    ["\r\n  Raw\r\n", "\r\n", "\r\nNew"],
    ["\n  one\n  two\n", "\n", "\nNew"],
  ];
  for (const [cell, emptied, retyped] of cases) {
    const editor = live(wrap(cell));
    // Table, row, cell and paragraph each open one position before the text.
    const start = 4, end = start + parsed(wrap(cell)).table.child(0).child(0).textContent.length;
    editor.commits(tr => tr.delete(start, end));
    assert.equal(editor.source, wrap(emptied));
    editor.matchesParse();
    editor.append("After", "!");
    assert.equal(editor.source, wrap(emptied).replace("After", "After!"));
    [..."New"].forEach((character, index) => editor.commits(tr => tr.insertText(character, start + index)));
    assert.equal(editor.source, wrap(retyped).replace("After", "After!"));
    editor.matchesParse();
    editor.append("After!", "!");
    assert.equal(editor.source, wrap(retyped).replace("After", "After!!"));
  }
});

test("deleting the word beside a typed space keeps the space as a reference", () => {
  const wrap = cell => `<table>\n<tr><td>${cell}</td></tr>\n</table>\n`;
  const cases = [
    ["\n Raw\n", " Raw", "\n&#32;\n", " "],
    ["\nRaw \n", "Raw ", "\n&#32;\n", " "],
    ["\r\n  Raw \r\n", " Raw ", "\r\n &#32;&#32;\r\n", "  "],
    [" Raw", " Raw", "&#32;", " "],
  ];
  for (const [cell, shown, native, text] of cases) {
    const source = wrap(cell);
    // The live cell shows the typed space, which a fresh parse trims.
    const state = EditorState.create({ schema, doc: schema.nodeFromJSON(parse(source, "markdown")) });
    const doc = state.tr.insertText(shown, 4, 7).doc;
    const from = source.indexOf("Raw");
    const change = htmlCellChange(doc, 4 + shown.indexOf("Raw"), source, { from, to: from + 3 }, "Raw", "");
    assert.equal(source.slice(change.from, change.to), change.expected);
    const next = source.slice(0, change.from) + change.insert + source.slice(change.to);
    assert.equal(next, wrap(native));
    assert.equal(parsed(next).table.textContent, text);
  }
});

test("a space typed into an empty cell keeps the document and its source aligned", () => {
  const source = "<table><tr><td></td><td>b</td></tr></table>\n\nAfter.\n";
  const editor = live(source);
  editor.commits(tr => tr.insertText(" ", 4));
  assert.equal(editor.source, source.replace("<td></td>", "<td>&#32;</td>"));
  editor.matchesParse();
  editor.commits(tr => tr.insertText("x", 5));
  editor.append("After", "!");
  assert.equal(editor.source, source.replace("<td></td>", "<td>&#32;x</td>").replace("After", "After!"));
});

test("deleting text before a block marker in an HTML cell quotes the exposed marker", () => {
  for (const [marker, reference] of [["-", "&#45;"], ["+", "&#43;"], ["*", "&#42;"], ["1.", "&#49;"]]) {
    const source = `<table>\n<tr>\n<td>\na${marker} b\n</td>\n</tr>\n</table>\n`;
    const editor = live(source);
    editor.replace("a", "");
    const quoted = source.replace(`a${marker} b`, `${reference}${marker.slice(1)} b`);
    assert.equal(editor.source, quoted, `the original ${marker} stays literal at line start`);
    assert.equal(editor.doc.textContent, `${marker} b`);
    editor.append(`${marker} b`, "x");
    assert.equal(editor.source, quoted.replace(`${reference}${marker.slice(1)} b`, `${reference}${marker.slice(1)} bx`));
    editor.matchesParse();
  }
});

test("a pipe table beside a literal HTML table keeps Markdown escaping", () => {
  const source = `${plain}\n\n| Name | Value |\n| --- | --- |\n| Alpha | 1 |\n`;
  for (const format of ["markdown", "quarto"]) {
    const editor = live(source, format);
    editor.append("Alpha", "<b>");
    assert.equal(editor.source, source.replace("Alpha", "Alpha\\<b\\>"));
  }
});
