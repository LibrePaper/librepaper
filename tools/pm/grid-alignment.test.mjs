import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { Mapping } from "prosemirror-transform";
import { applyProjectionUpdate, mapSourceOffset, sameTextLayout, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";
import { exposeCommittedTableSpaces } from "../../web/src/lib/prosemirror/table-spaces.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = (source, format) => schema.nodeFromJSON(parse(source, format));

/** The editor's state, with the steps of its dispatchTransaction that a table cell needs. */
class Session {
  constructor(source, format) {
    Object.assign(this, { source, format, committed: null });
    this.snapshots = createSnapshotCache({
      parse: value => {
        const json = parse(value, format);
        if (value === this.source && this.committed) exposeCommittedTableSpaces(json, this.committed.doc);
        return schema.nodeFromJSON(json);
      },
      map: (doc, value) => createPositionMap(doc, value, format),
    });
    this.state = this.committed = EditorState.create({ schema, doc: this.snapshots.get(source).doc });
  }
  /** Plan one transaction. A refused one changes nothing. Returns whether it was accepted. */
  dispatch(transaction, transactions = [transaction]) {
    const { source, format, committed } = this, after = transactions.reduce((state, tr) => state.apply(tr), this.state);
    const { map } = this.snapshots.get(source);
    const plan = planTransaction({ before: committed, after, source, format, map, transactions });
    if (plan.reason) return false;
    this.snapshots.advancePlainWordEdit({ source, plan, beforeDoc: committed.doc, afterDoc: after.doc, format, transactions });
    this.source = plan.source;
    this.state = this.committed = after;
    if (plan.source === source) this.snapshots.clear();
    // The editor shows the fresh parse after an edit that can read back differently.
    if (transactionChangesContextDefinition(transactions, format)) {
      const fresh = this.snapshots.get(this.source), tr = applyProjectionUpdate(after.tr, fresh.doc);
      // The caret goes through the source, as in reconcileAfterCommit.
      const inverse = new Mapping(transactions.flatMap(item => item.mapping.maps)).invert();
      const offset = map.toSource(inverse.map(after.selection.head, 1), 1);
      const caret = fresh.map.toVisual(mapSourceOffset(offset, plan.changes, 1), 1);
      if (caret != null) tr.setSelection(TextSelection.create(tr.doc, caret));
      this.state = this.committed = after.apply(tr);
    }
    return true;
  }
  find(text) {
    let from = null;
    this.state.doc.descendants((node, pos) => {
      if (from == null && node.isText && node.text.includes(text)) from = pos + node.text.indexOf(text);
    });
    assert.notEqual(from, null, `missing ${text}`);
    return from;
  }
  /** Replace `text`, or type after it when `at` is its length. */
  replace(text, insert, at = 0) {
    const from = this.find(text);
    return this.dispatch(this.state.tr.insertText(insert, from + at, from + text.length));
  }
  after(text, insert) { return this.replace(text, insert, text.length); }
  expect(source, label) {
    const fresh = docFor(source, this.format);
    assert.equal(this.source, source, label);
    assert.equal(sameTextLayout(this.state.doc, fresh), true, `${label}: positions`);
    assert.equal(alignments(this.state.doc), alignments(fresh), `${label}: alignments`);
    assert.equal(serialize(fresh.toJSON(), this.format), source, `${label}: round trip`);
  }
}

const cellsOf = doc => {
  const rows = [];
  doc.descendants(node => {
    if (node.type.name === "table_row") rows.push(Array.from({ length: node.childCount }, (_, index) => node.child(index)));
  });
  return rows;
};
const alignments = doc => cellsOf(doc).map(row => row.map(cell => cell.attrs.alignment || "none").join(" ")).join("\n");

const BORDER = "+----------------+----------------+";
const RULE = "+:===============+===============:+";
const row = (left, right) => `| ${left.padEnd(15)}| ${right.padEnd(15)}|`;
const grid = ({ left = "Left", right = "Right", a = "a", b = "b" } = {}) =>
  [BORDER, row(left, right), RULE, row(a, b), BORDER].join("\n");
const page = table => `Before stays.\n\n${table}\n\nAfter stays.\n`;

const tables = {
  "left and right": [grid(), "left right\nleft right"],
  "center and none": [grid().replace(RULE, "+:==============:+================+"), "center none\ncenter none"],
  "a footer and a closing border with other colons": [
    [BORDER, row("Fruit", "Price"), RULE, row("Pear", "2"), BORDER, row("Fig", "3"),
      "+===============:+:===============+", row("Sum", "5"), "+:==============:+================+"].join("\n"),
    "left right\nleft right\nleft right\nleft right"],
  "no header": [
    ["+---------------:+:--------------:+", row("a", "b"), BORDER, row("c", "d"), BORDER].join("\n"), "right center\nright center"],
  "a header border that overrides the first one": [
    ["+:---------------+---------------:+", row("Left", "Right"), "+================+================+", row("a", "b"), BORDER].join("\n"),
    "none none\nnone none"],
  "a cell of two lines": [
    [BORDER, row("Left", "Right"), RULE, row("a", "first"), row("", "second"), BORDER].join("\n"), "left right\nleft right"],
  "spans": [
    ["+---------------------+----------+",
      "| Property            | Earth    |",
      "+:============+======:+:========:+",
      "|             | min   | -89.2 °C |",
      "| Temperature +-------+----------+",
      "| 1961-1990   | mean  | 14 °C    |",
      "|             +-------+----------+",
      "|             | max   | 56.7 °C  |",
      "+-------------+-------+----------+"].join("\n"),
    "left center\nleft right center\nright center\nright center"],
  "a span and no header": [
    ["+:------+------:+", "| a     | b     |", "+-------+-------+", "| wide cell     |", "+---------------+"].join("\n"),
    "left right\nleft"],
  "text wider than one column for each character": [grid({ a: "漢字" }), "left right\nleft right"],
};

for (const format of ["markdown", "quarto"]) {
  for (const [name, [table, expected]] of Object.entries(tables)) {
    test(`${format}: each cell has the alignment of its column, with ${name}`, () => {
      for (const source of [page(table), page(table).replaceAll("\n", "\r\n"), `Before stays.\n\n${table}`]) {
        const doc = docFor(source, format);
        assert.equal(alignments(doc), expected);
        assert.equal(serialize(doc.toJSON(), format), source);
      }
    });
  }

  test(`${format}: the view gets the alignment and the header`, () => {
    const shown = source => cellsOf(docFor(source, format)).flat().map(cell => {
      const [tag, attrs] = nodeSpecs.table_cell.toDOM(cell);
      return `${tag} ${attrs["data-align"]}`;
    }).join(", ");
    assert.equal(shown(page(grid())), "th left, th right, td left, td right");
    assert.equal(shown(page(tables["no header"][0])), "td right, td center, td right, td center");
    assert.equal(shown(page(tables["a span and no header"][0])), "td left, td right, td left");
  });

  test(`${format}: colons that Pandoc does not read leave the text as it is`, () => {
    const lines = grid().split("\n"), at = (index, line) => lines.with(index, line).join("\n");
    for (const table of [
      [BORDER, row("Left", "Right"), RULE, row("a", "b"), "+:---------------+---------------:+", row("c", "d"), BORDER].join("\n"),
      at(4, "+:---------------+---------------:+"),
      at(0, RULE),
      at(2, "+=======:========+================+"),
      at(2, "+:==============+================:+"),
      at(2, "+:===============================:+"),
      at(2, "+:===============+----------------+"),
      "+: no table",
      "+:=+",
      "+:--+--:+",
      "+:--+--:+\nand prose",
    ]) {
      const source = page(table), doc = docFor(source, format);
      assert.equal(cellsOf(doc).length, 0, table);
      assert.equal(serialize(doc.toJSON(), format), source, table);
      const session = new Session(source, format);
      assert.equal(session.after("After", "x"), true, table);
      assert.equal(session.source, source.replace("After", "Afterx"), table);
    }
  });

  test(`${format}: a replaced cell keeps the colons and the widths`, () => {
    for (const [text, cells] of [["Left", { left: "Zebra" }], ["Right", { right: "Zebra" }]]) {
      const session = new Session(page(grid()), format);
      assert.equal(session.replace(text, "Zebra"), true, text);
      session.expect(page(grid(cells)), text);
    }
    for (const [name, cells] of [["a", { a: "Zebra" }], ["b", { b: "Zebra" }]]) {
      const session = new Session(page(grid({ a: "qa", b: "qb" })), format);
      assert.equal(session.replace(`q${name}`, "Zebra"), true, name);
      session.expect(page(grid({ a: "qa", b: "qb", ...cells })), name);
    }
    const session = new Session(page(grid()), format);
    assert.equal(session.replace("Left", "xft", 2), true);
    session.expect(page(grid({ left: "Lexft" })), "a letter inside");
  });

  test(`${format}: typing key by key fills a cell and then stops`, () => {
    for (const ending of ["\n", "\r\n"]) {
      const source = cells => page(grid(cells)).replaceAll("\n", ending);
      const session = new Session(source(), format);
      let text = "Right";
      for (const letter of "abcdefghi") {
        assert.equal(session.after(text, letter), true, text);
        text += letter;
        session.expect(source({ right: text }), text);
        const caret = session.find(text) + text.length, map = createPositionMap(docFor(session.source, format), session.source, format);
        assert.equal(map.toSource(caret, 1), session.source.indexOf(text) + text.length, `${text}: caret`);
      }
      assert.equal(text.length, 14);
      assert.equal(session.after(text, "j"), false, "one space stays before the border");
      session.expect(source({ right: text }), "full");
      assert.equal(session.after("After", "x"), true);
      session.expect(source({ right: text }).replace("After", "Afterx"), "an edit elsewhere");
    }
  });

  test(`${format}: deletion, an emptied cell and undo`, () => {
    const session = new Session(page(grid()), format);
    assert.equal(session.replace("Right", "", 3), true);
    session.expect(page(grid({ right: "Rig" })), "deletion");
    const from = session.find("Left"), removed = session.state.tr.delete(from, from + 4);
    assert.equal(session.dispatch(removed), true);
    session.expect(page(grid({ left: "", right: "Rig" })), "emptied");
    assert.equal(session.dispatch(session.state.tr.insertText("Q", from)), true);
    session.expect(page(grid({ left: "Q", right: "Rig" })), "typed again");

    const undone = new Session(page(grid()), format), at = undone.find("Left") + 4, typed = undone.state.tr.insertText("x", at);
    assert.equal(undone.dispatch(typed), true);
    undone.expect(page(grid({ left: "Leftx" })), "typed");
    assert.equal(undone.dispatch(undone.state.tr.step(typed.steps[0].invert(typed.docs[0]))), true);
    undone.expect(page(grid()), "undone");
  });

  test(`${format}: the second line of a cell and a spanned cell are edited in place`, () => {
    for (const [name, text, padded] of [["a cell of two lines", "second", "second "], ["spans", "mean", "mean "], ["spans", "Property", "Property "]]) {
      const source = page(tables[name][0]), session = new Session(source, format);
      assert.equal(session.after(text, "x"), true, text);
      session.expect(source.replace(padded, `${text}x`), text);
    }
  });

  test(`${format}: a table at the end of the file without a line end`, () => {
    const source = cells => `Before stays.\n\n${grid(cells)}`;
    const session = new Session(source(), format);
    assert.equal(session.after("Right", "x"), true);
    session.expect(source({ right: "Rightx" }), "last block");
  });

  const open = format === "markdown" ? "::: {.note}" : "::: {.card}";
  const inDiv = table => `Before stays.\n\n${open}\n${table}\n:::\n\nAfter stays.\n`;
  const PLAIN = "+================+================+";

  test(`${format}: a table in a div keeps its columns`, () => {
    const source = cells => inDiv(grid(cells));
    const session = new Session(source(), format);
    assert.equal(cellsOf(session.state.doc).length, 2);
    let text = "Left";
    for (const letter of "abcdefghij") {
      assert.equal(session.after(text, letter), true, text);
      text += letter;
      session.expect(source({ left: text }), text);
    }
    assert.equal(session.after(text, "k"), false, "full");
    assert.equal(session.after("Right", "x"), true);
    session.expect(source({ left: text, right: "Rightx" }), "the next cell");
  });

  test(`${format}: without colons, a full cell in a div still takes a letter`, () => {
    const text = "Leftabcdefghij", source = inDiv(grid({ left: text }).replace(RULE, PLAIN));
    const session = new Session(source, format);
    assert.equal(session.after(text, "k"), true);
    const typed = source.replace(`${text} `, `${text}k `);
    session.expect(typed, "typed");
    assert.equal(session.after("After", "x"), true);
    session.expect(typed.replace("After", "Afterx"), "a later edit");
  });

  test(`${format}: a composition corrected in one transaction is fitted`, () => {
    for (const wrap of [page, inDiv]) {
      const session = new Session(wrap(grid()), format), at = session.find("Left") + 4;
      const compose = () => session.state.tr.insertText("teh", at).insertText("he", at + 1, at + 3);
      assert.equal(compose().steps.length, 2);
      assert.equal(session.dispatch(compose()), true);
      session.expect(wrap(grid({ left: "Leftthe" })), "composed");
      assert.equal(session.after("Leftthe", "x"), true);
      session.expect(wrap(grid({ left: "Leftthex" })), "the next key");
      assert.equal(session.after("After", "x"), true);
      session.expect(wrap(grid({ left: "Leftthex" })).replace("After", "Afterx"), "a later edit");
    }
    const plain = cells => page(grid(cells).replace(RULE, PLAIN));
    const session = new Session(plain(), format), at = session.find("Left") + 4;
    assert.equal(session.dispatch(session.state.tr.insertText("teh", at).insertText("he", at + 1, at + 3)), true);
    session.expect(plain({ left: "Leftthe" }), "without colons");
  });

  // As Chromium reports it: かな, then り inside it, then 仮名 in place of it all.
  const composeJapanese = (session, text) => {
    const at = session.find(text) + text.length, transactions = [];
    let { state } = session;
    for (const [insert, from, to] of [["かな", 0, 0], ["り", 1, 1], ["仮名", 0, 3]]) {
      transactions.push(state.tr.insertText(insert, at + from, at + to));
      state = state.apply(transactions.at(-1));
    }
    return session.dispatch(null, transactions);
  };

  test(`${format}: a Japanese composition uses the padding of each cell`, () => {
    const start = { left: "Left", right: "Right", a: "qa", b: "qb" };
    for (const rule of [RULE, PLAIN]) for (const key of Object.keys(start)) {
      const other = key === "b" ? "a" : "b", cells = { ...start }, label = `${key}, ${rule}`;
      const source = () => page(grid(cells).replace(RULE, rule));
      const session = new Session(source(), format);
      assert.equal(composeJapanese(session, start[key]), true, label);
      cells[key] = `${start[key]}仮名`;
      session.expect(source(), label);
      assert.equal(session.after(cells[key], "!"), true, label);
      cells[key] += "!";
      session.expect(source(), `${label}: at the caret`);
      assert.equal(session.after(start[other], "?"), true, label);
      cells[other] += "?";
      session.expect(source(), `${label}: another cell`);
      new Session(source(), format).expect(source(), `${label}: reopened`);
    }
  });

  test(`${format}: a composition in a full cell does what typing does there`, () => {
    const long = "Leftabcdefghi", plain = grid({ left: long }).replace(RULE, PLAIN);
    const top = new Session(page(plain), format);
    assert.equal(composeJapanese(top, long), false);
    assert.equal(top.after(long, "jk"), false);
    top.expect(page(plain), "refused");
    // In a div the row grows. Text that fits uses the padding.
    const full = new Session(inDiv(plain), format);
    assert.equal(composeJapanese(full, long), true);
    full.expect(inDiv(plain).replace(long, `${long}仮名`), "in a div");
    assert.equal(full.after("After", "x"), true);
    full.expect(inDiv(plain).replace(long, `${long}仮名`).replace("After", "Afterx"), "in a div, a later edit");
    const roomy = new Session(inDiv(grid().replace(RULE, PLAIN)), format);
    assert.equal(composeJapanese(roomy, "Left"), true);
    roomy.expect(inDiv(grid({ left: "Left仮名" }).replace(RULE, PLAIN)), "in a div with room");
  });

  test(`${format}: a composition keeps the columns of simple and multiline tables`, () => {
    for (const [name, table] of Object.entries({
      simple: cell => `${"Item".padEnd(16)}Price\n--------------  ---------\n${cell.padEnd(16)}1.20\n${"Pear".padEnd(16)}0.85`,
      multiline: cell => `${"-".repeat(33)}\n ${"Name".padEnd(16)}Notes\n${"-".repeat(15)} ${"-".repeat(16)}\n ${cell.padEnd(16)}First line\n\n ${"Beta".padEnd(16)}Single line\n${"-".repeat(33)}`,
    })) {
      const session = new Session(page(table("Ab")), format);
      assert.equal(composeJapanese(session, "Ab"), true, name);
      session.expect(page(table("Ab仮名")), name);
      assert.equal(session.after("Ab仮名", "!"), true, name);
      session.expect(page(table("Ab仮名!")), `${name}: at the caret`);
      assert.equal(session.after("After", "x"), true, name);
      session.expect(page(table("Ab仮名!")).replace("After", "Afterx"), `${name}: a later edit`);
    }
  });

  test(`${format}: a composition of several transactions is planned as one word`, () => {
    const inserting = ["t", "h", "e"].map((text, index) => [text, index, index]);
    const replacing = [["t", 0, 0], ["te", 0, 1], ["the", 0, 2]];
    const plain = table => page(table.replace(RULE, PLAIN));
    for (const [name, steps, wrap] of [
      ["inserting", inserting, page], ["inserting in a div", inserting, inDiv],
      ["replacing", replacing, page], ["replacing in a div", replacing, inDiv],
      ["inserting without colons", inserting, plain],
    ]) {
      const session = new Session(wrap(grid()), format), at = session.find("Left") + 4, transactions = [];
      let { state } = session;
      for (const [text, from, to] of steps) {
        transactions.push(state.tr.insertText(text, at + from, at + to));
        state = state.apply(transactions.at(-1));
      }
      assert.equal(session.dispatch(null, transactions), true, name);
      session.expect(wrap(grid({ left: "Leftthe" })), name);
      assert.equal(session.after("After", "x"), true, name);
      session.expect(wrap(grid({ left: "Leftthe" })).replace("After", "Afterx"), `${name}: a later edit`);
    }
  });

  test(`${format}: the caret stays in the cell when a footnote mark between style markers goes`, () => {
    const colons = wrap => {
      const cell = a => wrap(grid({ a }));
      return [cell("**a[^1]**"), cell("**a**"), cell("**ay**"), cell("**ax**"), cell("**axy**")];
    };
    const around = write => ["**a[^1]**", "**a**", "**ay**", "**ax**", "**axy**"].map(write);
    const plain = a => page(grid({ a }).replace(RULE, PLAIN));
    // In a row without colons only a deleted mark goes, and text in its place is fitted.
    const shorter = a => plain("").replace(`|${" ".repeat(16)}|`, `| ${a.padEnd(11)}|`);
    for (const [source, deleted, deletedTyped, replaced, replacedTyped] of [
      colons(page), colons(inDiv),
      [plain("**a[^1]**"), shorter("**a**"), shorter("**ay**"), plain("**ax**"), plain("**axy**")],
      around(a => page(`| Left | Right |\n|:-----|------:|\n| ${a} | b |`)),
      around(a => page(`One ${a} two.`)),
    ]) for (const [key, side, text, expected, typed] of [
      ["Backspace", 1, "", deleted, deletedTyped], ["Delete", 0, "", deleted, deletedTyped], ["a letter", 1, "x", replaced, replacedTyped],
    ]) {
      const session = new Session(source, format), label = `${key} in ${source}`;
      let at = null;
      session.state.doc.descendants((node, pos) => { if (node.type.name === "literal" && node.attrs.raw === "[^1]") at = pos; });
      assert.notEqual(at, null, "the mark is an atom");
      session.state = session.state.apply(session.state.tr.setSelection(TextSelection.create(session.state.doc, at + side)));
      assert.equal(session.dispatch(text ? session.state.tr.insertText(text, at, at + 1) : session.state.tr.delete(at, at + 1)), true, label);
      session.expect(expected, label);
      const { $from, empty } = session.state.selection;
      assert.equal(empty, true, label);
      assert.equal($from.nodeBefore?.text, `a${text}`, `${label}: the caret`);
      assert.equal($from.nodeBefore.marks.map(mark => mark.type.name).join(), "strong", label);
      assert.equal(session.dispatch(session.state.tr.insertText("y")), true, label);
      session.expect(typed, `${label}: the next letter`);
      assert.equal(session.after("After", "x"), true, label);
      session.expect(typed.replace("After", "Afterx"), `${label}: a later edit`);
    }
  });

  test(`${format}: a word dragged from a paragraph into a cell is fitted, or the whole drag is refused`, () => {
    // One transaction of two steps, as a drop is, and two transactions.
    for (const split of [false, true]) for (const wrap of [page, inDiv]) for (const name of ["Before", "After"]) {
      const label = `${name}, ${split ? "two transactions" : "one"}`;
      const drag = cell => {
        const session = new Session(wrap(grid({ a: cell })), format);
        const from = session.find(`${name} stays`) + name.length + 1, cut = session.state.tr.delete(from, from + 5);
        const at = cut.mapping.map(session.find(cell) + cell.length);
        if (!split) return [session, session.dispatch(cut.insertText("stays", at))];
        const put = session.state.apply(cut).tr.insertText("stays", at);
        return [session, session.dispatch(put, [cut, put])];
      };
      const moved = cells => wrap(grid(cells)).replace(`${name} stays.`, `${name} .`);
      const [session, saved] = drag("qa");
      assert.equal(saved, true, label);
      session.expect(moved({ a: "qastays" }), label);
      assert.equal(session.after("Right", "x"), true, label);
      session.expect(moved({ a: "qastays", right: "Rightx" }), `${label}: a later edit`);

      const long = "qabcdefghijk", [full, accepted] = drag(long);
      assert.equal(accepted, false, `${label}: full`);
      full.expect(wrap(grid({ a: long })), `${label}: full`);
      assert.equal(full.after(name, "x"), true, label);
      full.expect(wrap(grid({ a: long })).replace(name, `${name}x`), `${label}: full, a later edit`);
    }
  });

  test(`${format}: wide characters keep the way their row is lined up`, () => {
    const typed = new Session(page(grid({ a: "qa" })), format);
    assert.equal(typed.replace("qa", "漢字"), true);
    typed.expect(page(grid({ a: "漢字" })), "typed");
    assert.equal(typed.replace("漢字", "ab"), true);
    typed.expect(page(grid({ a: "ab" })), "replaced");

    // Two characters shorter, so that the borders meet where each wide character takes two columns.
    const aligned = cell => page(grid().replace(row("a", "b"), `| ${cell}| ${"b".padEnd(15)}|`));
    for (const wrap of [value => value, value => value.replaceAll("\n", "\r\n")]) {
      const session = new Session(wrap(aligned(`漢字${" ".repeat(11)}`)), format);
      assert.equal(session.after("漢字", "x"), true);
      session.expect(wrap(aligned(`漢字x${" ".repeat(10)}`)), "one more letter");
      assert.equal(session.replace("漢字x", "漢字語"), true);
      session.expect(wrap(aligned(`漢字語${" ".repeat(9)}`)), "one more wide character");
      assert.equal(session.replace("漢字語", "ab"), true);
      session.expect(wrap(page(grid({ a: "ab" }))), "no wide character");
    }
  });

  test(`${format}: a cell padded before its text has no room after it`, () => {
    const source = page(grid().replace(row("a", "b"), `| a              |${" ".repeat(14)}b |`));
    const session = new Session(source, format);
    assert.equal(session.after("b", "x"), false);
    session.expect(source, "unchanged");
  });
}
