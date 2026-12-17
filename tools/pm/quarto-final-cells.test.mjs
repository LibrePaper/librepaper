import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState, Selection, TextSelection } from "prosemirror-state";
import { Mapping } from "prosemirror-transform";
import { parseQuartoCell } from "../../web/src/lib/prosemirror/cells.js";
import { applyProjectionUpdate, mapSourceOffset, sameTextLayout, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";

// Assertions compare strings, numbers and booleans only, never ProseMirror objects.
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const format = "quarto";
const docOf = source => schema.nodeFromJSON(parse(source, format));
/** Every node with its position and its text. */
const layout = doc => {
  const lines = [];
  doc.descendants((node, pos) => { lines.push(`${pos} ${node.type.name} ${node.isText ? node.text : ""}`); });
  return lines.join("\n");
};
const captions = doc => {
  const texts = [];
  doc.descendants((node, pos, parent) => { if (parent.type.name === "quarto_cell") texts.push(node.textContent); });
  return texts.join("|");
};
const fields = doc => {
  const texts = [];
  doc.forEach(node => { if (node.type.name === "metadata_field") texts.push(`${node.attrs.kind}=${node.textContent}`); });
  return texts.join("|");
};

/** The editor's state and steps, in the order of editor.js: dispatchTransaction, reconcileAfterCommit. */
class Session {
  constructor(source) {
    this.source = source;
    this.snapshots = createSnapshotCache({ parse: docOf, map: (doc, value) => createPositionMap(doc, value, format) });
    this.state = EditorState.create({ schema, doc: this.snapshots.get(source).doc });
  }
  dispatch(transaction) {
    const { source, state: before } = this;
    this.state = before.apply(transaction);
    if (!transaction.docChanged) return;
    const { map } = this.snapshots.get(source), transactions = [transaction];
    const plan = planTransaction({ before, after: this.state, source, format, map, transactions });
    assert.equal(plan.reason, undefined, `the planner declined an edit of ${JSON.stringify(source)}`);
    this.snapshots.advancePlainWordEdit({ source, plan, beforeDoc: before.doc, afterDoc: this.state.doc, format, transactions });
    this.source = plan.source;
    if (!transactionChangesContextDefinition(transactions, format)) return;
    const { doc, map: nextMap } = this.snapshots.get(this.source), { selection } = this.state;
    const aligned = !selection.$head.parent.content.size && sameTextLayout(this.state.doc, doc);
    const update = applyProjectionUpdate(this.state.tr, doc);
    if (!update.docChanged) return;
    const mapping = new Mapping(transaction.mapping.maps);
    const offset = mapSourceOffset(map.toSource(mapping.invert().map(selection.head, 1), 1), plan.changes, 1);
    const head = aligned ? selection.head : offset == null ? null : nextMap.toVisual(offset, 1);
    update.setSelection(head == null ? Selection.near(update.doc.resolve(Math.min(selection.from, update.doc.content.size)))
      : TextSelection.create(update.doc, head));
    this.state = this.state.apply(update);
  }
  find(matches) {
    let found = null;
    this.state.doc.descendants((node, pos, parent) => { if (found == null && matches(node, parent)) found = pos; });
    assert.notEqual(found, null);
    return found;
  }
  get cell() { return this.find(node => node.type.name === "quarto_cell"); }
  /** The content start of the caption with this text. */
  caption(text) { return this.find((node, parent) => parent.type.name === "quarto_cell" && node.textContent === text) + 1; }
  /** The content start of the code link. */
  get link() { return this.find(node => node.attrs.kind === "code-link") + 1; }
  caret(pos) { this.dispatch(this.state.tr.setSelection(TextSelection.create(this.state.doc, pos))); }
  /** Types at the caret, one character per transaction. */
  type(text) { for (const character of text) this.dispatch(this.state.tr.insertText(character)); }
  typeAfter(text, typed) {
    const at = this.find(node => node.isText && node.text.includes(text));
    this.caret(at + this.state.doc.nodeAt(at).text.indexOf(text) + text.length);
    this.type(typed);
  }
  check(expected) {
    assert.equal(this.source, expected);
    assert.equal(layout(this.state.doc), layout(docOf(expected)), "the view has the positions of a fresh parse");
  }
}

const endings = [
  ["LF", value => value],
  ["CRLF", value => value.replaceAll("\n", "\r\n")],
  ["no final line end", value => value.replace(/\n$/, "")],
];
const CELL = `\`\`\`{r}
#| label: tbl-pair
#| tbl-cap: "Two tables."
#| tbl-subcap:
#|   - "Before"
#|   - "After"
#| layout-ncol: 2

knitr::kable(a)
knitr::kable(b)
\`\`\``;
const around = block => `Before stays.\n\n${block}\n\nAfter stays.\n`;

for (const [name, native] of endings) {
  test(`table captions and subcaptions are text in one cell, ${name}`, () => {
    const source = native(around(CELL));
    assert.equal(captions(docOf(source)), "Two tables.|Before|After");
    assert.equal(serialize(parse(source, format), format), source);

    for (const text of ["Two tables.", "Before", "After"]) {
      const session = new Session(source), start = session.caption(text);
      session.dispatch(session.state.tr.insertText("Zebra", start, start + text.length));
      const once = source.replace(`"${text}"`, '"Zebra"');
      session.check(once);
      session.caret(session.caption("Zebra") + 5);
      session.type("s");
      session.check(once.replace('"Zebra"', '"Zebras"'));
      session.typeAfter("After stays", "!");
      session.check(once.replace('"Zebra"', '"Zebras"').replace("After stays", "After stays!"));
    }
  });

  test(`a cell with table captions is deleted and its source replaced, ${name}`, () => {
    const source = native(around(CELL)), removed = new Session(source), { cell } = removed;
    removed.dispatch(removed.state.tr.delete(cell, cell + removed.state.doc.nodeAt(cell).nodeSize));
    removed.check(native("Before stays.\n\nAfter stays.\n"));

    // The steps of the source dialog in editor.js.
    const edited = new Session(source), pos = edited.cell, node = edited.state.doc.nodeAt(pos);
    const parsed = parseQuartoCell(node.attrs.raw.replace('"Before"', '"Earlier"'), node.attrs);
    edited.dispatch(edited.state.tr.setNodeMarkup(pos, undefined, parsed.attrs)
      .replaceWith(pos + 1, pos + node.nodeSize - 1, parsed.content.map(json => schema.nodeFromJSON(json))));
    edited.check(source.replace('"Before"', '"Earlier"'));
    edited.caret(edited.caption("Earlier") + 7);
    edited.type("!");
    edited.check(source.replace('"Before"', '"Earlier!"'));
  });
}

test("punctuation typed key by key keeps valid YAML in each kind of quotes", () => {
  const typed = ": # \"x' \\, ]";
  const forms = [
    ['"', ": # \\\"x' \\\\, ]"],
    ["'", ": # \"x'' \\, ]"],
  ];
  for (const [quote, spelled] of forms) {
    const before = `${quote}Before${quote}`, after = `${quote}After${quote}`;
    for (const options of [
      `#| tbl-cap: ${before}`,
      `#| tbl-subcap: [${before}, ${after}]`,
      `#| tbl-subcap:\n#|   - ${before}\n#|   - ${after}`,
    ]) {
      const source = around(`\`\`\`{r}\n${options}\nx\n\`\`\``), session = new Session(source);
      session.caret(session.caption("Before") + 6);
      session.type(typed);
      session.check(source.replace(before, () => `${quote}Before${spelled}${quote}`));
      session.caret(session.caption(`Before${typed}`) + 6);
      session.type("s");
      session.check(source.replace(before, () => `${quote}Befores${spelled}${quote}`));
    }
  }
});

test("the caret stays in place inside a caption, also beside repeated letters", () => {
  for (const key of ["tbl-cap", "fig-cap"]) {
    const source = around(`\`\`\`{r}\n#| ${key}: "After"\nx\n\`\`\``), session = new Session(source);
    session.caret(session.caption("After") + 2);
    session.type("ffx");
    session.check(source.replace('"After"', '"Afffxter"'));
  }
  const source = around(CELL), session = new Session(source);
  session.caret(session.caption("After") + 2);
  session.type('"a"');
  session.check(source.replace('"After"', '"Af\\"a\\"ter"'));
});

test("an emptied subcaption keeps its place in the list", () => {
  const source = around(CELL), session = new Session(source), start = session.caption("Before");
  session.dispatch(session.state.tr.delete(start, start + 6));
  session.check(source.replace('"Before"', '""'));
  session.caret(session.caption(""));
  session.type("New");
  session.check(source.replace('"Before"', '"New"'));
});

for (const opening of ["::: {.column-margin}", "::: {.callout-note}"]) {
  test(`captions of a cell inside ${opening}`, () => {
    const source = `${opening}\nInside text.\n\n${CELL}\n:::\n\nLast stays.\n`, session = new Session(source);
    assert.equal(captions(session.state.doc), "Two tables.|Before|After");
    session.caret(session.caption("After") + 5);
    session.type('#"s');
    session.check(source.replace('"After"', '"After#\\"s"'));
    session.caret(session.caption("Before") + 2);
    session.type("ff");
    const edited = source.replace('"After"', '"After#\\"s"').replace('"Before"', '"Befffore"');
    session.check(edited);
    session.typeAfter("Last stays", "!");
    session.check(edited.replace("Last stays", "Last stays!"));
  });
}

test("only quoted literal table captions are text", () => {
  for (const [options, expected] of [
    ['#| tbl-cap: "Say \\"hi\\""', 'Say "hi"'],
    ["#| tbl-cap: 'It''s' # one", "It's"],
    ["#| tbl-subcap: [\"Before\", 'It''s'] # two", "Before|It's"],
    ['#| tbl-subcap: ["a, b", "c] d"]', "a, b|c] d"],
    ["#| tbl-subcap:\n#| - \"Before\"\n#| - 'After'\n#| echo: false", "Before|After"],
    ['//| tbl-subcap: ["Before"]', "Before"],
    ['#| tbl-cap: "Two"\n#| tbl-subcap:\n#|   - !expr a', "Two"],
    ['#| tbl-subcap:\n#|   - !expr a\n#| tbl-cap: "Two"', "Two"],
    ["#| tbl-cap: !expr cap", ""],
    ["#| tbl-cap: |\n#|   Long", ""],
    ["#| tbl-cap: Two tables.", ""],
    ['#| tbl-cap: "a\\nb"', ""],
    ["#| tbl-subcap: true", ""],
    ["#| tbl-subcap: |\n#|   Before", ""],
    ["#| tbl-subcap: [Before, After]", ""],
    ['#| tbl-subcap: ["Before", !expr b]', ""],
    ['#| tbl-subcap:\n#|   - "Before"\n#|   - !expr b', ""],
    ['#| tbl-subcap:\n#|   - "Before"\n#|     more', ""],
    ['#| tbl-subcap:\n#|   - "Before"\n#|  - "After"', ""],
    ['#| tbl-subcap: ["a"]\n#| tbl-subcap: ["b"]', ""],
  ]) {
    const source = around(`\`\`\`{r}\n${options}\nx\n\`\`\``), session = new Session(source);
    assert.equal(captions(session.state.doc), expected, options);
    assert.equal(serialize(parse(source, format), format), source);
    session.typeAfter("After stays", "!");
    session.check(source.replace("After stays", "After stays!"));
  }
});

const MANUSCRIPT = `project:
  type: manuscript

manuscript:
  code-links:
    - text: "Repository"
      href: https://github.com/example/project
      icon: github
  meca-bundle: true`;
const page = front => `---\n${front}\n---\n\nBefore stays.\n\nAfter stays.\n`;

for (const [name, native] of endings) {
  test(`only the text of a manuscript code link is editable, ${name}`, () => {
    const source = native(page(MANUSCRIPT)), session = new Session(source);
    assert.equal(fields(session.state.doc), "code-link=Repository");
    assert.equal(serialize(parse(source, format), format), source);

    session.dispatch(session.state.tr.insertText("Zebra", session.link, session.link + 10));
    session.check(source.replace("Repository", "Zebra"));
    session.caret(session.link + 5);
    session.type(": # \"x' \\");
    const edited = source.replace("Repository", () => "Zebra: # \\\"x' \\\\");
    session.check(edited);
    session.typeAfter("After stays", "!");
    session.check(edited.replace("After stays", "After stays!"));
  });
}

test("plain link text gets quotes where YAML would read something else", () => {
  const source = page(MANUSCRIPT.replace('"Repository"', "Repository"));
  for (const [typed, spelled] of [
    ["Code and data", "Code and data"], ["3 steps", "3 steps"], ["2020", '"2020"'], ["1.5", '"1.5"'],
    ["2024-01-02", '"2024-01-02"'], ["yes", '"yes"'], ["null", '"null"'], ["0x1F", '"0x1F"'],
    ["a: b", '"a: b"'], ["a #b", '"a #b"'], ["- a", '"- a"'], ["!expr a", '"!expr a"'], ['"a"', '"\\"a\\""'],
  ]) {
    const session = new Session(source);
    session.dispatch(session.state.tr.insertText(typed, session.link, session.link + 10));
    session.check(source.replace("Repository", () => spelled));
    assert.equal(fields(docOf(session.source)), `code-link=${typed}`);
    session.typeAfter("After stays", "!");
    session.check(source.replace("Repository", () => spelled).replace("After stays", "After stays!"));
  }
  const session = new Session(source);
  session.dispatch(session.state.tr.delete(session.link, session.link + 10));
  session.check(source.replace("Repository", '""'));
  session.caret(session.link);
  session.type("20");
  session.check(source.replace("Repository", '"20"'));
});

test("files, addresses, icons and other values of code links stay source", () => {
  for (const links of [
    '\n    - analysis.R\n    - "analysis.R"\n    - repo',
    "\n    - href: https://example.org\n      icon: github",
    "\n    - {text: Repository, href: https://example.org}",
    " [analysis.R]",
    "\n    - text: 2020",
    "\n    - text: yes",
    "\n    - text: !expr x",
    "\n    - text: [Repository]",
    '\n    - text: "a\\tb"',
    "\n    - text: |\n        Repository",
    "\n    - text: Repository\n      text: Twice",
  ]) {
    const source = page(`manuscript:\n  code-links:${links}`), session = new Session(source);
    assert.equal(fields(session.state.doc), "", links);
    assert.equal(serialize(parse(source, format), format), source);
    session.typeAfter("After stays", "!");
    session.check(source.replace("After stays", "After stays!"));
  }
  assert.equal(fields(docOf(page("manuscript:\n  text: Repository"))), "");
  assert.equal(fields(docOf(page("website:\n  code-links:\n    - text: Repository"))), "");
});
