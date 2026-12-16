import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const literals = doc => {
  const found = [];
  doc.descendants((node, pos) => { if (node.type.name === "literal") found.push({ node, pos }); });
  return found;
};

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

test("Typst supported sym paths render symbols and unknown longer paths remain untouched", () => {
  const source = "Range #sym.dash.en to #sym.dash.em; #sym.trademark and #sym.trademark.registered; #sym.section. #sym.checkmark.heavy. Unknown #sym.dash.em.after and #sym.foo(args).";
  const doc = schema.nodeFromJSON(parse(source, "typst"));
  doc.check();
  assert.equal(serialize(doc.toJSON(), "typst"), source);
  const found = literals(doc);
  for (const [raw, value] of [
    ["#sym.dash.en", "–"], ["#sym.dash.em", "—"], ["#sym.trademark", "™\ufe0e"],
    ["#sym.trademark.registered", "®\ufe0e"], ["#sym.section", "§"], ["#sym.checkmark.heavy", "✔\ufe0e"],
  ]) assert.ok(found.some(({ node }) => node.attrs.raw === raw && node.attrs.value === value), raw);
  assert.ok(!found.some(({ node }) => ["#sym.dash.em.after", "#sym.foo"].includes(node.attrs.raw)));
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
