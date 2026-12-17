import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { scanSymbols } from "../../web/src/lib/prosemirror/symbols.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const literals = doc => {
  const found = [];
  doc.descendants((node, pos) => { if (node.type.name === "literal") found.push({ node, pos }); });
  return found;
};

test("Typst punctuation and Unicode escapes are rendered without changing source", () => {
  const source = String.raw`Ranges 10--20 and 30---40... ~ \u{1f600} \u{2014}.`;
  const found = scanSymbols(source, "typst");
  assert.deepEqual(found.map(item => item.value), ["–", "—", "…", "\u00a0", "😀", "—"]);
  assert.deepEqual(found.map(item => source.slice(item.from, item.to)), ["--", "---", "...", "~", "\\u{1f600}", "\\u{2014}"]);
  const protectedSource = "$a--b$ `code---...` https://example.org/a--b #text[keep... -- ~] \\--";
  assert.deepEqual(scanSymbols(protectedSource, "typst"), []);
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  doc.check();
  assert.equal(serialize(doc.toJSON(), "typst"), source);
});

test("LaTeX prose symbols and ligatures render literally with exact native spellings", () => {
  const quoteLigature = "``quoted''";
  const source = String.raw`Before \textellipsis{} and \ldots, -- then ---; ${quoteLigature}; A~B; \copyright{} \textregistered{} \texttrademark{} \textdegree{} \textmu{} \textnumero{} \textsection{} \pounds{} \texteuro{} \textonehalf{} \guillemotleft{}ok\guillemotright{}.`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  doc.check();
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const found = literals(doc);
  for (const [raw, value] of [
    [String.raw`\textellipsis{}`, "…"], [String.raw`\ldots`, "…"], ["--", "–"], ["---", "—"],
    ["``", "“"], ["''", "”"], ["~", "\u00a0"], [String.raw`\copyright{}`, "©"],
    [String.raw`\textregistered{}`, "®"], [String.raw`\texttrademark{}`, "™"], [String.raw`\textdegree{}`, "°"],
    [String.raw`\textmu{}`, "µ"], [String.raw`\textnumero{}`, "№"], [String.raw`\textsection{}`, "§"],
    [String.raw`\pounds{}`, "£"], [String.raw`\texteuro{}`, "€"], [String.raw`\textonehalf{}`, "½"],
    [String.raw`\guillemotleft{}`, "«"], [String.raw`\guillemotright{}`, "»"],
  ]) assert.ok(found.some(({ node }) => node.attrs.raw === raw && node.attrs.value === value), raw);
});

test("LaTeX text accents and control-space are exact literal atoms", () => {
  const source = String.raw`Caf\'e and \'{E}cole; Voil\`a, h\^otel, na\"ive, ma\~nana, \v{c}ech, fran\c{c}ais. Dr.\ Smith.`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  doc.check();
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const found = literals(doc);
  for (const [raw, value] of [
    [String.raw`\'e`, "é"], [String.raw`\'{E}`, "É"], [String.raw`\`a`, "à"],
    [String.raw`\^o`, "ô"], [String.raw`\"i`, "ï"], [String.raw`\~n`, "ñ"],
    [String.raw`\v{c}`, "č"], [String.raw`\c{c}`, "ç"], [String.raw`\ `, " "],
  ]) assert.ok(found.some(({ node }) => node.attrs.raw === raw && node.attrs.value === value), raw);
});

test("LaTeX text accents remain unexpanded in math and verbatim without matching citations", () => {
  const source = String.raw`Text \'e, math $\'e$, code \verb|\'e|. Cite \cite{smith2020}.`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const found = literals(doc);
  assert.equal(found.filter(({ node }) => node.attrs.raw === String.raw`\'e`).length, 1);
  assert.ok(!found.some(({ node }) => node.attrs.raw === String.raw`\cite` || node.attrs.raw === String.raw`\c{i}`));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
});

test("Typst supported sym paths render symbols and unknown longer paths remain untouched", () => {
  const source = "Range #sym.dash.en to #sym.dash.em; #sym.trademark and #sym.trademark.registered; #sym.section. #sym.checkmark.heavy. Unknown #sym.dash.em.after and #sym.foo(args).";
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  doc.check();
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const found = literals(doc);
  for (const [raw, value] of [
    ["#sym.dash.en", "–"], ["#sym.dash.em;", "—"], ["#sym.trademark", "™\ufe0e"],
    ["#sym.trademark.registered;", "®\ufe0e"], ["#sym.section", "§"], ["#sym.checkmark.heavy", "✔\ufe0e"],
  ]) assert.ok(found.some(({ node }) => node.attrs.raw === raw && node.attrs.value === value), raw);
  assert.ok(!found.some(({ node }) => ["#sym.dash.em.after", "#sym.foo"].includes(node.attrs.raw)));
});

test("Typst symbol atoms own an invisible semicolon while keeping the next prose mapped", () => {
  const source = "Range #sym.dash.em;Zebra and #emoji.apple.green;Apple and #emoji.face;Smile.\n";
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const symbols = literals(doc);
  assert.ok(symbols.some(({ node }) => node.attrs.raw === "#sym.dash.em;" && node.attrs.value === "—"));
  assert.ok(symbols.some(({ node }) => node.attrs.raw === "#emoji.apple.green;"));
  assert.ok(symbols.some(({ node }) => node.attrs.raw === "#emoji.face;" && node.attrs.value === "😀"));
  const map = createPositionMap(doc, source, "typst");
  for (const { node, pos } of symbols.filter(({ node }) => node.attrs.raw.endsWith(";"))) {
    const from = map.toSource(pos, -1), to = map.toSource(pos + node.nodeSize, 1);
    assert.equal(source.slice(from, to), node.attrs.raw);
  }
  assert.ok(doc.textBetween(0, doc.content.size).includes("Zebra and "));
});

test("symbols inside code, math, and URLs stay literal source", () => {
  const latex = String.raw`Code \verb|a---b| and URL https://example.test/a---b?x=1~2, but prose uses --- and $x---y$.`;
  const latexDoc = schema.nodeFromJSON(parse(latex, "latex"));
  assert.equal(serialize(latexDoc.toJSON(), "latex"), latex);
  const visibleLatex = literals(latexDoc).map(({node}) => node.attrs.raw);
  assert.ok(visibleLatex.includes("---"));
  assert.ok(!visibleLatex.includes("~"));
  assert.ok(!visibleLatex.includes("\\verb"));

  const typst = "Raw `a #sym.dash.em b` and URL https://example.test/#sym.dash.en remain source; prose #sym.dash.en is an en dash.";
  const typstDoc = schema.nodeFromJSON(parse(typst, "typst"));
  assert.equal(serialize(typstDoc.toJSON(), "typst"), typst);
  const typstLiterals = literals(typstDoc);
  assert.equal(typstLiterals.filter(({node}) => node.attrs.value === "–").length, 1);
  assert.ok(!typstLiterals.some(({node}) => node.attrs.raw.includes("#sym.dash.em b`")));
});

test("symbol atoms map to their exact source spans and preserve neighboring edits", () => {
  const source = String.raw`A \texttrademark{} is followed by a word.`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  const found = literals(doc).find(({node}) => node.attrs.value === "™");
  const map = createPositionMap(doc, source, "latex");
  const offset = source.indexOf(String.raw`\texttrademark{}`);
  assert.equal(map.toVisual(offset), found.pos);
  assert.equal(map.toSource(found.pos), offset);
  const json = doc.toJSON();
  const text = json.content[0].content.find(node => node.type === "text" && node.text.includes("followed"));
  text.text = text.text.replace("followed by", "follows");
  assert.equal(serialize(json, "latex"), source.replace("followed by", "follows"));
});

test("LaTeX macron, dot-above and breve accents retain exact visible glyphs", () => {
  const source = String.raw`The long vowel in T\=okyo is marked. The \.{I} and the \.z are marked. Ma\={o}ri and Gr\u{u}ndlich are cited.`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  doc.check();
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const found = literals(doc);
  for (const [raw, value] of [
    [String.raw`\=o`, "ō"], [String.raw`\.{I}`, "İ"], [String.raw`\.z`, "ż"],
    [String.raw`\={o}`, "ō"], [String.raw`\u{u}`, "ŭ"],
  ]) assert.ok(found.some(({ node }) => node.attrs.raw === raw && node.attrs.value === value), raw);
});

test("LaTeX dotless letters and grouped Danish and Polish letters are single atoms", () => {
  const source = String.raw`Use \'{\i} and \^{\j} in the accent. The town of {\AA}rhus is in Denmark. Wi{\l}ka and {\L} \'od\'z are Polish names.`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  doc.check();
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const found = literals(doc);
  for (const [raw, value] of [
    [String.raw`\'{\i}`, "í"], [String.raw`\^{\j}`, "ĵ"],
    [String.raw`{\AA}`, "Å"], [String.raw`{\l}`, "ł"], [String.raw`{\L}`, "Ł"],
    [String.raw`\'o`, "ó"], [String.raw`\'z`, "ź"],
  ]) assert.ok(found.some(({ node }) => node.attrs.raw === raw && node.attrs.value === value), raw);
});

test("LaTeX thin and related text spaces render as exact space atoms", () => {
  const source = String.raw`The values 1\,000 and 2\,500 are shown, with \: medium and \; thick spaces.`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  doc.check();
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const found = literals(doc);
  for (const [raw, value] of [[String.raw`\,`, "\u2009"], [String.raw`\:`, "\u205f"], [String.raw`\;`, "\u2005"]]) {
    assert.ok(found.some(({ node }) => node.attrs.raw === raw && node.attrs.value === value), raw);
  }
});


test("grouped glyphs inside another command argument remain part of that command", () => {
  const source = String.raw`Opaque \foo{\AA} argument.`;
  assert.deepEqual(scanSymbols(source, "latex"), []);
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.ok(!literals(doc).some(({ node }) => node.attrs.raw === String.raw`{\AA}`));
  const standalone = String.raw`The town of {\AA}rhus is in Denmark.`;
  assert.ok(literals(schema.nodeFromJSON(parse(standalone, "latex"))).some(({ node }) => node.attrs.raw === String.raw`{\AA}` && node.attrs.value === "Å"));
});
