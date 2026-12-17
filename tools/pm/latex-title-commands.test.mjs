import assert from "node:assert/strict";
import test from "node:test";
import { setBlockType } from "prosemirror-commands";
import { Fragment, Schema, Slice } from "prosemirror-model";
import { wrapInList } from "prosemirror-schema-list";
import { EditorState, TextSelection } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { blockCommand, outsideTitle, paragraphKeys } from "../../web/src/lib/prosemirror/paragraphs.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

// Assertions compare strings, numbers and booleans only, never ProseMirror objects.
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const format = "latex";
const docOf = source => schema.nodeFromJSON(parse(source, format));
const layout = doc => {
  const lines = [];
  doc.descendants((node, pos) => { lines.push(`${pos} ${node.type.name} ${node.isText ? node.text : node.attrs.value ?? ""}`); });
  return lines.join("\n");
};
const endings = [["LF", value => value], ["CRLF", value => value.replaceAll("\n", "\r\n")]];
const math = () => schema.nodes.math_display.create({ value: "x", format });
const paragraph = text => schema.nodes.paragraph.create({ format }, schema.text(text));

// The commands of the toolbar, wrapped as editor.js wraps them.
const commands = {
  paragraph: outsideTitle(setBlockType(schema.nodes.paragraph)),
  heading: blockCommand(setBlockType(schema.nodes.heading, { level: 1, command: "section" })),
  bullet: blockCommand(wrapInList(schema.nodes.bullet_list)),
  ordered: blockCommand(wrapInList(schema.nodes.ordered_list)),
  displayMath: outsideTitle((state, dispatch) => { dispatch?.(state.tr.replaceSelectionWith(math())); return true; }),
};

/** A view that goes on from edit to edit, with the map of a fresh parse of its source, as the host has. */
class View {
  constructor(source) {
    this.source = source;
    this.plugin = paragraphKeys({ format });
    this.state = EditorState.create({ schema, doc: docOf(source), plugins: [this.plugin] });
    assert.equal(serialize(parse(source, format), format), source);
  }
  dispatch(tr) {
    const { source, state: before } = this, after = before.apply(tr);
    this.state = after;
    if (!tr.docChanged) return;
    const plan = planTransaction({ before, after, source, format, map: createPositionMap(docOf(source), source, format), transactions: [tr] });
    assert.equal(plan.reason, undefined, `the planner declined an edit of ${JSON.stringify(source)}`);
    this.source = plan.source;
  }
  find(text) {
    let from = null;
    this.state.doc.descendants((node, pos) => { if (from == null && node.isText && node.text.includes(text)) from = pos + node.text.indexOf(text); });
    assert.notEqual(from, null, `${text} is editable text`);
    return from;
  }
  select(from, to = from) {
    this.dispatch(this.state.tr.setSelection(TextSelection.create(this.state.doc, from, to)));
  }
  replace(text, next) {
    const from = this.find(text);
    this.dispatch(this.state.tr.insertText(next, from, from + text.length));
  }
  /** The steps of prosemirror-view's paste. Returns whether the plugin handled it. */
  paste(...blocks) {
    const view = { state: this.state, dispatch: tr => this.dispatch(tr) };
    const slice = this.plugin.props.transformPasted.call(this.plugin, Slice.maxOpen(Fragment.from(blocks)), view, false);
    if (this.plugin.props.handlePaste.call(this.plugin, view, null, slice)) return true;
    this.dispatch(this.state.tr.replaceSelection(slice).setMeta("paste", true));
    return false;
  }
  check(expected) {
    assert.equal(this.source, expected);
    assert.equal(layout(this.state.doc), layout(docOf(expected)), "the view has the positions of a fresh parse");
  }
}

const body = "Every chain has a minimal element.";
const page = (preamble, block) => `${preamble}\\begin{document}\n\nBefore stays.\n\n${block}\n\nAfter stays.\n\n\\end{document}\n`;
const beamer = "\\documentclass{beamer}\n";
const boxes = "\\documentclass{article}\n\\usepackage{tcolorbox}\n\\newtcbtheorem{theorem}{Theorem}{}{thm}\n";
const titled = {
  "frame argument": page(beamer, `\\begin{frame}{Main result}\n  ${body}\n\\end{frame}`),
  "frametitle command": page(beamer, `\\begin{frame}\n  \\frametitle{Main result}\n  ${body}\n\\end{frame}`),
  "tcolorbox theorem": page(boxes, `\\begin{theorem}{Main result}{main}\n  ${body}\n\\end{theorem}`),
};

for (const [kind, text] of Object.entries(titled)) for (const [ending, native] of endings) {
  test(`block commands leave a title alone, ${kind}, ${ending}`, () => {
    const view = new View(native(text)), title = view.find("Main result");
    assert.equal(view.state.doc.resolve(title).parent.attrs.command, "frame-title");
    const ranges = [[title, title], [title + 4, title + 4], [title + 11, title + 11], [title, title + 4],
      [title + 2, view.find(body) + 3], [view.find("Before"), view.find("After") + 5]];
    for (const [from, to] of ranges) {
      view.select(from, to);
      for (const [name, command] of Object.entries(commands)) {
        assert.equal(command(view.state, tr => view.dispatch(tr)), false, `${name} at ${from}-${to}`);
        view.check(native(text));
      }
    }
    view.replace("Main", "Central");
    view.check(native(text.replace("Main", "Central")));
    view.replace("minimal", "maximal");
    view.check(native(text.replace("Main", "Central").replace("minimal", "maximal")));
    view.replace("After", "Then");
    view.check(native(text.replace("Main", "Central").replace("minimal", "maximal").replace("After", "Then")));
  });

  test(`a title takes only the text of pasted blocks, ${kind}, ${ending}`, () => {
    const view = new View(native(text));
    view.select(view.find("Main") + 4);
    view.paste(math());
    view.check(native(text));
    view.paste(paragraph(" new"), math());
    view.check(native(text.replace("Main", "Main new")));
    view.replace("result", "theorem");
    view.check(native(text.replace("Main result", "Main new theorem")));
    view.replace("After", "Then");
    view.check(native(text.replace("Main result", "Main new theorem").replace("After", "Then")));
  });
}

const objects = {
  "display math": math,
  "a code block": () => schema.nodes.raw_block.create({ value: "\\begin{verbatim}\nx\n\\end{verbatim}", format }),
  "a figure": () => schema.nodes.figure.create({ src: "a.png", format }, schema.nodes.paragraph.create({ format })),
};

for (const [kind, text] of Object.entries(titled)) for (const [ending, native] of endings) {
  test(`blocks without text do not replace selected words of a title, ${kind}, ${ending}`, () => {
    const view = new View(native(text)), from = view.find("Main");
    view.select(from, from + 4);
    const before = view.state;
    for (const blocks of [...Object.values(objects).map(make => [make()]), Object.values(objects).map(make => make())]) {
      assert.equal(view.paste(...blocks), true);
      assert.equal(view.state === before, true, "no transaction");
      assert.equal(view.state.selection.from, from);
      assert.equal(view.state.selection.to, from + 4);
      view.check(native(text));
    }
    view.dispatch(view.state.tr.insertText("Central"));
    view.check(native(text.replace("Main", "Central")));

    const result = view.find("result");
    view.select(result, result + 6);
    assert.equal(view.paste(paragraph("theorem"), math()), false);
    view.check(native(text.replace("Main result", "Central theorem")));
    view.replace("After", "Then");
    view.check(native(text.replace("Main result", "Central theorem").replace("After", "Then")));

    const word = view.find("minimal");
    view.select(word, word + 7);
    assert.equal(view.plugin.props.handlePaste.call(view.plugin, { state: view.state }, null, Slice.maxOpen(Fragment.from(math()))), false, "the body takes objects");
  });
}

test("block commands still apply to the body and to other paragraphs", () => {
  for (const text of Object.values(titled)) {
    const view = new View(text);
    for (const place of [body, "After stays."]) {
      view.select(view.find(place) + 2);
      for (const name of ["heading", "bullet", "ordered", "displayMath"]) assert.equal(commands[name](view.state), true, `${name} in ${place}`);
    }
  }
});

const grouped = title => page(boxes, `\\begin{theorem}{${title}}{g}\n  ${body}\n\\end{theorem}`);

for (const [ending, native] of endings) {
  test(`a brace group in a title is one source object and the body is editable, ${ending}`, () => {
    const text = grouped('G{\\"o}del'), view = new View(native(text)), box = view.state.doc.child(1), title = box.child(0);
    assert.equal(box.type.name, "container");
    assert.equal(box.childCount, 2);
    assert.equal(title.childCount, 3);
    assert.equal(title.child(0).text, "G");
    assert.equal(title.child(1).type.name, "raw_inline");
    assert.equal(title.child(1).attrs.value, '{\\"o}');
    assert.equal(title.child(2).text, "del");
    assert.equal(box.child(1).textContent, body);

    view.replace("minimal", "maximal");
    view.check(native(text.replace("minimal", "maximal")));
    view.replace("del", "delian");
    view.check(native(text.replace("minimal", "maximal").replace("del}", "delian}")));
    view.replace("G", "On G");
    view.check(native(text.replace("minimal", "maximal").replace("{G", "{On G").replace("del}", "delian}")));
    view.replace("After", "Then");
    view.check(native(text.replace("minimal", "maximal").replace("{G", "{On G").replace("del}", "delian}").replace("After", "Then")));
  });
}

test("nested groups, and groups with symbols and math, are one object each", () => {
  for (const [title, groups] of [
    ["The {Lower} bound", ["{Lower}"]],
    ["A {big {nested} group} and {another} one", ["{big {nested} group}", "{another}"]],
    ["A {range -- $y_{1}$} here", ["{range -- $y_{1}$}"]],
    ["{Whole}", ["{Whole}"]],
  ]) {
    const text = grouped(title), view = new View(text), box = view.state.doc.child(1), found = [];
    assert.equal(box.type.name, "container", title);
    box.child(0).forEach(node => { if (node.type.name === "raw_inline") found.push(node.attrs.value); });
    assert.equal(found.join("|"), groups.join("|"));
    view.replace("minimal", "maximal");
    view.check(text.replace("minimal", "maximal"));
    view.replace("chain", "line");
    view.check(text.replace("minimal", "maximal").replace("chain", "line"));
    view.replace("Before", "First");
    view.check(text.replace("minimal", "maximal").replace("chain", "line").replace("Before", "First"));
  }
});

test("a style inside a brace group of the title keeps the theorem protected", () => {
  const source = grouped("The {\\emph{Lower}} bound");
  assert.equal(docOf(source).child(1).type.name, "raw_block");
  assert.equal(serialize(parse(source, format), format), source);
});

test("a group that is a command's argument keeps the theorem protected", () => {
  for (const [, native] of endings) {
    for (const title of ["Main \\label{x}", "Main \\label {x}", "Main \\label[a]{x}", "Main \\label{a}{b}", "Main \\label\n{x}", "Main \\label{a\nb}",
      "Main \\foo\n{x}", "Main \\foo*\n{x}", "Main \\foo[a]\n{x}", "Main \\foo{a}\n{b}", "Main \\foo{a\nb}"]) {
      const source = native(grouped(title)), doc = docOf(source);
      assert.equal(doc.childCount, 3, title);
      assert.equal(doc.child(1).type.name, "raw_block", title);
      assert.equal(doc.child(1).attrs.value.trim(), native(`\\begin{theorem}{${title}}{g}\n  ${body}\n\\end{theorem}`));
      assert.equal(serialize(parse(source, format), format), source);
    }
  }
});

test("a command that the parser reads with its arguments stays one object in an editable title", () => {
  for (const call of ["\\foo[a]{x}", "\\foo{a}{b}"]) {
    const text = grouped(`Main ${call}`), view = new View(text), title = view.state.doc.child(1).child(0);
    assert.equal(title.childCount, 2);
    assert.equal(title.child(1).type.name, "raw_inline");
    assert.equal(title.child(1).attrs.value, call);
    view.replace("Main", "Central");
    view.check(text.replace("Main", "Central"));
    view.replace("After", "Then");
    view.check(text.replace("Main", "Central").replace("After", "Then"));
  }
});
