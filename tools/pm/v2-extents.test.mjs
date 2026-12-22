import assert from "node:assert/strict";
import test from "node:test";
import { spansOf } from "../../web/src/lib/compiler-visual/source/links.js";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";

const kind = extent => extent.mark ?? (extent.link ? "link" : "call");
/** Every extent around the field with this text, as its kind, whole source and body source. */
const extentsOf = (source, format, text) => parseDocument(source, format).fields.find(field => field.text === text)
  .extents.map(extent => [kind(extent), source.slice(extent.from, extent.to), source.slice(extent.bodyFrom, extent.bodyTo)]);

for (const format of ["markdown", "quarto"]) {
  test(`${format}: a style inside a link inside a call is listed outermost first`, () => {
    const link = "[the **bold** site](https://a.org)", source = `Pre ~~old ${link} text~~ post.`;
    const call = ["call", `~~old ${link} text~~`, `old ${link} text`], label = ["link", link, "the **bold** site"];
    assert.deepEqual(extentsOf(source, format, "bold"), [call, label, ["strong", "**bold**", "bold"]]);
    assert.deepEqual(extentsOf(source, format, "the "), [call, label]);
    assert.deepEqual(extentsOf(source, format, "old "), [call]);
    assert.deepEqual(extentsOf(source, format, "Pre "), []);
  });
  test(`${format}: a style around a link comes before it, also on a protected object`, () => {
    const source = "Pre **see [$x$ site](u)** post.", link = "[$x$ site](u)";
    const expected = [["strong", `**see ${link}**`, `see ${link}`], ["link", link, "$x$ site"]];
    assert.deepEqual(extentsOf(source, format, " site"), expected);
    const object = parseDocument(source, format).blocks[0].inline.find(item => item.kind === "opaque");
    assert.deepEqual(object.extents.map(kind), ["strong", "link"]);
  });
  test(`${format}: only the outer of two nested links is listed`, () => {
    const source = "Pre [a [b](u) c](v) post.";
    assert.deepEqual(extentsOf(source, format, "b"), [["link", "[a [b](u) c](v)", "a [b](u) c"]]);
  });
  test(`${format}: a link and a bracketed span around the same text keep their order`, () => {
    const spanned = "[[site](u)]{.x}", linked = "[[site]{.x}](u)";
    const span = ["call", spanned, "[site](u)"], link = ["link", linked, "[site]{.x}"];
    assert.deepEqual(extentsOf(`Pre ${spanned} post.`, format, "site"), [span, ["link", "[site](u)", "site"]]);
    assert.deepEqual(extentsOf(`Pre ${linked} post.`, format, "site"), [link, ["call", "[site]{.x}", "site"]]);
    for (const [source, expected] of [[`Pre ${spanned} post.`, spanned], [`Pre ${linked} post.`, "[site]{.x}"]]) {
      const field = parseDocument(source, format).fields.find(field => field.text === "site");
      assert.deepEqual(spansOf(source, field).map(extent => source.slice(extent.from, extent.to)), [expected]);
    }
    const nested = "[a [b [c](u) d]{.x} e](v)";
    assert.deepEqual(extentsOf(`Pre ${nested} post.`, format, "c"), [["link", nested, "a [b [c](u) d]{.x} e"], ["call", "[b [c](u) d]{.x}", "b [c](u) d"]]);
  });
}

// Links in these formats are calls: only Markdown has the label guard.
test("latex: a style inside nested calls is listed outermost first", () => {
  const link = String.raw`\href{https://a.org}{\textbf{bold} site}`, source = `Pre \\textsc{old ${link}} post.`;
  assert.deepEqual(extentsOf(source, "latex", "bold"), [["call", `\\textsc{old ${link}}`, `old ${link}`],
    ["call", link, String.raw`\textbf{bold} site`], ["strong", String.raw`\textbf{bold}`, "bold"]]);
});
test("typst: a style inside a link call inside a style is listed outermost first", () => {
  const link = '#link("https://a.org")[_low_ site]', source = `Pre *old ${link} text* post.`;
  assert.deepEqual(extentsOf(source, "typst", "low"), [["strong", `*old ${link} text*`, `old ${link} text`],
    ["call", link, "_low_ site"], ["em", "_low_", "low"]]);
});
