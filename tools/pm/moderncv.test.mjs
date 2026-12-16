import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const entry = String.raw`\cventry{2019--2024}{Postdoctoral fellow}{Harbor Institute}{Lisbon}{}{Modelled coastal erosion.}`;
const cvDoc = line => String.raw`\documentclass{moderncv}
\moderncvstyle{classic}
\moderncvcolor{blue}
\name{Alex}{Morgan}
\begin{document}

Before stays.

\section{Experience}
${line}

After stays.

\end{document}
`;
const docFor = source => schema.nodeFromJSON(parse(source, "latex"));
const entries = doc => {
  const found = [];
  doc.descendants(node => { if (node.type.name === "container" && node.attrs.environment === "cventry") found.push(node); });
  return found;
};

// Plan the replacement of one occurrence of needle in editable text (the last one when last is true).
function edit(source, needle, replacement, last = false) {
  const doc = docFor(source);
  const hits = [];
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    for (let at = node.text.indexOf(needle); at >= 0; at = node.text.indexOf(needle, at + 1)) hits.push({ from: pos + at, to: pos + at + needle.length });
  });
  const range = last ? hits.at(-1) : hits[0];
  assert.ok(range, `expected editable text ${needle}`);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, range.from, range.to);
  return planTransaction({
    before, after: before.apply(transaction), source, format: "latex",
    map: createPositionMap(doc, source, "latex"), transactions: [transaction],
  });
}
const edited = (source, needle, replacement, last) => {
  const result = edit(source, needle, replacement, last);
  assert.equal(result.reason, undefined);
  return result.source;
};

test("moderncv fixtures keep fields read-only and the description editable", () => {
  const section = cvDoc(entry);
  const hierarchical = cvDoc(entry.replace("erosion.", "erosion with hierarchical models."));
  for (const source of [section, hierarchical]) {
    const doc = docFor(source);
    const headings = [];
    doc.descendants(node => { if (node.type.name === "heading" && node.textContent === "Experience") headings.push(node); });
    assert.equal(headings.length, 1);
    assert.equal(headings[0].attrs.command, "section");
    assert.equal(entries(doc).length, 1);
    let leaked = false;
    doc.descendants(node => { if (node.isText && /cventry|Lisbon/.test(node.text)) leaked = true; });
    assert.equal(leaked, false);
    assert.equal(serialize(doc.toJSON(), "latex"), source);
  }
  assert.equal(edited(section, "erosion", "mapping"), section.replace("erosion", "mapping"));
  assert.equal(edited(hierarchical, "hierarchical", "Bayesian"), hierarchical.replace("hierarchical", "Bayesian"));
  assert.equal(edited(section, "Experience", "Selected work"), section.replace("Experience", "Selected work"));
});

test("cventry title joins readable fields and skips empty ones", () => {
  const [node] = entries(docFor(cvDoc(entry)));
  assert.ok(node.attrs.title.includes("Postdoctoral fellow"));
  assert.ok(node.attrs.title.includes("–"));
  assert.equal(node.attrs.title, "2019–2024 · Postdoctoral fellow · Harbor Institute · Lisbon");
});

test("adjacent entries with identical descriptions edit only the chosen one", () => {
  const pair = cvDoc(`${entry}\n${entry}`);
  const at = pair.lastIndexOf("erosion");
  assert.equal(edited(pair, "erosion", "mapping", true), `${pair.slice(0, at)}mapping${pair.slice(at + "erosion".length)}`);
});

test("a word shared by a field and the description edits only the description", () => {
  const shared = cvDoc(entry.replace("Modelled coastal erosion.", "Lisbon fieldwork."));
  assert.equal(edited(shared, "Lisbon", "Porto"), shared.replace("Lisbon fieldwork.", "Porto fieldwork."));
});

test("optional bracket argument and an unknown field command keep the description editable", () => {
  const optional = cvDoc(entry.replace("\\cventry{", "\\cventry[1em]{"));
  assert.equal(entries(docFor(optional)).length, 1);
  assert.equal(edited(optional, "erosion", "mapping"), optional.replace("erosion", "mapping"));
  const unknown = cvDoc(entry.replace("{Lisbon}", String.raw`{\foo{Lisbon}}`));
  assert.equal(entries(docFor(unknown)).length, 1);
  assert.equal(edited(unknown, "erosion", "mapping"), unknown.replace("erosion", "mapping"));
});

test("commands and ampersands in the description stay editable", () => {
  const rich = cvDoc(entry.replace("Modelled coastal erosion.", String.raw`\textbf{Lead} author \& reviewer.`));
  assert.equal(entries(docFor(rich)).length, 1);
  assert.equal(edited(rich, "reviewer", "editor"), rich.replace("reviewer", "editor"));
});

test("typing a closing brace in the description escapes it", () => {
  const section = cvDoc(entry);
  assert.equal(edited(section, "erosion", "a}b"), section.replace("erosion", "a\\}b"));
});

test("splitting the description paragraph is declined and the source is not changed", () => {
  const source = cvDoc(entry);
  const doc = docFor(source);
  let at = null;
  doc.descendants((node, pos) => { if (node.isText && node.text.includes("erosion")) at = pos + node.text.indexOf("erosion") + 3; });
  assert.notEqual(at, null);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.split(at);
  const result = planTransaction({
    before, after: before.apply(transaction), source, format: "latex",
    map: createPositionMap(doc, source, "latex"), transactions: [transaction],
  });
  assert.ok(result.reason, "a split description must give a reason instead of a source change");
  assert.equal(result.source, undefined);
});

test("CRLF line endings survive a description edit", () => {
  const crlf = cvDoc(entry).replace(/\n/g, "\r\n");
  assert.equal(entries(docFor(crlf)).length, 1);
  assert.equal(serialize(docFor(crlf).toJSON(), "latex"), crlf);
  assert.equal(edited(crlf, "erosion", "mapping"), crlf.replace("erosion", "mapping"));
});

test("declined cventry forms round trip as source and expose no cventry container", () => {
  const forms = [
    String.raw`\cventry{2019--2024}{Postdoctoral fellow}{Harbor Institute}{Lisbon}{Modelled coastal erosion.}`,
    String.raw`\cventry{2019--2024}{Postdoctoral fellow}{Harbor Institute}{Lisbon}{}{}`,
    String.raw`\cventry{2019--2024}{Postdoctoral fellow}` + "\n" + String.raw`{Harbor Institute}{Lisbon}{}{Modelled coastal erosion.}`,
    `${entry} Trailing prose.`,
  ];
  for (const form of forms) {
    const source = cvDoc(form);
    assert.equal(entries(docFor(source)).length, 0, form);
    assert.equal(serialize(docFor(source).toJSON(), "latex"), source, form);
  }
});
