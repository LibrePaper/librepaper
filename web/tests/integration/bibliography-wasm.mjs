import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { call, handOver, load } from "../../src/lib/renderer-wasm.js";
import { sha256Hex } from "../../src/lib/digest.js";

function module(name) {
  const bytes = readFileSync(new URL(`../../wasm/${name}.wasm`, import.meta.url));
  console.log(`${name}: ${bytes.length} bytes, ${gzipSync(bytes).length} gzip bytes`);
  return new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports;
}
const bibliography = module("bibliography"), citations = module("citations");
const bib = "@article{doe2020, author={Doe, Jane}, title={A useful study}, year={2020}, journal={Research}}";
const source = "---\nbibliography: refs.bib\nbibliography-style: apa\n---\n\n# Paper\n\nThe surrounding words explain the result [@doe2020] and why it matters.\n";
const tree = { main: "chapters/paper.md", texts: { "chapters/paper.md": source, "chapters/refs.bib": bib }, assets: {}, urls: {} };
const analysis = call(bibliography, "bibliography", JSON.stringify({ main: tree.main, format: "markdown", source, texts: tree.texts }));
assert.equal(analysis.ok, true);
const library = JSON.parse(analysis.text);
assert.equal(library.entries[0].key, "doe2020");
assert.equal(library.entries[0].path, "chapters/refs.bib");
assert.deepEqual(library.diagnostics, []);
assert.equal(call(bibliography, "bibliography", "[]").ok, false);
// A duplicate key keeps the earlier entry and loses nothing, so it is a
// warning, not an error.
const twice = JSON.parse(call(bibliography, "bibliography", JSON.stringify({ main: "paper.md", format: "markdown", source: "", texts: { "refs.bib": `${bib}\n${bib}` } })).text);
assert.equal(twice.entries.length, 1);
assert.deepEqual(twice.diagnostics.map((item) => [item.severity, item.message.startsWith("duplicate bibliography key")]), [["warning", true]]);
function render(body) {
  handOver(citations, { ...tree, texts: { ...tree.texts, [tree.main]: body } });
  const result = call(citations, "compile", body, "Paper");
  assert.equal(result.ok, true);
  return result;
}
const first = render(source);
assert.match(first.text, /Doe, 2020/, "APA citations include author and year");
assert.match(first.text, /A useful study/);
assert.doesNotMatch(first.text, /bibliography-style|\[@doe2020\]/);
assert.deepEqual(first.diagnostics, []);
// The sentence a reader would select reads the same either side of the
// citation, which is what lets the server find it in the source. Mapping it
// back is `room::locate`'s job and is tested there; what matters here is that
// the renderer leaves the prose alone while it replaces the citation.
const rendered = first.text.replace(/<head>[\s\S]*?<\/head>/, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const exact = rendered.match(/The surrounding words.*?matters\./)[0];
assert.ok(exact.startsWith("The surrounding words explain the result"), exact);
assert.ok(exact.endsWith("and why it matters."), exact);
const changed = source.replace("apa", "ieee");
assert.notEqual(render(changed).text, first.text);
tree.texts["chapters/refs.bib"] = bib.replace("A useful study", "A revised study");
assert.match(render(source).text, /A revised study/, "bibliography edits invalidate the prepared library");
tree.texts["chapters/refs.bib"] = bib;
assert.match(render(source).text, /A useful study/);
const unresolved = render(source.replace("@doe2020", "@absent"));
assert.ok(unresolved.diagnostics.some((item) => item.message.includes("absent")));
assert.match(unresolved.text, /absent/);
const large = Array.from({ length: 1000 }, (_, i) => `@article{k${i},author={Doe, Jane},title={Study ${i}},year={2020}}`).join("\n");
const started = performance.now();
const many = call(bibliography, "bibliography", JSON.stringify({ main: "paper.md", format: "markdown", source: "", texts: { "refs.bib": large } }));
assert.equal(JSON.parse(many.text).entries.length, 1000);
console.log(`1000 bibliography entries: ${(performance.now() - started).toFixed(1)}ms; WASM memory ${bibliography.memory.buffer.byteLength} bytes`);
const originalFetch = globalThis.fetch;
let fetches = 0;
const served = readFileSync(new URL("../../wasm/bibliography.wasm", import.meta.url));
const retryUrl = `https://example.test/wasm/${await sha256Hex(served)}/bibliography.wasm`;
globalThis.fetch = async () => {
  if (++fetches <= 1) throw new Error("temporary failure");
  return new Response(served, { headers: { "Content-Type": "application/wasm" } });
};
try {
  await assert.rejects(load(retryUrl), /temporary failure/);
  assert.ok((await load(retryUrl)).bibliography);
} finally { globalThis.fetch = originalFetch; }
console.log("bibliography WASM: parsing, rendering, diagnostics, source anchoring and fetch recovery passed");

// Assert complete citation text, including style punctuation and affixes.
const clusterBib = "@article{smith,author={Smith, Jane},title={First},year={2020}}\n@article{jones,author={Jones, Alex},title={Second},year={2019}}\n@article{brown,author={Brown, Bob},title={Third},year={2022}}";
tree.texts["chapters/refs.bib"] = clusterBib;
const citationText = (body) => render(body).text.match(/<span class="citation"[^>]*>([\s\S]*?)<\/span>/)?.[1].replace(/<[^>]*>/g, "");
// Each citation names its keys, which the preview's hover popup looks up.
assert.match(render("[@smith; @jones]").text, /<span class="citation" data-cites="smith jones">/);
assert.equal(citationText("[@smith; @jones; @brown]"), "(Brown, 2022; Jones, 2019; Smith, 2020)");
assert.equal(citationText("[see @smith, pp. 3–4; also @jones, p. 5; compare @brown, p. 9]"), "(compare Brown, 2022, p. 9; also Jones, 2019, p. 5; see Smith, 2020, pp. 3–4)");
assert.equal(citationText("[-@smith]"), "(2020)");
assert.equal(citationText("[-@smith, p. 5]"), "(2020, p. 5)");
assert.equal(citationText("@smith"), "Smith (2020)");
const unicodeMissing = "Before &amp; 😀 @unknown.\n\nAgain @unknown.";
const missingLocations = render(unicodeMissing).diagnostics.filter((item) => item.message.includes("unknown"));
assert.deepEqual(missingLocations.map((item) => [item.line, item.column]), [[1, unicodeMissing.indexOf("@unknown") + 1], [3, 7]]);
console.log("citation text: exact APA groups, sorted affixes, suppress-author locators and Unicode diagnostics passed");
