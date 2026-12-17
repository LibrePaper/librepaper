import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState, Plugin, TextSelection } from "prosemirror-state";
import { exposeBlankParagraphs } from "../../web/src/lib/prosemirror/blank-paragraphs.js";
import { applyProjectionUpdate, sameTextLayout, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { addsDocumentName } from "../../web/src/lib/prosemirror/quarto-metadata-nested.js";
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
    this.composing = false;
    this.plugins = [new Plugin({ filterTransaction: tr => this.composing || !addsDocumentName(tr) })];
    this.snapshots = createSnapshotCache({
      parse: value => {
        const json = parse(value, format);
        exposeBlankParagraphs(json, value === this.source ? this.committed?.doc : null);
        return schema.nodeFromJSON(json);
      },
      map: (doc, value) => createPositionMap(doc, value, format),
    });
    this.state = this.committed = EditorState.create({ schema, doc: this.snapshots.get(source).doc, plugins: this.plugins });
  }
  /** Returns the planner's reason when it declines, and undefined when the edit is saved or filtered out. */
  dispatch(transaction) {
    const applied = this.state.applyTransaction(transaction);
    this.state = applied.state;
    if (!applied.transactions.some(tr => tr.docChanged)) {
      if (!this.pending.length) this.committed = this.state;
      return undefined;
    }
    this.pending.push(...applied.transactions);
    return this.commit(this.pending);
  }
  /** Text from an input method: each step changes the view, and finishComposition plans them together. */
  compose(...steps) {
    const transactions = [];
    this.composing = true;
    for (const step of steps) {
      const applied = this.state.applyTransaction(step(this.state.tr));
      this.state = applied.state;
      transactions.push(...applied.transactions);
    }
    this.composing = false;
    return this.commit(transactions);
  }
  commit(transactions) {
    const { source, committed, state } = this;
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
    this.state = this.committed = EditorState.create({ schema, doc: this.snapshots.get(next).doc, plugins: this.plugins });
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
    assert.equal(typeof session.dispatch(session.state.tr.insertText("\n", end)), "string");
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

const documents = examples.filter(([kind]) => kind === "part" || kind === "section");
const double = value => `"${value.replace(/["\\]/g, character => `\\${character}`)}"`;
const single = value => `'${value.replaceAll("'", "''")}'`;
const quotings = [["double quotes", double], ["single quotes", single], ["no quotes", value => value]];
const lineEnds = [["LF", "\n"], ["CRLF", "\r\n"]];
/** The example with another spelling of its value, and text typed after "After". */
const written = ([, text, front], eol) => (spelled, elsewhere = "") =>
  page(front.replace(`"${text}"`, () => spelled)).replaceAll("\n", eol).replace("After", `After${elsewhere}`);

for (const example of documents) {
  const [kind] = example;
  for (const [quoting, quote] of quotings) {
    for (const [lines, eol] of lineEnds) {
      const name = `${kind} in ${quoting} with ${lines}`, write = written(example, eol);
      /** The last edit was refused: nothing changed, nothing waits, and an edit elsewhere is saved. */
      const refused = (session, value) => {
        assert.equal(session.source, write(quote(value)));
        assert.equal(session.pending.length, 0);
        assert.equal(fieldsOf(session.state.doc), `${kind}=${value}`);
        session.typeAfter("After", "!");
        assert.equal(session.source, write(quote(value), "!"));
      };

      test(`${name}: a document name stays hidden`, () => {
        for (const value of ["intro.qmd", "guide/index.ipynb", "Notes on README.md", "it's.Rmd"]) {
          const session = new Session(write(quote(value)));
          assert.equal(fieldsOf(session.state.doc), "");
          session.typeAfter("After", "!");
          assert.equal(session.source, write(quote(value), "!"));
        }
      });

      test(`${name}: only the key that completes a document name is refused`, () => {
        for (const typed of [".qmd", ".Rmd", ".ipynb", "/README.md"]) {
          const session = new Session(write(quote("Notes")));
          let value = "Notes", elsewhere = "";
          for (const character of typed.slice(0, -1)) {
            session.type(session.field(kind) + value.length, character);
            value += character;
            session.typeAfter("After", "!");
            elsewhere += "!";
            assert.equal(session.source, write(quote(value), elsewhere));
          }
          const { source } = session, end = session.field(kind) + value.length;
          assert.equal(session.dispatch(session.state.tr.insertText(typed.at(-1), end)), undefined);
          assert.equal(session.source, source);
          assert.equal(session.pending.length, 0);
          session.typeAfter("After", "!");
          session.type(end, "x");
          assert.equal(session.source, write(quote(`${value}x`), `${elsewhere}!`));
          session.setSource(source);
          assert.equal(fieldsOf(session.state.doc), `${kind}=${value}`);
          assert.equal(fields(source), `${kind}=${value}`);
        }
      });

      test(`${name}: other edits that make a document name are refused as a whole`, () => {
        const start = value => {
          const session = new Session(write(quote(value)));
          return [session, session.field(kind), session.state.tr];
        };
        let [session, at, tr] = start("Notes");
        session.dispatch(tr.insertText("intro.qmd", at, at + 5));
        refused(session, "Notes");
        [session, at, tr] = start("Notes");
        session.dispatch(tr.insertText(".q", at + 5).insertText("md", at + 7));
        refused(session, "Notes");
        [session, at, tr] = start("Notes.qd");
        session.dispatch(tr.insertText("m", at + 7));
        refused(session, "Notes.qd");
        [session, at, tr] = start("Notes.mdx");
        session.dispatch(tr.delete(at + 8, at + 9));
        refused(session, "Notes.mdx");
        [session, at, tr] = start("Notes.mdx");
        session.dispatch(tr.insertText("x", session.find("Before")).delete(at + 8, at + 9));
        refused(session, "Notes.mdx");
        [session, at, tr] = start("Notes.md more");
        session.dispatch(tr.split(at + 8));
        refused(session, "Notes.md more");

        [session, at, tr] = start("Notes.mdx");
        assert.equal(session.dispatch(tr.delete(at + 7, at + 9)), undefined);
        assert.equal(session.source, write(quote("Notes.m")));
        [session, at, tr] = start("Notes");
        assert.equal(session.dispatch(tr.insertText(".m", at + 5).insertText("dx", at + 7)), undefined);
        assert.equal(session.source, write(quote("Notes.mdx")));
        assert.equal(session.fresh, true);
      });

      test(`${name}: a composition that ends in a document name is saved, and the field leaves the view`, () => {
        const session = new Session(write(quote("Notes"))), end = session.field(kind) + 5;
        assert.equal(session.compose(tr => tr.insertText(".q", end), tr => tr.insertText(".qmd", end, end + 2)), undefined);
        assert.equal(session.source, write(quote("Notes.qmd")));
        assert.equal(fieldsOf(session.state.doc), "");
        assert.equal(session.fresh, true);
        // The editor maps the end of the typed text to the caret.
        const typedTo = session.source.indexOf("Notes.qmd") + "Notes.qmd".length;
        const $caret = session.state.doc.resolve(session.snapshots.get(session.source).map.toVisual(typedTo, 1));
        assert.equal(TextSelection.between($caret, $caret).$head.parent.textContent, "Before stays.");
        session.typeAfter("After", "!");
        assert.equal(session.source, write(quote("Notes.qmd"), "!"));

        session.setSource(write(quote("Notes")));
        assert.equal(fieldsOf(session.state.doc), `${kind}=Notes`);
        assert.equal(session.compose(tr => tr.insertText(".md", end), tr => tr.insertText(".mdx", end, end + 3)), undefined);
        assert.equal(session.source, write(quote("Notes.mdx")));
        assert.equal(fieldsOf(session.state.doc), `${kind}=Notes.mdx`);
      });

      test(`${name}: a remote edit can make a document name, and undo brings the field back`, () => {
        const session = new Session(write(quote("Notes")));
        session.setSource(write(quote("Notes.qmd")));
        assert.equal(fieldsOf(session.state.doc), "");
        session.typeAfter("After", "!");
        assert.equal(session.source, write(quote("Notes.qmd"), "!"));
        session.setSource(write(quote("Notes")));
        session.type(session.field(kind) + 5, "s");
        assert.equal(session.source, write(quote("Notess")));
      });
    }
  }
}

test("a field that leaves the view after a composition keeps the other fields in place", () => {
  const session = new Session(full), end = session.find("Methods") + "Methods".length;
  assert.equal(session.compose(tr => tr.insertText(".md", end)), undefined);
  const source = full.replace("Methods", "Methods.md");
  assert.equal(session.source, source);
  assert.equal(fieldsOf(session.state.doc), "subtitle=Sub; book-title=Whole; part=Results; section=Alpha; section=Beta; section=Gamma; keywords=kiwi");
  session.typeAfter("Results", "x");
  session.typeAfter("kiwi", "s");
  assert.equal(session.source, source.replace("Results", "Resultsx").replace("kiwi", "kiwis"));
});

test("a footer and a book title take a document name", () => {
  for (const [kind, text, front] of examples.filter(([name]) => name === "footer" || name === "book-title")) {
    const source = page(front), session = new Session(source);
    session.typeAfter(text, ".md");
    assert.equal(session.source, source.replace(text, `${text}.md`));
    session.typeAfter("After", "!");
    assert.equal(fields(session.source), `${kind}=${text}.md`);
  }
});

for (const example of examples) {
  const [kind] = example;
  for (const [quoting, quote] of quotings) {
    for (const [lines, eol] of lineEnds) {
      test(`${kind} in ${quoting} with ${lines}: quotation marks and backslashes are saved key by key`, () => {
        const write = written(example, eol);
        for (const typed of ['"', "'", "\"'", "\\", "\\\"'\\"]) {
          for (const place of [0, 2, 5]) {
            const session = new Session(write(quote("Notes")));
            let value = "Notes", elsewhere = "", quoted = false;
            // A plain value gets double quotes when it starts with a quotation mark, and keeps them.
            const spelled = () => {
              quoted ||= quoting === "no quotes" && /^["']/.test(value);
              return quoted ? double(value) : quote(value);
            };
            const saved = previous => {
              const before = write(previous.spelled, elsewhere), after = write(spelled(), elsewhere);
              assert.equal(session.source, after);
              assert.equal(fieldsOf(session.state.doc), `${kind}=${value}`);
              session.setSource(before);
              assert.equal(fieldsOf(session.state.doc), `${kind}=${previous.value}`);
              session.setSource(after);
              assert.equal(fieldsOf(session.state.doc), `${kind}=${value}`);
              session.typeAfter("After", "!");
              elsewhere += "!";
              assert.equal(session.source, write(spelled(), elsewhere));
            };
            for (const [index, character] of [...typed].entries()) {
              const at = place + index, previous = { value, spelled: spelled() };
              session.type(session.field(kind) + at, character);
              value = value.slice(0, at) + character + value.slice(at);
              saved(previous);
            }
            const reopened = new Session(session.source);
            assert.equal(fieldsOf(reopened.state.doc), `${kind}=${value}`);
            assert.equal(serialize(parse(session.source, format), format), session.source);
            for (let at = place + typed.length - 1; at >= place; at--) {
              const from = session.field(kind) + at, previous = { value, spelled: spelled() };
              assert.equal(session.dispatch(session.state.tr.delete(from, from + 1)), undefined);
              assert.equal(session.fresh, true);
              value = value.slice(0, at) + value.slice(at + 1);
              saved(previous);
            }
            assert.equal(value, "Notes");
          }
        }
      });
    }
  }
}

test("existing escapes show as text and keep their spelling", () => {
  for (const [spelled, value] of [
    ['"say \\"hi\\" \\\\ there" # note', 'say "hi" \\ there'],
    ["'it''s \"hi\" \\ there'", "it's \"hi\" \\ there"],
    ["say \"hi\" \\ there", 'say "hi" \\ there'],
  ]) {
    const source = page(`format:\n  revealjs:\n    footer: ${spelled}`), session = new Session(source);
    assert.equal(fieldsOf(session.state.doc), `footer=${value}`);
    assert.equal(serialize(parse(source, format), format), source);
    session.typeAfter("hi", "s");
    session.typeAfter("there", "!");
    assert.equal(session.source, source.replace("hi", "his").replace("there", "there!"));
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
  footer("true"), footer("- dash"), footer('"two\\nlines"'), footer('"\\u0041"'), footer("'open"),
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
