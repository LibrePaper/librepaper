import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { registerHooks } from "node:module";
registerHooks({ resolve(specifier, context, next) {
  if (/^(?:prosemirror-|@codemirror\/)/.test(specifier)) throw new Error(`Native citation command imported ${specifier}`);
  return next(specifier, context);
} });
const { parseDocument } = await import("../../web/src/lib/prosemirror-v2/parse.js");
const { planEdit } = await import("../../web/src/lib/prosemirror-v2/model.js");
const { sourceRange } = await import("../../web/src/lib/prosemirror-v2/clipboard.js");
const fixtures = JSON.parse(readFileSync(fileURLToPath(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url)), "utf8"));
const fixture = id => fixtures.find(item => item.id === id).source;
const hasField = (source, word) => parseDocument(source, "latex").fields.some(field => field.text.includes(word));

// Replace a word inside the first field that holds it; the call bytes around it must stay exact.
function edit(source, word, replacement) {
  const snapshot = parseDocument(source, "latex"), field = snapshot.fields.find(item => item.text.includes(word));
  assert.ok(field, `missing literal ${word}`);
  const offset = field.text.indexOf(word);
  const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: offset, to: offset + word.length, text: replacement });
  assert.ok(plan, `refused literal ${word}`);
  const at = field.from + offset;
  assert.equal(plan.source, source.slice(0, at) + replacement + source.slice(at + word.length));
  return plan.source;
}

const families = ["cite", "citet", "citep", "citeauthor", "citeyear", "autocite", "parencite", "textcite",
  "citealt", "citealp", "citenum", "citeyearpar", "citefullauthor", "citetitle", "citedate", "citeurl", "citefield",
  "smartcite", "supercite", "footcite", "footfullcite", "fullcite", "volcite", "pvolcite", "notecite", "pnotecite",
  "cites", "parencites", "textcites", "smartcites", "autocites", "footcites", "supercites",
  "Cite", "Citet", "Citep", "Citealt", "Citealp", "Citeauthor", "Parencite", "Textcite", "Smartcite", "Autocite",
  "Cites", "Parencites", "Textcites", "Autocites", "Smartcites"];
for (const name of families) test(`\\${name} leads a paragraph and its bytes survive edits`, () => {
  const call = `\\${name}{smith2020}`, source = `${call} then editable words.\n\nFollowing.`;
  const first = edit(source, "editable", "revised"), second = edit(first, "revised", "changed");
  assert.equal(second, source.replace("editable", "changed"));
  const last = edit(second, "Following", "Afterwards");
  assert.equal(last.startsWith(call), true);
  assert.equal(last.slice(call.length), source.slice(call.length).replace("editable", "changed").replace("Following", "Afterwards"));
});

const forms = [String.raw`\citet*{smith2020}`, String.raw`\citep[see][p.~5]{smith2020}`, String.raw`\parencites[see][p.~5]{smith2020}{jones2019}`,
  String.raw`\volcite[p.~5]{2}{smith2020}`, String.raw`\citefield{smith2020}{title}`, String.raw`\cites[see]{smith2020}[p.~5]{jones2019}`];
for (const call of forms) test(`${call} at a line start keeps every argument protected`, () => {
  const source = `${call} then editable words.\n\nFollowing.`;
  assert.equal(edit(source, "editable", "revised"), source.replace("editable", "revised"));
  assert.equal(hasField(source, "smith2020") || hasField(source, "jones2019") || hasField(source, "title"), false);
});

test("\\parencites with parentheses stays protected as before", () => {
  const source = String.raw`\parencites(pre)(post){smith2020}{jones2019} Protected words.` + "\n\nFollowing.";
  assert.equal(hasField(source, "Protected"), false);
});

test("\\citetext with literal prose is editable at a line start and mid-sentence", () => {
  const start = String.raw`\citetext{; see also Jones} is the rule.` + "\n\nFollowing.";
  const next = edit(start, "Jones", "Smith");
  assert.equal(next, start.replace("Jones", "Smith"));
  assert.equal(next.startsWith(String.raw`\citetext{; see also Smith}`), true);
  const middle = String.raw`A claim \citetext{; see also Jones} follows.` + "\n\nFollowing.";
  assert.equal(edit(middle, "Jones", "Smith"), middle.replace("Jones", "Smith"));
});

test("\\citetext with a nested citation is one protected object at a line start", () => {
  const source = String.raw`\citetext{see \citealp{jones2019}} is the rule.` + "\n\nFollowing.";
  assert.equal(hasField(source, "see"), false);
  assert.equal(hasField(source, "jones2019"), false);
  assert.equal(edit(source, "rule", "note"), source.replace("rule", "note"));
});

test("fixture latex.references.natbib-citetext keeps the nested citetext native", () => {
  const source = fixture("latex.references.natbib-citetext");
  const next = edit(source, "matters", "counts");
  assert.equal(next, source.replace("Rainfall matters", "Rainfall counts"));
  assert.equal(next.includes("\\citep{smith2020}\\citetext{; see also \\citealp{jones2019}}."), true);
  assert.equal(hasField(source, "see also"), false);
});

test("fixture latex.inline.polyglossia edits the French body and keeps the call", () => {
  const source = fixture("latex.inline.polyglossia");
  assert.equal(edit(source, "bonjour", "salut"), source.replace("\\textfrench{bonjour", "\\textfrench{salut"));
  const crlf = source.replace(/\n/g, "\r\n");
  assert.equal(edit(crlf, "bonjour", "salut"), crlf.replace("\\textfrench{bonjour", "\\textfrench{salut"));
});

test("fixture latex.layout.polyglossia-setotherlanguage edits the French body and keeps the call", () => {
  const source = fixture("latex.layout.polyglossia-setotherlanguage");
  assert.equal(edit(source, "Bonjour", "Salut"), source.replace("\\textfrench{Bonjour", "\\textfrench{Salut"));
});

test("polyglossia options stay untouched and typed % and & are escaped", () => {
  const source = String.raw`The phrase \textfrench[variant=canadien]{Bonjour tout le monde} is in French.` + "\n\nFollowing.";
  const next = edit(source, "Bonjour", "Salut");
  assert.equal(next, source.replace("Bonjour", "Salut"));
  assert.equal(next.includes(String.raw`\textfrench[variant=canadien]{Salut tout le monde}`), true);
  const snapshot = parseDocument(source, "latex"), body = snapshot.fields.find(field => field.text === "Bonjour tout le monde");
  assert.ok(body);
  for (const [typed, escaped] of [["%", "\\%"], ["&", "\\&"]]) {
    const at = body.from + 7, plan = planEdit(snapshot, { kind: "replace", id: body.id, from: 7, to: 7, text: typed });
    assert.equal(plan?.source, source.slice(0, at) + escaped + source.slice(at));
  }
});

test("\\textfrench at a line start is editable prose", () => {
  const source = String.raw`\textfrench{Bonjour} tout le monde.` + "\n\nFollowing.";
  const first = edit(source, "Bonjour", "Salut");
  assert.equal(first, source.replace("Bonjour", "Salut"));
  assert.equal(edit(first, "monde", "Monde"), first.replace("monde", "Monde"));
});

test("copying part of a \\textfrench body gives only its text", () => {
  const source = fixture("latex.layout.polyglossia-setotherlanguage");
  const snapshot = parseDocument(source, "latex");
  const body = snapshot.fields.find(field => field.text === "Bonjour tout le monde");
  const tail = snapshot.fields.find(field => field.text.startsWith(" is in French"));
  assert.ok(body && tail);
  const text = pieces => { const range = sourceRange(snapshot, pieces); return source.slice(range.from, range.to); };
  assert.equal(text([{ id: body.id, from: 0, to: 7 }]), "Bonjour");
  assert.equal(text([{ id: body.id, from: 0, to: body.text.length }]), "Bonjour tout le monde");
  assert.equal(text([{ id: body.id, from: 2, to: body.text.length }, { id: tail.id, from: 0, to: 3 }]),
    String.raw`\textfrench{Bonjour tout le monde} is`);
});

for (const name of ["citefoo", "textklingon"]) test(`unknown \\${name} at a line start stays protected`, () => {
  const source = `\\${name}{Secret} Secret words.\n\nFollowing.`;
  assert.equal(hasField(source, "Secret words"), false);
});

const redefinitions = [
  [String.raw`\renewcommand{\citet}[1]{#1}`, String.raw`\citet{Hidden words}`],
  [String.raw`\def\citealt#1{#1}`, String.raw`\citealt{Hidden words}`],
  [String.raw`\let\parencites\relax`, String.raw`\parencites{Hidden words}`],
  [String.raw`\renewcommand{\citetext}[1]{#1}`, String.raw`\citetext{Hidden words}`],
  [String.raw`\renewcommand{\textfrench}[1]{#1}`, String.raw`\textfrench{Hidden words}`],
  [String.raw`\def\textgerman#1{#1}`, String.raw`\textgerman{Hidden words}`],
];
for (const [declaration, call] of redefinitions) for (const [place, line] of [["a line start", `${call} after.`], ["mid-sentence", `Before ${call} after.`]]) test(`${declaration} keeps ${call} protected at ${place}`, () => {
  const source = `${declaration}\n${line}\n\nFollowing.`;
  assert.equal(hasField(source, "Hidden"), false);
});

test("a figure caption with a multi-argument citation stays protected as a whole", () => {
  const base = fixture("latex.figure.float-basic"), caption = "Predicted turnout by district size, 2010 to 2020.";
  assert.equal(hasField(base.replace(caption, String.raw`\parencites{smith2020}{jones2019} Predicted turnout.`), "Predicted turnout"), false);
  assert.equal(hasField(base.replace(caption, String.raw`\citet{smith2020} Predicted turnout.`), "Predicted turnout"), true);
});
