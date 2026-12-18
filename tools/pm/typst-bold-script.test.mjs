import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { toggleMark } from "prosemirror-commands";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { applySourceChanges } from "../../web/src/lib/prosemirror-shared/native.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { toggleStyle } from "../../web/src/lib/prosemirror/style-toggle.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = (source, format) => schema.nodeFromJSON(parse(source, format));
const places = {
  paragraph: text => `Estimate ${text} here.\n\nNext 0.1 end.\n`,
  cell: text => `#table(\n  columns: 2,\n  [Income], [${text}],\n  [Next], [0.1],\n)\n`,
};

function find(doc, needle) {
  let found = null;
  doc.descendants((node, pos) => {
    if (found == null && node.isText && node.text.includes(needle)) found = pos + node.text.indexOf(needle);
  });
  assert.notEqual(found, null, `editable text ${JSON.stringify(needle)}`);
  return found;
}
// One plain string per inline node, such as `0.5:strong` and `\*:strong,superscript`.
function runs(doc) {
  const found = [];
  doc.descendants(node => {
    if (node.isInline) found.push(`${node.isText ? node.text : node.attrs.value ?? node.attrs.raw}:${node.marks.map(mark => mark.type.name).join(",")}`);
  });
  return found.join(" | ");
}

// Edit as editor.js does: maps come from a fresh parse, and the live state is refreshed only when the editor would.
function open(source, format = "typst") {
  let state = EditorState.create({ schema, doc: docFor(source, format) });
  const agree = () => {
    const fresh = docFor(source, format);
    assert.equal(runs(state.doc), runs(fresh), `live and parsed content agree in ${source}`);
    assert.equal(state.doc.content.size, fresh.content.size);
  };
  const commit = (tr, expected) => {
    const after = state.apply(tr), fresh = docFor(source, format);
    const result = planTransaction({ before: state, after, source, format, map: createPositionMap(fresh, source, format), transactions: [tr] });
    assert.equal(result.reason, undefined);
    assert.equal(result.source, expected);
    let shift = 0;
    const inverse = [...result.changes].sort((a, b) => a.from - b.from).map(change => {
      const from = change.from + shift;
      shift += change.insert.length - change.expected.length;
      return { from, to: from + change.insert.length, expected: change.insert, insert: change.expected };
    });
    assert.equal(applySourceChanges(expected, inverse), source, "undo restores the source");
    source = expected;
    state = after;
    if (transactionChangesContextDefinition([tr], format)) state = state.apply(applyProjectionUpdate(state.tr, docFor(source, format)));
    agree();
  };
  const pressed = (mark, from, to) => {
    const selected = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
    let made = null;
    const handled = toggleStyle(schema.marks[mark], format, toggleMark(schema.marks[mark]))(selected, tr => { made = tr; });
    assert.equal(handled, true);
    return made;
  };
  return {
    get doc() { return state.doc; },
    reopen() { state = EditorState.create({ schema, doc: docFor(source, format) }); agree(); },
    edit: (build, expected) => commit(build(state.tr, state.doc), expected),
    press(mark, from, to, expected) {
      const made = pressed(mark, from, to);
      assert.equal(made != null, true, "the command dispatches a change");
      commit(made, expected);
    },
    declines: (mark, from, to) => assert.equal(pressed(mark, from, to) == null, true, "the command writes nothing"),
  };
}

const star = "\\*";
// [selection, style, first and last offset from the number, source for a number and some stars]
const cases = [
  ["the whole estimate", "strong", 0, 7, (n, s) => `*${n}#super[${s}]*`],
  ["the number", "strong", 0, 4, (n, s) => `*${n}*#super[${s}]`],
  ["the stars", "strong", 4, 7, (n, s) => `${n}*#super[${s}]*`],
  ["the last two stars", "strong", 5, 7, (n, s) => `${n}#super[${star}]*#super[${s.slice(2)}]*`],
  ["the first star", "strong", 4, 5, (n, s) => `${n}*#super[${star}]*#super[${s.slice(2)}]`],
  ["the whole estimate", "em", 0, 7, (n, s) => `_${n}#super[${s}]_`],
  ["the number", "em", 0, 4, (n, s) => `_${n}_#super[${s}]`],
];
for (const [place, at] of Object.entries(places)) {
  for (const [selection, mark, from, to, styled] of cases) {
    test(`${mark} on ${selection} in a ${place} stays editable and comes off again`, () => {
      const plain = (n, s) => `${n}#super[${s}]`, three = star.repeat(3);
      const edit = open(at(plain("0.52", three)));
      const press = (number, expected) => {
        const start = find(edit.doc, number);
        edit.press(mark, start + from, start + to, expected);
      };
      // On and off at once, then on again.
      press("0.52", at(styled("0.52", three)));
      press("0.52", at(plain("0.52", three)));
      press("0.52", at(styled("0.52", three)));
      for (const reopened of [false, true]) {
        if (reopened) edit.reopen();
        const [old, next] = reopened ? ["0.61", "0.52"] : ["0.52", "0.61"];
        edit.edit((tr, doc) => tr.insertText(next, find(doc, old), find(doc, old) + 4), at(styled(next, three)));
        edit.edit((tr, doc) => tr.insertText("*", find(doc, next) + 7), at(styled(next, star.repeat(4))));
        edit.edit((tr, doc) => tr.delete(find(doc, next) + 7, find(doc, next) + 8), at(styled(next, three)));
      }
      const later = text => text.replace("0.1", "0.7");
      edit.edit((tr, doc) => tr.insertText("0.7", find(doc, "0.1"), find(doc, "0.1") + 3), later(at(styled("0.52", three))));
      press("0.52", later(at(plain("0.52", three))));
      edit.edit((tr, doc) => tr.insertText("0.6", find(doc, "0.52"), find(doc, "0.52") + 4), later(at(plain("0.6", three))));
    });
  }

  test(`a bold estimate already in a ${place} loses its bold and takes it back`, () => {
    const bold = `*0.52#super[${star.repeat(3)}]*`, plain = bold.slice(1, -1), edit = open(at(bold));
    const range = () => [find(edit.doc, "0.52"), find(edit.doc, "0.52") + 7];
    assert.equal(serialize(edit.doc.toJSON(), "typst"), at(bold));
    edit.press("strong", ...range(), at(plain));
    edit.edit((tr, doc) => tr.insertText("9", find(doc, "0.52") + 3, find(doc, "0.52") + 4), at(plain.replace("0.52", "0.59")));
    edit.edit((tr, doc) => tr.insertText("2", find(doc, "0.59") + 3, find(doc, "0.59") + 4), at(plain));
    edit.press("strong", ...range(), at(bold));
  });

  test(`plain in one part of a bold estimate in a ${place} keeps the rest bold`, () => {
    for (const [from, to, expected] of [
      [0, 4, "0.52*#super[\\*\\*\\*]*"],
      [4, 7, "*0.52*#super[\\*\\*\\*]"],
      [5, 6, "*0.52#super[\\*]*#super[\\*]*#super[\\*]*"],
    ]) {
      const edit = open(at("*0.52#super[\\*\\*\\*]*")), start = find(edit.doc, "0.52");
      edit.press("strong", start + from, start + to, at(expected));
    }
  });

  test(`bold added to the rest of an estimate in a ${place} makes one wrapper`, () => {
    for (const [source, from, to] of [["*0.52*#super[\\*\\*]", 4, 6], ["0.52*#super[\\*\\*]*", 0, 4]]) {
      const edit = open(at(source)), start = find(edit.doc, "0.52");
      edit.press("strong", start + from, start + to, at("*0.52#super[\\*\\*]*"));
    }
  });

  test(`a style whose marker would be read as text in a ${place} is not written`, () => {
    const edit = open(at("0.52#super[\\*\\*]")), start = find(edit.doc, "0.52");
    edit.declines("strong", start, start + 3);
    edit.declines("em", start + 4, start + 6);
  });

  test(`bold between Chinese, Japanese or Korean letters in a ${place} is written`, () => {
    for (const [text, part] of [["\u5f88\u9ad8\u7684\u6c34\u5e73", "\u5f88\u9ad8"], ["\u3072\u3089\u304c\u306a", "\u3072\u3089"],
      ["\u30ab\u30bf\u30ab\u30ca", "\u30ab\u30bf"], ["\ud55c\uad6d\uc5b4", "\ud55c\uad6d"]]) {
      const source = `\u4ef7\u683c#super[a]${text}`;
      const edit = open(at(source)), start = find(edit.doc, part);
      edit.press("strong", start, start + 2, at(source.replace(part, `*${part}*`)));
      edit.press("strong", start, start + 2, at(source));
    }
  });

  test(`a script without escapes in a ${place} takes the bold around it`, () => {
    for (const [from, to, expected] of [[0, 5, "*0.52#sub[1]*"], [4, 5, "0.52*#sub[1]*"], [0, 4, "*0.52*#sub[1]"]]) {
      const edit = open(at("0.52#sub[1]")), start = find(edit.doc, "0.52");
      edit.press("strong", start + from, start + to, at(expected));
      edit.press("strong", start + from, start + to, at("0.52#sub[1]"));
    }
  });

  test(`styled text with a script already in a ${place} is editable`, () => {
    for (const [source, shown, old, next] of [
      ["*a #super[b] c*", "a :strong | b:strong,superscript |  c:strong", "c", "d"],
      ["*a #super[b] c*", "a :strong | b:strong,superscript |  c:strong", "b", "d"],
      ["_x#sub[1]_", "x:em | 1:em,subscript", "x", "y"],
      ["#strong[x#super[\\*]]", "x:strong | \\*:strong,superscript", "x", "y"],
      ["#emph[x#sub[2]]", "x:em | 2:em,subscript", "2", "3"],
      ["_*x#super[\\*]*_", "x:strong,em | \\*:strong,em,superscript", "x", "y"],
    ]) {
      // "Zz" marks where to look, since the surrounding words share these letters.
      const edit = open(at(`Zz ${source}`));
      assert.equal(runs(edit.doc).includes(`Zz : | ${shown}`), true, source);
      edit.edit((tr, doc) => {
        let pos = null;
        doc.descendants((node, at) => {
          if (pos == null && node.isText && node.marks.length && node.text.includes(old)) pos = at + node.text.indexOf(old);
        });
        return tr.insertText(next, pos, pos + 1);
      }, at(`Zz ${source.replace(old, next)}`));
    }
  });

  test(`typing beside the stars in a ${place} goes into the wrapper with the same marks`, () => {
    for (const [source, inherited, unmarked] of [
      ["*0.5*#super[\\*\\*]", "*0.56*#super[\\*\\*]", "*0.5*6#super[\\*\\*]"],
      ["0.5*#super[\\*\\*]*", "0.56*#super[\\*\\*]*", "0.56*#super[\\*\\*]*"],
      ["*0.5#super[\\*\\*]*", "*0.56#super[\\*\\*]*", null],
    ]) {
      const edit = open(at(source));
      edit.edit((tr, doc) => tr.insertText("6", find(doc, "0.5") + 3), at(inherited));
      edit.edit((tr, doc) => tr.insertText("7", find(doc, "0.1") + 3), at(inherited).replace("0.1", "0.17"));
      if (unmarked) open(at(source)).edit((tr, doc) => tr.insert(find(doc, "0.5") + 3, schema.text("6")), at(unmarked));
    }
    const edit = open(at("*0.5#super[\\*\\*]*"));
    edit.edit((tr, doc) => tr.insert(find(doc, "0.5") + 5, schema.text("6", doc.nodeAt(find(doc, "0.5")).marks)), at("*0.5#super[\\*\\*]6*"));
  });
}

test("a paragraph that cannot take the bold does not keep it from the others", () => {
  const source = "Rate 0.1#super[\\*] up\n\n0.52#super[\\*\\*] *down*\n";
  const edit = open(source), end = find(edit.doc, "0.52") + 3;
  edit.press("strong", find(edit.doc, "Rate"), end, source.replace("Rate 0.1#super[\\*] up", "*Rate 0.1#super[\\*] up*"));
  edit.edit((tr, doc) => tr.insertText("0.7", find(doc, "0.1"), find(doc, "0.1") + 3), "*Rate 0.7#super[\\*] up*\n\n0.52#super[\\*\\*] *down*\n");
});

test("typing in bold text before a LaTeX superscript atom stays bold", () => {
  const at = text => `\\begin{document}\nSet ${text} here.\n\\end{document}\n`;
  const edit = open(at("\\textbf{0.5}\\textsuperscript{\\foo}"), "latex");
  edit.edit((tr, doc) => tr.insertText("6", find(doc, "0.5") + 3), at("\\textbf{0.56}\\textsuperscript{\\foo}"));
});

test("bold stays when the script at its end would take the next text", () => {
  const edit = open("Estimate *0.5#super[a]*(b) here.\n"), start = find(edit.doc, "0.5");
  edit.declines("strong", start, start + 4);
});

test("a wrapper around two identical scripts, or another object, stays exact source", () => {
  for (const value of ["*a#super[b]#super[c]*", "*a#super[\\*]#super[\\*]*", "*a#super[$x$]*", "*a#underline[b]*"]) {
    const edit = open(`Set ${value} here.\n`);
    assert.equal(runs(edit.doc), `Set : | ${value}: |  here.:`);
    edit.edit((tr, doc) => tr.insertText("w", find(doc, "here"), find(doc, "here") + 1), `Set ${value} were.\n`);
  }
});
