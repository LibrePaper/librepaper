import assert from "node:assert/strict";
import test from "node:test";
import { Fragment, Schema, Slice } from "prosemirror-model";
import { liftListItem, splitListItem } from "prosemirror-schema-list";
import { EditorState, NodeSelection, Selection, TextSelection } from "prosemirror-state";
import { Mapping, liftTarget } from "prosemirror-transform";
import { exposeBlankParagraphs } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { applyProjectionUpdate, mapSourceOffset, sameTextLayout, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { touchesRawLatex } from "../../web/src/lib/prosemirror/markdown-raw-latex.js";
import { paragraphKeys } from "../../web/src/lib/prosemirror/paragraphs.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";
import { exposeCommittedTableSpaces } from "../../web/src/lib/prosemirror/table-spaces.js";

// Assertions compare strings, numbers and booleans only, never ProseMirror objects.
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const raw = String.raw;
const docFor = (source, format) => schema.nodeFromJSON(parse(source, format));

/** Every node on its own line, with its text or its source. */
function outline(doc) {
  const lines = [];
  doc.descendants(node => { lines.push(`${node.type.name}:${node.isText ? node.text : node.attrs.value ?? ""}`); });
  return lines.join("\n");
}
const sourcesOf = (doc, type) => {
  const values = [];
  doc.descendants(node => { if (node.type.name === type) values.push(node.attrs.value.trim()); });
  return values.join("|");
};

/** The steps of dispatchTransaction in editor.js for edits that leave no empty paragraph waiting for text. */
class Session {
  constructor(source, format = "markdown") {
    Object.assign(this, { source, format, committed: null });
    this.snapshots = createSnapshotCache({
      parse: value => {
        const json = parse(value, format), live = value === this.source ? this.committed?.doc : null;
        exposeBlankParagraphs(json, live);
        if (live) exposeCommittedTableSpaces(json, live);
        return schema.nodeFromJSON(json);
      },
      map: (doc, value) => createPositionMap(doc, value, format),
    });
    this.state = EditorState.create({ schema, doc: this.snapshots.get(source).doc });
    this.committed = this.state;
  }
  dispatch(transaction) {
    const applied = this.state.applyTransaction(transaction);
    this.state = applied.state;
    if (!applied.transactions.some(tr => tr.docChanged)) {
      this.committed = this.state;
      return;
    }
    const { source, format, committed, state } = this, { transactions } = applied;
    const plan = planTransaction({ before: committed, after: state, source, format, map: this.snapshots.get(source).map, transactions });
    assert.equal(plan.reason, undefined, `the planner declined an edit of ${JSON.stringify(source)}`);
    const starts = plan.changes.map(change => change.from);
    assert.equal(new Set(starts).size, starts.length, "the host refuses two changes at one place");
    this.snapshots.advancePlainWordEdit({ source, plan, beforeDoc: committed.doc, afterDoc: state.doc, format, transactions });
    this.source = plan.source;
    this.committed = state;
    if (plan.source === source) this.snapshots.clear();
    if (transactionChangesContextDefinition(transactions, format)) this.refresh(source, plan.changes, transactions);
    this.agrees();
  }
  /** The steps of reconcileAfterCommit in editor.js, without the scroll position. */
  refresh(base, changes, transactions) {
    const { state, source } = this, { selection } = state, snapshot = this.snapshots.get(source);
    const aligned = !selection.$head.parent.content.size && sameTextLayout(state.doc, snapshot.doc);
    const tr = applyProjectionUpdate(state.tr, snapshot.doc);
    if (!tr.docChanged) return;
    const { map } = this.snapshots.get(base), mapping = new Mapping();
    for (const transaction of transactions) mapping.appendMapping(transaction.mapping);
    const inverse = mapping.invert();
    const toNative = (pos, assoc) => {
      const offset = map.toSource(inverse.map(pos, assoc), assoc);
      return Number.isInteger(offset) ? mapSourceOffset(offset, changes, assoc) : null;
    };
    const toVisual = (offset, assoc) => offset == null ? null : snapshot.map.toVisual(offset, assoc) ??
      (source[offset - 1] === "\\" ? snapshot.map.toVisual(offset - 1, assoc) : null);
    const anchorAssoc = selection.empty ? 1 : selection.anchor <= selection.head ? -1 : 1;
    const headAssoc = selection.empty ? anchorAssoc : selection.head >= selection.anchor ? 1 : -1;
    const anchor = aligned ? selection.anchor : toVisual(toNative(selection.anchor, anchorAssoc), anchorAssoc);
    const head = aligned ? selection.head : toVisual(toNative(selection.head, headAssoc), headAssoc);
    const candidate = selection instanceof NodeSelection && anchor != null ? tr.doc.nodeAt(anchor) : null;
    if (candidate?.type === selection.node?.type && candidate && NodeSelection.isSelectable(candidate)) tr.setSelection(NodeSelection.create(tr.doc, anchor));
    else if (anchor != null && head != null) tr.setSelection(TextSelection.between(tr.doc.resolve(anchor), tr.doc.resolve(head)));
    else tr.setSelection(Selection.near(tr.doc.resolve(Math.min(selection.from, tr.doc.content.size))));
    this.state = state.apply(tr);
    this.committed = this.state;
  }
  /** Undo replaces the source. */
  setSource(source) {
    this.source = source;
    this.state = EditorState.create({ schema, doc: this.snapshots.get(source).doc });
    this.committed = this.state;
  }
  agrees() {
    // The view keeps some spaces that the parser hides, as the snapshot does.
    const json = parse(this.source, this.format);
    exposeBlankParagraphs(json, this.state.doc);
    exposeCommittedTableSpaces(json, this.state.doc);
    const fresh = schema.nodeFromJSON(json);
    assert.equal(sameTextLayout(this.state.doc, fresh), true, `the view has the positions of ${JSON.stringify(this.source)}`);
    assert.equal(outline(this.state.doc), outline(fresh));
  }
  find(text) {
    let from = null;
    this.state.doc.descendants((node, pos) => {
      if (from == null && node.isText && node.text.includes(text)) from = pos + node.text.indexOf(text);
    });
    assert.notEqual(from, null, `missing ${text}`);
    return from;
  }
  object(type, value) {
    let found = null;
    this.state.doc.descendants((node, pos) => { if (!found && node.type.name === type && node.attrs.value.trim() === value) found = { node, pos }; });
    assert.notEqual(found, null, `missing ${type} ${value}`);
    return found;
  }
  remove(text) {
    const from = this.find(text);
    this.select(from, from + text.length);
    this.dispatch(this.state.tr.deleteSelection());
  }
  /** The selected text, with the source of each object in it. */
  get selected() {
    const { from, to } = this.state.selection;
    return this.state.doc.textBetween(from, to, "\n", leaf => leaf.attrs.value);
  }
  select(from, to = from) { this.dispatch(this.state.tr.setSelection(TextSelection.create(this.state.doc, from, to))); }
  type(text) { for (const character of text) this.dispatch(this.state.tr.insertText(character)); }
  typeAfter(text, inserted) {
    this.select(this.find(text) + text.length);
    this.type(inserted);
  }
  removeObject(type, value) {
    const { node, pos } = this.object(type, value);
    this.dispatch(this.state.tr.delete(pos, pos + node.nodeSize));
  }
  /** Apply in the source dialog. */
  editObject(type, value, next) {
    const { node, pos } = this.object(type, value);
    this.dispatch(this.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, value: node.attrs.value.replace(value, () => next) }));
  }
}

const page = body => `Before stays.\n\n${body}\n\nAfter stays.\n`;
const logoPage = page(raw`Typeset with \LaTeX{} and enjoy.`);
const macro = raw`\newcommand{\R}{\mathbb{R}}`;
const macroPage = page(`${macro}\n\n${raw`The real line is $\R$.`}`);
const spellings = [["LF", value => value], ["CRLF", value => value.replaceAll("\n", "\r\n")], ["no final line end", value => value.trimEnd()]];

for (const format of ["markdown", "quarto"]) {
  for (const [name, spell] of spellings) {
    test(`${format} ${name}: a logo is one source atom`, () => {
      for (const logo of [raw`\LaTeX{}`, raw`\TeX{}`, raw`\LaTeXe{}`]) {
        const source = spell(logoPage.replace(raw`\LaTeX{}`, () => logo)), doc = docFor(source, format);
        assert.equal(sourcesOf(doc, "raw_inline"), logo);
        assert.equal(serialize(doc.toJSON(), format), source);
        const map = createPositionMap(doc, source, format), at = source.indexOf(logo);
        const { pos } = new Session(source, format).object("raw_inline", logo);
        assert.equal(map.toSource(pos, -1), at);
        assert.equal(map.toSource(pos + 1, 1), at + logo.length);
      }
    });

    test(`${format} ${name}: edits at a logo keep the view and the source together`, () => {
      const source = spell(logoPage), logo = raw`\LaTeX{}`;
      const beside = new Session(source, format);
      beside.select(beside.object("raw_inline", logo).pos + 1);
      beside.type("xy");
      assert.equal(beside.source, source.replace(logo, () => `${logo}xy`));
      beside.setSource(beside.source.replace(`${logo}xy`, () => logo));
      assert.equal(beside.source, source);
      beside.typeAfter("After stays", "!");
      assert.equal(beside.source, source.replace("After stays", "After stays!"));

      for (const next of [raw`\TeX{}`, raw`\LaTeX{Zq}`, raw`\LaTeX`]) {
        const edited = new Session(source, format);
        edited.editObject("raw_inline", logo, next);
        assert.equal(edited.source, source.replace(logo, () => next));
        assert.equal(sourcesOf(edited.state.doc, "raw_inline"), next === raw`\TeX{}` ? next : "");
        edited.typeAfter("After stays", "!");
        assert.equal(edited.source, source.replace(logo, () => next).replace("After stays", "After stays!"));
      }

      const deleted = new Session(source, format);
      deleted.removeObject("raw_inline", logo);
      assert.equal(deleted.source, source.replace(logo, ""));
      deleted.typeAfter("Before stays", "!");
      assert.equal(deleted.source, source.replace(logo, "").replace("Before stays", "Before stays!"));
    });

    test(`${format} ${name}: a macro declaration is one source block`, () => {
      const source = spell(macroPage), doc = docFor(source, format);
      assert.equal(sourcesOf(doc, "raw_block"), macro);
      assert.equal(sourcesOf(doc, "math_inline"), raw`\R`);
      assert.equal(serialize(doc.toJSON(), format), source);

      const edited = new Session(source, format), next = raw`\newcommand{\R}{\mathbf{R}}`;
      edited.editObject("raw_block", macro, next);
      assert.equal(edited.source, source.replace(macro, () => next));
      edited.typeAfter("The real line", "s");
      assert.equal(edited.source, source.replace(macro, () => next).replace("The real line", "The real lines"));

      const deleted = new Session(source, format), newline = name === "CRLF" ? "\r\n" : "\n";
      deleted.removeObject("raw_block", macro);
      const without = source.replace(macro + newline.repeat(2), "");
      assert.equal(deleted.source, without);
      deleted.typeAfter("After stays", "!");
      assert.equal(deleted.source, without.replace("After stays", "After stays!"));
      deleted.setSource(source);
      assert.equal(sourcesOf(deleted.state.doc, "raw_block"), macro);
      deleted.typeAfter("Before stays", "!");
      assert.equal(deleted.source, source.replace("Before stays", "Before stays!"));
    });
  }

  test(`${format}: other text with a backslash stays as it was`, () => {
    for (const [body, atoms, text] of [
      [raw`Bare \LaTeX and \TeX here.`, "", raw`Bare \LaTeX and \TeX here.`],
      [raw`Escaped \\LaTeX{} here.`, "", raw`Escaped \LaTeX{} here.`],
      [raw`Some \hfill{} and \emph{} here.`, "", raw`Some \hfill{} and \emph{} here.`],
      [raw`Full \LaTeX{words} here.`, "", raw`Full \LaTeX{words} here.`],
      [raw`Apart \LaTeX {} here.`, "", raw`Apart \LaTeX {} here.`],
      [raw`Path C:\Temp here.`, "", raw`Path C:\Temp here.`],
      [raw`Math $\text{\LaTeX{}}$ here.`, "", "Math  here."],
      ["Code `\\LaTeX{}` here.", "`\\LaTeX{}`", "Code  here."],
      [raw`Link [the \LaTeX{} manual](https://example.org) here.`, "", raw`Link the \LaTeX{} manual here.`],
    ]) {
      const source = page(body), doc = docFor(source, format);
      assert.equal(sourcesOf(doc, "raw_inline"), atoms, body);
      assert.equal(doc.child(1).textContent, text);
      assert.equal(serialize(doc.toJSON(), format), source);
    }
    const title = `---\ntitle: ${raw`Using \LaTeX{} well`}\n---\n\nText.\n`, doc = docFor(title, format);
    assert.equal(doc.firstChild.type.name, "metadata_title");
    assert.equal(doc.firstChild.textContent, raw`Using \LaTeX{} well`);
    assert.equal(serialize(doc.toJSON(), format), title);
  });

  test(`${format}: complete declarations are one block and anything else stays prose`, () => {
    for (const body of [
      raw`\newcommand*{\R}{\mathbb{R}}`,
      raw`\newcommand\R{\mathbb{R}}`,
      raw`\newcommand{\norm}[1]{\lVert #1 \rVert}`,
      raw`\newcommand{\ave}[2][x]{\langle #1, {#2} \rangle}`,
      raw`\renewcommand{\vec}[1]{\mathbf{#1}}`,
      raw`\providecommand{\R}{\mathbb{R}}`,
      raw`\def\R{\mathbb{R}}`,
      raw`\def\half#1{\frac{#1}{2}}`,
      `${macro}\n${raw`\newcommand{\N}{\mathbb{N}}`}`,
      raw`\newcommand{\pair}[2]{%` + "\n" + raw`  \left( #1, #2 \right)%` + "\n}",
    ]) for (const [, spell] of spellings.slice(0, 2)) {
      const source = spell(page(body)), doc = docFor(source, format);
      assert.equal(doc.childCount, 3, body);
      assert.equal(sourcesOf(doc, "raw_block"), spell(body));
      assert.equal(serialize(doc.toJSON(), format), source);
    }
    for (const body of [
      `Prose above.\n${macro}`,
      `${macro}\nProse below.`,
      `${macro} and prose`,
      raw`\newcommand{\R}{\mathbb{R}`,
      raw`\newcommand{\R}{\mathbb{R}}}`,
      raw`\newcommand{\R}`,
      raw`\\newcommand{\R}{x}`,
      raw`\def\pair(#1){x}`,
      raw`\definecolor{shade}{gray}{0.9}`,
    ]) {
      const source = page(body), doc = docFor(source, format);
      assert.equal(doc.childCount, 3, body);
      assert.equal(doc.child(1).type.name, "paragraph", body);
      assert.equal(serialize(doc.toJSON(), format), source);
    }
  });

  test(`${format}: typed LaTeX is saved escaped and stays text`, () => {
    for (const [typed, saved] of [
      [raw`\LaTeX{}`, raw`\\LaTeX\{\}`],
      [raw`\newcommand{\R}{x}`, raw`\\newcommand\{\\R\}\{x\}`],
    ]) {
      const inside = new Session(page("Alpha beta."), format);
      inside.typeAfter("Alpha ", `${typed}!`);
      assert.equal(inside.source, page(`Alpha ${saved}!beta.`));
      const whole = new Session(page("Alpha"), format), from = whole.find("Alpha");
      whole.select(from, from + 5);
      whole.type(typed);
      assert.equal(whole.source, page(saved));
      assert.equal(whole.state.doc.child(1).type.name, "paragraph");
      assert.equal(whole.state.doc.child(1).textContent, typed);
      whole.typeAfter("After stays", "!");
      assert.equal(whole.source, page(saved).replace("After stays", "After stays!"));
    }
  });

  test(`${format}: an edit that completes an object shows the object`, () => {
    const logo = new Session(page(raw`Typeset with \LaTeXx{} here.`), format), x = logo.find("Xx") + 1;
    logo.select(x, x + 1);
    logo.dispatch(logo.state.tr.deleteSelection());
    assert.equal(logo.source, page(raw`Typeset with \LaTeX{} here.`));
    assert.equal(sourcesOf(logo.state.doc, "raw_inline"), raw`\LaTeX{}`);
    assert.equal(logo.state.selection.head, logo.object("raw_inline", raw`\LaTeX{}`).pos + 1, "the caret is after the logo");
    logo.typeAfter(" here", "!");
    assert.equal(logo.source, page(raw`Typeset with \LaTeX{} here!.`));

    const declared = new Session(page(`${macro} note`), format);
    declared.remove(" note");
    assert.equal(declared.source, page(macro));
    assert.equal(sourcesOf(declared.state.doc, "raw_block"), macro);
    assert.equal(declared.state.selection.head, declared.find("After stays"), "the caret is in the next paragraph");
    declared.typeAfter("After stays", "!");
    assert.equal(declared.source, page(macro).replace("After stays", "After stays!"));
  });

  test(`${format}: a logo inside a style stays styled text until the style goes`, () => {
    const styled = raw`See *The \LaTeX{} Companion* on \LaTeX{} now.`;
    const session = new Session(page(styled), format), title = raw`The \LaTeX{} Companion`;
    assert.equal(sourcesOf(session.state.doc, "raw_inline"), raw`\LaTeX{}`);
    const from = session.find(title);
    assert.equal(session.state.doc.nodeAt(from).marks.map(mark => mark.type.name).join(), "em");
    session.dispatch(session.state.tr.removeMark(from, from + title.length, schema.marks.em));
    assert.equal(session.source, page(styled.replaceAll("*", "")));
    assert.equal(sourcesOf(session.state.doc, "raw_inline"), raw`\LaTeX{}|\LaTeX{}`);
    session.typeAfter("Companion", "s");
    assert.equal(session.source, page(styled.replaceAll("*", "").replace("Companion", "Companions")));
  });

  const styles = [
    ["strong", {}, "**", "**"], ["em", {}, "*", "*"],
    ["code", { sourceOpen: "`", sourceClose: "`" }, "`", "`"],
    ["link", { destination: "https://example.org", sourceOpen: "[", sourceClose: "](https://example.org)" }, "[", "](https://example.org)"],
  ];
  const line = raw`Typeset with \LaTeX{} and enjoy.`, logo = raw`\LaTeX{}`;
  /** The positions of some text of the line. Its ends may lie at the logo. */
  const select = (session, text) => {
    const { pos } = session.object("raw_inline", logo), [before, after] = text.split(logo);
    session.select(pos - before.length, pos + 1 + after.length);
    assert.equal(session.selected, text);
  };
  const add = (session, type, attrs = {}) => {
    const { from, to } = session.state.selection;
    session.dispatch(session.state.tr.addMark(from, to, schema.marks[type].create(attrs)));
  };
  const remove = (session, type) => {
    const { from, to } = session.state.selection;
    session.dispatch(session.state.tr.removeMark(from, to, schema.marks[type]));
  };

  for (const [type, attrs, open, close] of styles) {
    test(`${format} ${type}: one wrapper covers a logo and the words beside it`, () => {
      for (const text of [line, raw`\LaTeX{} and`, raw`with \LaTeX{}`, logo]) {
        const session = new Session(page(line), format), styled = page(line.replace(text, () => open + text + close));
        select(session, text);
        add(session, type, attrs);
        assert.equal(session.source, styled);
        assert.equal(sourcesOf(session.state.doc, "raw_inline"), type === "code" ? open + text + close : "");
        assert.equal(session.selected, type === "code" ? open + text + close : text, "the selection stays");
        if (type === "strong" || type === "em") {
          remove(session, type);
          assert.equal(session.source, page(line));
          assert.equal(sourcesOf(session.state.doc, "raw_inline"), logo);
          assert.equal(session.selected, text);
          add(session, type, attrs);
          assert.equal(session.source, styled);
        }
        session.typeAfter("After stays", "!");
        assert.equal(session.source, styled.replace("After stays", "After stays!"));
        session.setSource(page(line));
        assert.equal(sourcesOf(session.state.doc, "raw_inline"), logo);
        session.typeAfter("Typeset", "s");
        assert.equal(session.source, page(line.replace("Typeset", "Typesets")));
      }
    });
  }

  test(`${format}: two styles and two paragraphs keep one wrapper each`, () => {
    const both = new Session(page(line), format);
    select(both, line);
    add(both, "strong");
    add(both, "em");
    assert.equal(both.source, page(`***${line}***`));
    assert.equal(both.selected, line);
    remove(both, "em");
    assert.equal(both.source, page(`**${line}**`));
    remove(both, "strong");
    assert.equal(both.source, page(line));
    assert.equal(sourcesOf(both.state.doc, "raw_inline"), logo);

    const [one, two] = [raw`One \LaTeX{} a.`, raw`Two \TeX{} b.`];
    const paragraphs = new Session(page(`${one}\n\n${two}`), format);
    paragraphs.select(paragraphs.find("One"), paragraphs.find(" b.") + 3);
    add(paragraphs, "strong");
    assert.equal(paragraphs.source, page(`**${one}**\n\n**${two}**`));
    assert.equal(paragraphs.selected, `${one}\n${two}`);
    paragraphs.typeAfter("After stays", "!");
    assert.equal(paragraphs.source, page(`**${one}**\n\n**${two}**`).replace("After stays", "After stays!"));
  });

  test(`${format}: bold over another object is saved as before`, () => {
    for (const [body, saved] of [
      ["Say `x` and go.", "**Say **`x`** and go.**"],
      [raw`Say @key and \LaTeX{} go.`, raw`**Say **@key** and \LaTeX{} go.**`],
    ]) {
      const source = page(body), before = new Session(source, format).state, from = before.doc.child(0).nodeSize + 1;
      const tr = before.tr.addMark(from, from + before.doc.child(1).content.size, schema.marks.strong.create());
      const plan = planTransaction({ before, after: before.apply(tr), source, format, map: createPositionMap(before.doc, source, format), transactions: [tr] });
      assert.equal(plan.reason, undefined);
      assert.equal(plan.source, page(saved));
    }
  });

  const pipes = raw`| The \LaTeX{} cell | b |` + "\n| --- | --- |\n| c | d |";
  const later = (session, saved) => {
    session.typeAfter("After stays", "!");
    assert.equal(session.source, page(saved).replace("After stays", "After stays!"));
  };

  test(`${format}: typing, pasting or cutting over a logo is saved like an edit of its source text`, () => {
    for (const body of [line, raw`# The \LaTeX{} title`, raw`- The \LaTeX{} item` + "\n- b", raw`> The \LaTeX{} quote`,
      raw`![The \LaTeX{} mark](mark.png)`, pipes]) {
      for (const [text, escaped] of [["*new*", raw`\*new\*`], ["x|y", raw`x\|y`], ["\\", raw`\\`], ["", ""]]) {
        const saved = body.replace(logo, () => escaped);
        const edits = text ? [session => session.type(text), session => session.dispatch(session.state.tr.insertText(text).setMeta("paste", true))]
          : [session => session.dispatch(session.state.tr.deleteSelection())];
        for (const edit of edits) {
          const session = new Session(page(body), format), { pos } = session.object("raw_inline", logo);
          select(session, logo);
          edit(session);
          assert.equal(session.source, page(saved));
          assert.equal(session.state.selection.head, pos + text.length, "the caret is after the new text");
          later(session, saved);
        }
      }
    }
    const words = new Session(page(line), format);
    select(words, raw`with \LaTeX{} and`);
    words.dispatch(words.state.tr.insertText("*or*").setMeta("paste", true));
    assert.equal(words.source, page(raw`Typeset \*or\* enjoy.`));
    later(words, raw`Typeset \*or\* enjoy.`);

    const same = new Session(page(line), format);
    select(same, logo);
    same.dispatch(same.state.tr.insertText(logo).setMeta("paste", true));
    assert.equal(same.source, page(line));
    assert.equal(sourcesOf(same.state.doc, "raw_inline"), logo);
    later(same, line);
  });

  test(`${format}: cutting a logo that fills an outer cell keeps the table`, () => {
    for (const [row, saved] of [[raw`\LaTeX{} | b`, "| | b"], [raw`b | \LaTeX{}`, "b | |"]]) {
      const table = first => `${first}\n--- | ---\nc | d`, session = new Session(page(table(row)), format);
      select(session, logo);
      session.dispatch(session.state.tr.deleteSelection());
      assert.equal(session.source, page(table(saved)));
      assert.equal(session.state.doc.child(1).type.name, "table");
      later(session, table(saved));
    }
  });

  test(`${format}: Enter over a logo breaks the line there`, () => {
    const split = session => {
      const tr = session.state.tr.deleteSelection();
      session.dispatch(tr.split(tr.selection.from));
    };
    const splitItem = session => splitListItem(schema.nodes.list_item)(session.state, tr => session.dispatch(tr));
    for (const [body, selected, enter, saved, next] of [
      [line, logo, split, "Typeset with \n\n and enjoy.", " and enjoy"],
      [line, raw`with \LaTeX{} and`, split, "Typeset \n\n enjoy.", " enjoy"],
      [raw`# The \LaTeX{} title`, logo, split, "# The \n#  title", " title"],
      [raw`- The \LaTeX{} item` + "\n- b", logo, splitItem, "- The \n-  item\n- b", "item"],
    ]) {
      const session = new Session(page(body), format);
      select(session, selected);
      enter(session);
      assert.equal(session.source, page(saved));
      assert.equal(session.state.selection.head, session.find(next), "the caret starts the second part");
      later(session, saved);
    }
    const cell = new Session(page(pipes), format);
    select(cell, logo);
    const view = { state: cell.state, composing: false, dispatch: () => assert.fail("Enter changed a cell") };
    const keys = paragraphKeys({ format });
    assert.equal(keys.props.handleKeyDown.call(keys, view, { key: "Enter" }), true);
  });

  test(`${format}: two paragraphs pasted over a logo`, () => {
    for (const [selected, saved] of [
      [logo, raw`Typeset with One \*x\*` + "\n\ntwo and enjoy."],
      [raw`with \LaTeX{} and`, raw`Typeset One \*x\*` + "\n\ntwo enjoy."],
    ]) {
      const session = new Session(page(line), format);
      select(session, selected);
      const rows = ["One *x*", "two"].map(text => schema.nodes.paragraph.create(null, schema.text(text)));
      session.dispatch(session.state.tr.replaceSelection(Slice.maxOpen(Fragment.from(rows))).setMeta("paste", true));
      assert.equal(session.source, page(saved));
      assert.equal(session.state.selection.head, session.find("two") + 3, "the caret is after the pasted text");
      later(session, saved);
    }
  });

  test(`${format}: words beside a logo stay editable in every kind of text`, () => {
    for (const [body, atoms] of [
      [raw`<span class="x">The \LaTeX{} manual</span>`, ""],
      [raw`[The \LaTeX{} manual]{.x}`, ""],
      [raw`~~The \LaTeX{} manual~~`, ""],
      [raw`# The \LaTeX{} title`, logo],
      [raw`![The \LaTeX{} mark](mark.png)`, logo],
      [raw`- The \LaTeX{} item` + "\n- b", logo],
      [raw`> The \LaTeX{} quote`, logo],
      ["Note[^1].\n\n" + raw`[^1]: The \LaTeX{} note.`, logo],
      ["Term\n" + raw`:   The \LaTeX{} system`, logo],
      [raw`| The \LaTeX{} cell | b |` + "\n| --- | --- |\n| c | d |", logo],
    ]) {
      const session = new Session(page(body), format);
      assert.equal(sourcesOf(session.state.doc, "raw_inline"), atoms, body);
      session.typeAfter("The", "x");
      assert.equal(session.source, page(body).replace("The", "Thex"));
      session.typeAfter("After stays", "!");
      assert.equal(session.source, page(body).replace("The", "Thex").replace("After stays", "After stays!"));
    }
  });

  test(`${format}: a paragraph with a logo becomes a heading and a paragraph again`, () => {
    const session = new Session(page(line), format), from = session.find("Typeset");
    session.select(from);
    session.dispatch(session.state.tr.setBlockType(from, from, schema.nodes.heading, { level: 2 }));
    assert.equal(session.source, page(`## ${line}`));
    assert.equal(session.state.selection.head, from);
    session.dispatch(session.state.tr.setBlockType(from, from, schema.nodes.paragraph));
    assert.equal(session.source, page(line));
    session.typeAfter("After stays", "!");
    assert.equal(session.source, page(line).replace("After stays", "After stays!"));
  });

  test(`${format}: a declaration left alone in its paragraph becomes a source block`, () => {
    const declaration = raw`\newcommand{\R}{\mathbb{R}}`;
    for (const [body, saved, edit] of [
      [`## ${declaration}`, declaration, session => {
        const at = session.find(declaration);
        session.select(at);
        session.dispatch(session.state.tr.setBlockType(at, at, schema.nodes.paragraph));
      }],
      [raw`\newcommand{\R}{\mathbb` + "\n\n{R}}", declaration, session => {
        const at = session.find("{R}}");
        session.select(at);
        session.dispatch(session.state.tr.join(at - 1));
      }],
      [raw`\newcommnd{\R}{\mathbb{R}}`, declaration, session => {
        session.select(session.find("nd{"));
        session.dispatch(session.state.tr.insertText("a").setMeta("paste", true));
      }],
    ]) {
      const session = new Session(page(body), format);
      edit(session);
      assert.equal(session.source, page(saved));
      assert.equal(sourcesOf(session.state.doc, "raw_block"), declaration);
      assert.equal(session.state.selection.head, session.find("After stays"), "the caret is in the next paragraph");
      session.typeAfter("After stays", "!");
      assert.equal(session.source, page(saved).replace("After stays", "After stays!"));
    }

    const split = new Session(page(`${declaration} words`), format), at = split.find("words");
    split.select(at);
    split.dispatch(split.state.tr.split(at));
    assert.equal(split.source, page(`${declaration} \n\nwords`));
    assert.equal(sourcesOf(split.state.doc, "raw_block"), declaration);
    assert.equal(split.state.selection.head, split.find("words"), "the caret is before the words");
    split.type("x");
    assert.equal(split.source, page(`${declaration} \n\nxwords`));
  });

  const words = "Alpha beta. ";
  const asks = tr => transactionChangesContextDefinition([tr], format);

  test(`${format}: a letter in a long paragraph asks for no refresh and does not read the paragraph`, () => {
    const long = words.repeat(500).trim();
    for (const body of [long, raw`\foo ${long}`, `${long} ${raw`\foo`} ${long}`]) {
      const { state } = new Session(page(body), format), at = state.doc.child(0).nodeSize + 3000, tr = state.tr.insertText("x", at);
      assert.equal(asks(tr), false);
      for (const [doc, to] of [[state.doc, at], [tr.doc, at + 1]]) {
        const paragraph = doc.child(1), read = paragraph.textBetween;
        Object.defineProperties(paragraph, {
          textContent: { get: () => assert.fail("the whole paragraph was read") },
          textBetween: { value(start, end, ...rest) {
            assert.ok(end - start < 30, "only the text near the edit is read");
            return read.call(this, start, end, ...rest);
          } },
        });
        assert.equal(touchesRawLatex(doc, at, to), false);
      }
    }
  });

  test(`${format}: a logo that appears or ends at any of its characters asks for a refresh`, () => {
    for (const name of [logo, raw`\TeX{}`, raw`\LaTeXe{}`]) for (const before of [words.repeat(9), "*a*"]) {
      for (let index = 1; index < name.length; index++) {
        const broken = `${name.slice(0, index)}x${name.slice(index)}`;
        const session = new Session(page(`${before}${broken} ${words.repeat(9)}`.trim()), format), at = session.find(broken) + index;
        session.select(at, at + 1);
        session.dispatch(session.state.tr.deleteSelection());
        assert.equal(sourcesOf(session.state.doc, "raw_inline"), name, broken);
      }
      const atom = new Session(page(`${before}${name} ${words.trim()}`), format), { pos } = atom.object("raw_inline", name);
      assert.equal(asks(atom.state.tr.delete(pos, pos + 1)), true);
      for (const at of [pos, pos + 1]) assert.equal(asks(atom.state.tr.insertText("x", at)), false, "typing beside the object");
      // In a style the logo is text.
      const styled = new Session(page(`**${words}${name} ${words.trim()}**`), format), start = styled.find(name);
      for (let index = 0; index <= name.length; index++) {
        assert.equal(asks(styled.state.tr.insertText("x", start + index)), index > 0 && index < name.length, `${name} at ${index}`);
      }
    }
  });

  test(`${format}: a declaration that appears or ends at either edge asks for a refresh`, () => {
    const declaration = raw`\newcommand{\R}{${words.repeat(50)}}`;
    for (const [body, offset] of [[`x${declaration}`, 0], [`${declaration}x`, declaration.length]]) {
      const session = new Session(page(body), format), at = session.find(body) + offset;
      session.select(at, at + 1);
      session.dispatch(session.state.tr.deleteSelection());
      assert.equal(sourcesOf(session.state.doc, "raw_block"), declaration);
    }
    // As text the last group reads `{\}`, which looks open. The source closes it.
    const nested = raw`\newcommand{\nl}{\\}`, opened = new Session(page(`x${nested}`), format), from = opened.find(raw`x\newcommand`);
    opened.select(from, from + 1);
    opened.dispatch(opened.state.tr.deleteSelection());
    assert.equal(sourcesOf(opened.state.doc, "raw_block"), nested);
    opened.typeAfter("After stays", "!");
    assert.equal(opened.source, page(nested).replace("After stays", "After stays!"));
    // Typed LaTeX is saved escaped and stays text.
    const typed = new Session(page(raw`\\def\\R\{x\}`), format), text = raw`\def\R{x}`, at = typed.find(text);
    for (const edge of [at, at + text.length]) assert.equal(asks(typed.state.tr.insertText("x", edge)), true);
  });

  test(`${format}: lifting a declaration out of a list or quote asks for a refresh`, () => {
    for (const [text, expected] of [[raw`\newcommand{\R}{x}`, true], ["Plain words", false]]) {
      for (const marker of ["- ", "> "]) {
        const session = new Session(page(marker + text), format);
        session.select(session.find(text));
        const { state } = session;
        let tr = null;
        if (marker === "- ") liftListItem(schema.nodes.list_item)(state, made => { tr = made; });
        else {
          const range = state.selection.$from.blockRange();
          tr = state.tr.lift(range, liftTarget(range));
        }
        assert.equal(tr.doc.child(1).type.name, "paragraph");
        const from = tr.mapping.map(tr.steps[0].from, -1), to = tr.mapping.map(tr.steps[0].to, 1);
        assert.equal(touchesRawLatex(tr.doc, from, to), expected);
        if (expected) assert.equal(transactionChangesContextDefinition([tr], format), true);
      }
    }
  });
}
