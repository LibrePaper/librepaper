import assert from "node:assert/strict";
import test from "node:test";
import { Fragment, Schema, Slice } from "prosemirror-model";
import { EditorState, Selection, TextSelection } from "prosemirror-state";
import { Mapping } from "prosemirror-transform";
import { exposeBlankParagraphs } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { applyProjectionUpdate, mapSourceOffset, sameTextLayout, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { changesMarkdownReferences } from "../../web/src/lib/prosemirror/markdown-references.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";

// Assertions compare strings, numbers and booleans only, never ProseMirror objects.
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
/** Like the editor's parse: the live document says which leading spaces are shown. */
const docOf = (source, format, live = null) => {
  const json = parse(source, format);
  exposeBlankParagraphs(json, live);
  return schema.nodeFromJSON(json);
};
const atomsOf = doc => {
  const atoms = [];
  doc.descendants(node => { if (node.type.name === "raw_inline") atoms.push(node.attrs.value); });
  return atoms.join(" | ");
};
const textAt = (doc, text) => {
  let from = null;
  doc.descendants((node, pos) => {
    if (from == null && node.isText && node.text.includes(text)) from = pos + node.text.indexOf(text);
  });
  assert.notEqual(from, null, `missing ${text}`);
  return from;
};
const atomAt = (doc, value) => {
  let found = null;
  doc.descendants((node, pos) => { if (node.type.name === "raw_inline" && node.attrs.value === value) found = pos; });
  assert.notEqual(found, null, `missing ${value}`);
  return found;
};

/** The steps of dispatchTransaction, reconcileAfterCommit and setSource in editor.js, for edits that leave nothing pending. */
class Session {
  constructor(source, format = "markdown") {
    Object.assign(this, { source, format, refreshed: false });
    this.snapshots = createSnapshotCache({
      parse: value => {
        const json = parse(value, format);
        exposeBlankParagraphs(json, value === this.source ? this.state?.doc : null);
        return schema.nodeFromJSON(json);
      },
      map: (doc, value) => createPositionMap(doc, value, format),
    });
    this.state = EditorState.create({ schema, doc: this.snapshots.get(source).doc });
  }
  /** Several builds are the transactions of one input-method composition, which the editor saves at its end. */
  edit(...builds) {
    const { source, format, state: before } = this, transactions = [];
    let state = before;
    for (const build of builds) {
      const applied = state.applyTransaction(build(state.tr));
      state = applied.state;
      transactions.push(...applied.transactions);
    }
    const plan = planTransaction({ before, after: state, source, format, map: this.snapshots.get(source).map, transactions });
    assert.equal(plan.reason, undefined, `the planner declined an edit of ${JSON.stringify(source)}`);
    this.snapshots.advancePlainWordEdit({ source, plan, beforeDoc: before.doc, afterDoc: state.doc, format, transactions });
    Object.assign(this, { source: plan.source, state });
    if (plan.source === source) this.snapshots.clear();
    this.refreshed = transactionChangesContextDefinition(transactions, format);
    if (this.refreshed) this.reconcile(source, plan.changes, transactions);
  }
  reconcile(source, changes, transactions) {
    const { doc, map } = this.snapshots.get(this.source), { selection } = this.state;
    const tr = applyProjectionUpdate(this.state.tr, doc);
    if (!tr.docChanged) return;
    const mapping = new Mapping();
    for (const transaction of transactions) mapping.appendMapping(transaction.mapping);
    const inverse = mapping.invert(), oldMap = this.snapshots.get(source).map;
    const place = (pos, assoc) => {
      const offset = mapSourceOffset(oldMap.toSource(inverse.map(pos, assoc), assoc), changes, assoc);
      return offset == null ? null : map.toVisual(offset, assoc);
    };
    const anchorAssoc = selection.empty ? 1 : selection.anchor <= selection.head ? -1 : 1;
    const headAssoc = selection.empty ? anchorAssoc : selection.head >= selection.anchor ? 1 : -1;
    const anchor = place(selection.anchor, anchorAssoc), head = place(selection.head, headAssoc);
    tr.setSelection(anchor != null && head != null ? TextSelection.between(tr.doc.resolve(anchor), tr.doc.resolve(head))
      : Selection.near(tr.doc.resolve(Math.min(selection.from, tr.doc.content.size))));
    this.state = this.state.apply(tr);
  }
  /** Undo replaces the source. */
  setSource(source) {
    this.source = source;
    this.state = EditorState.create({ schema, doc: docOf(source, this.format) });
    this.snapshots.clear();
  }
  select(from, to = from) { this.state = this.state.apply(this.state.tr.setSelection(TextSelection.create(this.state.doc, from, to))); }
  typeAt(pos, text, each = () => {}) {
    this.select(pos);
    for (const character of text) {
      this.edit(tr => tr.insertText(character));
      each(character);
    }
  }
  typeAfter(anchor, text, each) { this.typeAt(textAt(this.state.doc, anchor) + anchor.length, text, each); }
  check(source, atoms) {
    assert.equal(this.source, source);
    const fresh = docOf(source, this.format, this.state.doc);
    assert.equal(atomsOf(fresh), atoms);
    assert.equal(atomsOf(this.state.doc), atoms);
    assert.equal(sameTextLayout(this.state.doc, fresh), true, "the live positions are those of a fresh parse");
  }
}

const heading = "# Results\n\nThe numbers are in [Results] above.\n";
const image = "The plot is ![Alt text][fig] here.\n\n[fig]: figure.png\n";
const variants = source => [source, source.replaceAll("\n", "\r\n"), source.replace(/\n$/, "")];

test("references to headings and reference images are atoms that own their exact source", () => {
  for (const [source, atoms, formats = ["markdown", "quarto"]] of [
    [heading, "[Results]"],
    [image, "![Alt text][fig]"],
    ["See [Results][] and [the table][Results].\n\n# Results\n", "[Results][] | [the table][Results]"],
    ["# Results {#sec-res}\n\nIn [results].\n", "[results]"],
    ["# The *big* results\n\nIn [The *big* results] and [The big results].\n", "[The *big* results]"],
    ["Results\n=======\n\nIn [Results].\n", "[Results]"],
    ["> In [Results].\n\n- In [Results].\n\n::: {.note}\n# Results\n:::\n", "[Results] | [Results]", ["markdown"]],
    ["See ![fig][] and ![fig] and ![Alt][fig]{width=50%}.\n\n[fig]: figure.png\n", "![fig][] | ![fig] | ![Alt][fig]{width=50%}"],
  ]) for (const format of formats) for (const variant of variants(source)) {
    const doc = docOf(variant, format);
    assert.equal(atomsOf(doc), atoms, `${format} ${JSON.stringify(variant)}`);
    assert.equal(serialize(doc.toJSON(), format), variant);
  }
});

test("brackets that name nothing, escaped or emphasized ones, and explicit definitions stay as they were", () => {
  for (const format of ["markdown", "quarto"]) {
    for (const [source, shown] of [
      ["# Results\n\nIn [Other], \\[Results\\] and **[Results]**.\n", "In [Other], [Results] and [Results]."],
      ["# Results\n\nThe plot is ![Alt text][fig] here.\n", "The plot is ![Alt text][fig] here."],
      ["# Results\n\nIn [Results] above.\n\n[Results]: https://example.org\n", "In Results above."],
    ]) {
      const doc = docOf(source, format);
      assert.equal(atomsOf(doc), "");
      assert.equal(doc.child(1).textContent, shown);
      assert.equal(serialize(doc.toJSON(), format), source);
    }
    const defined = docOf("# Results\n\nIn [Results] above.\n\n[Results]: https://example.org\n", format);
    const link = defined.nodeAt(textAt(defined.child(1), "Results") + defined.child(0).nodeSize + 1).marks[0];
    assert.equal(link.type.name, "link");
    assert.equal(link.attrs.destination, "https://example.org");
  }
});

for (const format of ["markdown", "quarto"]) {
  for (const [name, example, atom, changed, last] of [
    ["heading reference", heading, "[Results]", "[ResultsZq]", "above"],
    ["reference image", image, "![Alt text][fig]", "![Alt text][figZq]", "here"],
  ]) {
    test(`${format} ${name}: typing beside it, deleting it and editing its source`, () => {
      for (const source of variants(example)) {
        const beside = new Session(source, format);
        beside.typeAt(atomAt(beside.state.doc, atom) + 1, "x");
        assert.equal(beside.refreshed, false);
        beside.check(source.replace(atom, `${atom}x`), atom);

        const removed = new Session(source, format);
        const at = atomAt(removed.state.doc, atom);
        removed.edit(tr => tr.delete(at, at + 1));
        removed.check(source.replace(atom, ""), "");
        removed.typeAfter(last, "y");
        removed.check(source.replace(atom, "").replace(last, `${last}y`), "");

        // The new source names nothing, so it shows as text.
        const edited = new Session(source, format);
        const pos = atomAt(edited.state.doc, atom), { attrs } = edited.state.doc.nodeAt(pos);
        edited.edit(tr => tr.setNodeMarkup(pos, undefined, { ...attrs, value: changed }));
        const next = source.replace(atom, () => changed);
        edited.check(next, "");
        edited.typeAfter(last, "y");
        edited.check(next.replace(last, `${last}y`), "");
        edited.setSource(source);
        edited.check(source, atom);
        edited.typeAfter(last, "y");
        edited.check(source.replace(last, `${last}y`), atom);
      }
    });
  }

  test(`${format}: renaming a heading updates the paragraphs that name it`, () => {
    const session = new Session(heading, format);
    session.typeAfter("Results", "x");
    const renamed = heading.replace("# Results", "# Resultsx");
    assert.equal(session.refreshed, true);
    assert.equal(session.state.selection.head, textAt(session.state.doc, "Resultsx") + "Resultsx".length);
    session.check(renamed, "");
    session.typeAfter("above", "y");
    session.check(renamed.replace("above", "abovey"), "");
    const at = textAt(session.state.doc, "Resultsx") + "Results".length;
    session.edit(tr => tr.delete(at, at + 1));
    session.check(heading.replace("above", "abovey"), "[Results]");
  });

  test(`${format}: typing in a heading that nothing names needs no refresh`, () => {
    for (const source of ["# Results\n\nPlain text and [note] here.\n", `${heading}\n## Other\n`]) {
      const session = new Session(source, format), title = source.includes("Other") ? "Other" : "Results";
      session.typeAfter(title, "xy", () => assert.equal(session.refreshed, false));
      session.check(source.replace(`# ${title}`, `# ${title}xy`), source.includes("Other") ? "[Results]" : "");
    }
  });

  test(`${format}: a reference typed by hand is escaped, as a typed [key] is, and every key is saved`, () => {
    const session = new Session("# Results\n\nSee here.\n", format);
    let typed = "";
    session.typeAfter("See ", "[Results] ", character => {
      typed += /[[\]]/.test(character) ? `\\${character}` : character;
      session.check(`# Results\n\nSee ${typed}here.\n`, "");
    });
  });

  test(`${format}: completing literal brackets makes the reference`, () => {
    const session = new Session("# Results\n\nSee [Resul] here.\n", format);
    session.typeAfter("[Resul", "ts");
    session.check("# Results\n\nSee [Results] here.\n", "[Results]");
    assert.equal(session.state.selection.head, atomAt(session.state.doc, "[Results]") + 1);
    session.typeAfter("here", "y");
    session.check("# Results\n\nSee [Results] herey.\n", "[Results]");
  });

  test(`${format}: a character that makes the reference another construct refreshes it`, () => {
    const session = new Session("# Results\n\nSee [Results] (below).\n", format);
    const at = atomAt(session.state.doc, "[Results]") + 1;
    session.edit(tr => tr.delete(at, at + 1));
    assert.equal(session.refreshed, true);
    session.check("# Results\n\nSee [Results](below).\n", "");
  });

  test(`${format}: adding or removing a named heading or a definition refreshes the document`, () => {
    const changes = (source, build) => {
      const { tr, doc } = EditorState.create({ schema, doc: docOf(source, format) });
      return transactionChangesContextDefinition([build(tr, doc)], format);
    };
    assert.equal(changes(heading, (tr, doc) => tr.delete(0, doc.child(0).nodeSize)), true);
    assert.equal(changes(heading, tr => tr.setBlockType(1, 1, schema.nodes.paragraph)), true);
    assert.equal(changes(heading.slice(2), tr => tr.setBlockType(1, 1, schema.nodes.heading, { level: 1 })), true);
    assert.equal(changes(heading, tr => tr.setNodeMarkup(0, undefined, { ...tr.doc.child(0).attrs, level: 2 })), false);
    const two = image.replace("\n\n", "\n\nMiddle.\n\n");
    assert.equal(changes(two, (tr, doc) => tr.delete(doc.child(0).nodeSize, doc.content.size)), true);
  });
}

/** Each text with its styles, and each object with its source. */
const inlineOutline = block => block.content.content.map(node =>
  `${node.isText ? node.text : `${node.type.name}=${node.attrs.value}`}:${node.marks.map(mark => mark.type.name).join("+")}`).join(" | ");

for (const format of ["markdown", "quarto"]) {
  test(`${format}: bold or italic over a line with a reference is one wrapper, and goes again`, () => {
    for (const [line, atom] of [
      ["The numbers are in [Results] above.", "[Results]"],
      ["[Results] show", "[Results]"],
      ["The plot is ![Alt text][fig] here.", "![Alt text][fig]"],
    ]) for (const [style, token] of [["strong", "**"], ["em", "*"]]) {
      const page = text => `${text}\n\n# Results\n\n[fig]: figure.png\n`;
      const session = new Session(page(line), format), type = schema.marks[style];
      session.select(1, 1 + session.state.doc.child(0).content.size);
      session.edit(tr => tr.addMark(tr.selection.from, tr.selection.to, type.create()));
      session.check(page(token + line + token), "");
      assert.equal(inlineOutline(session.state.doc.child(0)), `${line}:${style}`);
      const { from, to } = session.state.selection;
      assert.equal(session.state.doc.textBetween(from, to), line, "the line stays selected");
      session.edit(tr => tr.removeMark(1, 1 + line.length, type));
      session.check(page(line), atom);
    }
  });

  test(`${format}: completing the first label of a collapsed reference makes the reference`, () => {
    for (const [source, anchor, typed, atom] of [
      ["See [Resul][] here.\n\n# Results\n", "[Resul", "ts", "[Results][]"],
      ["See ![fi][] here.\n\n[fig]: figure.png\n", "![fi", "g", "![fig][]"],
    ]) {
      const session = new Session(source, format);
      session.typeAfter(anchor, typed);
      const next = source.replace(anchor, anchor + typed);
      session.check(next, atom);
      assert.equal(session.state.selection.head, atomAt(session.state.doc, atom) + 1);
      session.typeAfter("here", "y");
      session.check(next.replace("here", "herey"), atom);
    }
  });

  test(`${format}: joining a paragraph that starts with a reference to one that ends with an exclamation mark`, () => {
    const session = new Session("Works!\n\n[Results] show.\n\n# Results\n", format);
    const boundary = session.state.doc.child(0).nodeSize;
    session.select(boundary + 1);
    session.edit(tr => tr.join(boundary));
    session.check("Works![Results] show.\n\n# Results\n", "");
    assert.equal(session.state.selection.head, textAt(session.state.doc, "Works!") + "Works!".length);
    session.typeAfter("show", "n");
    session.check("Works![Results] shown.\n\n# Results\n", "");
  });

  test(`${format}: renaming a heading with an entity updates its reference`, () => {
    const session = new Session("# R&amp;D\n\nIn [R&amp;D] now.\n", format);
    assert.equal(atomsOf(session.state.doc), "[R&amp;D]");
    session.typeAfter("R&D", "x");
    assert.equal(session.refreshed, true);
    session.check("# R&amp;Dx\n\nIn [R&amp;D] now.\n", "");
    session.typeAfter("now", "y");
    session.check("# R&amp;Dx\n\nIn [R&amp;D] nowy.\n", "");
  });

  test(`${format}: inside a style, span or link label a reference stays text and the wrapper stays editable`, () => {
    for (const body of [
      '<span class="x">see [Results] here</span>', "[see [Results] here](https://example.org)", "~~see [Results]~~",
      "*see [Results] now*", "**see ![Alt][fig]**", "~~see ![Alt][fig]~~", "[see ![Alt][fig]](https://example.org)",
    ]) {
      const source = `${body}\n\n# Results\n\n[fig]: figure.png\n`, session = new Session(source, format);
      const before = docOf(`${body}\n\n# Other\n\n[other]: figure.png\n`, format);
      assert.equal(atomsOf(session.state.doc), "", body);
      assert.equal(inlineOutline(session.state.doc.child(0)), inlineOutline(before.child(0)));
      session.typeAfter("see", "n");
      session.check(source.replace("see", "seen"), "");
    }
  });

  test(`${format}: a heading named x leaves tasks and [x] alone`, () => {
    const source = "- [x] done\n- [X] done\n- [ ] open\n\nSee [x] and [the axis][x].\n\n# x\n", doc = docOf(source, format);
    assert.equal(atomsOf(doc), "[the axis][x]");
    assert.equal(doc.child(0).type.name, "bullet_list");
    assert.equal(doc.child(0).textContent, docOf(source.replace("# x", "# y"), format).child(0).textContent);
    assert.equal(serialize(doc.toJSON(), format), source);
  });

  test(`${format}: a line with a reference can become a heading, and a selection over it can be replaced`, () => {
    const turned = new Session("The numbers are in [Results] above.\n\n# Results\n", format);
    turned.edit(tr => tr.setBlockType(1, 1, schema.nodes.heading, { level: 1, format }));
    turned.check("# The numbers are in [Results] above.\n\n# Results\n", "[Results]");

    const replaced = new Session("One [Results] two.\n\nThree four.\n\n# Results\n", format), { doc } = replaced.state;
    replaced.edit(tr => tr.insertText("Z", 1, textAt(doc, "Three") + "Three".length));
    replaced.check("Z four.\n\n# Results\n", "");
  });
}

for (const format of ["markdown", "quarto"]) {
  test(`${format}: a reference keeps its source when text or a break comes beside it`, () => {
    const star = new Session(heading, format);
    star.typeAt(atomAt(star.state.doc, "[Results]"), "*");
    star.check(heading.replace("[Results]", "\\*[Results]"), "[Results]");

    const mark = new Session(heading, format), image = heading.replace("[Results]", "![Results]");
    mark.typeAt(atomAt(mark.state.doc, "[Results]"), "!");
    mark.check(image, "");
    const at = textAt(mark.state.doc, "![Results]");
    mark.edit(tr => tr.delete(at, at + 1));
    mark.check(heading, "[Results]");

    const broken = new Session(heading, format), end = atomAt(broken.state.doc, "[Results]") + 1;
    broken.select(end);
    broken.edit(tr => tr.split(end));
    const split = heading.replace("[Results] above", "[Results]\n\n above");
    broken.check(split, "[Results]");
    broken.typeAfter("above", "y");
    broken.check(split.replace("above", "abovey"), "[Results]");
  });

  test(`${format}: a reference is text while its definition or heading is gone`, () => {
    const source = "The plot is ![Alt text][fig] here.\n\n[fig]: figure.png\n\nLast stays.\n";
    const defined = new Session(source, format), pos = defined.state.doc.child(0).nodeSize;
    const rename = (from, to) => defined.edit(tr => {
      const { attrs } = tr.doc.nodeAt(pos);
      return tr.setNodeMarkup(pos, undefined, { ...attrs, value: attrs.value.replace(from, to) });
    });
    rename("[fig]:", "[pic]:");
    defined.check(source.replace("[fig]:", "[pic]:"), "");
    defined.typeAfter("Last", "y");
    defined.check(source.replace("[fig]:", "[pic]:").replace("Last", "Lasty"), "");
  });

  test(`${format}: a heading turned into a paragraph leaves its reference as text`, () => {
    const session = new Session(heading, format);
    session.edit(tr => tr.setBlockType(1, 1, schema.nodes.paragraph));
    session.check(heading.slice(2), "");
    session.edit(tr => tr.setBlockType(1, 1, schema.nodes.heading, { level: 1, format }));
    session.check(heading, "[Results]");
  });

  test(`${format}: a letter in prose reads only the nodes beside it`, () => {
    const { tr } = EditorState.create({ schema, doc: docOf(`${heading}\nPlain **bold** words.\n`, format) });
    tr.insertText("x", textAt(tr.doc, " words") + 3);
    const before = tr.docs[0], after = tr.doc;
    for (const doc of [before, after]) for (const node of [doc, doc.lastChild]) {
      for (const scan of ["descendants", "nodesBetween", "textBetween", "forEach"]) node[scan] = () => assert.fail(`${scan} ran for a letter`);
    }
    assert.equal(changesMarkdownReferences(tr.steps[0], before, after), false);
  });
}

for (const format of ["markdown", "quarto"]) {
  for (const [name, source, atom, last] of [["heading reference", heading, "[Results]", "above"], ["reference image", image, "![Alt text][fig]", "here"]]) {
    /** A session with the atom selected, or with it and some text on each side. */
    const over = (left = "", right = "") => {
      const session = new Session(source, format), at = atomAt(session.state.doc, atom);
      session.select(at - left.length, at + 1 + right.length);
      return session;
    };
    const saved = (session, next, atoms = "") => {
      session.check(next, atoms);
      session.typeAfter(last, "y");
      session.check(next.replace(last, `${last}y`), atoms);
    };

    test(`${format} ${name}: typing, pasting, composing or deleting over it leaves nothing of its source`, () => {
      for (const [text, escaped] of [["*new*", "\\*new\\*"], ["[x]", "\\[x\\]"], ["[Results", "\\[Results"], ["", ""]]) {
        for (const edit of [
          session => session.edit(tr => text ? tr.insertText(text) : tr.deleteSelection()),
          session => session.edit(tr => (text ? tr.insertText(text) : tr.deleteSelection()).setMeta("paste", true)),
          session => session.edit(tr => tr.insertText("["), tr => tr.insertText(text, tr.selection.from - 1, tr.selection.from)),
        ]) {
          const session = over(), { from } = session.state.selection;
          edit(session);
          assert.equal(session.state.selection.head, from + text.length, "the caret is after the new text");
          saved(session, source.replace(atom, () => escaped));
        }
      }
      const words = over(" ", " ");
      words.edit(tr => tr.deleteSelection());
      saved(words, source.replace(` ${atom} `, ""));

      const same = over();
      same.edit(tr => tr.insertText(atom).setMeta("paste", true));
      saved(same, source, atom);
    });

    test(`${format} ${name}: Enter or two pasted paragraphs over it break the line there`, () => {
      const broken = over();
      broken.edit(tr => tr.deleteSelection().split(tr.selection.from));
      assert.equal(broken.state.selection.head, textAt(broken.state.doc, ` ${last}`), "the caret starts the second part");
      saved(broken, source.replace(atom, "\n\n"));

      const pasted = over(), rows = ["One *x*", "two"].map(text => schema.nodes.paragraph.create(null, schema.text(text)));
      pasted.edit(tr => tr.replaceSelection(Slice.maxOpen(Fragment.from(rows))).setMeta("paste", true));
      saved(pasted, source.replace(atom, () => "One \\*x\\*\n\ntwo"));
    });
  }

  test(`${format}: completing a label that holds an escaped bracket makes the reference`, () => {
    const source = "# Interval \\[0, 1)\n\nSee [Interva \\[0, 1)] here.\n", next = source.replace("Interva ", "Interval ");
    const session = new Session(source, format);
    session.check(source, "");
    session.typeAfter("See [Interva", "l");
    session.check(next, "[Interval \\[0, 1)]");
    session.typeAfter("here", "y");
    session.check(next.replace("here", "herey"), "[Interval \\[0, 1)]");
  });

  test(`${format}: a bracket without its pair in prose asks for no refresh`, () => {
    const source = "# Results\n\nOn [0, 1) we use [0, 1] here.\n", session = new Session(source, format);
    session.typeAfter("On [0, 1) we", "xy", () => assert.equal(session.refreshed, false));
    session.check(source.replace("we", "wexy"), "");
  });

  test(`${format}: deleting a citation keeps the escapes of a reference and of the words in its block`, () => {
    for (const [before, atom, after] of [
      ["# Interval \\[0, 1)\n\n", "[Interval \\[0, 1)]", ""],
      ["# R&amp;D\n\n", "[R&amp;D]", ""],
      ["# R&amp;D\n\n## ", "[R&amp;D]", ""],
      ["", "![a\\_b &amp; c][fig]", "[fig]: figure.png\n\n"],
    ]) {
      const source = `${before}By \\*x\\* [@key] see ${atom} here\n\n${after}Last stays.\n`, session = new Session(source, format);
      const see = textAt(session.state.doc, " see"), from = see - session.state.doc.resolve(see).nodeBefore.nodeSize;
      session.edit(tr => tr.delete(from, see + " see".length));
      const next = source.replace("[@key] see", "");
      session.check(next, atom);
      session.typeAfter("Last", "y");
      session.check(next.replace("Last", "Lasty"), atom);
      session.typeAfter("here", "z");
      session.check(next.replace("Last", "Lasty").replace("here", "herez"), atom);
    }
  });

  test(`${format}: a key in a title reads again only the block that changed`, () => {
    let state = EditorState.create({ schema, doc: docOf("# Results\n\nPlain [note] here.\n\nMore.\n", format) });
    const key = () => {
      const tr = state.tr.insertText("x", 3), step = [tr.steps[0], tr.docs[0], tr.doc];
      state = state.apply(tr);
      return changesMarkdownReferences(...step);
    };
    assert.equal(key(), false);
    for (const index of [1, 2]) Object.defineProperty(state.doc.child(index), "isTextblock", { get: () => assert.fail("an unchanged block was read") });
    assert.equal(key(), false);
  });
}

// A LaTeX logo is the other source atom that only plain prose holds.
for (const format of ["markdown", "quarto"]) {
  test(`${format}: one wrapper covers a logo and a reference, and goes again`, () => {
    const line = "The \\LaTeX{} numbers are in [Results] above.", page = text => `${text}\n\n# Results\n`;
    for (const [style, token] of [["strong", "**"], ["em", "*"]]) {
      const session = new Session(page(line), format), type = schema.marks[style];
      session.check(page(line), "\\LaTeX{} | [Results]");
      session.select(1, 1 + session.state.doc.child(0).content.size);
      session.edit(tr => tr.addMark(tr.selection.from, tr.selection.to, type.create()));
      session.check(page(token + line + token), "");
      assert.equal(inlineOutline(session.state.doc.child(0)), `${line}:${style}`);
      session.edit(tr => tr.removeMark(1, 1 + line.length, type));
      session.check(page(line), "\\LaTeX{} | [Results]");
    }
  });

  test(`${format}: a reference holds the logo of the heading it names`, () => {
    const source = "# The \\LaTeX{} way\n\nSee [The \\LaTeX{} way] here.\n", atoms = "\\LaTeX{} | [The \\LaTeX{} way]";
    const session = new Session(source, format);
    session.check(source, atoms);
    session.typeAfter(" way", "x");
    session.check(source.replace(" way\n", " wayx\n"), "\\LaTeX{} | \\LaTeX{}");
    const at = textAt(session.state.doc, " wayx") + " way".length;
    session.edit(tr => tr.delete(at, at + 1));
    session.check(source, atoms);
    session.typeAfter("here", "y");
    session.check(source.replace("here", "herey"), atoms);
  });

  test(`${format}: a macro declaration stays beside a definition that goes`, () => {
    const source = "Start.\n\n\\newcommand{\\R}{\\mathbb{R}}\n\n[fig]: a.png\n\nSee ![Alt][fig] and \\LaTeX{}.\n";
    const session = new Session(source, format), { doc } = session.state;
    session.check(source, "![Alt][fig] | \\LaTeX{}");
    assert.equal([1, 2].map(index => doc.child(index).type.name).join(), "raw_block,raw_block");
    const from = doc.child(0).nodeSize + doc.child(1).nodeSize;
    session.edit(tr => tr.delete(from, from + doc.child(2).nodeSize));
    session.check(source.replace("[fig]: a.png\n\n", ""), "\\LaTeX{}");
    assert.equal(session.state.doc.child(1).type.name, "raw_block");
  });
}

test("Enter inside a heading of a div that also holds its reference", () => {
  const session = new Session("::: {.note}\n# Results\n\nIn [Results] now.\n:::\n");
  assert.equal(atomsOf(session.state.doc), "[Results]");
  const at = textAt(session.state.doc, "Results") + "Res".length;
  session.select(at);
  session.edit(tr => tr.split(at));
  const split = "::: {.note}\n# Res\n# ults\n\nIn [Results] now.\n:::\n";
  session.check(split, "");
  assert.equal(session.state.selection.head, textAt(session.state.doc, "ults"));
  session.typeAfter("now", "y");
  session.check(split.replace("now", "nowy"), "");
});

test("a paragraph that names a heading keeps the numbers of the cells around it", () => {
  const cell = value => `\`\`\`{r}\n${value}\n\`\`\`\n`;
  const numbers = [], doc = docOf(`${cell(1)}\nIn [Results].\n\n${cell(2)}\n# Results\n`, "quarto");
  doc.descendants(node => { if (node.type.name === "quarto_cell") numbers.push(node.attrs.cellIndex); });
  assert.equal(atomsOf(doc), "[Results]");
  assert.equal(numbers.join(), "0,1");
});
