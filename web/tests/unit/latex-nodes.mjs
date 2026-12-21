import assert from "node:assert/strict";
import test from "node:test";
import { latexNodes } from "../../src/lib/compiler-visual/latex-nodes.js";
import { snapshot, validate } from "../../src/lib/compiler-visual/contract.js";

const main = "main.tex", active = "parts/intro.tex";
const texts = { [main]: "\\input{parts/intro}", [active]: "é\r\n🌊éx" };
const files = Object.keys(texts);
const source = { file: "/work/" + active, line: 2, start: 2, end: 4 };
const literal = { start: 0, end: 3, source, origin: "Literal" };

function read(runs, data = "éx", open = active) {
  const project = { main, active: open, texts };
  const node = { nodeType: 3, data };
  const doc = { body: { nodeType: 1, childNodes: [node] } };
  const nodes = latexNodes([{ root: "body", path: [0], text: data, runs }], files, texts, "/work");
  const result = validate(doc, { version: 1, snapshot: snapshot(project), files, nodes }, project);
  return { runs: result.runs.get(node), bytes: result.stats.editableBytes, row: nodes[0] };
}

test("scalar columns in includes retain CRLF and convert to UTF-8 then UTF-16", () => {
  const { row, runs, bytes } = read([literal]);
  assert.deepEqual(row.runs[0].source, { file: 1, range: [8, 11] });
  assert.deepEqual(runs[0].jump, { file: active, from: 5, to: 7 });
  assert.equal(bytes, 3);
  assert.equal(read([literal], "éx", main).bytes, 0);
});

test("duplicate include occurrences cannot authorize a write even via another path spelling", () => {
  const second = { ...literal, source: { ...source, file: "./" + active }, start: 3, end: 6 };
  const { runs, bytes } = read([literal, second], "éxéx");
  assert.equal(runs.length, 2);
  assert.equal(bytes, 0);
});

test("malformed or indirect provenance never becomes editable by matching text", () => {
  for (const rows of [null, [{}], [{ runs: [null] }]]) {
    assert.deepEqual(latexNodes(rows, files, texts, "/work"), []);
  }
  for (const patch of [{ file: "intro.tex" }, { line: 0 }, { start: 1.5 }, { end: 5 }]) {
    assert.equal(read([{ ...literal, source: { ...source, ...patch } }]).bytes, 0);
  }
  for (const patch of [{ invocation: {} }, { origin: "Transformed" }, { origin: "MacroDefinition" },
    { origin: "Unrecognized" }, { end: 1 }, { source: null }]) {
    assert.equal(read([{ ...literal, ...patch }]).bytes, 0);
  }
});

test("only the unique authored prefix of a stored LaTeX title is editable", () => {
  const data = "Learn LibrePaper with ";
  const invocation = { file: "/work/main.tex", line: 1, start: 1, end: 7 };
  const run = { start: 0, end: data.length, origin: "MacroDefinition",
    invocation, source: { ...invocation, start: 8, end: 8 + data.length } };
  const render = (input, provenance = run, { repeat = false, title = true } = {}) => {
    const project = { main, texts: { [main]: input } };
    const parentElement = { matches: selector => selector === "h1,h2,h3,h4,h5,h6,td,th" ||
      (title && selector === "h1.ltx_title_document"),
    getAttribute: name => name === "class" && title ? "ltx_title_document" : null };
    const node = { nodeType: 3, data, parentElement };
    const doc = { body: { nodeType: 1, childNodes: repeat ? [node, { ...node }] : [node] } };
    const rows = doc.body.childNodes.map((_, index) => ({ root: "body", path: [index], text: data, runs: [provenance] }));
    const nodes = latexNodes(rows, [main], project.texts, "/work");
    return validate(doc, { version: 1, snapshot: snapshot(project), files: [main], nodes }, project).runs.get(node)?.[0];
  };
  const input = `\\title{${data}\\LaTeX}`;
  const accepted = render(input);
  assert.equal(accepted.editable, true);
  assert.equal(accepted.origin, "argument");
  assert.equal(accepted.protectEmpty, true);
  assert.equal(accepted.from, 7);
  assert.equal(render(input, run, { repeat: true }).editable, false);
  assert.equal(render(input, run, { title: false }).editable, false);
  assert.equal(render(`\\other{${data}\\LaTeX}`).editable, false);
  assert.equal(render(`\\newcommand{\\mytitle}{\n${input}\n}`, {
    ...run, invocation: { ...invocation, line: 2 }, source: { ...run.source, line: 2 },
  }).editable, false);
});
