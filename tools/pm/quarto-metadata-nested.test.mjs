import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { exposeBlankParagraphs } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { applyProjectionUpdate, sameTextLayout, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";

// Assertions compare strings, numbers and booleans only, never ProseMirror objects.
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const format = "quarto";
const page = front => `---\n${front}\n---\n\nBefore stays.\n\nAfter stays.\n`;

/** "kind=text" for each metadata field, in document order. */
function fieldsOf(doc) {
  const out = [];
  doc.forEach(node => { if (node.type.name === "metadata_field") out.push(`${node.attrs.kind}=${node.textContent}`); });
  return out.join("; ");
}
const fields = (source, language = format) => fieldsOf(schema.nodeFromJSON(parse(source, language)));

/** The steps of dispatchTransaction in editor.js that apply without an Enter that waits for text. */
class Session {
  constructor(source) {
    this.source = source;
    this.pending = [];
    this.snapshots = createSnapshotCache({
      parse: value => {
        const json = parse(value, format);
        exposeBlankParagraphs(json, value === this.source ? this.committed?.doc : null);
        return schema.nodeFromJSON(json);
      },
      map: (doc, value) => createPositionMap(doc, value, format),
    });
    this.state = this.committed = EditorState.create({ schema, doc: this.snapshots.get(source).doc });
  }
  /** Returns the planner's reason when it declines, and undefined when the edit is saved. */
  dispatch(transaction) {
    const applied = this.state.applyTransaction(transaction);
    this.state = applied.state;
    this.pending.push(...applied.transactions);
    const { source, committed, state, pending: transactions } = this;
    let plan;
    try {
      plan = planTransaction({ before: committed, after: state, source, format, map: this.snapshots.get(source).map, transactions });
    } catch { plan = { reason: "planner-failed" }; }
    if (plan.reason) return plan.reason;
    this.snapshots.advancePlainWordEdit({ source, plan, beforeDoc: committed.doc, afterDoc: state.doc, format, transactions });
    this.source = plan.source;
    this.committed = state;
    if (plan.source === source) this.snapshots.clear();
    this.pending = [];
    if (transactionChangesContextDefinition(transactions, format)) {
      this.state = this.state.apply(applyProjectionUpdate(this.state.tr, this.snapshots.get(this.source).doc));
      this.committed = this.state;
    }
    return undefined;
  }
  /** Undo and remote edits replace the source. */
  setSource(next) {
    this.source = next;
    this.pending = [];
    this.state = this.committed = EditorState.create({ schema, doc: this.snapshots.get(next).doc });
  }
  find(text) {
    let from = null;
    this.state.doc.descendants((node, pos) => {
      if (from == null && node.isText && node.text.includes(text)) from = pos + node.text.indexOf(text);
    });
    assert.notEqual(from, null, `missing ${text}`);
    return from;
  }
  /** The content start of the first field of this kind. */
  field(kind) {
    let start = null;
    this.state.doc.forEach((node, pos) => { if (start == null && node.attrs.kind === kind) start = pos + 1; });
    assert.notEqual(start, null, `missing ${kind}`);
    return start;
  }
  replace(text, next) {
    const from = this.find(text), { tr } = this.state;
    return this.dispatch(next ? tr.insertText(next, from, from + text.length) : tr.delete(from, from + text.length));
  }
  /** Types at `pos`, one character per transaction, and expects each to be saved. */
  type(pos, text) {
    for (const character of text) {
      assert.equal(this.dispatch(this.state.tr.insertText(character, pos++)), undefined, `${character} is saved`);
      assert.equal(this.fresh, true, "the view has the layout of a fresh parse");
    }
  }
  typeAfter(text, typed) { this.type(this.find(text) + text.length, typed); }
  get fresh() {
    const doc = schema.nodeFromJSON(parse(this.source, format));
    return sameTextLayout(this.state.doc, doc) && fieldsOf(this.state.doc) === fieldsOf(doc);
  }
}

const examples = [
  ["footer", "Acme Corp. Confidential", `format:
  revealjs:
    footer: "Acme Corp. Confidential"
    logo: logo.png`],
  ["section", "Guide", `website:
  sidebar:
    style: docked
    contents:
      - section: "Guide"
        contents:
          - intro.qmd
          - setup.qmd`],
  ["part", "Methods", `book:
  chapters:
    - index.qmd
    - part: "Methods"
      chapters:
        - design.qmd
        - sampling.qmd`],
  ["book-title", "My Book", `project:
  type: book

book:
  title: "My Book"
  chapters:
    - index.qmd
    - intro.qmd`],
];

for (const [kind, text, front] of examples) {
  const variants = [
    ["as written", page(front)],
    ["with CRLF", page(front).replaceAll("\n", "\r\n")],
    ["without a final line end", page(front).slice(0, -1)],
    ["without quotes", page(front.replace(`"${text}"`, text))],
    ["in single quotes", page(front.replace(`"${text}"`, `'${text}'`))],
  ];
  for (const [name, source] of variants) {
    test(`${kind} ${name}: the value is text and every other byte stays`, () => {
      assert.equal(fields(source), `${kind}=${text}`);
      assert.equal(serialize(parse(source, format), format), source);

      const session = new Session(source);
      session.typeAfter(text, "sx");
      assert.equal(session.source, source.replace(text, `${text}sx`));
      assert.equal(session.replace(`${text}sx`, "Zebra"), undefined);
      assert.equal(session.source, source.replace(text, "Zebra"));
      session.typeAfter("Before", "!");
      session.typeAfter("After", "?");
      const edited = source.replace(text, "Zebra").replace("Before", "Before!").replace("After", "After?");
      assert.equal(session.source, edited);

      session.setSource(source);
      assert.equal(fieldsOf(session.state.doc), `${kind}=${text}`);
      session.typeAfter(text, "y");
      assert.equal(session.source, source.replace(text, `${text}y`));
    });

    test(`${kind} ${name}: an emptied value keeps its place`, () => {
      const session = new Session(source), plain = name === "without quotes";
      const spelled = value => source.replace(text, plain ? `"${value}"` : value);
      assert.equal(session.replace(text, ""), undefined);
      assert.equal(session.source, spelled(""));
      assert.equal(session.fresh, true);
      session.typeAfter("After", "?");
      session.type(session.field(kind), "New");
      assert.equal(session.source, spelled("New").replace("After", "After?"));
    });
  }

  test(`${kind}: a plain value gets quotes when YAML needs them`, () => {
    const source = page(front.replace(`"${text}"`, text)), session = new Session(source);
    session.typeAfter(text, ": x # y");
    assert.equal(session.source, source.replace(text, `"${text}: x # y"`));
    session.typeAfter("Before", "!");
    assert.equal(session.source, source.replace(text, `"${text}: x # y"`).replace("Before", "Before!"));
  });

  test(`${kind}: a declined edit leaves the source, and taking it back allows later edits`, () => {
    const source = page(front), session = new Session(source), end = session.find(text) + text.length;
    assert.equal(typeof session.dispatch(session.state.tr.insertText('"', end)), "string");
    assert.equal(session.source, source);
    assert.equal(session.dispatch(session.state.tr.delete(end, end + 1)), undefined);
    session.typeAfter("Before", "!");
    session.typeAfter(text, "s");
    assert.equal(session.source, source.replace("Before", "Before!").replace(text, `${text}s`));
  });

  test(`${kind}: Enter does what it does in a subtitle`, () => {
    const subtitle = new Session(page('subtitle: "Some words"'));
    const wanted = subtitle.dispatch(subtitle.state.tr.split(subtitle.find("Some") + 2));
    assert.equal(typeof wanted, "string", "a subtitle declines Enter");
    const source = page(front), session = new Session(source), at = session.find(text) + 2;
    assert.equal(session.dispatch(session.state.tr.split(at)), wanted);
    assert.equal(session.source, source);
    assert.equal(session.dispatch(session.state.tr.join(at + 1)), undefined);
    session.typeAfter("Before", "!");
    assert.equal(session.source, source.replace("Before", "Before!"));
  });
}

const full = page(`title: Chapter
subtitle: Sub
book: # the whole book
  title: Whole
  chapters:
    - index.qmd
    - part: Methods
      chapters:
        - design.qmd
    - part: theory.qmd
      chapters: [proofs.qmd]
    - part: "Results" # last
website:
  sidebar:
    - id: one
      contents:
        - section: Alpha
          contents:
            - section: Beta
              contents:
                - beta.qmd
            - text: "---"
    - id: two
      contents:
      - section: Gamma
keywords: kiwi`);

test("several parts, nested sections and several sidebars keep their order beside the other fields", () => {
  const list = "subtitle=Sub; book-title=Whole; part=Methods; part=Results; section=Alpha; section=Beta; section=Gamma; keywords=kiwi";
  assert.equal(fields(full), list);
  const doc = schema.nodeFromJSON(parse(full, format));
  assert.equal(doc.firstChild.type.name, "metadata_title");
  assert.equal(doc.firstChild.textContent, "Chapter");
  for (const text of ["Chapter", "Sub", "Whole", "Methods", "Results", "Alpha", "Beta", "Gamma", "kiwi"]) {
    const session = new Session(full);
    session.typeAfter(text, "x");
    assert.equal(session.source, full.replace(text, `${text}x`));
    session.typeAfter("After", "?");
    assert.equal(session.source, full.replace(text, `${text}x`).replace("After", "After?"));
  }
});

test("a part or a section that names a document stays hidden, and text cannot become one", () => {
  assert.equal(fields(page("book:\n  chapters:\n    - part: theory.qmd")), "");
  assert.equal(fields(page('website:\n  sidebar:\n    contents:\n      - section: "guide/index.ipynb"')), "");
  for (const [kind, text, front] of examples.filter(([name]) => name === "part" || name === "section")) {
    const source = page(front), session = new Session(source);
    assert.equal(typeof session.replace(text, "theory.qmd"), "string", kind);
    assert.equal(session.source, source);
  }
});

test("a footer shows Markdown as its literal text, like a subtitle", () => {
  const source = page('format:\n  revealjs:\n    footer: "[Site](https://example.org) *draft*" # note');
  assert.equal(fields(source), "footer=[Site](https://example.org) *draft*");
  const session = new Session(source);
  session.typeAfter("draft", "s");
  assert.equal(session.source, source.replace("draft", "drafts"));
});

test("comments and block scalars around a value do not hide it", () => {
  const source = page("format:\n  revealjs: # slides\n    # a note\n    notes: |\n      footer: Not this\n\n      title: Nor this\n    footer: Shown");
  assert.equal(fields(source), "footer=Shown");
});

const footer = value => `format:\n  revealjs:\n    footer: ${value}`;
const hidden = [
  "params:\n  year: 2024\n  region: \"North\"",
  "format: revealjs",
  "format:\n  html:\n    footer: Other",
  "format:\n  revealjs: {footer: Flow}",
  "format:\n  revealjs: &slides\n    footer: Anchored",
  "format:\n  revealjs:\n    footer: One\n    footer: Two",
  "format:\n  revealjs:\n\tfooter: Tab",
  "format:\n  revealjs:\n    footer:\tTab",
  "format:\n  revealjs:\n    about: \"two\n      footer: lines\"",
  "format:\n  revealjs:\n    footer: two\n      lines",
  "format:\n  revealjs:\n    footer:\n      nested: map",
  footer("*alias"), footer("!tag Text"), footer("[a, b]"), footer("{a: b}"), footer("|\n      Block"), footer("Text # note"),
  footer("true"), footer("- dash"), footer("'say \"hi\"'"), footer('"say \\"hi\\""'), footer("'it''s'"),
  "book:\n  title: One\nformat: html\nbook:\n  title: Two",
  "book:\n  - title: In a list",
  "book:\n  chapters:\n    part: Not in a list",
  "book:\n  appendices:\n    - part: Other list",
  "website:\n  navbar:\n    contents:\n      - section: Other",
  "website:\n  title: Other",
  "description: |\n  book:\n    title: Block",
];
for (const front of hidden) {
  test(`stays hidden: ${JSON.stringify(front)}`, () => {
    assert.equal(fields(page(front)), "");
    const source = page(front), session = new Session(source);
    session.typeAfter("Before", "!");
    assert.equal(session.source, source.replace("Before", "Before!"));
  });
}

test("plain Markdown does not show the nested fields", () => {
  for (const [, , front] of examples) assert.equal(fields(page(front), "markdown"), "");
  assert.equal(fields(full, "markdown"), "subtitle=Sub");
});
