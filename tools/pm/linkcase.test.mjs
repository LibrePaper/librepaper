import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const FORMATS = ["markdown", "quarto"];
const wrap = (format, body) => (format === "quarto" ? `---\ntitle: References\n---\n\n${body}` : body);
const docOf = (source, format) => schema.nodeFromJSON(parse(source, format));
const roundTrip = (source, format) => serialize(parse(source, format), format);
const cases = (name, run) => FORMATS.forEach(format => test(`${format}: ${name}`, () => run(format)));

// Link-marked text runs in document order.
function linkRuns(doc) {
  const runs = [];
  doc.descendants((node, pos) => {
    const mark = node.isText && node.marks.find(item => item.type.name === "link");
    if (mark) runs.push({ pos, text: node.text, attrs: mark.attrs });
  });
  return runs;
}
// Reparsed shape of each link: [visible text, destination, title].
const shape = (source, format) => linkRuns(docOf(source, format)).map(({ text, attrs }) => [text, attrs.destination, attrs.title]);
// Build step replacing the visible text of the nth link run.
const relabel = (index, text) => (tr, doc) => {
  const run = linkRuns(doc)[index];
  return tr.insertText(text, run.pos, run.pos + run.text.length);
};
// The raw_block holding the [guide] definition: { pos, node }.
const defBlock = doc => {
  const found = [];
  doc.descendants((node, pos) => { if (node.type.name === "raw_block" && node.attrs.value.includes("[guide]:")) found.push({ pos, node }); });
  return found[0];
};

// Plans one transaction through planTransaction, then checks the exact source and the reparse.
function edit(format, source, name, build, expected) {
  const doc = docOf(source, format);
  const state = EditorState.create({ schema, doc });
  const tr = build(state.tr, doc);
  const map = createPositionMap(doc, source, format);
  const result = planTransaction({ before: state, after: state.apply(tr), source, format, map, transactions: [tr] });
  assert.equal(result.reason, undefined, `${format} ${name}: planner rejected the edit`);
  assert.equal(result.source, expected, `${format} ${name}: source`);
  assert.equal(roundTrip(result.source, format), result.source, `${format} ${name}: reparse round trip`);
  return result.source;
}

cases("1 label edit touches only the visible label", format => {
  const body = "See the [manual][pandoc-manual] for details.\n\n[pandoc-manual]: https://pandoc.org/MANUAL.html\n\nThe manual follows.\n";
  const source = wrap(format, body);
  const url = "https://pandoc.org/MANUAL.html";
  const replaced = edit(format, source, "replace", relabel(0, "reference"), wrap(format, body.replace("[manual]", "[reference]")));
  assert.deepEqual(shape(replaced, format), [["reference", url, ""]]);
  // Text typed before the first letter takes the marks on its left, so it stays outside the label.
  for (const [name, at, native, text] of [["start", 0, "x[manual]", "manual"], ["inside", 3, "[manxual]", "manxual"], ["end", 6, "[manualx]", "manualx"]]) {
    const out = edit(format, source, `type at ${name}`, (tr, doc) => tr.insertText("x", linkRuns(doc)[0].pos + at), wrap(format, body.replace("[manual]", native)));
    assert.deepEqual(shape(out, format), [[text, url, ""]]);
  }
});

cases("2 one definition, two labels: editing one leaves the other", format => {
  const body = "Read the [manual][guide] and the [handbook][guide].\n\n[guide]: https://example.org/guide\n";
  const out = edit(format, wrap(format, body), "second label", relabel(1, "playbook"),
    wrap(format, body.replace("[handbook]", "[playbook]")));
  assert.deepEqual(shape(out, format), [["manual", "https://example.org/guide", ""], ["playbook", "https://example.org/guide", ""]]);
});

cases("3 same label, different keys: edit the second only", format => {
  const body = "See [docs][docs-v1] and [docs][docs-v2].\n\n[docs-v1]: https://example.org/v1\n[docs-v2]: https://example.org/v2\n";
  const out = edit(format, wrap(format, body), "second label", relabel(1, "guide"),
    wrap(format, body.replace("[docs][docs-v2]", "[guide][docs-v2]")));
  assert.deepEqual(shape(out, format), [["docs", "https://example.org/v1", ""], ["guide", "https://example.org/v2", ""]]);
});

cases("4 duplicate keys: first definition wins, both kept", format => {
  const body = "See [manual][My Key] and [guide][my   key].\n\n[My Key]: https://example.org/first\n[my   key]: https://example.org/second\n";
  const out = edit(format, wrap(format, body), "label", relabel(0, "handbook"), wrap(format, body.replace("[manual]", "[handbook]")));
  assert.deepEqual(shape(out, format), [["handbook", "https://example.org/first", ""], ["guide", "https://example.org/first", ""]]);
});

cases("5 definition destination edit reaches the mark on reparse", format => {
  const body = "See the [manual][guide].\n\n[guide]: https://example.org/old \"Guide\"\n";
  const out = edit(format, wrap(format, body), "definition", (tr, doc) => {
    const def = defBlock(doc);
    return tr.setNodeMarkup(def.pos, undefined, { ...def.node.attrs, value: def.node.attrs.value.replace("old", "new") });
  }, wrap(format, body.replace("/old", "/new")));
  assert.deepEqual(shape(out, format), [["manual", "https://example.org/new", "Guide"]]);
});

cases("6 definition delete leaves a literal reference", format => {
  const body = "See the [manual][guide] for details.\n\n[guide]: https://example.org/guide\n";
  const out = edit(format, wrap(format, body), "delete definition", (tr, doc) => {
    const def = defBlock(doc);
    return tr.delete(def.pos, def.pos + def.node.nodeSize);
  }, wrap(format, "See the [manual][guide] for details.\n"));
  assert.deepEqual(shape(out, format), []);
});

cases("7 adding a definition later: paragraph bytes do not change", format => {
  const withoutDef = wrap(format, "See the [manual][guide] for details.\n");
  const withDef = wrap(format, "See the [manual][guide] for details.\n\n[guide]: https://example.org/guide\n");
  assert.deepEqual(shape(withoutDef, format), []);
  assert.equal(roundTrip(withoutDef, format), withoutDef);
  assert.deepEqual(shape(withDef, format), [["manual", "https://example.org/guide", ""]]);
  assert.ok(withDef.startsWith(withoutDef), `${format} paragraph bytes changed`);
});

cases("8 escapes and escaped keys never invent a link", format => {
  const sources = [
    wrap(format, "See \\[manual][key] here.\n\n[key]: https://example.org/key\n"),
    wrap(format, "See [a\\]b][key] here.\n\n[key]: https://example.org/key\n"),
    wrap(format, "See [text][a\\]b].\n\n[a\\]b]: https://example.org/x\n"),
  ];
  for (const source of sources) {
    assert.deepEqual(shape(source, format), [], `${format} invented a link in ${source}`);
    assert.equal(roundTrip(source, format), source, `${format} round trip of ${source}`);
  }
});

cases("9 angle brackets and title forms keep destination, title and bytes", format => {
  const body = "See [one][k1], [two][k2] and [three][k3].\n\n[k1]: <https://example.org/a b> \"Title one\"\n"
    + "[k2]: https://example.org/two 'Title two'\n[k3]: https://example.org/three (Title three)\n";
  const source = wrap(format, body);
  assert.deepEqual(shape(source, format), [
    ["one", "https://example.org/a b", "Title one"],
    ["two", "https://example.org/two", "Title two"],
    ["three", "https://example.org/three", "Title three"],
  ]);
  const out = edit(format, source, "label", relabel(1, "second"), wrap(format, body.replace("[two][k2]", "[second][k2]")));
  assert.deepEqual(shape(out, format)[1], ["second", "https://example.org/two", "Title two"]);
});
