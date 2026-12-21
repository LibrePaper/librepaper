import assert from "node:assert/strict";
import test from "node:test";
import { snapshot, validate } from "../../src/lib/compiler-visual/contract.js";
import { mapPage } from "../../src/lib/compiler-visual/paths.js";

const main = "main.typ", other = "other.typ";
const literal = (output, range = output, file = 0) => ({ output, source: { file, range }, origin: "literal" });

function fixture(source, data, runs) {
  const project = { main, texts: { [main]: source, [other]: source } };
  const node = { nodeType: 3, data };
  const element = (name, child) => ({
    nodeType: 1, childNodes: [child], matches: selector => selector.split(",").includes(name),
  });
  const doc = { body: element("body", element("p", node)) };
  const map = { version: 1, snapshot: snapshot(project), files: [main, other],
    nodes: [{ root: "body", path: [0, 0], text: data, runs }] };
  return { map, node, project, read: () => validate(doc, map, project) };
}

test("parse5 joins UTF-8 emissions across an HTML entity and maps into UTF-16 source", () => {
  const { map, node, read } = fixture("a\r\n🌊&é", "🌊&é");
  map.nodes = mapPage("<p>🌊&amp;é</p>", [
    { html: [3, 7], text: "🌊", file: main, range: [3, 7], origin: "literal" },
    { html: [7, 12], text: "&", file: main, range: [7, 8], origin: "literal" },
    { html: [12, 14], text: "é", file: main, range: [8, 10], origin: "literal" },
  ], map.files);
  const { stats, runs } = read();
  assert.equal(stats.editableBytes, 7);
  assert.deepEqual(runs.get(node).map(r => [r.start, r.end, r.from, r.to]), [[0, 2, 3, 5], [2, 3, 5, 6], [3, 4, 6, 7]]);
});

test("changing an included file, entry or active file invalidates the entire snapshot", () => {
  const { map, project, read } = fixture("go", "go", [literal([0, 2])]);
  project.texts = { [other]: "go", [main]: "go" };
  assert.equal(read().stats.editableBytes, 2);
  for (const change of [{ main: other }, { active: other }, { texts: { ...project.texts, [other]: "new" } }]) {
    map.snapshot = snapshot({ ...project, ...change });
    assert.equal(read().runs.size, 0);
  }
});

test("identical text needs distinct owners, and competing output claims fail closed", () => {
  const { node, map, read } = fixture("go go", "go go", [literal([0, 2]), literal([3, 5])]);
  assert.equal(read().stats.editableBytes, 4);
  map.nodes[0].runs[1].source.range = [0, 2];
  assert.deepEqual(read().runs.get(node).map(r => r.editable), [false, false]);
  map.nodes[0].runs = [literal([0, 5]), literal([0, 2])];
  assert.equal(read().runs.size, 0);
});

test("Typst collapsed spaces have mark-only provenance for an unambiguous source span", () => {
  const space = { ...literal([1, 2], [1, 3]), origin: "transformed" };
  const { node, map, read } = fixture("A  B", "A B", [literal([0, 1]), space, literal([2, 3], [3, 4])]);
  const selected = read().runs.get(node)[1];
  assert.equal(selected.editable, false);
  assert.equal(selected.markSpace, true);

  map.nodes[0].runs.push({ ...space, output: [3, 4] });
  assert.equal(read().runs.get(node)[1].markSpace, undefined);
});

test("single transformed glyphs carry a guarded deletion seam", () => {
  const { node, map, read } = fixture("\\%", "%", [
    { output: [0, 1], source: { file: 0, range: [0, 2] }, origin: "transformed" },
  ]);
  const run = read().runs.get(node)[0];
  assert.deepEqual(run.glyphEdit, { file: main, from: 0, to: 2, insert: "", expected: "\\%", rendered: "%" });
  map.nodes[0].runs[0].invocation = { file: 0, range: [0, 2] };
  assert.equal(read().runs.get(node)[0].glyphEdit, undefined);
});

test("an include-only entry displays foreign literals but editing belongs to the included file", () => {
  const { node, map, project, read } = fixture("Body", "Body", [literal([0, 4], [0, 4], 1)]);
  project.texts[main] = '#include "other.typ"';
  map.snapshot = snapshot(project);
  const entry = read();
  assert.equal(entry.stats.includedBytes, 4);
  assert.equal(entry.stats.editableBytes, 0);
  assert.equal(entry.runs.get(node)[0].editable, false);
  project.active = other;
  assert.equal(read().stats.includedBytes, 0, "stale snapshot cannot justify display");
  map.snapshot = snapshot(project);
  const chapter = read();
  assert.equal(chapter.stats.editableBytes, 4);
  assert.equal(chapter.stats.includedBytes, 0);
  assert.equal(chapter.runs.get(node)[0].file, other);
  project.active = "unrelated.typ";
  project.texts[project.active] = "unrelated";
  map.snapshot = snapshot(project);
  assert.equal(read().stats.includedBytes, 0, "don't display a different paper when opening an unrelated file");
});

test("foreign files are navigation only, invalid boundaries and mismatched bytes are rejected", () => {
  const { node, map, read } = fixture("🌊🌈", "🌊", [literal([0, 4], [0, 4], 1)]);
  const [foreign] = read().runs.get(node);
  assert.equal(foreign.editable, false);
  assert.equal(foreign.jump.file, other);
  for (const run of [literal([0, 4], [0, 4], 2), literal([0, 4], [1, 4]), literal([1, 4], [0, 4]),
    literal([0, 4], [4, 8]), literal([0, 4], [-1, 4]), literal([0, 4], [0, 9])]) {
    map.nodes[0].runs = [run];
    assert.equal(read().runs.size, 0);
  }
});

test("Typst numbered headings keep only the literal title editable", () => {
  const text = "1. Alpha";
  const { map, project, node, read } = fixture("= Alpha", text);
  const emissions = [
    { html: [4, 6], text: "1.", file: main, range: [0, 7], origin: "transformed" },
    { html: [6, 7], text: " ", origin: "detached" },
    { html: [7, 12], text: "Alpha", file: main, range: [2, 7], origin: "literal" },
  ];
  map.nodes = mapPage("<h2>1. Alpha</h2>", emissions, map.files, project.texts);
  assert.deepEqual(read().runs.get(node).map(r => [r.origin, r.from, r.to, r.editable]),
    [["generated", 0, 1, false], ["literal", 2, 7, true]]);
  map.nodes = mapPage("<p>1. Alpha</p>", emissions.map(e => ({ ...e, html: e.html.map(n => n - 1) })),
    map.files, project.texts);
  assert.deepEqual(read().runs.get(node).map(r => r.editable), [false, false]);
  map.nodes = mapPage("<h2>1. Alpha</h2><p>Alpha</p>", [
    ...emissions, { ...emissions[2], html: [20, 25] },
  ], map.files, project.texts);
  assert.equal(read().stats.editableBytes, 0);
});

test("Typst heading numbering uses compiler byte boundaries for non-ASCII counters", () => {
  const text = "一、 实验目的";
  const { map, project, node, read } = fixture("= 实验目的", text);
  const emissions = [
    { html: [4, 10], text: "一、", file: main, range: [0, 14], origin: "transformed" },
    { html: [10, 11], text: " ", origin: "detached" },
    { html: [11, 23], text: "实验目的", file: main, range: [2, 14], origin: "literal" },
  ];
  map.nodes = mapPage("<h2>一、 实验目的</h2>", emissions, map.files, project.texts);
  assert.deepEqual(read().runs.get(node).map(r => [r.origin, r.from, r.to, r.editable]),
    [["generated", 0, 1, false], ["literal", 2, 6, true]]);

  // A location on the space cannot establish a detached counter separator.
  const withOwnedSpace = [emissions[0], { ...emissions[1], file: main, range: [1, 2] }, emissions[2]];
  map.nodes = mapPage("<h2>一、 实验目的</h2>", withOwnedSpace, map.files, project.texts);
  assert.equal(read().stats.editableBytes, 0);
});

test("Org inline code must match both the emitted element and original delimiters", () => {
  const file = "notes.org";
  const node = { nodeType: 3, data: "α" };
  const element = (localName, child) => ({
    nodeType: 1, localName, childNodes: [child], matches: selector => selector.split(",").includes(localName),
  });
  const code = element("code", node);
  node.parentElement = code;
  const doc = { body: element("body", code) };
  const nodes = mapPage("<code>α</code>", [
    { html: [6, 8], text: "α", file, range: [1, 3], origin: "literal" },
  ], [file]);
  for (const source of ["~α~", "=α=", "~α=", " α ", "=β="]) {
    const project = { main: file, texts: { [file]: source } };
    const map = { version: 1, snapshot: snapshot(project), files: [file], nodes };
    assert.equal(validate(doc, map, project).stats.editableBytes, ["~α~", "=α="].includes(source) ? 2 : 0, source);
  }
});
