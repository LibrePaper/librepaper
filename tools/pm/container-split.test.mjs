import assert from "node:assert/strict";
import test from "node:test";
import { Fragment, Schema, Slice } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { splitListItem } from "prosemirror-schema-list";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { paragraphKeys } from "../../web/src/lib/prosemirror/paragraphs.js";
import { linePrefix, paragraphBoundaryPlan } from "../../web/src/lib/prosemirror/container-split.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = (source, format) => schema.nodeFromJSON(parse(source, format));

// Type names and texts only: never hand ProseMirror objects to an assertion.
function outline(doc) {
  const rows = [];
  doc.descendants(node => {
    if (node.isText) return false;
    rows.push(node.isTextblock ? `${node.type.name}: ${node.textContent}` : node.type.name);
    return !node.isTextblock;
  });
  return rows;
}

/** One live editor document: it is never reparsed, while every plan maps from a fresh parse of the source. */
class Session {
  constructor(source, format) {
    this.source = source;
    this.format = format;
    this.plugin = paragraphKeys({ format });
    this.state = this.committed = EditorState.create({ schema, doc: docFor(source, format), plugins: [this.plugin] });
    this.waiting = [];
  }
  dispatch(tr) {
    const applied = this.state.applyTransaction(tr);
    this.state = applied.state;
    if (!tr.docChanged) return;
    this.waiting.push(...applied.transactions);
    if (tr.getMeta("pendingParagraph")?.action === "create") return;
    this.last = this.waiting;
    const map = createPositionMap(docFor(this.source, this.format), this.source, this.format);
    this.result = planTransaction({
      before: this.committed, after: this.state, source: this.source, format: this.format, map, transactions: this.waiting,
    });
    this.waiting = [];
    if (this.result.reason) { this.state = this.committed; return; }
    this.source = this.result.source;
    this.committed = this.state;
  }
  caret(text, offset = 0) {
    let at = null;
    this.state.doc.descendants((node, pos) => {
      if (at == null && node.isText && node.text.includes(text)) at = pos + node.text.indexOf(text) + offset;
    });
    assert.notEqual(at, null, `missing ${text}`);
    this.dispatch(this.state.tr.setSelection(TextSelection.create(this.state.doc, at)));
    return this;
  }
  key(key) {
    const session = this;
    const view = { composing: false, get state() { return session.state; }, dispatch: tr => session.dispatch(tr) };
    this.plugin.props.handleKeyDown.call(this.plugin, view, { key });
    return this;
  }
  type(text) {
    this.dispatch(this.state.tr.insertText(text));
    return this;
  }
  select(text) {
    this.caret(text);
    const { from } = this.state.selection;
    this.dispatch(this.state.tr.setSelection(TextSelection.create(this.state.doc, from, from + text.length)));
    return this;
  }
  /** Plain text as prosemirror-view pastes it: one paragraph for each line, open at both ends. */
  paste(text) {
    const pasted = this.plugin.props.transformPastedText.call(this.plugin, text, false, { state: this.state });
    const marks = this.state.selection.$from.marks();
    return this.pasteBlocks(pasted.split(/(?:\r\n?|\n)+/).map(line => schema.nodes.paragraph.create(null, line ? schema.text(line, marks) : null)));
  }
  /** Parsed clipboard blocks, through the editor's slice hook and its update after a commit. */
  pasteBlocks(blocks) {
    const slice = this.plugin.props.transformPasted.call(this.plugin, Slice.maxOpen(Fragment.from(blocks)), { state: this.state }, false);
    this.dispatch(this.state.tr.replaceSelection(slice).setMeta("paste", true));
    if (this.result.reason) return this;
    const types = doc => outline(doc).map(row => row.split(":")[0]);
    const fresh = docFor(this.source, this.format);
    assert.deepEqual(types(this.state.doc), types(fresh), "pasted and reparsed blocks");
    assert.equal(transactionChangesContextDefinition(this.last, this.format), true);
    this.state = this.committed = this.state.apply(applyProjectionUpdate(this.state.tr, fresh));
    return this;
  }
  /** The paste gives exactly this source, and the block after it still accepts an edit. */
  saves(source, label) {
    this.expect(source, label);
    return this.caret("After", 5).type("X").expect(source.replace("After", "AfterX"), `${label}: later edit`);
  }
  expect(source, label) {
    assert.equal(this.result?.reason, undefined, label);
    assert.equal(this.source, source, label);
    const fresh = docFor(source, this.format);
    assert.deepEqual(outline(fresh), outline(this.state.doc), `${label}: live and reparsed structure`);
    assert.equal(serialize(fresh.toJSON(), this.format), source, `${label}: round trip`);
    return this;
  }
}

// [name, format, opening, line prefix, closing]
const containers = [
  ["theorem", "latex", "\\begin{theorem}\n", "  ", "\n\\end{theorem}\n"],
  ["quote", "latex", "\\begin{quote}\n", "", "\n\\end{quote}\n"],
  ["indented quote", "latex", "\\begin{quote}\n", "  ", "\n\\end{quote}\n"],
  ["quote in theorem", "latex", "\\begin{theorem}\n\\begin{quote}\n", "", "\n\\end{quote}\n\\end{theorem}\n"],
  ["block", "typst", "#block[\n", "  ", "\n]\n"],
  ["align", "typst", "#align(center)[\n", "", "\n]\n"],
  ["quote", "typst", "#quote(block: true)[\n", "  ", "\n]\n"],
  ["align in block", "typst", "#block[\n  #align(center)[\n", "    ", "\n  ]\n]\n"],
  ["div", "markdown", "::: {.note}\n", "", "\n:::\n"],
  ["blockquote", "markdown", "", "> ", "\n"],
  ["nested blockquote", "markdown", "> Outer.\n>\n", "> > ", "\n"],
  ["card", "quarto", "::: {.card}\n", "", "\n:::\n"],
  ["callout", "quarto", "::: {.callout-note title=\"Note\"}\n", "", "\n:::\n"],
  ["theorem", "quarto", "::: {#thm-line}\n\n", "", "\n\n:::\n"],
  ["callout in card", "quarto", "::: {.card}\n::: {.callout-tip}\n", "", "\n:::\n:::\n"],
  ["blockquote", "quarto", "", "> ", "\n"],
];
const build = ([, , open, prefix, close], paragraphs) =>
  `Before stays.\n\n${open}${paragraphs.map(text => prefix + text).join(`\n${prefix.trimEnd()}\n`)}${close}\nAfter stays.\n`;

for (const container of containers) {
  const [name, format] = container;
  const label = `${format} ${name}`;
  const start = (...paragraphs) => new Session(build(container, paragraphs), format);
  const source = (...paragraphs) => build(container, paragraphs);

  test(`${label}: Enter in the middle changes only the break`, () => {
    start("Alpha beta gamma", "Omega last").caret("beta").key("Enter")
      .expect(source("Alpha", "beta gamma", "Omega last"), label);
    start("First one", "Omega last").caret("last").key("Enter")
      .expect(source("First one", "Omega", "last"), `${label} second paragraph`);
    start("Alpha beta").caret("beta", 2).key("Enter")
      .expect(source("Alpha be", "ta"), `${label} inside a word`);
  });

  test(`${label}: consecutive splits and typing share one live document`, () => {
    start("Alpha beta gamma", "Omega last")
      .caret("beta").key("Enter").expect(source("Alpha", "beta gamma", "Omega last"), label)
      .type("new").expect(source("Alpha", "newbeta gamma", "Omega last"), `${label} typing`)
      .caret("gamma").key("Enter").expect(source("Alpha", "newbeta", "gamma", "Omega last"), `${label} again`)
      .caret("Alpha", 5).type("X").expect(source("AlphaX", "newbeta", "gamma", "Omega last"), `${label} left half`);
  });

  test(`${label}: Enter at the end writes a paragraph once it has text`, () => {
    const session = start("Alpha", "Omega").caret("Alpha", 5).key("Enter").key("Enter");
    assert.equal(session.source, source("Alpha", "Omega"), "an empty paragraph is not written");
    session.type("New").expect(source("Alpha", "New", "Omega"), label)
      .type("er").expect(source("Alpha", "Newer", "Omega"), label)
      .caret("Omega", 5).key("Enter").type("Last").expect(source("Alpha", "Newer", "Omega", "Last"), `${label} last`);
  });

  test(`${label}: Enter before a later paragraph accepts typed text`, () => {
    const session = start("Alpha", "Omega").caret("Omega").key("Enter");
    assert.equal(session.source, source("Alpha", "Omega"), `${label}: pending line leaves source alone`);
    session.type("New").expect(source("Alpha", "New", "Omega"), `${label}: later paragraph`);
  });

  test(`${label}: Enter before the first container paragraph accepts typed text`, () => {
    const session = start("Alpha", "Omega").caret("Alpha").key("Enter");
    assert.equal(session.source, source("Alpha", "Omega"), `${label}: pending line leaves source alone`);
    session.type("New").expect(source("New", "Alpha", "Omega"), `${label}: first paragraph`)
      .caret("New", 3).type(" text").expect(source("New text", "Alpha", "Omega"), `${label}: pending line remains editable`);
  });

  const bold = text => format === "latex" ? `\\textbf{${text}}` : format === "typst" ? `*${text}*` : `**${text}**`;
  test(`${label}: leading wrappers remain attached to the original paragraph`, () => {
    start(bold("Alpha"), "Omega").caret("Alpha").key("Enter").type("New")
      .expect(source("New", bold("Alpha"), "Omega"), label);
  });

  test(`${label}: Backspace and the reverse transaction restore the source`, () => {
    const original = source("Alpha beta", "Omega last");
    new Session(original, format).caret("beta").key("Enter").expect(source("Alpha", "beta", "Omega last"), label)
      .key("Backspace").expect(original, `${label} Backspace`);

    const session = new Session(original, format).caret("beta");
    const before = session.state;
    session.key("Enter");
    const $seam = session.state.selection.$from;
    const undo = session.state.tr.join($seam.before());
    undo.insertText(" ", $seam.before() - 1);
    session.dispatch(undo);
    session.expect(original, `${label} reverse`);
    assert.equal(session.state.doc.eq(before.doc), true, "the reverse transaction restores the live document");
  });

  test(`${label}: breaks beside and inside bold text keep the wrapper balanced`, () => {
    start(`Alpha ${bold("beta gamma")} delta`).caret("beta").key("Enter")
      .expect(source("Alpha", `${bold("beta gamma")} delta`), `${label} before`);
    start(`Alpha ${bold("beta gamma")} delta`).caret(" delta").key("Enter")
      .expect(source(`Alpha ${bold("beta gamma")}`, "delta"), `${label} after`);
    start(`Alpha ${bold("beta gamma")} delta`).caret("gamma").key("Enter")
      .expect(source(`Alpha ${bold("beta")}`, `${bold("gamma")} delta`), `${label} inside`)
      .type("new").expect(source(`Alpha ${bold("beta")}`, `${bold("newgamma")} delta`), `${label} typing inside`);
    start(`Alpha ${bold("beta gamma")} delta`).caret("gamma").key("Enter").key("Backspace")
      .expect(source(`Alpha ${bold("beta gamma")} delta`), `${label} rejoin`);
  });
}

for (const container of [["top level", "latex", "", "", "\n"], ["top level", "typst", "", "", "\n"], ["top level", "markdown", "", "", "\n"], ["top level", "quarto", "", "", "\n"], ...containers]) {
  const [name, format] = container;
  const label = `${format} ${name} paste`;
  const start = (...paragraphs) => new Session(build(container, paragraphs), format);
  const source = (...paragraphs) => build(container, paragraphs);

  test(`${label}: several paragraphs at the start, middle and end`, () => {
    start("Alpha beta", "Omega").caret("beta").paste("one\ntwo\nthree ")
      .expect(source("Alpha one", "two", "threebeta", "Omega"), `${label} middle`)
      .caret("two", 3).type("X").expect(source("Alpha one", "twoX", "threebeta", "Omega"), `${label} typing after it`);
    start("Alpha beta", "Omega").caret("Alpha").paste("one\ntwo")
      .saves(source("one", "twoAlpha beta", "Omega"), `${label} start`);
    start("Alpha beta", "Omega").caret("beta", 4).paste("one\r\n  \r\n  two\r\n")
      .saves(source("Alpha betaone", "two", "Omega"), `${label} end`);
  });

  test(`${label}: over a selection and into the paragraph that Enter started`, () => {
    start("Alpha beta gamma", "Omega").select("beta").paste("one\ntwo")
      .expect(source("Alpha one", "two gamma", "Omega"), `${label} selection`);
    start("Alpha", "Omega").caret("Alpha", 5).key("Enter").paste("one\ntwo")
      .expect(source("Alpha", "one", "two", "Omega"), `${label} pending`);
  });
}

test("pasted paragraphs are escaped and keep the surrounding wrapper balanced", () => {
  for (const [format, source, expected] of [
    ["latex", "Alpha beta\n", "Alpha 5\\%\n\na\\_bbeta\n"],
    ["typst", "Alpha beta\n", "Alpha 5%\n\na\\_bbeta\n"],
    ["markdown", "Alpha beta\n", "Alpha 5%\n\na\\_bbeta\n"],
  ]) {
    const session = new Session(source, format).caret("beta").paste("5%\na_b");
    assert.equal(session.result.reason, undefined, format);
    assert.equal(session.source, expected, format);
  }
  // A pasted dash reads back as one symbol, as it does when typed.
  new Session("Alpha beta\n\nAfter stays.\n", "latex").caret("beta").paste("one -- two\nthree ")
    .saves("Alpha one -- two\n\nthreebeta\n\nAfter stays.\n", "dash");
  for (const [format, bold] of [["latex", text => `\\textbf{${text}}`], ["typst", text => `*${text}*`], ["quarto", text => `**${text}**`]]) {
    new Session(`Alpha ${bold("beta")} gamma\n`, format).caret("beta", 2).paste("one\ntwo")
      .expect(`Alpha ${bold("beone")}\n\n${bold("twota")} gamma\n`, `${format} inside bold`);
  }
  new Session("# Alpha beta\n\nText.\n", "markdown").caret("beta").paste("one\ntwo\nthree ")
    .expect("# Alpha one\n\ntwo\n\nthreebeta\n\nText.\n", "heading");
});

const onlyOneParagraph = [
  ["latex", "\\begin{figure}\n\\includegraphics{a.png}\n\\caption{Alpha beta}\n\\end{figure}\n"],
  ["typst", "#figure(image(\"a.png\"), caption: [Alpha beta])\n"],
  ["markdown", "![Alpha beta](a.png)\n"],
  ["quarto", "![Alpha beta](a.png)\n"],
  ["latex", "\\begin{itemize}\n\\item Alpha beta\n\\item Omega\n\\end{itemize}\n"],
  ["typst", "- Alpha beta\n- Omega\n"],
  ["typst", "/ Term: Alpha beta\n/ Other: Omega\n"],
  ["markdown", "- Alpha beta\n- Omega\n"],
  ["quarto", "1. Alpha beta\n2. Omega\n"],
  ["latex", "\\begin{tabular}{ll}\nAlpha beta & x \\\\\n\\end{tabular}\n"],
  ["markdown", "| Alpha beta | x |\n|---|---|\n| y | z |\n"],
  ["latex", "\\section{Alpha beta}\n"],
  ["latex", "\\begin{theorem}[Named]\nAlpha beta\n\\end{theorem}\n"],
  ["latex", "\\begin{description}\n\\item[Alpha beta] Body\n\\end{description}\n"],
  ["markdown", "Alpha beta\n: Body\n"],
  ["quarto", "---\ntitle: Alpha beta\n---\n"],
  ["typst", "- Alpha beta\n  - Omega\n"],
];

test("a block that holds one paragraph takes a paste as one line", () => {
  for (const [format, block] of onlyOneParagraph) {
    const source = `${block}\nAfter stays.\n`;
    new Session(source, format).caret("beta").paste("one\ntwo\n\nthree ")
      .saves(source.replace("beta", "one two threebeta"), `${format} ${block}`);
  }
  for (const [format, block, text] of [
    ["latex", "\\begin{itemize}\n\\item Alpha beta\n\\end{itemize}\n", "5\\% a\\_bbeta"],
    ["typst", "- Alpha beta\n- Omega\n", "5% a\\_bbeta"],
    ["markdown", "- Alpha beta\n- Omega\n", "5% a\\_bbeta"],
    ["quarto", "- Alpha beta\n- Omega\n", "5% a\\_bbeta"],
  ]) {
    const source = `${block}\nAfter stays.\n`;
    new Session(source, format).caret("beta").paste("5%\na_b").saves(source.replace("beta", () => text), `${format} escaped item`);
  }
});

test("the planner alone never drops or joins paragraphs", () => {
  for (const [format, block] of onlyOneParagraph.slice(0, 9)) for (const lines of [["one", "two"], ["one", "two", "three"]]) {
    // A Typst term list is written by its own serializer.
    if (block.startsWith("/")) continue;
    const session = new Session(`${block}\nAfter stays.\n`, format).caret("beta");
    const { source } = session;
    const rows = lines.map(line => schema.nodes.paragraph.create(null, schema.text(line)));
    session.dispatch(session.state.tr.replaceSelection(new Slice(Fragment.from(rows), 1, 1)));
    assert.equal(typeof session.result.reason, "string", `${format} ${block}`);
    assert.equal(session.source, source, `${format} ${block}`);
  }
});

test("several paragraphs in a Typst list row are left to the list serializer", () => {
  const source = "- Alpha beta\n  - Omega\n\nAfter stays.\n";
  const rows = ["one", "two", "three"].map(line => schema.nodes.paragraph.create(null, schema.text(line)));
  const insert = tr => tr.replaceSelection(new Slice(Fragment.from(rows), 1, 1));
  const { plan, parses } = boundary(source, "typst", (tr, at) => insert(tr.setSelection(TextSelection.create(tr.doc, at))));
  assert.equal(plan === null, true);
  assert.equal(parses, 0);
  // The serializer either writes one marker line for each paragraph or refuses; it never drops or joins them.
  const session = new Session(source, "typst").caret("beta");
  session.dispatch(insert(session.state.tr));
  if (session.result.reason) assert.equal(session.source, source);
  else assert.equal(session.source, "- Alpha one\n- two\n- threebeta\n  - Omega\n\nAfter stays.\n");
});

test("pasted lists become paragraphs of text", () => {
  for (const [format, bullet, number] of [
    ["latex", "- two", "2. three"], ["typst", "\\- two", "2\\. three"],
    ["markdown", "\\- two", "2\\. three"], ["quarto", "\\- two", "2\\. three"],
  ]) {
    const source = "Alpha beta\n\nAfter stays.\n";
    new Session(source, format).caret("beta").paste("one\n- two\n2. three\nfour ")
      .saves(`Alpha one\n\n${bullet}\n\n${number}\n\nfourbeta\n\nAfter stays.\n`, `${format} plain list`);

    const { paragraph, bullet_list, list_item, heading } = schema.nodes;
    const prose = text => paragraph.create(null, schema.text(text));
    const list = bullet_list.create(null, ["two", "three"].map(text => list_item.create(null, prose(text))));
    new Session(source, format).caret("beta")
      .pasteBlocks([heading.create({ level: 2 }, schema.text("one")), list, prose("four ")])
      .saves("Alpha one\n\ntwo\n\nthree\n\nfour beta\n\nAfter stays.\n", `${format} rich list`);
    new Session(source, format).caret("beta", 4).pasteBlocks([list])
      .saves("Alpha betatwo\n\nthree\n\nAfter stays.\n", `${format} only a list`);
  }
});

test("blank lines mark the paragraphs of hard-wrapped text", () => {
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    const start = () => new Session("Alpha beta\n\nAfter stays.\n", format).caret("beta");
    start().paste("one\n  two\n\nthree\r\nfour\n").saves("Alpha one two\n\nthree fourbeta\n\nAfter stays.\n", `${format} wrapped`);
    start().paste("one\n  two\nthree\n").saves("Alpha one\n\ntwo\n\nthreebeta\n\nAfter stays.\n", `${format} lines`);
  }
});

test("the search for a quote marker always ends", { timeout: 10_000 }, () => {
  for (const newline of ["\n", "\r\n"]) {
    // No line has a marker the search accepts, so it walks to its limit.
    const plain = `${newline}plain${newline}lazy beta`;
    assert.equal(linePrefix(plain, plain.indexOf("beta"), 0), null);
    assert.equal(linePrefix(plain, 0, 0), null);
    assert.equal(linePrefix(`${newline}> a${newline}lazy`, newline.length + 3 + newline.length, 0).prefix, "> ");
    // The search stays inside the quote that owns the paragraph.
    const other = `> other${newline}${newline}plain${newline}lazy beta`;
    assert.equal(linePrefix(other, other.indexOf("beta"), other.indexOf("plain")), null);

    const source = `${newline}> Alpha${newline}lazy beta${newline}`;
    const session = new Session(source, "markdown").caret("beta").key("Enter");
    if (session.result.reason) assert.equal(session.source, source);
    else assert.equal(session.source, `${newline}> Alpha${newline}lazy${newline}>${newline}> beta${newline}`);
  }
});

/** Call the boundary plan alone, counting the parses it asks for. */
function boundary(source, format, edit) {
  const before = EditorState.create({ schema, doc: docFor(source, format) });
  let at = null;
  before.doc.descendants((node, pos) => { if (node.isText && node.text.includes("beta")) at = pos + node.text.indexOf("beta"); });
  const tr = edit(before.tr, at);
  const after = before.apply(tr);
  const newChanged = [];
  after.doc.forEach(node => newChanged.push({ node }));
  let parses = 0;
  const fallback = format === "latex" ? ["\\textbf{", "}"] : format === "typst" ? ["*", "*"] : ["**", "**"];
  const plan = paragraphBoundaryPlan({
    before, after, source, format, map: createPositionMap(before.doc, source, format), transactions: [tr],
    window: { prefix: 0, newChanged },
    markOpen: mark => mark.attrs.sourceOpen || fallback[0], markClose: mark => mark.attrs.sourceClose || fallback[1],
    braceDepth: () => 0, serializeOneBlock: node => node.textContent,
    parseSource: (...args) => { parses++; return parse(...args); },
  });
  return { plan, parses };
}

test("ordinary typing never parses the document, while Enter checks its result once", () => {
  for (const [format, open, close, bold] of [
    ["latex", "\\begin{quote}\n", "\n\\end{quote}\n", text => `\\textbf{${text}}`],
    ["typst", "#block[\n", "\n]\n", text => `*${text}*`],
    ["markdown", "::: {.note}\n", "\n:::\n", text => `**${text}**`],
    ["quarto", "::: {.card}\n", "\n:::\n", text => `**${text}**`],
    ["markdown", "", "\n", text => `**${text}**`],
  ]) {
    for (const [name, body, offset] of [
      ["plain middle", "Alpha beta", 2], ["plain end", "Alpha beta", 4],
      ["bold end", `Alpha ${bold("beta")}`, 4], ["bold start", `${bold("beta")} gamma`, 0],
    ]) {
      const source = `${open}${body}${close}`;
      for (const text of ["x", " ", "_"]) {
        const typed = boundary(source, format, (tr, at) => {
          const $at = tr.doc.resolve(at + offset);
          return tr.insert(at + offset, schema.text(text, ($at.nodeBefore?.isText && offset ? $at.nodeBefore : $at.nodeAfter).marks));
        });
        assert.equal(typed.parses, 0, `${format} ${name} ${JSON.stringify(text)}`);
        if (text === "x" && name.startsWith("bold")) {
          assert.equal(typed.plan?.length, 1, `${format} ${name} is planned locally`);
          const [{ from, to, insert }] = typed.plan;
          assert.equal(source.slice(0, from) + insert + source.slice(to), source.replace("beta", offset ? "betax" : "xbeta"), `${format} ${name}`);
        }
      }
      assert.equal(boundary(source, format, (tr, at) => tr.delete(at + 1, at + 2)).parses, 0, `${format} ${name} deletion`);
    }
    assert.equal(boundary(`${open}Alpha beta${close}`, format, (tr, at) => tr.split(at)).parses, 1, `${format} Enter`);
  }
});

test("list rows and list items are left to the list serializers", () => {
  for (const [format, source] of [
    ["typst", "/ Term: Alpha beta\n/ Other: Omega\n"],
    ["typst", "#list([Alpha beta], [Omega])\n"],
    ["latex", "\\begin{itemize}\n\\item Alpha beta\n\\end{itemize}\n"],
  ]) {
    for (const [name, edit] of [
      ["split", (tr, at) => tr.split(at)],
      ["item split", (tr, at) => format === "latex" ? tr.split(at, 2) : tr.split(at)],
      ["empty paragraph", (tr, at) => tr.insert(tr.doc.resolve(at).after(), schema.nodes.paragraph.create())],
    ]) {
      const { plan, parses } = boundary(source, format, edit);
      assert.equal(plan === null, true, `${source} ${name}`);
      assert.equal(parses, 0, `${source} ${name}`);
    }
  }
});

test("comments and CRLF in a container stay byte for byte", () => {
  for (const [format, before, after] of [
    ["latex", "\\begin{theorem}\n% keep\n  Alpha beta\n\n% also\n  Omega\n\\end{theorem}\n", "  Alpha\n\n  beta\n"],
    ["typst", "#block[\n  // keep\n  Alpha beta\n\n  // also\n  Omega\n]\n", "  Alpha\n\n  beta\n"],
    ["quarto", "::: {.card}\n<!-- keep -->\n\nAlpha beta\n\n<!-- also -->\n\nOmega\n:::\n", "Alpha\n\nbeta\n"],
    ["latex", "\\begin{quote}\r\n  Alpha beta\r\n\\end{quote}\r\n", "  Alpha\r\n\r\n  beta\r\n"],
    ["typst", "#block[\r\n  Alpha beta\r\n]\r\n", "  Alpha\r\n\r\n  beta\r\n"],
    ["quarto", "::: {.card}\r\nAlpha beta\r\n:::\r\n", "Alpha\r\n\r\nbeta\r\n"],
    ["markdown", "> Alpha beta\r\n> Omega\r\n", "> Alpha\r\n>\r\n> beta\r\n"],
  ]) {
    const line = /[^\n]*Alpha beta\r?\n/.exec(before)[0];
    new Session(before, format).caret("beta").key("Enter").expect(before.replace(line, after), `${format} ${JSON.stringify(before)}`);
  }
});

test("a break at a soft line ending replaces that line ending", () => {
  new Session("::: {.card}\nAlpha\nbeta\n:::\n", "quarto").caret("Alpha", 5).key("Enter").expect("::: {.card}\nAlpha\n\nbeta\n:::\n", "soft break");
});

test("a join after a LaTeX control word or a paste there ends the command", () => {
  for (const [open, close] of [["", "\n"], ["\\begin{quote}\n", "\n\\end{quote}\n"]]) {
    const source = body => `${open}${body}${close}\nAfter stays.\n`;
    new Session(source("Done \\checkmark\n\ntoday"), "latex").caret("today").key("Backspace")
      .expect(source("Done \\checkmark{}today"), "join");
    new Session(source("Done \\checkmark today"), "latex").caret(" today").paste("one\ntwo")
      .saves(source("Done \\checkmark{}one\n\ntwo today"), "paste");
  }
});

test("a container on one line splits inside its brackets", () => {
  new Session("#block[Alpha beta]\n", "typst").caret("beta").key("Enter").expect("#block[Alpha\n\nbeta]\n", "typst block");
});

test("Enter in a list item inside a container still adds an item", () => {
  const session = new Session("::: {.card}\n- one two\n- three\n:::\n", "quarto").caret("two");
  assert.equal(splitListItem(schema.nodes.list_item)(session.state, tr => session.dispatch(tr)), true);
  assert.equal(session.result.reason, undefined);
  assert.equal(session.source, "::: {.card}\n- one \n- two\n- three\n:::\n");
});

test("breaks without a correct native spelling decline", () => {
  for (const [format, source, at] of [
    ["latex", "\\begin{theorem}[Named]\nAlpha beta\n\\end{theorem}\n", "beta"],
    ["latex", "\\begin{description}\n\\item[Term] Alpha beta\n\\end{description}\n", "Term"],
  ]) {
    const session = new Session(source, format).caret(at, at === "Term" ? 2 : 0);
    const before = session.state;
    session.key("Enter");
    assert.ok(session.state === before, "Enter leaves the fixed layout unchanged");
    session.dispatch(before.tr.split(before.selection.from));
    assert.equal(typeof session.result?.reason, "string", source);
    assert.equal(session.source, source);
  }
});


test("a top-level heading keeps its one-line break and a title is never truncated", () => {
  for (const [format, marker] of [["markdown", "# "], ["typst", "= "]]) {
    const session = new Session(`${marker}Alpha beta\n\nText.\n`, format).caret("beta");
    session.dispatch(session.state.tr.split(session.state.selection.from));
    assert.equal(session.source, `${marker}Alpha \n${marker}beta\n\nText.\n`, format);
  }
  const title = new Session("---\ntitle: Alpha beta\n---\n\nText.\n", "quarto").caret("beta");
  title.dispatch(title.state.tr.split(title.state.selection.from));
  assert.equal(typeof title.result.reason, "string");
  assert.equal(title.source, "---\ntitle: Alpha beta\n---\n\nText.\n");
});

// The first column is 16 characters wide in each table.
const fixedWidthTables = {
  simple: cell => `${"Item".padEnd(16)}Price\n--------------  ---------\n${cell.padEnd(16)}1.20\n${"Pear".padEnd(16)}0.85`,
  multiline: cell => `${"-".repeat(33)}\n ${"Name".padEnd(16)}Notes\n${"-".repeat(15)} ${"-".repeat(16)}\n ${cell.padEnd(16)}First line\n\n ${"Beta".padEnd(16)}Single line\n${"-".repeat(33)}`,
  grid: cell => `+${"-".repeat(16)}+----------+\n| ${"Name".padEnd(15)}| Notes    |\n+${"=".repeat(16)}+==========+\n| ${cell.padEnd(15)}| A value  |\n+${"-".repeat(16)}+----------+`,
};

for (const [name, table] of Object.entries(fixedWidthTables)) for (const format of ["markdown", "quarto"]) {
  test(`${format}: typing at the edge of styled text keeps the columns of a ${name} table`, () => {
    for (const [before, after] of [["", ""], [format === "markdown" ? "::: {.note}\n" : "::: {.card}\n", "\n:::"]]) {
      const source = cell => `${before}${table(cell)}${after}\n\nEnd stays.\n`;
      for (const [cell, first, last, styled] of [
        ["**Ab**", "Ab", "Ab", text => `**${text}**`],
        ["*Ab*", "Ab", "Ab", text => `*${text}*`],
        ["***Ab***", "Ab", "Ab", text => `***${text}***`],
        ["**_Ab_**", "Ab", "Ab", text => `**_${text}_**`],
        ["**A _b_**", "A ", "b", text => `**${text.replace(/ (.*)$/, " _$1_")}**`],
      ]) {
        const text = first === last ? first : first + last;
        const session = new Session(source(cell), format);
        session.caret(last, last.length).type("y").expect(source(styled(`${text}y`)), `${cell} end`);
        session.caret(first).type("z").expect(source(styled(`z${text}y`)), `${cell} start`);
        session.caret("End", 3).type("X").expect(source(styled(`z${text}y`)).replace("End", "EndX"), `${cell} later edit`);
        // Text that would move the next column is refused, as before.
        const full = new Session(source(cell), format).caret(last, last.length).type("w".repeat(16));
        assert.equal(typeof full.result.reason, "string", `${cell} past the column`);
        assert.equal(full.source, source(cell), `${cell} past the column`);
      }
    }
  });
}

test("a styled cell is fitted after an earlier row of the live table has grown", () => {
  const source = (price, cell) => `${"Item".padEnd(16)}Price\n--------------  ---------\n${"Pear".padEnd(16)}${price}\n${cell.padEnd(16)}0.85\n\nEnd stays.\n`;
  new Session(source("1.20", "**Ab**"), "markdown").caret("1.20", 4).type("00000000")
    .expect(source("1.2000000000", "**Ab**"), "last column")
    .caret("Ab", 2).type("y").expect(source("1.2000000000", "**Aby**"), "styled cell");
});
