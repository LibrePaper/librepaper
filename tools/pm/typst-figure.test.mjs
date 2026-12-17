import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState, Selection, TextSelection } from "prosemirror-state";
import { Mapping } from "prosemirror-transform";
import { blankParagraphAt, exposeBlankParagraphs, pendingBlankStays } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { hasFigureAt, nestedFigureOwner } from "../../web/src/lib/prosemirror/frame-controls.js";
import { applyProjectionUpdate, keptPlace, mapSourceOffset, sameTextLayout, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { paragraphKeys, withdrawPending } from "../../web/src/lib/prosemirror/paragraphs.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const bullet = `- The plot below shows the trend.
  #figure(
    image("figure.png", width: 50%),
    caption: [Trend over time.],
  )
- Next item.`;

const numbered = `+ First step.
  #figure(
    image("step.png"),
    caption: [Step one.],
  )
+ Second step.`;

const nested = `- Outer item.
  - Inner item with a plot.
    #figure(
      image("inner.png"),
      caption: [Inner caption.],
    )
  - Sibling item.`;

const labelled = `- Labelled plot.
  #figure(
    image("labelled.png", width: 40%),
    caption: [Labelled caption.],
    supplement: [Fig.],
  ) <trend>
- Next item.`;

// Assertions compare strings, numbers and booleans only: printing a ProseMirror node walks its schema.
const crlf = source => source.replaceAll("\n", "\r\n");

function parsed(source) {
  return schema.nodeFromJSON(parse(source, "typst"));
}

function names(node) {
  return node.content.content.map(child => child.type.name === "container" ? child.attrs.environment : child.type.name);
}

function figureList(doc) {
  const list = doc.content.content.find(node => node.attrs.environment === "typst-list-list");
  assert.ok(Boolean(list), "the document has one typst list container");
  return list;
}

const childTypes = doc => names(figureList(doc));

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

function figurePosition(doc) {
  let found = -1;
  doc.descendants((node, pos) => { if (found < 0 && node.type.name === "figure") found = pos; });
  assert.ok(found >= 0, "expected a figure");
  return found;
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
 * Edit in the order of editor.js: toDoc, dispatchTransaction, reconcileAfterCommit and finishComposition.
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
    if (plan.reason) { refused = plan.reason; return; }
    snapshots.advancePlainWordEdit({ source, plan, beforeDoc: committed.doc, afterDoc: state.doc, format: "typst", transactions });
    source = plan.source;
    committed = state;
    if (source === oldSource) snapshots.clear();
    pending = [];
    if (transactionChangesContextDefinition(transactions, "typst")) reconcile(oldSource, plan.changes, transactions);
  };
  const dispatch = transaction => {
    const old = state, applied = state.applyTransaction(transaction);
    state = applied.state;
    if (!applied.transactions.some(item => item.docChanged)) {
      if (!pending.length) committed = state;
      return;
    }
    keepPending(old, applied.transactions, state);
    const withdrawn = withdrawPending(committed, pending, applied.transactions, state);
    if (withdrawn) { pending = []; state = withdrawn.state; }
    pending.push(...(withdrawn ?? applied).transactions);
    if (transaction.getMeta("pendingParagraph")?.action !== "create") commit();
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
    caret(pos) { dispatch(state.tr.setSelection(TextSelection.create(state.doc, pos))); },
    caretText: () => `${state.selection.$from.parent.textContent}|${state.selection.$from.parentOffset}`,
    press(key) {
      const view = { get state() { return state; }, composing: false, dispatch };
      assert.equal(keys.props.handleKeyDown(view, { key }), true, `${key} is handled`);
    },
    type(text) {
      for (const key of text) {
        dispatch(state.tr.insertText(key));
        accepted();
      }
    },
    /** Delete before the caret, as the browser does inside a paragraph. */
    erase() { dispatch(state.tr.delete(state.selection.from - 1, state.selection.from)); accepted(); },
    /** Text from an input method: finishComposition plans it at once, with the Enter before it. */
    compose(text) {
      keepPending(state);
      let typed = [];
      for (const part of [text.slice(0, 1), text]) {
        const { from } = state.selection, length = typed.length ? 1 : 0;
        const applied = state.applyTransaction(state.tr.insertText(part, from - length, from));
        state = applied.state;
        typed.push(...applied.transactions);
      }
      const withdrawn = withdrawPending(committed, pending, typed, state);
      if (withdrawn) { pending = withdrawn.transactions; state = withdrawn.state; }
      else pending = [...pending, ...typed];
      commit();
      return accepted();
    },
    /** An edit of another block is saved, so nothing before it blocks the document. */
    elsewhere(needle) {
      const before = source;
      live.caret(textRange(state.doc, needle).to);
      live.type("!?");
      assert.equal(source, before.replace(needle, `${needle}!?`));
    },
    replace(needle, text) {
      const { from, to } = textRange(state.doc, needle);
      return live.apply(tr => text ? tr.insertText(text, from, to) : tr.delete(from, to));
    },
    typeAt(pos, text) {
      live.caret(pos);
      live.type(text);
      return source;
    },
    addAfter(needle, text) {
      live.caret(textRange(state.doc, needle).to);
      live.press("Enter");
      live.type(text);
    },
    joinBefore(needle) {
      live.caret(textRange(state.doc, needle).from);
      live.press("Backspace");
      return accepted();
    },
    deleteFigure() {
      const pos = figurePosition(state.doc);
      return live.apply(tr => tr.delete(pos, pos + state.doc.nodeAt(pos).nodeSize));
    },
    accepted,
  };
  return live;
}

const edit = (source, needle, text) => session(source).replace(needle, text);
const markers = doc => figureList(doc).content.content.map(child => child.attrs.listMarker ?? "");

test("a bullet item with a figure keeps prose and figure as separate children", () => {
  const doc = parsed(bullet);
  const list = figureList(doc);
  assert.deepEqual(childTypes(doc), ["paragraph", "figure", "paragraph"]);
  assert.equal(list.child(0).attrs.raw, "The plot below shows the trend.");
  const figure = list.child(1);
  assert.equal(figure.attrs.raw, `#figure(
    image("figure.png", width: 50%),
    caption: [Trend over time.],
  )`);
  assert.equal(figure.attrs.src, "figure.png");
  assert.equal(figure.textContent, "Trend over time.");
  assert.equal(list.child(2).attrs.raw, "Next item.");
  assert.equal(serialize(doc.toJSON(), "typst"), bullet);
});

test("an image with an absolute width is accepted in a list item", () => {
  const source = `- A
  #figure(
    image("a.png", width: 5cm),
    caption: [C],
  )
- B`;
  const doc = parsed(source);
  assert.deepEqual(names(doc), ["typst-list-list"]);
  assert.deepEqual(childTypes(doc), ["paragraph", "figure", "paragraph"]);
  assert.equal(figureList(doc).child(1).attrs.src, "a.png");
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.equal(edit(source, "C", "Caption"), source.replace("[C]", "[Caption]"));
});

test("the figure caption, the prose around it and sibling items are directly editable", () => {
  for (const source of [bullet, crlf(bullet)]) {
    const changed = edit(source, "Trend over time.", "Trend by year.");
    assert.equal(changed, source.replace("Trend over time.", "Trend by year."));
    assert.deepEqual(childTypes(parsed(changed)), ["paragraph", "figure", "paragraph"]);
    assert.equal(edit(source, "plot below", "plot above"), source.replace("plot below", "plot above"));
    assert.equal(edit(source, "Next item.", "Next entry."), source.replace("Next item.", "Next entry."));
  }
});

test("enum items with a figure keep their markers and editable captions", () => {
  const doc = parsed(numbered);
  assert.deepEqual(childTypes(doc), ["paragraph", "figure", "paragraph"]);
  const list = figureList(doc);
  assert.equal(list.child(0).attrs.listMarker, "1.");
  assert.equal(list.child(2).attrs.listMarker, "2.");
  assert.equal(serialize(doc.toJSON(), "typst"), numbered);
  assert.equal(edit(numbered, "Step one.", "Step 1."), numbered.replace("Step one.", "Step 1."));
  assert.equal(edit(numbered, "Second step.", "Final step."), numbered.replace("Second step.", "Final step."));
});

test("a nested item with a figure keeps the parent and sibling items editable", () => {
  const doc = parsed(nested);
  assert.deepEqual(childTypes(doc), ["paragraph", "paragraph", "figure", "paragraph"]);
  assert.equal(serialize(doc.toJSON(), "typst"), nested);
  assert.equal(edit(nested, "Inner caption.", "Inner note."), nested.replace("Inner caption.", "Inner note."));
  assert.equal(edit(nested, "Inner item with a plot.", "Inner item with a chart."), nested.replace("Inner item with a plot.", "Inner item with a chart."));
  assert.equal(edit(nested, "Sibling item.", "Other item."), nested.replace("Sibling item.", "Other item."));
  assert.equal(edit(nested, "Outer item.", "Outer point."), nested.replace("Outer item.", "Outer point."));
});

test("the label, the other figure arguments and the item indentation stay byte-exact", () => {
  const doc = parsed(labelled);
  assert.equal(figureList(doc).child(1).attrs.label, "trend");
  assert.equal(serialize(doc.toJSON(), "typst"), labelled);
  assert.equal(edit(labelled, "Labelled caption.", "Edited caption."), labelled.replace("Labelled caption.", "Edited caption."));
  assert.equal(edit(labelled, "Labelled plot.", "Edited plot."), labelled.replace("Labelled plot.", "Edited plot."));
});

test("a list after a heading and a blank line joins its figure too", () => {
  const source = `= Title\n\n${bullet}\n\nAfter the list.`;
  const doc = parsed(source);
  assert.deepEqual(names(doc), ["heading", "typst-list-list", "paragraph"]);
  assert.deepEqual(childTypes(doc), ["paragraph", "figure", "paragraph"]);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.equal(edit(source, "Trend over time.", "Trend by year."), source.replace("Trend over time.", "Trend by year."));
});

test("a figure the list cannot hold keeps its own block between two lists", () => {
  const around = (figure, marker = "-") => `${marker} Before.\n  ${figure}\n${marker} After.`;
  const cases = [
    [around(`#figure(\n    image("a.png", alt: "A plot"),\n    caption: [Shown.],\n  )`), ["bullet_list", "figure", "bullet_list"]],
    [around(`#figure(\n    image("a.png", height: 3cm),\n    caption: [Shown.],\n  )`), ["bullet_list", "figure", "bullet_list"]],
    [around(`#figure(\n    image("a.png", width: calc.min(50%, 40pt)),\n    caption: [Shown.],\n  )`), ["bullet_list", "figure", "bullet_list"]],
    [around(`#figure(\n    image("a.png", height: 3cm),\n    caption: [Shown.],\n  )`, "+"), ["ordered_list", "figure", "ordered_list"]],
    [around(`#figure(\n    table(columns: 2, [a], [b], [c], [d]),\n    caption: [Shown.],\n  )`), ["bullet_list", "figure", "bullet_list"]],
    [`/ Term: Before.\n  #figure(\n    image("a.png"),\n    caption: [Shown.],\n  )\n/ Other: After.`, ["typst-list-terms", "figure", "typst-list-terms"]],
  ];
  for (const [source, expected] of cases) {
    for (const native of [source, crlf(source)]) {
      const doc = parsed(native);
      assert.deepEqual(names(doc), expected, native);
      assert.equal(serialize(doc.toJSON(), "typst"), native);
      for (const needle of ["Before.", "Shown.", "After."]) {
        assert.equal(edit(native, needle, "Edited."), native.replace(needle, "Edited."));
      }
    }
  }
  // Without a literal caption the figure still shows its image.
  const variable = around(`#figure(\n    image("a.png"),\n    caption: title,\n  )`);
  const doc = parsed(variable);
  assert.deepEqual(names(doc), ["bullet_list", "figure", "bullet_list"]);
  assert.equal(doc.child(1).attrs.src, "a.png");
  assert.equal(serialize(doc.toJSON(), "typst"), variable);
});

test("an unterminated figure stays source after its list", () => {
  const source = `- Text before.
  #figure(
    image("figure.png"),
    caption: [Open caption.],
- Next item.`;
  const doc = parsed(source);
  assert.deepEqual(names(doc), ["bullet_list", "raw_block"]);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});

test("joining stops at a rejected figure and at a list of another kind", () => {
  const good = `- A\n  #figure(image("a.png"), caption: [One.])\n- B\n`;
  const rejected = `${good}  #figure(image("b.png", alt: "b"), caption: [Two.])\n- C`;
  assert.deepEqual(names(parsed(rejected)), ["typst-list-list", "figure", "bullet_list"]);
  assert.deepEqual(childTypes(parsed(rejected)), ["paragraph", "figure", "paragraph"]);
  assert.equal(edit(rejected, "Two.", "Second."), rejected.replace("Two.", "Second."));
  const mixed = `- A\n  #figure(image("a.png"), caption: [One.])\n+ B`;
  assert.deepEqual(names(parsed(mixed)), ["typst-list-list", "ordered_list"]);
  assert.equal(edit(mixed, "B", "Bee"), mixed.replace("+ B", "+ Bee"));
});

test("a line comment inside the figure is hidden and survives a caption edit", () => {
  const source = `- Text before.
  #figure(
    image("figure.png"), // a note
    caption: [Commented.],
  )
- Next item.`;
  const doc = parsed(source);
  assert.deepEqual(names(doc), ["typst-list-list"]);
  assert.deepEqual(childTypes(doc), ["paragraph", "figure", "paragraph"]);
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  assert.equal(edit(source, "Commented.", "Noted."), source.replace("Commented.", "Noted."));
});

test("a caption can be cleared and typed again in one document", () => {
  for (const source of [bullet, numbered, nested, labelled, crlf(bullet)]) {
    const caption = parsed(source).nodeAt(figurePosition(parsed(source))).textContent;
    const live = session(source);
    const empty = source.replace(`[${caption}]`, "[]");
    assert.equal(live.replace(caption, ""), empty);
    assert.deepEqual(childTypes(parsed(empty)), childTypes(parsed(source)));
    const pos = figurePosition(live.doc()) + 2;
    assert.equal(live.typeAt(pos, "N"), source.replace(`[${caption}]`, "[N]"));
    assert.equal(live.typeAt(pos + 1, "ew]"), source.replace(`[${caption}]`, "[New\\]]"));
  }
});

test("an empty item beside a figure accepts text on its own line", () => {
  const source = `${bullet}\n- \n- Last item.`;
  const live = session(source);
  assert.deepEqual(childTypes(live.doc()), ["paragraph", "figure", "paragraph", "paragraph", "paragraph"]);
  const pos = textRange(live.doc(), "Next item.").to + 2;
  assert.equal(live.typeAt(pos, "Typed."), source.replace("\n- \n", "\n- Typed.\n"));
});

test("Enter at the end of an item writes one new marker line before or after the figure", () => {
  const cases = [
    [bullet, "shows the trend.", "\n- Added item."],
    [bullet, "Next item.", "\n- Added item."],
    [numbered, "First step.", "\n+ Added item."],
    [numbered, "Second step.", "\n+ Added item."],
    [nested, "Outer item.", "\n- Added item."],
    [nested, "Inner item with a plot.", "\n  - Added item."],
    [nested, "Sibling item.", "\n  - Added item."],
    [labelled, "Labelled plot.", "\n- Added item."],
  ];
  for (const [source, needle, added] of cases) {
    for (const [native, line] of [[source, added], [crlf(source), crlf(added)]]) {
      const live = session(native);
      const expected = native.replace(needle, needle + line);
      live.addAfter(needle, "Added item.");
      assert.equal(live.accepted(), expected);
      assert.equal(live.caretText(), "Added item.|11", "the caret stays after the typed text");
      assert.deepEqual(childTypes(parsed(expected)), childTypes(live.doc()));
      // The live document keeps working after the split.
      assert.equal(live.replace("Added item.", "Kept item."), expected.replace("Added item.", "Kept item."));
      const caption = live.doc().nodeAt(figurePosition(live.doc())).textContent;
      assert.equal(live.replace(caption, "Changed."), expected.replace("Added item.", "Kept item.").replace(caption, "Changed."));
    }
  }
});

test("Enter inside an item gives both halves a marker", () => {
  const cases = [
    [bullet, "below", "- The plot below shows", "- The plot\n- below shows"],
    [bullet, "item.", "- Next item.", "- Next\n- item."],
    [numbered, "step.", "+ First step.", "+ First\n+ step."],
    [nested, "with", "  - Inner item with a plot.", "  - Inner item\n  - with a plot."],
  ];
  for (const [source, needle, item, halves] of cases) {
    for (const [native, expected] of [[source, source.replace(item, halves)], [crlf(source), crlf(source.replace(item, halves))]]) {
      const live = session(native);
      live.caret(textRange(live.doc(), needle).from);
      live.press("Enter");
      assert.equal(live.accepted(), expected);
    }
  }
});

test("equal text in a parent and a nested item splits at its own level", () => {
  const live = session(`- Same text\n  - Same text\n    #figure(image("a.png"), caption: [One.])`);
  live.caret(textRange(live.doc(), "text").from);
  live.press("Enter");
  assert.equal(live.accepted(), `- Same\n- text\n  - Same text\n    #figure(image("a.png"), caption: [One.])`);
});

test("a list numbered by hand takes a row at its end, and other keys that would renumber it do nothing", () => {
  for (const figure of ["", `  #figure(image("a.png"), caption: [One.])\n`]) {
    const source = `1. First.\n${figure}2. Second.\n\nAfter.`;
    for (const native of [source, crlf(source)]) {
      const line = native.includes("\r\n") ? "\r\n" : "\n";
      const live = session(native);
      live.addAfter("Second.", "Third one");
      live.press("Enter");
      live.type("Last");
      const longer = native.replace("Second.", `Second.${line}3. Third one${line}4. Last`);
      assert.equal(live.accepted(), longer);
      live.elsewhere("After.");
      live.elsewhere("First.");

      const still = session(native);
      for (const [needle, edge, key] of [["First.", "to", "Enter"], ["First.", "from", "Enter"], ["rst.", "from", "Enter"], ["Second.", "from", "Enter"]]) {
        still.caret(textRange(still.doc(), needle)[edge]);
        still.press(key);
      }
      assert.equal(still.accepted(), native);
      still.elsewhere("First.");
      still.elsewhere("After.");
    }
  }
  const split = session("1. First.\n2. Second one.\n\nAfter.");
  split.caret(textRange(split.doc(), "one.").from);
  split.press("Enter");
  assert.equal(split.accepted(), "1. First.\n2. Second\n3. one.\n\nAfter.");
  assert.equal(split.joinBefore("one."), "1. First.\n2. Second one.\n\nAfter.");
  split.elsewhere("After.");
  const middle = session("1. First.\n2. Second.\n3. Third.\n\nAfter.");
  assert.equal(middle.joinBefore("Second."), "1. First.\n2. Second.\n3. Third.\n\nAfter.");
  middle.elsewhere("After.");
});

const lists = [
  ["nested", "- Alpha\n  - Omega", "\n  - "],
  ["nested numbered", "+ Alpha\n  + Omega", "\n  + "],
  ["hand-numbered", "1. Alpha\n2. Omega", "\n3. "],
  ["with a figure", `- Alpha\n  #figure(image("a.png"), caption: [One.])\n- Omega`, "\n- "],
];
for (const [name, list, marker] of lists) for (const end of ["\n\nAfter.", "\n\nAfter.\n"]) for (const convert of [value => value, crlf]) {
  const open = () => {
    const live = session(convert(list + end));
    live.caret(textRange(live.doc(), "Omega").to);
    live.press("Enter");
    return live;
  };
  const saves = (live, rows) => {
    assert.equal(live.accepted(), convert(list + rows.map(row => marker.replace("3", String(3 + rows.indexOf(row))) + row).join("") + end));
    live.elsewhere("After.");
    live.elsewhere("Alpha");
  };
  test(`a new row of a ${name} list is typed key by key, ${JSON.stringify(convert(end))}`, () => {
    let live = open();
    live.type("two words ");
    assert.equal(live.caretText(), "two words |10");
    saves(live, ["two words "]);

    live = open();
    live.type("T");
    live.erase();
    saves(live, [""]);
    live = open();
    live.type("T");
    live.erase();
    live.type("New");
    saves(live, ["New"]);

    for (const [typed, native] of [["5*", "5\\*"], ["a #b", "a \\#b"], ["- x", "\\- x"], ["1. x", "1\\. x"]]) {
      live = open();
      live.type(typed);
      live.press("Enter");
      live.type("x y");
      saves(live, [native, "x y"]);
    }

    // A space at the start of a row belongs to its marker in the source.
    live = open();
    live.type("T");
    live.erase();
    live.type(" New");
    assert.equal(live.accepted().replace(/[ \t]+New[ \t]*/, " New"), convert(list + marker + "New" + end));
    live.elsewhere("After.");
    live = open();
    live.type("two words");
    live.replace("two", "");
    live.elsewhere("After.");
    live.elsewhere("words");

    live = open();
    live.compose("\u00e9");
    live.type("t");
    live.press("Enter");
    live.compose("\u4eee\u540d");
    saves(live, ["\u00e9t", "\u4eee\u540d"]);

    live = open();
    live.elsewhere("After.");
    assert.equal(live.accepted(), convert(list + end.replace("After.", "After.!?")), "the untouched row goes");
    live.elsewhere("Omega");
  });
}

test("a space typed first in a new row between two others leaves the caret in that row", () => {
  for (const convert of [value => value, crlf]) {
    const live = session(convert("- Alpha\n  - Omega\n\nAfter."));
    live.addAfter("Alpha", " New");
    assert.equal(live.accepted(), convert("- Alpha\n-  New\n  - Omega\n\nAfter."));
    live.elsewhere("After.");
  }
});

test("Enter does nothing inside a row that the source cannot split", () => {
  for (const source of ["/ Alpha beta: one\n/ X: two\n\nAfter.", "#enum([Alpha beta], [Two])\n\nAfter.", "#list([Alpha beta], [Two])\n\nAfter."]) {
    const live = session(source);
    live.caret(textRange(live.doc(), "beta").from);
    live.press("Enter");
    assert.equal(live.accepted(), source);
    live.elsewhere("After.");
    live.elsewhere("beta");
  }
});

test("spaces at the end of a list stay in its last row", () => {
  for (const source of ["- a\n  - b  \n\nAfter.", "1. a\n2. b \t", "/ T: a\n/ U: b \n", "- a\n  - ", "- a\n  continued \r\n"]) {
    const doc = parsed(source);
    assert.equal(serialize(doc.toJSON(), "typst"), source);
    const list = doc.child(0), { raw, listRanges } = list.attrs;
    assert.equal(list.lastChild.attrs.raw, raw.slice(listRanges.at(-1).from).replace(/[\r\n]+$/, ""));
    assert.equal(list.lastChild.textContent, list.lastChild.attrs.raw);
  }
  assert.deepEqual(childTypes(parsed("- a\n  $ x $ \n")), ["paragraph", "math_display"]);
});

test("a new row renumbers the list", () => {
  const live = session(numbered);
  live.addAfter("First step.", "Added step.");
  assert.equal(live.accepted(), numbered.replace("+ First step.", "+ First step.\n+ Added step."));
  assert.deepEqual(markers(live.doc()), ["1.", "2.", "", "3."]);
  assert.equal(live.caretText(), "Added step.|11");
});

test("a figure whose caption was edited can be deleted without undoing the edit of its item", () => {
  for (const source of [bullet, crlf(bullet)]) {
    const line = source.includes("\r\n") ? "\r\n" : "\n";
    const live = session(source);
    live.replace("plot below", "plot above");
    live.replace("Trend over time.", "Trend by year.");
    assert.equal(live.deleteFigure(), `- The plot above shows the trend.${line}- Next item.`);
  }
  const last = `- First.\n- Second.\n  #figure(\n    image("a.png"),\n    caption: [One.],\n  )`;
  const live = session(last);
  live.replace("One.", "Two.");
  assert.equal(live.deleteFigure(), "- First.\n- Second.");
});

test("joining two items after typing keeps the typing and the figure", () => {
  const source = `- First\n- Second\n  #figure(\n    image("a.png"),\n    caption: [One.],\n  )\n- Third`;
  for (const native of [source, crlf(source)]) {
    const live = session(native);
    live.replace("First", "Opening");
    assert.equal(live.joinBefore("Second"), native.replace(/- First\r?\n- Second/, "- Opening Second"));
    assert.deepEqual(childTypes(live.doc()), ["paragraph", "figure", "paragraph"]);
    assert.equal(live.replace("Third", "Last"), native.replace(/- First\r?\n- Second/, "- Opening Second").replace("Third", "Last"));
  }
});

test("a row added and another joined keep every marker and the figure in its item", () => {
  const source = `- First\n- Second\n  #figure(\n    image("a.png"),\n    caption: [One.],\n  )\n- Third`;
  for (const native of [source, crlf(source)]) {
    const line = native.includes("\r\n") ? "\r\n" : "\n";
    const live = session(native);
    live.addAfter("Third", "Fourth");
    assert.equal(live.accepted(), `${native}${line}- Fourth`);
    assert.equal(live.joinBefore("Second"), `${native.replace(/- First\r?\n- Second/, "- First Second")}${line}- Fourth`);
    assert.deepEqual(childTypes(live.doc()), ["paragraph", "figure", "paragraph", "paragraph"]);
  }
});

test("rows are matched by their source, not their count, and an unknown row throws", () => {
  const source = `- First\n- Second\n  #figure(image("a.png"), caption: [One.])\n- Third`;
  const list = parse(source, "typst").content[0];
  const [first, , figure, third] = list.content;
  const row = text => ({ type: "paragraph", attrs: { raw: null }, content: [{ type: "text", text }] });
  const written = content => serialize({ type: "doc", attrs: {}, content: [{ ...list, content }] }, "typst");
  const joined = { ...first, content: [{ type: "text", text: "First Second" }] };
  assert.equal(written([joined, figure, third, row("Fourth")]),
    `- First Second\n  #figure(image("a.png"), caption: [One.])\n- Third\n- Fourth`);
  assert.throws(() => written([row("Unknown"), figure, third]), /Typst list rows/);
  assert.equal(written(list.content), source);
});

test("deleting one of two rows with equal text keeps the other row's marker", () => {
  const source = `- r\n- a\n+ a\n  #figure(image("a.png"), caption: [One.])`;
  const live = session(source);
  assert.deepEqual(childTypes(live.doc()), ["paragraph", "paragraph", "paragraph", "figure"]);
  const { from, to } = textRange(live.doc(), "a");
  assert.equal(live.apply(tr => tr.delete(from - 1, to + 1)), `- r\n+ a\n  #figure(image("a.png"), caption: [One.])`);
});

test("a second Enter on an empty last row starts a paragraph after the list", () => {
  for (const source of [bullet, numbered, crlf(bullet), `${bullet}\n\nAfter.`]) {
    const line = source.includes("\r\n") ? "\r\n" : "\n";
    const last = source.includes("Second step.") ? "Second step." : "Next item.";
    const live = session(source);
    live.caret(textRange(live.doc(), last).to);
    live.press("Enter");
    live.press("Enter");
    live.type("Outside.");
    assert.equal(live.accepted(), source.replace(last, `${last}${line}${line}Outside.`));
    assert.equal(names(live.doc())[1], "paragraph");
    assert.equal(live.caretText(), "Outside.|8");
    live.elsewhere(last);
  }
});

test("Enter at the start of an item adds a row above it at the same level", () => {
  for (const [source, needle, prefix, other] of [
    [bullet, "The plot below", "- ", "Next item."], [bullet, "Next item.", "- ", "shows the trend."], [numbered, "Second step.", "+ ", "First step."],
    [nested, "Outer item.", "- ", "Sibling item."], [nested, "Inner item", "  - ", "Sibling item."], [nested, "Sibling item.", "  - ", "Outer item."],
  ]) {
    for (const [native, line] of [[source, "\n"], [crlf(source), "\r\n"]]) {
      const live = session(native);
      live.caret(textRange(live.doc(), needle).from);
      live.press("Enter");
      live.type("New.");
      assert.equal(live.accepted(), native.replace(prefix + needle, `${prefix}New.${line}${prefix}${needle}`));
      assert.equal(live.caretText(), "New.|4");
      live.elsewhere(other);
    }
  }
});

test("a special character or marker typed in a row is escaped, and the row's own marker is not", () => {
  for (const [typed, native] of [["*", "\\*"], ["#", "\\#"], ["-", "\\-"], ["- x", "\\- x"], ["1. x", "1\\. x"]]) {
    const live = session(bullet);
    live.addAfter("Next item.", typed);
    assert.equal(live.accepted(), `${bullet}\n- ${native}`);
    live.type("z");
    assert.equal(live.accepted(), `${bullet}\n- ${native}z`);
    live.elsewhere("shows the trend.");
    const outside = session(bullet);
    outside.caret(textRange(outside.doc(), "Next item.").to);
    outside.press("Enter");
    outside.press("Enter");
    outside.type(typed);
    assert.equal(outside.accepted(), `${bullet}\n\n${native}`);
    outside.elsewhere("shows the trend.");
  }
  const live = session(bullet);
  const { from } = textRange(live.doc(), "Next item.");
  assert.equal(live.typeAt(from, "-"), bullet.replace("- Next", "- -Next"));
  assert.equal(live.typeAt(from + 1, " "), bullet.replace("- Next", "- \\- Next"));
});

test("an empty new row goes with the next edit elsewhere, which is saved", () => {
  for (const needle of ["shows the trend.", "Next item."]) {
    const live = session(`${bullet}\n\nAfter.`);
    live.caret(textRange(live.doc(), needle).to);
    live.press("Enter");
    live.caret(textRange(live.doc(), "After.").to);
    assert.equal(live.accepted(), `${bullet}\n\nAfter.`);
    live.type("*");
    assert.deepEqual(childTypes(live.doc()), ["paragraph", "figure", "paragraph"]);
    assert.equal(live.accepted(), `${bullet}\n\nAfter.\\*`);
    assert.deepEqual(names(live.doc()), ["typst-list-list", "paragraph"]);
  }
});

test("a blank paragraph after the list stays through an edit elsewhere and takes text later", () => {
  const live = session(`${bullet}\n\nAfter.`);
  live.caret(textRange(live.doc(), "Next item.").to);
  live.press("Enter");
  live.press("Enter");
  live.caret(textRange(live.doc(), "After.").to);
  live.type("X");
  assert.equal(live.accepted(), `${bullet}\n\nAfter.X`);
  assert.deepEqual(names(live.doc()), ["typst-list-list", "paragraph", "paragraph"]);
  live.caret(live.doc().child(0).nodeSize + 1);
  live.type("Outside.");
  assert.equal(live.accepted(), `${bullet}\nOutside.\n\nAfter.X`);
  // The list still takes a new row beside that paragraph.
  live.addAfter("Next item.", "Added.");
  assert.equal(live.accepted(), `${bullet}\n- Added.\nOutside.\n\nAfter.X`);
});

test("the last item after a figure can be cleared and typed again", () => {
  for (const source of [bullet, crlf(bullet), `${bullet}\n`]) {
    const live = session(source);
    const { from } = textRange(live.doc(), "Next item.");
    const empty = live.replace("Next item.", "");
    assert.equal(empty, source.replace("Next item.", ""));
    assert.deepEqual(childTypes(parsed(empty)), ["paragraph", "figure", "paragraph"]);
    assert.equal(live.typeAt(from, "B"), source.replace("Next item.", "B"));
  }
});

test("significance stars in a nested caption survive edits around them", () => {
  const source = bullet.replace("Trend over time.", "Effect#super[\\*\\*] by year.");
  assert.deepEqual(childTypes(parsed(source)), ["paragraph", "figure", "paragraph"]);
  assert.equal(edit(source, "Effect", "Result"), source.replace("Effect", "Result"));
  assert.equal(edit(source, "by year", "by month"), source.replace("by year", "by month"));
});

test("a nested figure's exact source range is found for its source dialog", () => {
  for (const source of [bullet, numbered, nested, labelled, crlf(bullet)]) {
    const snapshot = value => ({ doc: parsed(value), map: createPositionMap(parsed(value), value, "typst") });
    const current = snapshot(source);
    const pos = figurePosition(current.doc);
    const owner = nestedFigureOwner(current, source, pos);
    assert.ok(Boolean(owner), "the nested figure has a source range");
    assert.equal(source.slice(owner.start, owner.end), current.doc.nodeAt(pos).attrs.raw);
    assert.equal(owner.start, source.indexOf("#figure("));

    // Applying the dialog replaces exactly that range.
    const caption = current.doc.nodeAt(pos).textContent;
    const nextSource = source.replace(caption, "From the dialog.");
    const next = nestedFigureOwner(snapshot(nextSource), nextSource, pos);
    assert.ok(Boolean(next), "the edited figure is still found");
    assert.equal(next.start, owner.start);
    assert.equal(session(source).apply(tr => tr.replaceWith(pos, owner.to, next.node)), nextSource);
  }
  const top = `#figure(image("a.png"), caption: [Top.])`;
  assert.equal(nestedFigureOwner({ doc: parsed(top), map: createPositionMap(parsed(top), top, "typst") }, top, 0) === null, true);
});

test("the source dialog recognises a figure that leaves or rejoins its list", () => {
  const snapshot = value => ({ doc: parsed(value), map: createPositionMap(parsed(value), value, "typst") });
  const range = value => {
    const start = value.indexOf("#figure(");
    return [start, value.indexOf("\n  )", start) + 4];
  };
  const apart = bullet.replace("width: 50%", "height: 3cm");
  assert.deepEqual(names(parsed(apart)), ["bullet_list", "figure", "bullet_list"]);
  assert.equal(hasFigureAt(snapshot(apart), apart, ...range(apart)), true);
  assert.equal(hasFigureAt(snapshot(bullet), bullet, ...range(bullet)), true);
  const [start, end] = range(bullet);
  assert.equal(hasFigureAt(snapshot(bullet), bullet, start, end - 2), false);
});

test("a nested LaTeX figure is left to its container's source dialog", () => {
  const source = String.raw`\documentclass{beamer}
\begin{document}
\begin{frame}{Plot}
\begin{figure}
\includegraphics{a.png}
\caption{Shown.}
\end{figure}
\end{frame}
\end{document}`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const pos = figurePosition(doc);
  assert.ok(doc.resolve(pos).depth > 0, "the figure is nested");
  assert.equal(nestedFigureOwner({ doc, map: createPositionMap(doc, source, "latex") }, source, pos) === null, true);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
});
