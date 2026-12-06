// The LaTeXML tidy-up for Word: lists, bibliography, equations, notes, the
// title block, theorem headings, code and table floats, checked on small
// Pandoc JSON fragments.
import assert from "node:assert/strict";
import { test } from "node:test";
import { latexmlForWord, latexmlHtmlForPandoc } from "../../src/lib/pandoc/latexml.js";

const str = (c) => ({ t: "Str", c });
const space = { t: "Space" };
const para = (...c) => ({ t: "Para", c });
const plain = (...c) => ({ t: "Plain", c });
const span = (id, classes, c) => ({ t: "Span", c: [[id, classes, []], c] });
const div = (id, classes, c) => ({ t: "Div", c: [[id, classes, []], c] });
const doc = (blocks, meta = {}) => ({ "pandoc-api-version": [1, 23, 1, 2], meta, blocks });
const ltxPara = (id, ...c) => div(id, ["ltx_para"], [para(...c)]);
const marker = (id, glyph) => span(id, [], [span("", ["ltx_tag", "ltx_tag_item"], [str(glyph)])]);
const anchorOf = (id) => ({ t: "Span", c: [[id, [], []], []] });
const bulletItem = (id, glyph, ...text) => [plain(marker(id, glyph)), ltxPara(`${id}.p1`, ...text)];
const list = (...items) => ({ t: "BulletList", c: items });
const mark = () => ({ t: "Superscript", c: [str("1")] });

test("default markers are dropped and the item id stays as an anchor", () => {
  const out = latexmlForWord(doc([
    list(bulletItem("S2.I1.i1", "•", str("One")), bulletItem("S2.I1.i2", "•", str("Two"))),
  ]));
  // Default bullets remain a Word bullet list, without their glyphs.
  assert.deepEqual(out.blocks, [{
    t: "BulletList",
    c: [
      [para(anchorOf("S2.I1.i1"), str("One"))],
      [para(anchorOf("S2.I1.i2"), str("Two"))],
    ],
  }]);
});

test("explicit labels are kept and the list becomes paragraphs only when every item has one", () => {
  const labelled = (id, label, ...text) => [
    plain(span(id, [], [span("", ["ltx_tag", "ltx_tag_item"], [str(label)])])),
    ltxPara(`${id}.p1`, ...text),
  ];
  const out = latexmlForWord(doc([
    list(labelled("S2.I3.ix1", "(a)", str("Yes")), labelled("S2.I3.ix2", "(b)", str("No"))),
  ]));
  assert.deepEqual(out.blocks, [
    para(anchorOf("S2.I3.ix1"), str("(a)"), space, str("Yes")),
    para(anchorOf("S2.I3.ix2"), str("(b)"), space, str("No")),
  ]);
  // One unlabelled item keeps the list, and its default marker goes.
  const mixed = latexmlForWord(doc([
    list(labelled("S2.I3.ix1", "(a)", str("Yes")), bulletItem("S2.I3.i1", "•", str("No"))),
  ]));
  assert.equal(mixed.blocks[0].t, "BulletList");
  assert.deepEqual(mixed.blocks[0].c[0][0], para(anchorOf("S2.I3.ix1"), str("(a)"), space, str("Yes")));
  assert.deepEqual(mixed.blocks[0].c[1][0], para(anchorOf("S2.I3.i1"), str("No")));
});

test("nested lists keep their structure and an item without a marker is left alone", () => {
  const inner = list(bulletItem("S2.I1.i2.I1.i1", "–", str("Deep")));
  const out = latexmlForWord(doc([
    list([plain(marker("S2.I1.i1", "•")), ltxPara("S2.I1.i1.p1", str("Outer")), inner]),
    list([plain(str("bare")), para(str("Kept"))]),
  ]));
  assert.equal(out.blocks[0].t, "BulletList");
  assert.deepEqual(out.blocks[0].c[0].slice(0, 1), [para(anchorOf("S2.I1.i1"), str("Outer"))]);
  assert.equal(out.blocks[0].c[0][1].t, "BulletList");
  assert.deepEqual(out.blocks[1].c[0], [plain(str("bare")), para(str("Kept"))]);
});

test("a bibliography becomes paragraphs with their labels and no cited-by notes", () => {
  const entry = (id, key, text) => [plain(
    span(id, [], [
      span("", ["ltx_tag", "ltx_bib_key", "ltx_role_refnum", "ltx_tag_bibitem"], [str(key)]),
      { t: "SoftBreak" },
      span("", ["ltx_bibblock"], [space, str("K."), space, str("Waltz.")]),
      span("", ["ltx_bibblock", "ltx_bib_cited"], [str("Cited by: §2")]),
    ]),
  )];
  const out = latexmlForWord(doc([div("bib", ["section", "ltx_bibliography"], [
    { t: "Header", c: [2, ["references", ["ltx_title", "ltx_title_bibliography"], []], [str("References")]] },
    { t: "BulletList", c: [entry("bib.bib1", "[1]")] },
  ])]));
  assert.deepEqual(out.blocks[0].c[1], [
    { t: "Header", c: [2, ["references", ["ltx_title", "ltx_title_bibliography"], []], [str("References")]] },
    para(anchorOf("bib.bib1"), str("[1]"), space, span("", ["ltx_bibblock"], [str("K."), space, str("Waltz.")])),
  ]);
});

test("display equation rows become math paragraphs with their numbers under the table id", () => {
  const cell = (classes, content) => [["", classes, []], { t: "AlignDefault" }, 1, 1, content];
  const row = (id, math, tag) => [[id, ["ltx_equation", "ltx_eqn_row"], []], [
    cell(["ltx_eqn_cell"], [plain({ t: "Math", c: [{ t: "InlineMath" }, math] })]),
    cell(["ltx_eqn_cell", "ltx_eqn_eqno"], tag ? [plain(span("", ["ltx_tag", "ltx_tag_equation"], [str(tag)]))] : []),
  ]];
  const table = {
    t: "Table",
    c: [["S2.E1", ["ltx_equation", "ltx_eqn_table"], []], [null, []], [], [["", [], []], []], [[
      ["", [], []], 0, [], [row("S2.E1.1", "y = x", "(1)"), row("", "z", null)],
    ]], [["", [], []], []]],
  };
  const out = latexmlForWord(doc([table]));
  assert.deepEqual(out.blocks, [{
    t: "Div",
    c: [["S2.E1", [], []], [
      para(anchorOf("S2.E1.1"), { t: "Math", c: [{ t: "DisplayMath" }, "y = x \\qquad (1)"] }),
      para({ t: "Math", c: [{ t: "DisplayMath" }, "z"] }),
    ]],
  }]);
  // A table without an id gives its paragraphs directly.
  table.c[0][0] = "";
  assert.equal(latexmlForWord(doc([table])).blocks.length, 2);
});

test("an align group joins its cells into one display formula", () => {
  const cell = (content) => [["", ["ltx_eqn_cell"], []], { t: "AlignDefault" }, 1, 1, content];
  const math = (tex) => plain({ t: "Math", c: [{ t: "InlineMath" }, tex] });
  const table = {
    t: "Table",
    c: [["S1.EGx1", ["ltx_equationgroup", "ltx_eqn_align", "ltx_eqn_table"], []], [null, []], [], [["", [], []], []], [[
      ["", [], []], 0, [], [[["S1.E1", ["ltx_equation", "ltx_eqn_row"], []], [
        cell([math("a")]),
        cell([math("\\phantom{} = b + c")]),
        cell([plain(span("", ["ltx_tag", "ltx_tag_equation"], [str("(2)")]))]),
      ]]],
    ]], [["", [], []], []]],
  };
  assert.deepEqual(latexmlForWord(doc([table])).blocks, [{
    t: "Div",
    c: [["S1.EGx1", [], []], [para(anchorOf("S1.E1"),
      { t: "Math", c: [{ t: "DisplayMath" }, "a \\phantom{} = b + c \\qquad (2)"] })]],
  }]);
});

test("footnotes become Word notes without the marks", () => {
  const note = span("footnote1", ["ltx_note", "ltx_role_footnote"], [
    mark(),
    span("", ["ltx_note_outer"], [
      span("", ["ltx_note_content"], [
        mark(),
        { t: "SoftBreak" },
        span("", ["ltx_tag", "ltx_tag_note"], [str("1")]),
        { t: "SoftBreak" },
        str("See"),
        space,
        str("the"),
        space,
        str("list."),
      ]),
    ]),
  ]);
  const out = latexmlForWord(doc([para(str("Claim."), note)]));
  assert.deepEqual(out.blocks, [para(str("Claim."), {
    t: "Note",
    c: [para(str("See"), space, str("the"), space, str("list."))],
  })]);
  // A marginal note is handled the same way.
  const margin = span("", ["ltx_note", "ltx_role_marginpar"], [mark(), span("", ["ltx_note_outer"], [
    span("", ["ltx_note_content"], [mark(), space, str("Aside.")]),
  ])]);
  assert.deepEqual(latexmlForWord(doc([para(margin)])).blocks, [para({ t: "Note", c: [para(str("Aside."))] })]);
});

test("the title block moves into the metadata and the page title is dropped without a title", () => {
  const title = { t: "Header", c: [1, ["a-title", ["ltx_title", "ltx_title_document"], []], [str("A"), space, str("Title")]] };
  const authors = div("", ["ltx_authors"], [plain(
    span("", ["ltx_creator", "ltx_role_author"], [{ t: "SoftBreak" }, span("", ["ltx_personname"], [str("Jane"), space, str("Doe"), { t: "SoftBreak" }])]),
    { t: "SoftBreak" },
    span("", ["ltx_author_before"], [str(" ")]),
    span("", ["ltx_creator", "ltx_role_author"], [span("", ["ltx_personname"], [str("John"), space, str("Roe")])]),
  )]);
  const dates = div("", ["ltx_dates"], [plain(str("December"), space, str("2026"))]);
  const abstract = div("abstract1", ["ltx_abstract"], [
    { t: "Header", c: [6, ["abstract", ["ltx_title", "ltx_title_abstract"], []], [str("Abstract")]] },
    para(str("Short.")),
  ]);
  const out = latexmlForWord(doc([div("", ["ltx_page_main"], [div("", ["ltx_page_content"], [title, authors, dates, abstract])])], {
    title: { t: "MetaInlines", c: [str("Old")] },
    viewport: { t: "MetaInlines", c: [str("width=device-width")] },
    lang: { t: "MetaInlines", c: [str("en")] },
  }));
  assert.deepEqual(out.meta.title, { t: "MetaInlines", c: [str("A"), space, str("Title")] });
  assert.deepEqual(out.meta.author, { t: "MetaList", c: [
    { t: "MetaInlines", c: [str("Jane"), space, str("Doe")] },
    { t: "MetaInlines", c: [str("John"), space, str("Roe")] },
  ] });
  assert.deepEqual(out.meta.date, { t: "MetaInlines", c: [str("December"), space, str("2026")] });
  assert.deepEqual(out.meta.abstract, { t: "MetaBlocks", c: [para(str("Short."))] });
  assert.equal("viewport" in out.meta, false);
  assert.equal(out.meta.lang.t, "MetaInlines");
  // The title block leaves the body.
  assert.deepEqual(out.blocks, [div("", ["ltx_page_main"], [div("", ["ltx_page_content"], [])])]);

  // No title header: LaTeXML's page title does not reach Word.
  const untitled = latexmlForWord(doc([para(str("Body."))], { title: { t: "MetaInlines", c: [str("First")] } }));
  assert.equal("title" in untitled.meta, false);
});

test("an author keeps the affiliation, without its label, and the thanks note after the name", () => {
  const thanks = span("", ["ltx_note", "ltx_note_frontmatter", "ltx_role_thanks"], [
    mark(),
    span("", ["ltx_note_outer"], [span("", ["ltx_note_content"], [
      mark(),
      span("", ["ltx_note_type"], [str("thanks:"), space]),
      str("Corresponding"),
      space,
      str("author."),
    ])]),
  ]);
  const affiliation = span("", ["ltx_contact", "ltx_role_affiliation"], [
    span("", ["ltx_contact_name"], [str("Affiliation: ")]),
    str("University"),
    space,
    str("of"),
    space,
    str("Somewhere"),
    { t: "SoftBreak" },
  ]);
  const authors = div("", ["ltx_authors"], [plain(
    span("", ["ltx_creator", "ltx_role_author"], [
      span("", ["ltx_personname"], [str("Jane"), space, str("Doe")]),
      thanks,
      span("", ["ltx_author_notes"], [span("", ["ltx_author_notes_content"], [affiliation])]),
    ]),
  )]);
  const out = latexmlForWord(doc([authors]));
  assert.deepEqual(out.meta.author, { t: "MetaList", c: [{ t: "MetaInlines", c: [
    str("Jane"), space, str("Doe"),
    str(","), space, str("University"), space, str("of"), space, str("Somewhere"),
    { t: "Note", c: [para(str("Corresponding"), space, str("author."))] },
  ] }] });
});

test("a theorem heading runs into the paragraph after it, and a proof in italics", () => {
  const heading = (classes, id, ...c) => ({ t: "Header", c: [6, [id, ["ltx_runin", ...classes], []], c] });
  const out = latexmlForWord(doc([
    div("Thm1", ["ltx_theorem"], [
      heading(["ltx_title_theorem"], "theorem-1", str("Theorem"), space, str("1.")),
      ltxPara("Thm1.p1", str("Every"), space, str("set.")),
    ]),
    div("pf", ["ltx_proof"], [
      heading(["ltx_title_proof"], "", str("Proof.")),
      ltxPara("pf.p1", str("Trivial.")),
    ]),
    heading(["ltx_title_theorem"], "", str("Alone.")),
  ]));
  assert.deepEqual(out.blocks, [
    div("Thm1", ["ltx_theorem"], [
      div("Thm1.p1", ["ltx_para"], [
        para(anchorOf("theorem-1"), { t: "Strong", c: [str("Theorem"), space, str("1.")] }, space, str("Every"), space, str("set.")),
      ]),
    ]),
    div("pf", ["ltx_proof"], [
      div("pf.p1", ["ltx_para"], [para({ t: "Emph", c: [str("Proof.")] }, space, str("Trivial."))]),
    ]),
    para({ t: "Strong", c: [str("Alone.")] }),
  ]);
});

test("a table float becomes its table with the float's caption and id", () => {
  const caption = [null, [plain(span("", ["ltx_tag", "ltx_tag_table"], [str("Table")]), str("Grading"))]];
  const table = {
    t: "Table",
    c: [["", ["ltx_tabular"], []], [null, []], [], [["", [], []], []], [], [["", [], []], []]],
  };
  const figure = { t: "Figure", c: [["S2.T1", ["ltx_table"], []], caption, [table]] };
  const out = latexmlForWord(doc([figure]));
  assert.equal(out.blocks.length, 1);
  assert.equal(out.blocks[0].t, "Table");
  assert.equal(out.blocks[0].c[0][0], "S2.T1");
  assert.deepEqual(out.blocks[0].c[1], caption);
  // A figure that is not a table is left as it is.
  const picture = { t: "Figure", c: [["", ["ltx_figure"], []], [null, []], [para(str("img"))]] };
  assert.deepEqual(latexmlForWord(doc([picture])).blocks, [picture]);
});

test("a LaTeXML verbatim block gets the <code> Pandoc needs for a code block", () => {
  const html = '<p>a</p><pre class="ltx_verbatim ltx_font_typewriter" data-sourcepos="1">x &lt;- 1\nmean(x)</pre><pre>other</pre>';
  assert.equal(latexmlHtmlForPandoc(html),
    '<p>a</p><pre class="ltx_verbatim ltx_font_typewriter" data-sourcepos="1"><code>x &lt;- 1\nmean(x)</code></pre><pre>other</pre>');
});

test("typewriter text becomes inline code unless it holds more", () => {
  const out = latexmlForWord(doc([para(
    str("Inline"), space,
    span("", ["ltx_text", "ltx_font_typewriter"], [str("code")]),
    space,
    span("", ["ltx_text", "ltx_font_typewriter"], [str("a"), { t: "Emph", c: [str("b")] }]),
  )]));
  assert.deepEqual(out.blocks, [
    para(str("Inline"), space, { t: "Code", c: [["", [], []], "code"] }, space,
      span("", ["ltx_text", "ltx_font_typewriter"], [str("a"), { t: "Emph", c: [str("b")] }])),
  ]);
});

test("the input is not mutated", () => {
  const input = doc([
    list(bulletItem("S2.I1.i1", "•", str("One"))),
    div("", ["ltx_authors"], [plain(span("", ["ltx_creator"], [span("", ["ltx_personname"], [str("Jane")])]))]),
    { t: "Header", c: [1, ["t", ["ltx_title", "ltx_title_document"], []], [str("T")]] },
  ], { viewport: { t: "MetaInlines", c: [] } });
  const before = JSON.stringify(input);
  const out = latexmlForWord(input);
  assert.equal(JSON.stringify(input), before);
  assert.notEqual(out, input);
  assert.equal("title" in out.meta, true);
});

test("the cells under a row span shift back into place with empty cells", () => {
  const cellOf = (text, rowSpan = 1, colSpan = 1) => [["", [], []], { t: "AlignDefault" }, rowSpan, colSpan, [plain(str(text))]];
  const filler = (colSpan) => [["", [], []], { t: "AlignDefault" }, 1, colSpan, []];
  const bodyTable = (rows) => ({
    t: "Table",
    c: [["", ["ltx_tabular"], []], [null, []], [], [["", [], []], []], [[["", [], []], 0, [], rows]], [["", [], []], []]],
  });
  const bodyRows = (table) => latexmlForWord(doc([table])).blocks[0].c[4][0][3];
  const row = (...cells) => [["", [], []], cells];

  // A spanning cell in the first column: the next row starts with an empty cell.
  assert.deepEqual(bodyRows(bodyTable([
    row(cellOf("A", 2), cellOf("B", 1, 2)),
    row(cellOf("C"), cellOf("D")),
  ])), [
    row(cellOf("A"), cellOf("B", 1, 2)),
    row(filler(1), cellOf("C"), cellOf("D")),
  ]);

  // A spanning cell in the middle column: the empty cell sits between the two below.
  assert.deepEqual(bodyRows(bodyTable([
    row(cellOf("A"), cellOf("M", 2), cellOf("B")),
    row(cellOf("C"), cellOf("D")),
  ])), [
    row(cellOf("A"), cellOf("M"), cellOf("B")),
    row(cellOf("C"), filler(1), cellOf("D")),
  ]);
});
