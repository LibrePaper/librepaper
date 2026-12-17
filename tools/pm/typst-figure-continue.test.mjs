import assert from "node:assert/strict";
import test from "node:test";
import { baseKeymap } from "prosemirror-commands";
import { Schema } from "prosemirror-model";
import { EditorState, Selection, TextSelection } from "prosemirror-state";
import { Mapping } from "prosemirror-transform";
import { blankParagraphAt, exposeBlankParagraphs, keepBlankParagraph, pendingBlankStays } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { applyProjectionUpdate, keptPlace, mapSourceOffset, sameTextLayout, sourceChangeBetween, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { dropEmptiedRows, emptyRowAt, paragraphKeys, resumePending, splitPendingDrop, withdrawPending } from "../../web/src/lib/prosemirror/paragraphs.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const source = `- Results from the first sample.
  #figure(
    image("effects.svg", width: 50%),
    caption: [Original figure.],
  )
  The list item continues after the figure.
`;
const prose = "The list item continues after the figure.";
const head = source.slice(0, source.indexOf(`  ${prose}`));
const types = ["paragraph", "figure", "paragraph"];

// Assertions compare strings, numbers and booleans only: printing a ProseMirror node walks its schema.
const crlf = value => value.replaceAll("\n", "\r\n");
const variants = value => [value, value.replace(/\n$/, ""), crlf(value), crlf(value).replace(/\r\n$/, "")];
const parsed = value => schema.nodeFromJSON(parse(value, "typst"));
const names = node => node.content.content.map(child => child.attrs.environment || child.type.name);
const rows = (doc, name) => doc.child(0).content.content.map(child => child.attrs[name] ?? "");

function exact(value, blocks, children) {
  const doc = parsed(value);
  assert.equal(names(doc).join(), blocks.join(), value);
  if (children) assert.equal(names(doc.child(0)).join(), children.join(), value);
  assert.equal(serialize(doc.toJSON(), "typst"), value);
  return doc;
}

function textRange(doc, needle) {
  let range = null;
  doc.descendants((node, pos) => {
    if (!range && node.isText && node.text.includes(needle)) {
      const at = node.text.indexOf(needle);
      range = { from: pos + at, to: pos + at + needle.length };
    }
  });
  assert.ok(Boolean(range), `expected directly editable text ${JSON.stringify(needle)}`);
  return range;
}

// exposeTrailingWhitespace in editor.js, for documents without tables.
function exposeTrailing(node) {
  if (node.type === "paragraph" || node.type === "heading") {
    const trailing = String(node.attrs?.trailing ?? ""), visible = /^[ \t]+/.exec(trailing)?.[0] || "";
    if (visible) {
      node.attrs.trailing = trailing.slice(visible.length);
      (node.content ||= []).push({ type: "text", text: visible });
    }
  }
  for (const child of node.content || []) exposeTrailing(child);
}

/**
 * Edit in the order of editor.js: toDoc, dispatchTransaction, reconcileAfterCommit, finishComposition and setSource.
 * `type` sends one key at a time.
 */
function session(source) {
  const keys = paragraphKeys({ format: "typst" });
  let committed = null, pending = [], refused = "";
  const toDoc = value => {
    const json = parse(value, "typst");
    exposeBlankParagraphs(json, value === source ? committed?.doc : null);
    exposeTrailing(json);
    return schema.nodeFromJSON(json);
  };
  const snapshots = createSnapshotCache({ parse: toDoc, map: (doc, value) => createPositionMap(doc, value, "typst") });
  let state = EditorState.create({ schema, doc: snapshots.get(source).doc, plugins: [keys] });
  committed = state;
  const keepPending = (old, applied = [], after = old) => {
    if (!pendingBlankStays(pending, applied, old.doc, after.doc)) return;
    const { pos } = pending[0].getMeta("pendingParagraph"), unkept = [committed, pending];
    [committed, pending] = [old, []];
    snapshots.clear();
    if (blankParagraphAt(snapshots.get(source).map, pos + 1)) return;
    [committed, pending] = unkept;
    snapshots.clear();
  };
  const reconcile = (oldSource, changes, transactions) => {
    const { doc, map: nextMap } = snapshots.get(source), { selection } = state;
    const aligned = !selection.$head.parent.content.size && sameTextLayout(state.doc, doc);
    const update = applyProjectionUpdate(state.tr, doc);
    if (!update.docChanged) return;
    const { map } = snapshots.get(oldSource), mapping = new Mapping();
    for (const transaction of transactions) mapping.appendMapping(transaction.mapping);
    const inverse = mapping.invert();
    const place = (pos, assoc) => {
      const kept = aligned ? pos : keptPlace(state.doc, doc, pos, "typst");
      if (kept != null) return kept;
      const old = map.toSource(inverse.map(pos, assoc), assoc);
      const offset = Number.isInteger(old) ? mapSourceOffset(old, changes, assoc) : null;
      return offset == null ? null : nextMap.toVisual(offset, assoc) ?? (source[offset - 1] === "\\" ? nextMap.toVisual(offset - 1, assoc) : null);
    };
    const anchorAssoc = selection.empty ? 1 : selection.anchor <= selection.head ? -1 : 1;
    const headAssoc = selection.empty ? anchorAssoc : selection.head >= selection.anchor ? 1 : -1;
    const anchor = place(selection.anchor, anchorAssoc), head = place(selection.head, headAssoc);
    update.setSelection(anchor != null && head != null
      ? TextSelection.between(update.doc.resolve(anchor), update.doc.resolve(head))
      : Selection.near(update.doc.resolve(Math.min(selection.from, update.doc.content.size))));
    state = state.apply(update.setMeta("addToHistory", false));
    committed = state;
  };
  const commit = () => {
    const oldSource = source, transactions = pending;
    let plan;
    try {
      plan = planTransaction({
        before: committed, after: state, source, format: "typst", transactions, map: snapshots.get(source).map,
      });
    } catch (error) { plan = { reason: error.message }; }
    if (plan.reason) { refused = plan.reason; pending = transactions; return; }
    snapshots.advancePlainWordEdit({ source, plan, beforeDoc: committed.doc, afterDoc: state.doc, format: "typst", transactions });
    source = plan.source;
    committed = state;
    if (source === oldSource) snapshots.clear();
    pending = [];
    if (transactionChangesContextDefinition(transactions, "typst")) reconcile(oldSource, plan.changes, transactions);
  };
  const dropEmptied = transactions => {
    const emptied = dropEmptiedRows(state, transactions);
    if (!emptied) return { transactions, place: null };
    const dropped = state.applyTransaction(emptied.tr);
    state = dropped.state;
    return { transactions: [...transactions, ...dropped.transactions], place: emptied.place };
  };
  const showEmptyRow = place => {
    const row = place && !refused ? emptyRowAt(state, place) : null;
    if (row) dispatch(row);
  };
  const dispatch = transaction => {
    const moved = splitPendingDrop(pending, transaction);
    if (moved) {
      dispatch(state.tr.step(moved[0]));
      const cut = state.tr.step(moved[1]);
      if (sameTextLayout(cut.doc, transaction.doc)) cut.setSelection(Selection.fromJSON(cut.doc, transaction.selection.toJSON()));
      dispatch(cut);
      return;
    }
    const old = state, applied = state.applyTransaction(transaction);
    state = applied.state;
    if (!applied.transactions.some(item => item.docChanged)) {
      if (!pending.length) committed = state;
      return;
    }
    const emptied = dropEmptied(applied.transactions);
    keepPending(old, emptied.transactions, state);
    const withdrawn = withdrawPending(committed, pending, emptied.transactions, state);
    if (withdrawn) { pending = []; state = withdrawn.state; }
    pending.push(...(withdrawn ?? emptied).transactions);
    if (transaction.getMeta("pendingParagraph")?.action === "create") return;
    commit();
    showEmptyRow(emptied.place);
  };
  const accepted = () => {
    assert.equal(refused, "", `the edit of ${JSON.stringify(source)} is accepted`);
    assert.equal(serialize(parsed(source).toJSON(), "typst"), source);
    if (!pending.length) assert.equal(state.doc.content.size, toDoc(source).content.size, `live and parsed positions of ${JSON.stringify(source)}`);
    return source;
  };
  const live = {
    doc: () => state.doc,
    source: () => source,
    apply(build) { dispatch(build(state.tr)); return accepted(); },
    caret(needle, edge = "to") { dispatch(state.tr.setSelection(TextSelection.create(state.doc, textRange(state.doc, needle)[edge]))); },
    selected: () => state.selection.node?.type.name ?? "",
    caretText: () => `${state.selection.$from.parent.textContent}|${state.selection.$from.parentOffset}`,
    press(key) {
      const view = { get state() { return state; }, composing: false, dispatch };
      if (!keys.props.handleKeyDown(view, { key })) baseKeymap[key](state, dispatch);
      accepted();
    },
    type(text) {
      for (const key of text) {
        dispatch(state.tr.insertText(key));
        accepted();
      }
    },
    /** Delete before the caret, as the browser does inside a paragraph. */
    erase() { dispatch(state.tr.delete(state.selection.from - 1, state.selection.from)); accepted(); },
    /** An input method shows each of `parts` in place of the one before. finishComposition plans them at once, with the Enter before them. */
    compose(...parts) {
      keepPending(state);
      let typed = [], { from, to } = state.selection;
      for (const part of parts) {
        const applied = state.applyTransaction(part ? state.tr.insertText(part, from, to) : state.tr.delete(from, to));
        state = applied.state;
        typed.push(...applied.transactions);
        to = from + part.length;
      }
      const emptied = dropEmptied(typed);
      typed = emptied.transactions;
      if (pending.length) {
        if (sameTextLayout(state.doc, pending[0].doc)) {
          dispatch(resumePending(pending[0], state.tr));
          return accepted();
        }
        const withdrawn = withdrawPending(committed, pending, typed, state);
        if (withdrawn) state = withdrawn.state;
        typed = withdrawn?.transactions ?? [...pending, ...typed];
      }
      pending = typed;
      commit();
      showEmptyRow(emptied.place);
      return accepted();
    },
    select(needle) {
      const { from, to } = textRange(state.doc, needle);
      dispatch(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
    },
    /** An edit of another block is saved, so nothing before it blocks the document. */
    elsewhere(needle) {
      const before = source;
      live.caret(needle);
      live.type("!?");
      assert.equal(source, before.replace(needle, `${needle}!?`));
    },
    replace(needle, text) {
      const { from, to } = textRange(state.doc, needle);
      return live.apply(tr => text ? tr.insertText(text, from, to) : tr.delete(from, to));
    },
    deleteFigure() {
      let pos = -1;
      state.doc.descendants((node, at) => { if (pos < 0 && node.type.name === "figure") pos = at; });
      return live.apply(tr => tr.delete(pos, pos + state.doc.nodeAt(pos).nodeSize));
    },
    /** Undo replaces the source, as setSource does. */
    undo(earlier) {
      keepPending(state);
      const { selection } = pending.length ? committed : state, oldMap = snapshots.get(source).map;
      const snapshot = snapshots.get(earlier);
      const kept = keepBlankParagraph({ snapshots, snapshot, selection, map: oldMap, before: source, after: earlier, changes: null, format: "typst" });
      const { doc, map } = kept?.snapshot ?? snapshot, offset = oldMap.toSource(selection.head, 1);
      const head = kept?.caret ?? (offset == null ? null : map.toVisual(mapSourceOffset(offset, sourceChangeBetween(source, earlier), 1), 1));
      source = earlier;
      state = committed = EditorState.create({ schema, doc, plugins: [keys], selection: Selection.near(doc.resolve(head ?? 0)) });
      pending = [];
      accepted();
    },
    accepted,
  };
  return live;
}

test("an indented line after the figure stays in the list item", () => {
  for (const native of variants(source)) {
    const doc = exact(native, ["typst-list-list"], types);
    assert.equal(rows(doc, "listMarker").join("|"), "•||");
    assert.equal(doc.child(0).child(2).attrs.raw, prose);
    assert.equal(doc.child(0).child(2).attrs.listLevel, 1);
  }
});

test("each child takes an edit and leaves the others editable", () => {
  const needles = ["Results from the first sample.", "Original figure.", prose];
  for (const native of variants(source)) for (const needle of needles) {
    const live = session(native);
    live.caret(needle);
    live.type(" More *x*");
    assert.equal(live.source(), native.replace(needle, `${needle} More \\*x\\*`));
    for (const other of needles.filter(item => item !== needle)) live.elsewhere(other);
    assert.equal(names(live.doc().child(0)).join(), types.join());
  }
});

test("brackets typed key by key keep the prose in the item", () => {
  const live = session(source.replace(prose, `See #link("https://a.org")[here].`));
  live.caret("See");
  live.type(" (a [b] $c");
  assert.equal(live.source(), source.replace(prose, `See (a \\[b\\] \\$c #link("https://a.org")[here].`));
  assert.equal(names(live.doc().child(0)).join(), types.join());
  live.elsewhere("Original figure.");
});

test("a bracket or quote in prose beside a call joins nothing to the call", () => {
  const places = [text => `${text}\n\nAfter words.\n`, text => `${text}\nAfter words.\n`, text => `- ${text}\n- After words.\n`,
    text => `- ${text}\n  After words.\n`, text => `${head}  ${text}\n\nAfter words.\n`];
  const texts = ['See #link("https://a.org")[here].', "See #emph[one] too.", "See #cite(<key>) too.", "See #foo(1) and #bar[two] too."];
  const typed = [[" (a) (b", " (a) (b"], [" [a", " \\[a"], [' "a" "b', ' "a" "b'], [" )a] (", " )a\\] ("]];
  for (const place of places) for (const text of texts) for (const [keys, saved] of typed) {
    const native = place(text), live = session(native), blocks = names(live.doc()).join();
    live.caret("See");
    live.type(keys);
    assert.equal(live.source(), native.replace("See", `See${saved}`));
    assert.equal(names(live.doc()).join(), blocks);
    live.elsewhere("After words.");
  }
});

test("a parenthesis typed after a call or inside its text stays prose", () => {
  for (const [text, needle, edge] of [["See #cite(<key>) too.", " too", "from"], ["See #foo(1) too.", " too", "from"],
    ["See #bar[two] too.", " too", "from"], ["See #emph[one] too.", "one", "to"]]) {
    const native = `${text}\n\nAfter words.\n`, live = session(native);
    live.caret(needle, edge);
    live.type(" (a");
    const at = native.indexOf(needle) + (edge === "to" ? needle.length : 0);
    assert.equal(live.source(), `${native.slice(0, at)} (a${native.slice(at)}`);
    assert.equal(names(live.doc()).join(), "paragraph,paragraph");
    live.elsewhere("After words.");
  }
});

test("calls and code that go on over several lines keep their block", () => {
  for (const block of ["#foo(\n  a,\n  [b],\n)", "#foo(a)[\n  b\n]", "#let f(x) = (\n  x,\n)"]) {
    const native = `Before.\n\n${block}\n\nAfter words.\n`;
    exact(native, ["paragraph", "raw_block", "paragraph"]);
    session(native).elsewhere("After words.");
  }
});

test("a call with an accent in its name keeps its lines together", () => {
  for (const block of ["#résumé[\n\n  Texte.\n\n]", "#re\u0301sume\u0301[\n\n  Texte.\n\n]", "#été(\n\n  a,\n\n)", "#foo(a).été(\n\n  b,\n\n)"]) {
    const native = `Before.\n\n${block}\n\nAfter words.\n`, doc = parsed(native);
    assert.equal(doc.childCount, 3, block);
    assert.equal(serialize(doc.toJSON(), "typst"), native);
  }
});

test("a dollar sign that ends a formula does not pair with one inside a call", () => {
  const call = "#foo(c, $x$,\n  d)", native = `$ a +\nb $ and ${call}\n\nAfter words.\n`, doc = parsed(native);
  assert.equal(doc.content.content.some(child => String(child.attrs.value ?? child.attrs.raw).includes(call)), true);
  assert.equal(serialize(doc.toJSON(), "typst"), native);
});

test("what follows the prose belongs to the same list", () => {
  const second = `  #figure(image("b.svg"), caption: [Second figure.])\n`;
  const cases = [
    ["- Next item.\n", ["paragraph"], "•", "Next item."],
    ["  - Nested item.\n", ["paragraph"], "•", "Nested item."],
    [second, ["figure"], "", "Second figure."],
    [`${second}  Last line.\n`, ["figure", "paragraph"], "|", "Last line."],
    ["  Another line.\n", ["paragraph"], "", "Another line."],
    ["\n  Another line.\n", ["paragraph"], "", "Another line."],
  ];
  for (const [added, children, markers, needle] of cases) for (const native of variants(source + added)) {
    const doc = exact(native, ["typst-list-list"], [...types, ...children]);
    assert.equal(rows(doc, "listMarker").join("|"), `•|||${markers}`);
    const live = session(native);
    live.elsewhere(needle);
    live.elsewhere(prose);
    live.elsewhere("Original figure.");
  }
});

test("a blank line can separate the figure from its prose", () => {
  for (const native of variants(`${head}\n  ${prose}\n`)) {
    exact(native, ["typst-list-list"], types);
    const live = session(native);
    live.elsewhere(prose);
    live.elsewhere("Original figure.");
  }
});

test("prose belongs to the item that its indentation reaches", () => {
  const nested = `- Outer.\n  - Inner.\n    #figure(image("a.svg"), caption: [One.])\n`;
  for (const [indent, level, prefix] of [["    ", 2, "  - "], ["  ", 1, "- "]]) {
    const native = `${nested}${indent}More.`;
    const doc = exact(native, ["typst-list-list"], ["paragraph", "paragraph", "figure", "paragraph"]);
    assert.equal(doc.child(0).child(3).attrs.listLevel, level);
    const live = session(native);
    live.caret("More.");
    live.press("Enter");
    live.type("New.");
    assert.equal(live.source(), `${native}\n${prefix}New.`);
    live.elsewhere("Inner.");
  }
});

test("prose without indentation ends the list", () => {
  for (const native of variants(`${source}Outside.\nStill outside.\n`)) {
    const doc = exact(native, ["typst-list-list", "paragraph"], types);
    assert.equal(doc.child(1).textContent.startsWith("Outside."), true);
    const live = session(native);
    live.elsewhere("Outside.");
    live.elsewhere(prose);
    live.deleteFigure();
    live.elsewhere("Outside.");
  }
  exact(`${head}Outside.\n  ${prose}`, ["typst-list-list", "paragraph"], ["paragraph", "figure"]);
});

test("an indented block or text that goes on over several lines keeps its own block", () => {
  for (const tail of ["  = Heading\n", "  #table(\n    columns: 2,\n    [a], [b],\n  )\n", "  $\n    x = 1\n  $\n", "  See #text(\n    red)[this].\n", "  See #emph[this\n  and that].\n", "  See #emph[this\nand that].\n",
    "  It is *very\n  important* here.\n", "  It is _very\n  important_ here.\n", "  It is *very\nimportant* here.\n", "  Run `a\n  b` now.\n",
    "  #{\n    1 + 1\n  }\n", "  See #context {\n    here()\n  } now.\n"]) {
    for (const native of variants(head + tail)) {
      const doc = parsed(native);
      assert.equal(names(doc)[0], "typst-list-list");
      assert.equal(names(doc.child(0)).join(), "paragraph,figure", native);
      assert.equal(serialize(doc.toJSON(), "typst"), native);
    }
  }
});

test("lists without a figure and figures outside lists parse as before", () => {
  exact("- A\n- B\n", ["bullet_list"]);
  exact("- A\n  continued\n", ["typst-list-list"], ["paragraph", "paragraph"]);
  exact("- A\nOutside.\n", ["bullet_list", "paragraph"]);
  exact(`Text.\n\n#figure(image("a.svg"), caption: [One.])\n  Indented.\n`, ["paragraph", "figure", "paragraph"]);
});

test("Enter at the end, in the middle or at the start of the prose writes a new item", () => {
  for (const native of variants(source)) {
    const line = native.includes("\r\n") ? "\r\n" : "\n";
    let live = session(native);
    live.caret(prose);
    live.press("Enter");
    live.type("New one");
    assert.equal(live.source(), native.replace(prose, `${prose}${line}- New one`));
    assert.equal(rows(live.doc(), "listMarker").join("|"), "•|||•");
    live.elsewhere("Original figure.");

    live = session(native);
    live.caret("continues", "from");
    live.press("Enter");
    const split = native.replace("item continues", `item${line}- continues`);
    assert.equal(live.source(), split);
    live.elsewhere("Results from the first sample.");
    live.undo(split);
    live.caret("continues", "from");
    live.press("Backspace");
    assert.equal(live.source(), native);
    live.elsewhere("Original figure.");

    live = session(native);
    live.caret(prose, "from");
    live.press("Enter");
    live.type("New");
    assert.equal(live.source(), native.replace(`  ${prose}`, `- New${line}  ${prose}`));
    live.elsewhere(prose);
  }
});

test("a second Enter after the prose leaves the list", () => {
  const live = session(source);
  live.caret(prose);
  live.press("Enter");
  live.press("Enter");
  live.type("Outside.");
  assert.equal(live.source(), source.replace(prose, `${prose}\n\nOutside.`));
  live.elsewhere(prose);
});

test("Backspace at the start of the prose selects the figure and changes nothing", () => {
  for (const native of variants(source)) {
    const live = session(native);
    live.caret(prose, "from");
    live.press("Backspace");
    assert.equal(live.source(), native);
    assert.equal(live.selected(), "figure");
    live.elsewhere("Results from the first sample.");
    live.elsewhere(prose);
  }
});

test("the figure above the prose can be deleted and restored", () => {
  for (const native of variants(source)) {
    const line = native.includes("\r\n") ? "\r\n" : "\n";
    const live = session(native);
    live.deleteFigure();
    const left = native.replace(/ {2}#figure\([\s\S]*?\r?\n {2}\)\r?\n/, "");
    assert.equal(left.startsWith(`- Results from the first sample.${line}  ${prose}`), true);
    assert.equal(live.source(), left);
    live.elsewhere(prose);
    live.undo(native);
    assert.equal(names(live.doc().child(0)).join(), types.join());
    live.elsewhere(prose);
  }
});

test("paired markup, escapes and signs inside a word do not go on after the line", () => {
  for (const line of ["A \\* star and snake_case here", "5 \\_ or a*b here", "Both *bold* and _em_ and `x*` here.", `See #link("https://a.org/_b")[it] and $a_1 * b$.`, "Raw `*` and *b*."]) {
    for (const native of variants(`${head}  ${line}\n  and other_name x\n`)) {
      exact(native, ["typst-list-list"], [...types, "paragraph"]);
      const live = session(native);
      live.elsewhere("and other_name x");
      live.elsewhere("Original figure.");
    }
  }
  const live = session(source);
  live.caret(prose);
  live.type(" a ` b");
  assert.equal(live.source(), source.replace(prose, `${prose} a \` b`));
  assert.equal(names(live.doc().child(0)).join(), types.join());
  live.elsewhere("Original figure.");
});

// [the source around the row "Go.", text after the list or in the next row]
const places = [
  [`${head}  Go.`, "Original figure."],
  [`${head}  Go.\n`, "Original figure."],
  [`${head}  Go.\n\nAfter.\n`, "After."],
  [`${head}\n  Go.\n\nAfter.\n`, "After."],
  [`${head}  Go.\n- Next item.\n`, "Next item."],
  [`${head}\n  Go.\n- Next item.\n`, "Next item."],
  [`${head}  Above.\n\n  Go.\n\n  Below.\n`, "Below."],
  [`1. Outer.\n   #figure(image("a.svg"), caption: [One.])\n   Go.\n2. Next item.\n`, "Next item."],
];
for (const [text, other] of places) for (const native of [text, crlf(text)]) {
  const above = native.includes("Above.") ? "Above." : native.includes("Outer.") ? "Outer." : "Results from the first sample.";
  // A row at the end of the list takes the blank lines above it along.
  const last = !/(?:Next item|Below)\./.test(native);
  const dropped = last ? native.replace(/(?:\r?\n)+ +Go\./, "") : native.replace(/ +Go\.\r?\n/, "");
  const open = () => {
    const live = session(native);
    live.caret("Go.");
    for (let count = 0; count < 3; count++) live.erase();
    assert.equal(live.source(), dropped);
    assert.equal(live.caretText(), "|0", "the caret stays where the line was");
    return live;
  };
  const restored = (live, value) => {
    assert.equal(live.accepted(), native.replace("Go.", value));
    assert.equal(names(live.doc().child(0)).join(), names(parsed(native).child(0)).join());
    live.elsewhere(other);
    live.elsewhere(above);
  };

  test(`a row that loses its text takes new text in its place, ${JSON.stringify(native.slice(native.indexOf("Go.") - 6))}`, () => {
    let live = open();
    live.type("New text");
    assert.equal(live.caretText(), "New text|8");
    restored(live, "New text");

    for (const [typed, saved] of [["5*", "5\\*"], ["- x", "\\- x"], [" New", "New"]]) {
      live = open();
      live.type(typed);
      restored(live, saved);
    }

    // The same again: no blank lines pile up.
    live = open();
    live.type("N");
    live.erase();
    assert.equal(live.source(), dropped);
    assert.equal(live.caretText(), "|0");
    live.type("Go");
    restored(live, "Go");
  });

  test(`Backspace, an edit elsewhere and undo after a row lost its text, ${JSON.stringify(native.slice(native.indexOf("Go.") - 6))}`, () => {
    let live = open();
    live.press("Backspace");
    assert.equal(live.source(), dropped);
    assert.equal(live.caretText(), `${above}|${above.length}`);
    live.erase();
    assert.equal(live.source(), dropped.replace(above, above.slice(0, -1)));
    live.elsewhere(other);

    live = open();
    live.elsewhere(other);
    assert.equal(live.source(), dropped.replace(other, `${other}!?`), "the untouched row goes");
    live.elsewhere(above);

    live = open();
    live.undo(native);
    restored(live, "Go.");
  });

  test(`a composition that empties the row or fills it again, ${JSON.stringify(native.slice(native.indexOf("Go.") - 6))}`, () => {
    const emptied = () => {
      const live = session(native);
      live.select("Go.");
      live.compose("\u306b", "");
      assert.equal(live.source(), dropped);
      assert.equal(live.caretText(), "|0");
      return live;
    };
    let live = emptied();
    live.elsewhere(other);
    live = emptied();
    live.compose("\u306b", "\u4eee\u540d");
    restored(live, "\u4eee\u540d");
    live = emptied();
    live.compose("\u306b", "");
    assert.equal(live.source(), dropped);
    live.type("New");
    restored(live, "New");
  });
}

test("prose moved out of its row leaves no empty row, and the caret stays with it", () => {
  for (const native of variants(`${head}  Go.\n\nAfter.\n`)) {
    const live = session(native), { from, to } = textRange(live.doc(), "Go."), end = textRange(live.doc(), "sample.").to;
    live.apply(tr => {
      tr.delete(from, to).insertText("Go.", end);
      return tr.setSelection(TextSelection.create(tr.doc, end + 3));
    });
    assert.equal(live.source(), native.replace("sample.", "sample.Go.").replace(/\r?\n +Go\./, ""));
    assert.equal(names(live.doc().child(0)).join(), "paragraph,figure");
    assert.equal(live.caretText(), "Results from the first sample.Go.|33");
    live.elsewhere("After.");
  }
});

test("text dragged into the empty row moves there, and a dragged space stays where it was", () => {
  for (const native of variants(`${head}  Go.\n\nAfter words.\n`)) for (const [dragged, rest] of [[" ", "After words."], ["words", "After ."]]) {
    const live = session(native);
    live.caret("Go.");
    live.replace("Go.", "");
    const dropped = live.source(), row = live.doc().resolve(textRange(live.doc(), "After").from).before() - 2;
    const from = textRange(live.doc(), "After").from + "After words.".indexOf(dragged);
    live.apply(tr => {
      // As prosemirror-view drops a dragged selection.
      tr.setSelection(TextSelection.create(tr.doc, from, from + dragged.length));
      const slice = tr.selection.content();
      tr.deleteSelection();
      const target = tr.mapping.map(row);
      return tr.replaceRange(target, target, slice).setMeta("uiEvent", "drop");
    });
    if (dragged === " ") {
      assert.equal(live.source(), dropped);
      assert.equal(live.doc().textContent.endsWith(rest), true);
      live.elsewhere(rest);
    } else {
      assert.equal(live.source(), native.replace("Go.", dragged).replace("After words.", rest));
      live.elsewhere(rest);
      live.elsewhere("Original figure.");
    }
  }
});
