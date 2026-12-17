import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { exposeCommittedTableSpaces } from "../../web/src/lib/prosemirror/table-spaces.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function parsedDoc(source) {
  return schema.nodeFromJSON(parse(source, "typst"));
}

function countTables(doc) {
  let tables = 0;
  doc.descendants(node => { if (node.type.name === "table") tables++; });
  return tables;
}

// The rotated label cells, with the position where each label starts.
function rotatedCells(doc) {
  const found = [];
  doc.descendants((node, pos) => { if (node.type.name === "table_cell" && node.attrs.rotate) found.push({ cell: node, start: pos + 2 }); });
  return found;
}

// The angle of the rotated cell whose label contains `needle`, or null.
const rotateAngle = (doc, needle) => rotatedCells(doc).find(({ cell }) => cell.textContent.includes(needle))?.cell.attrs.rotate ?? null;

function edit(source, needle, replacement) {
  const doc = parsedDoc(source);
  let range = null;
  doc.descendants((node, pos) => {
    if (range || !node.isText) return;
    const at = node.text.indexOf(needle);
    if (at >= 0) range = { from: pos + at, to: pos + at + needle.length };
  });
  assert.ok(range, `directly editable Typst cell text exists: ${needle}`);
  const before = EditorState.create({ schema, doc });
  const tr = before.tr.insertText(replacement, range.from, range.to);
  const planned = planTransaction({
    before, after: before.apply(tr), source, format: "typst",
    map: createPositionMap(doc, source, "typst"), transactions: [tr],
  });
  assert.equal(planned.reason, undefined);
  const expected = source.replace(needle, replacement);
  assert.equal(planned.source, expected);
  assert.equal(serialize(parsedDoc(expected).toJSON(), "typst"), expected);
  return expected;
}

const headerSource = `#table(
  columns: 3,
  table.header(
    [Name],
    rotate(-90deg, reflow: true)[Score],
    [Note],
  ),
  [Ada], [9], [Strong],
)
`;

test("code-mode rotated header cell is editable and keeps its rotate wrapper", () => {
  const doc = parsedDoc(headerSource);
  assert.equal(countTables(doc), 1);
  const [{ cell }] = rotatedCells(doc);
  assert.equal(cell.textContent, "Score", "only the label is visible");
  assert.equal(cell.attrs.rotate, "-90deg");
  const [, , inner] = nodeSpecs.table_cell.toDOM(cell);
  assert.equal(cell.attrs.rotateReflow, true);
  assert.match(inner[1].class, /pm-typst-rotate-vertical/);
  assert.equal(inner[1]["data-reverse"], "true");
  assert.equal(serialize(doc.toJSON(), "typst"), headerSource);
  assert.equal(edit(headerSource, "Score", "Rank"), headerSource.replace("Score", "Rank"));
});

test("content-mode rotated header cell inside table.header stays editable", () => {
  const source = `#table(
  columns: 2,
  table.header(
    [Name],
    [#rotate(-90deg, reflow: true)[Score]],
  ),
  [Ada], [9],
)
`;
  assert.equal(rotateAngle(parsedDoc(source), "Score"), "-90deg");
  edit(source, "Score", "Rank");
});

test("table.cell with align and a code-mode rotate body in a header is editable", () => {
  const source = `#table(
  columns: 3,
  table.header(
    [Name],
    table.cell(align: bottom + center, rotate(-90deg, reflow: true)[Score]),
    [Note],
  ),
  [Ada], [9], [Strong],
)
`;
  assert.equal(rotateAngle(parsedDoc(source), "Score"), "-90deg");
  const expected = edit(source, "Score", "Rank");
  assert.ok(expected.includes("table.cell(align: bottom + center, rotate(-90deg, reflow: true)[Rank])"));
});

test("content-mode table.cell with align and rotate body in a header stays editable", () => {
  const source = `#table(
  columns: 2,
  table.header(
    [Name],
    table.cell(align: bottom + center)[#rotate(-90deg, reflow: true)[Score]],
  ),
  [Ada], [9],
)
`;
  assert.equal(rotateAngle(parsedDoc(source), "Score"), "-90deg");
  edit(source, "Score", "Rank");
});

test("code-mode rotated body cell with rowspan keeps the span options and strong body", () => {
  const source = `#table(
  columns: 4,
  table.cell(
    rowspan: 3,
    align: horizon,
    rotate(-90deg, reflow: true)[*Units*],
  ),
  [0.2], [104], [5],
  [3.2], [108], [4],
  [1.6], [84], [1],
)
`;
  const doc = parsedDoc(source);
  assert.equal(countTables(doc), 1);
  assert.equal(rotateAngle(doc, "Units"), "-90deg");
  const expected = edit(source, "Units", "Unit");
  assert.ok(expected.includes("rowspan: 3,\n    align: horizon,"));
});

test("code-mode rotated body cell keeps inset and other cell options exact", () => {
  const source = `#table(
  columns: 2,
  table.cell(inset: 4pt, rotate(-90deg, reflow: true)[Score]), [9],
  [Ada], [Strong],
)
`;
  assert.equal(rotateAngle(parsedDoc(source), "Score"), "-90deg");
  const expected = edit(source, "Score", "Rank");
  assert.ok(expected.includes("table.cell(inset: 4pt, rotate(-90deg, reflow: true)[Rank])"));
});

test("bare code-mode rotated plain cell in a body row is editable", () => {
  const source = `#table(
  columns: 2,
  rotate(-90deg)[Height], [9],
  [Ada], [Strong],
)
`;
  assert.equal(rotateAngle(parsedDoc(source), "Height"), "-90deg");
  edit(source, "Height", "Length");
});

const exactSources = {
  header: headerSource,
  body: `#table(\n  columns: 2,\n  rotate(-90deg)[Height], [9],\n  [Ada], [Strong],\n)\n`,
  span: `#table(\n  columns: 2,\n  table.cell(rowspan: 2, rotate(-90deg, reflow: true)[Group]),\n  [Ada], [9],\n  [Alan], [8],\n)\n`,
};

for (const [name, source] of Object.entries(exactSources)) {
  test(`untouched rotated Typst table (${name}) round-trips byte for byte`, () => {
    assert.equal(countTables(parsedDoc(source)), 1);
    assert.equal(rotatedCells(parsedDoc(source)).length, 1);
    assert.equal(serialize(parsedDoc(source).toJSON(), "typst"), source);
  });
}

const fallbacks = {
  variableAngle: `#table(\n  columns: 2,\n  table.header(\n    rotate(angle)[Score],\n    [Note],\n  ),\n  [Ada], [9],\n)\n`,
  spreadBody: `#table(\n  columns: 2,\n  ..rotate(-90deg)[Score],\n  [Ada], [9],\n)\n`,
  spreadHeader: `#table(\n  columns: 2,\n  table.header(..headers, [Note]),\n  [Ada], [9],\n)\n`,
  unterminatedBracket: `#table(\n  columns: 2,\n  rotate(-90deg, reflow: true)[Score, [9],\n  [Ada], [8],\n)\n`,
  unsupportedOption: `#table(\n  columns: 2,\n  rotate(-90deg, origin: top)[Score], [9],\n  [Ada], [8],\n)\n`,
  trailingText: `#table(\n  columns: 2,\n  rotate(-90deg)[Score] tail, [9],\n  [Ada], [8],\n)\n`,
  detachedBody: `#table(\n  columns: 2,\n  rotate(-90deg) [Score], [9],\n  [Ada], [8],\n)\n`,
  twoBodies: `#table(\n  columns: 2,\n  rotate(-90deg)[Score][Rank], [9],\n  [Ada], [8],\n)\n`,
  multilineBody: `#table(\n  columns: 2,\n  rotate(-90deg)[Long\n  label], [9],\n  [Ada], [8],\n)\n`,
};

for (const [name, source] of Object.entries(fallbacks)) {
  test(`unsupported rotate cell (${name}) falls back to exact source without throwing`, () => {
    let doc = null;
    assert.doesNotThrow(() => { doc = parsedDoc(source); });
    assert.equal(countTables(doc), 0, "no structured table is built");
    assert.equal(serialize(doc.toJSON(), "typst"), source);
  });
}

function cellAlignment(doc, needle) {
  let found = null;
  doc.descendants(node => {
    if (found === null && node.type.name === "table_cell" && node.textContent.includes(needle)) found = node.attrs.alignment;
  });
  return found;
}

const trailingCommaSources = {
  multiline: `#table(\n  columns: 2,\n  table.cell(\n    rowspan: 2,\n    rotate(-90deg, reflow: true)[Group],\n  ),\n  [Ada], [9],\n  [Alan], [8],\n)\n`,
  inline: `#table(\n  columns: 2,\n  table.cell(rowspan: 2, rotate(-90deg, reflow: true)[Group],),\n  [Ada], [9],\n  [Alan], [8],\n)\n`,
};

for (const [name, source] of Object.entries(trailingCommaSources)) {
  test(`rotated span body with a trailing comma (${name}) edits only the body and keeps the comma`, () => {
    assert.equal(rotateAngle(parsedDoc(source), "Group"), "-90deg");
    const expected = edit(source, "Group", "Team");
    assert.ok(expected.includes("rotate(-90deg, reflow: true)[Team]"));
    assert.equal(expected.split(",").length, source.split(",").length, "no comma is added or removed");
  });
}

const alignmentSources = {
  bottomCenter: [`#table(\n  columns: 1,\n  table.cell(align: bottom + center, rotate(-90deg, reflow: true)[Score]),\n)\n`, "center"],
  centerBottom: [`#table(\n  columns: 1,\n  table.cell(align: center + bottom, rotate(-90deg, reflow: true)[Score]),\n)\n`, "center"],
  horizonAlone: [`#table(\n  columns: 1,\n  table.cell(align: horizon)[Score],\n)\n`, ""],
  headerOverColumns: [`#table(\n  columns: 1,\n  align: (left),\n  table.header(table.cell(align: right, rotate(-90deg)[Score])),\n  [9],\n)\n`, "right"],
  right: [`#table(\n  columns: 1,\n  table.cell(align: right)[Score],\n)\n`, "right"],
};

for (const [name, [source, expected]] of Object.entries(alignmentSources)) {
  test(`table.cell align (${name}) sets the cell alignment to the horizontal part only`, () => {
    assert.equal(countTables(parsedDoc(source)), 1);
    assert.equal(cellAlignment(parsedDoc(source), "Score"), expected);
    assert.equal(serialize(parsedDoc(source).toJSON(), "typst"), source);
  });
}

const alignFallbacks = {
  sameAxisHorizontal: `#table(\n  columns: 1,\n  table.cell(align: left + right)[Score],\n)\n`,
  sameAxisVertical: `#table(\n  columns: 1,\n  table.cell(align: top + bottom)[Score],\n)\n`,
  twoAlignArguments: `#table(\n  columns: 1,\n  table.cell(align: left, align: right)[Score],\n)\n`,
  verticalThenAlign: `#table(\n  columns: 1,\n  table.cell(align: top, align: left)[Score],\n)\n`,
};

for (const [name, source] of Object.entries(alignFallbacks)) {
  test(`unsupported table.cell align (${name}) falls back to exact source`, () => {
    const doc = parsedDoc(source);
    assert.equal(countTables(doc), 0, "no structured table is built");
    assert.equal(serialize(doc.toJSON(), "typst"), source);
  });
}

const table = cell => `#table(
  columns: 2,
  table.header([Name], ${cell}),
  [Ada], [9],
)
`;
const forms = {
  code: label => table(`rotate(-90deg, reflow: true)[${label}]`),
  content: label => table(`[#rotate(-90deg, reflow: true)[${label}]]`),
  "code in table.cell": label => table(`table.cell(align: bottom + center, rotate(-90deg, reflow: true)[${label}])`),
  "content in table.cell": label => table(`table.cell(align: bottom + center)[#rotate(-90deg, reflow: true)[${label}]]`),
};

// Follow the editor: keep the live state, map a fresh parse of the current source with the live
// cell spaces exposed again, and replace the live document with such a parse only when the editor would.
function session(initial) {
  let source = initial;
  const snapshot = live => {
    const json = parse(source, "typst");
    exposeCommittedTableSpaces(json, live);
    return schema.nodeFromJSON(json);
  };
  let state = EditorState.create({ schema, doc: parsedDoc(source) });
  return {
    label: () => rotatedCells(state.doc)[0],
    doc: () => state.doc,
    apply(build, expected) {
      const tr = build(state.tr, rotatedCells(state.doc)[0].start);
      const after = state.apply(tr);
      const plan = planTransaction({
        before: state, after, source, format: "typst",
        map: createPositionMap(snapshot(state.doc), source, "typst"), transactions: [tr],
      });
      assert.equal(plan.reason, undefined);
      assert.equal(plan.source, expected);
      source = plan.source;
      state = after;
      const fresh = parsedDoc(source);
      if (transactionChangesContextDefinition([tr], "typst")) state = state.apply(applyProjectionUpdate(state.tr, snapshot(state.doc)));
      assert.equal(countTables(fresh), 1, "the table stays a table");
      assert.equal(rotatedCells(fresh).length, 1, "the label stays a rotated cell");
      assert.equal(serialize(fresh.toJSON(), "typst"), source);
      assert.equal(state.doc.content.size, snapshot(state.doc).content.size, "live and parsed positions agree");
    },
  };
}

for (const [name, form] of Object.entries(forms)) {
  test(`a rotated label (${name}) can be cleared and typed again`, () => {
    const live = session(form("Score"));
    live.apply((tr, start) => tr.delete(start, start + 5), form(""));
    live.apply((tr, start) => tr.insertText("R", start), form("R"));
    live.apply((tr, start) => tr.insertText("ank", start + 1), form("Rank"));
    assert.equal(live.label().cell.textContent, "Rank");
  });

  test(`an empty rotated label (${name}) parses as an empty cell and takes text`, () => {
    const live = session(form(""));
    assert.equal(live.label().cell.textContent, "");
    live.apply((tr, start) => tr.insertText("Score", start), form("Score"));
  });

  test(`clearing a padded or bold rotated label (${name}) keeps its padding for the next text`, () => {
    for (const [label, length] of [[" Score ", 5], [" *Units* ", 5]]) {
      const live = session(form(label));
      live.apply((tr, start) => tr.delete(start, start + length), form("\x20\x20"));
      live.apply((tr, start) => tr.insertText("R", start), form(" R "));
      live.apply((tr, start) => tr.insertText("ank", start + 1), form(" Rank "));
    }
  });

  test(`a space typed into a cleared rotated label (${name}) stays before the next word`, () => {
    const live = session(form("Score"));
    live.apply((tr, start) => tr.delete(start, start + 5), form(""));
    live.apply((tr, start) => tr.insertText(" ", start), form("\x20"));
    live.apply((tr, start) => tr.insertText("R", start + 1), form(" R"));
  });

  test(`clearing a coloured rotated label (${name}) leaves the rest of the table editable`, () => {
    const live = session(form("#text(fill: red)[Score]"));
    const cleared = form("#text(fill: red)[]");
    live.apply((tr, start) => tr.delete(start, start + 5), cleared);
    assert.equal(live.label().cell.firstChild.childCount, 1, "the emptied call is one source atom");
    let nine = null;
    live.doc().descendants((node, pos) => { if (node.isText && node.text === "9") nine = pos; });
    live.apply(tr => tr.insertText("10", nine, nine + 1), cleared.replace("[9]", "[10]"));
  });

  for (const typed of ["*", "#", "$", "@", "_", "[", "]", "{", "}", "\\"]) {
    test(`typing ${typed} anywhere in a rotated label (${name}) escapes it once and keeps the label editable`, () => {
      for (const at of [0, 2, 5]) {
        const left = "Score".slice(0, at), right = "Score".slice(at);
        const live = session(form("Score"));
        live.apply((tr, start) => tr.insertText(typed, start + at), form(`${left}\\${typed}${right}`));
        live.apply((tr, start) => tr.insertText("x", start + at + 1), form(`${left}\\${typed}x${right}`));
        live.apply((tr, start) => tr.delete(start + at, start + at + 1), form(`${left}x${right}`));
      }
    });
  }

  test(`a rotated label (${name}) with an escaped superscript star stays editable`, () => {
    const live = session(form(String.raw`Score#super[\*]`));
    live.apply((tr, start) => tr.insertText("x", start + 2), form(String.raw`Scxore#super[\*]`));
    live.apply((tr, start) => tr.delete(start + 2, start + 3), form(String.raw`Score#super[\*]`));
  });

  test(`an edit across part of a marked rotated label (${name}) keeps one rotate wrapper`, () => {
    session(form("*Units* per day")).apply((tr, start) => tr.insertText("x", start + 2, start + 9), form("*Unx* day"));
  });

  test(`markup typed into a bold rotated label (${name}) leaves the rest of the table editable`, () => {
    const live = session(form("*Units*"));
    const after = form("*Un\\#its*");
    live.apply((tr, start) => tr.insertText("#", start + 2), after);
    assert.equal(live.label().cell.firstChild.childCount, 3, "the bold text stays editable around the escape");
    live.apply((tr, start) => tr.insertText("x", start + 1), form("*Uxn\\#its*"));
    live.apply((tr, start) => tr.delete(start + 1, start + 2), after);
    let nine = null;
    live.doc().descendants((node, pos) => { if (node.isText && node.text === "9") nine = pos; });
    live.apply(tr => tr.insertText("10", nine, nine + 1), after.replace("[9]", "[10]"));
  });
}

// The wrapper is hidden cell source, so it cannot repeat. Typst reads the
// mid-word star literally, although the parser here still shows bold: a known gap.
test("deleting across the start of a bold word keeps one rotate wrapper", () => {
  session(forms.code("Total *net* income")).apply((tr, start) => tr.delete(start + 2, start + 8), forms.code("To*t* income"));
});

test("consecutive deletions around a bold word keep one rotate wrapper", () => {
  const live = session(forms.code("Total *net* income"));
  live.apply((tr, start) => tr.delete(start + 2, start + 5), forms.code("To *net* income"));
  live.apply((tr, start) => tr.delete(start + 4, start + 13), forms.code("To *n*"));
});

test("an edit inside nested marks keeps one wrapper of each kind", () => {
  session(forms.code("*Raw _total_ net score*")).apply((tr, start) => tr.delete(start + 6, start + 13), forms.code("*Raw _to_ score*"));
});

test("markup typed over part of a marked label is escaped", () => {
  session(forms.code("Total *net* income")).apply((tr, start) => tr.insertText("#", start + 2, start + 8), forms.code("To\\#*t* income"));
});

test("replacing the words beside a superscript star keeps the superscript", () => {
  session(forms.code(String.raw`Score#super[\*]`)).apply((tr, start) => tr.insertText("Rank", start, start + 5), forms.code(String.raw`Rank#super[\*]`));
});

test("an escaped dollar sign before a rotated label does not turn the table into source", () => {
  const source = String.raw`#table(
  columns: 2,
  [Cost \$], [#rotate(-90deg)[Price \$]],
  [Ada], [9],
)
`;
  assert.equal(countTables(parsedDoc(source)), 1);
  edit(source, "Price", "Unit");
});

test("an unsupported content-mode rotate stays one source atom in an editable table", () => {
  const source = "#table(\n  columns: 2,\n  [#rotate(-90deg, origin: top)[Score]], [Note],\n  [Ada], [9],\n)\n";
  const doc = parsedDoc(source);
  assert.equal(countTables(doc), 1);
  assert.equal(rotatedCells(doc).length, 0);
  const atoms = [];
  doc.descendants(node => { if (node.type.name === "raw_inline") atoms.push(node.attrs.value); });
  assert.deepEqual(atoms, ["#rotate(-90deg, origin: top)[Score]"]);
  edit(source, "Note", "Remark");
});
