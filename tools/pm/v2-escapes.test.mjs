import assert from "node:assert/strict";
import test from "node:test";
import { escapeAt, escapeLiteralText } from "../../web/src/lib/prosemirror-shared/escapes.js";
import { escapeNativeText, escapeParagraphStart, paragraphStartEscape } from "../../web/src/lib/prosemirror-shared/native.js";

const decode = (source, format) => {
  let value = "";
  for (let at = 0; at < source.length;) {
    if (source[at] !== "\\") { value += source[at++]; continue; }
    const escaped = escapeAt(source, at, format);
    assert.equal(Boolean(escaped), true, `${format}: encoder emitted unsupported escape at ${at}`);
    assert.equal([...escaped.value].length, 1, "one native escape produces one character");
    assert.equal(escaped.to > at && escaped.to <= source.length, true);
    value += escaped.value;
    at = escaped.to;
  }
  return value;
};
for (const format of ["latex", "typst", "markdown", "quarto"]) {
  test(`${format}: every ASCII encoder escape is recognized at a nonzero native offset`, () => {
    for (let code = 32; code <= 126; code++) {
      const char = String.fromCharCode(code), encoded = escapeNativeText(char, format);
      assert.equal(decode(encoded, format), char);
      if (encoded.startsWith("\\")) assert.deepEqual(escapeAt("Before " + encoded + " after", 7, format), { to: 7 + encoded.length, value: char });
    }
    const text = "A \\ { } % # & _ $ ~ ^ * [ ] @ | < > ` é 😀";
    assert.equal(decode(escapeNativeText(text, format), format), text);
  });
  test(`${format}: paragraph guards decode without consuming adjacent prose`, () => {
    for (const source of ["- item", "+ item", "* item", "# Heading", "= Heading", "> Quote", "::: div", "~~~", "---", "1. item", "(2) item", "/ term", "// comment", "  : definition"]) {
      const encoded = escapeParagraphStart(source, format);
      assert.equal(decode(encoded, format), source);
      const change = paragraphStartEscape(source, 0, format);
      const applied = change.insert + source.slice(change.to);
      assert.equal(applied, encoded);
    }
  });
  test(`${format}: non-escapes and invalid bounds remain protected`, () => {
    for (const source of ["plain", "\\", ...(format === "typst" ? [] : ["\\alpha"]), "\\😀", "\\ ", "\\\n"]) assert.equal(escapeAt(source, 0, format), null);
    for (const at of [-1, 0.5, NaN, Infinity, 3]) assert.equal(escapeAt("\\*", at, format), null);
    assert.equal(escapeAt("\\*", 0, "org"), null);
  });
}
test("TeX literal commands require their exact empty argument", () => {
  for (const [source, value] of [[String.raw`\textbackslash{}`, "\\"], [String.raw`\textasciitilde{}`, "~"], [String.raw`\textasciicircum{}`, "^"]]) {
    assert.deepEqual(escapeAt(source + "Tail", 0, "latex"), { to: source.length, value });
    for (const bad of [source.slice(0, -1), source.replace("{}", "{text}"), source.replace("{}", " {}"), source.replace("{}", "Extra{}")]) assert.equal(escapeAt(bad, 0, "latex"), null);
  }
  assert.equal(escapeAt(String.raw`\\`, 0, "latex"), null, "TeX line break is not a literal backslash");
});
test("Typst slash guards protect comments and survive adjacent escapes", () => {
  for (const source of [String.raw`\/`, String.raw`\//`, String.raw`\/\*`, String.raw`\\\/`]) {
    const first = escapeAt(source, 0, "typst");
    assert.equal(first.to, 2);
    assert.equal(decode(source, "typst"), source === String.raw`\/` ? "/" : source === String.raw`\//` ? "//" : source === String.raw`\/\*` ? "/*" : "\\/");
  }
});

test("Typst escaped letters and numbers consume exactly one Unicode scalar", () => {
  for (const value of ["a", "Z", "é", "漢", "𐐀", "١", "𝟙"]) {
    assert.deepEqual(escapeAt("Before \\" + value + "tail", 7, "typst"), { to: 8 + value.length, value });
    assert.equal(decode("\\" + value + "tail", "typst"), value + "tail");
  }
  assert.deepEqual(escapeAt(String.raw`\alpha`, 0, "typst"), { to: 2, value: "a" });
  for (const source of [String.raw`\u{41}`, String.raw`\u{1f600}`, String.raw`\u{`, String.raw`\u{no}`])
    assert.equal(escapeAt(source, 0, "typst"), null, "Unicode escape syntax stays protected");
});

test("Markdown and Quarto encode literal dollar signs without double-escaping native punctuation", () => {
  for (const format of ["markdown", "quarto"]) {
    const text = "$5 and $10 *";
    const encoded = escapeLiteralText(text, format);
    assert.equal(encoded, "\\$5 and \\$10 \\*");
    assert.equal(decode(encoded, format), text);
  }
});

test("LaTeX literal encoding retains native dollar and tilde spelling", () => {
  assert.equal(escapeLiteralText("$~", "latex"), "\\$\\textasciitilde{}");
});

test("Typst literal encoding preserves punctuation inside a preceding URL", () => {
  const text = "#part";
  assert.equal(escapeLiteralText(text, "typst"), "\\#part");
  assert.equal(escapeLiteralText(text, "typst", "https://example.org/page"), text);
});
