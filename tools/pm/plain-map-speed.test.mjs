import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { advancePlainMap, createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const marker = "PERFEDITTARGET";
const makeSource = count => [
  `${marker} editable warm typing sentence.`,
  ...Array.from({ length: count }, (_, index) => `Chapter paragraph ${index + 1} keeps its source position and visible text.`),
].join("\n\n");

function queries(doc, source) {
  const offsets = new Set([0, source.length, source.indexOf(marker), source.indexOf(marker) + marker.length]);
  for (let index = 0; index < doc.childCount; index += 37) {
    const block = doc.child(index);
    const raw = block.attrs?.raw;
    if (typeof raw !== "string" || !raw) continue;
    const entryStart = source.indexOf(raw);
    if (entryStart >= 0) { offsets.add(entryStart); offsets.add(entryStart + raw.length); }
  }
  return [...offsets].filter(offset => Number.isInteger(offset) && offset >= 0 && offset <= source.length).sort((a, b) => a - b);
}

function assertEquivalent(actualMap, source, format) {
  const expectedDoc = schema.nodeFromJSON(parse(source, format));
  const expectedMap = createPositionMap(expectedDoc, source, format);
  assert.equal(actualMap.blocks.length, expectedMap.blocks.length, "block count is unchanged");
  for (let index = 0; index < expectedMap.blocks.length; index++) {
    const actual = actualMap.blocks[index], expected = expectedMap.blocks[index];
    for (const key of ["from", "to", "start", "end"]) assert.equal(actual[key], expected[key], `block ${index} ${key}`);
  }
  const offsets = queries(expectedDoc, source);
  for (const offset of offsets) for (const assoc of [-1, 1]) {
    assert.equal(actualMap.toVisual(offset, assoc), expectedMap.toVisual(offset, assoc), `toVisual(${offset}, ${assoc})`);
    const visual = expectedMap.toVisual(offset, assoc);
    if (visual != null) assert.equal(actualMap.toSource(visual, assoc), expectedMap.toSource(visual, assoc), `toSource(${visual}, ${assoc})`);
  }
}

test("incremental suffix shifts match full maps across repeated early paragraph edits", () => {
  const format = "markdown";
  let source = makeSource(1200);
  let doc = schema.nodeFromJSON(parse(source, format));
  let map = createPositionMap(doc, source, format);
  const oldMap = map;
  const oldLate = map.blocks.at(-1);
  const oldLateStartVisual = map.toVisual(oldLate.start, 1);

  for (let edit = 0; edit < 12; edit++) {
    const block = doc.child(0);
    const oldText = block.textContent;
    const insertAt = marker.length + edit;
    const nextText = oldText.slice(0, insertAt) + "x" + oldText.slice(insertAt);
    const leading = String(block.attrs.leading || ""), trailing = String(block.attrs.trailing || "");
    const nextParagraph = block.type.create({ ...block.attrs, raw: leading + nextText + trailing, original: null }, schema.text(nextText));
    const change = { from: insertAt, to: insertAt, expected: "", insert: "x" };
    const nextMap = advancePlainMap(map, 0, nextParagraph, change);
    assert.ok(nextMap, `incremental mapping succeeds on edit ${edit + 1}`);
    source = source.slice(0, insertAt) + "x" + source.slice(insertAt);
    doc = doc.copy(doc.content.replaceChild(0, nextParagraph));
    map = nextMap;
    assertEquivalent(map, source, format);
  }

  assert.equal(oldMap.blocks.at(-1).start, oldLate.start, "earlier snapshots retain their original block offsets");
  assert.equal(oldMap.blocks.at(-1).to, oldLate.to, "earlier snapshots retain their original visual bounds");
  assert.equal(oldMap.toVisual(oldLate.start, 1), oldLateStartVisual, "earlier snapshot lookups remain unchanged");
});

function wrapped(format, body) {
  if (format === "latex") return `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}`;
  if (format === "quarto") return `---\ntitle: Map shifts\nformat: html\n---\n\n${body}`;
  return body;
}

function blockIndexWith(doc, needle) {
  for (let index = 0; index < doc.childCount; index++) if (doc.child(index).textContent.includes(needle)) return index;
  return -1;
}

function editParagraph(doc, source, map, needle, offset, expected, insert) {
  const index = blockIndexWith(doc, needle);
  assert.notEqual(index, -1, `paragraph exists: ${needle}`);
  const block = doc.child(index), entry = map.blocks[index];
  const text = block.textContent;
  const local = text.indexOf(needle) + offset;
  assert.equal(text.slice(local, local + expected.length), expected);
  const nextText = text.slice(0, local) + insert + text.slice(local + expected.length);
  const leading = String(block.attrs.leading || ""), trailing = String(block.attrs.trailing || "");
  const nextParagraph = block.type.create({ ...block.attrs, raw: leading + nextText + trailing, original: null }, schema.text(nextText));
  const from = entry.start + leading.length + local;
  const change = { from, to: from + expected.length, expected, insert };
  const nextMap = advancePlainMap(map, index, nextParagraph, change);
  assert.ok(nextMap, `incremental mapping accepts edit in ${needle}`);
  const nextSource = source.slice(0, from) + insert + source.slice(from + expected.length);
  return { doc: doc.copy(doc.content.replaceChild(index, nextParagraph)), source: nextSource, map: nextMap };
}

test("suffix shifts stay equivalent when edits alternate across paragraphs and formats", () => {
  const tail = Array.from({ length: 700 }, (_, index) => `Tail paragraph ${index + 1} preserves later offsets.`).join("\n\n");
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    let source = wrapped(format, `First token.\n\nSecond token.\n\nThird token.\n\n${tail}`);
    let doc = schema.nodeFromJSON(parse(source, format));
    let map = createPositionMap(doc, source, format);
    const saved = [];
    for (const [needle, offset, expected, insert] of [
      ["First", 5, "", "x"],
      ["Third", 5, "", "y"],
      ["Second", 6, "", "z"],
      ["Firstx", 5, "x", ""],
      ["Thirdy", 5, "y", ""],
      ["Secondz", 6, "z", ""],
    ]) {
      if (saved.length < 3) saved.push({ map, source });
      ({ doc, source, map } = editParagraph(doc, source, map, needle, offset, expected, insert));
      assertEquivalent(map, source, format);
    }
    for (const snapshot of saved) assertEquivalent(snapshot.map, snapshot.source, format);
  }
});
