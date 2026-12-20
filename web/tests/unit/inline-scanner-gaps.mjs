import assert from "node:assert/strict";
import test from "node:test";
import {
  coverTypstLinks,
  scanInlineCode,
  scanLatexLineBreaks,
  scanNestedMarkWrappers,
  scanUnknownInline,
  supportedLatexCommands,
  supportedTypstCommands,
  typstBrackets,
  typstLinks,
} from "../../src/lib/prosemirror-shared/inline-scanner.js";

test("LaTeX listings retain nested braces and the original Unicode source", () => {
  const prefix = "🧪 Example ";
  const value = String.raw`\lstinline*[language=TeX] {日本語{é}\}}`;
  assert.deepEqual(scanInlineCode(prefix + value + " continues.", "latex"), [
    { from: prefix.length, to: prefix.length + value.length, value, visible: String.raw`日本語{é}\}`, code: true },
  ]);
});

test("LaTeX resizebox keeps nested math as one inline span", () => {
  const prefix = "Équation ";
  const value = String.raw`\resizebox* {\linewidth}{!}{$\frac{α}{β}$}`;
  assert.deepEqual(scanInlineCode(prefix + value + " follows.", "latex"), [
    { from: prefix.length, to: prefix.length + value.length, value },
  ]);
});

test("inline TikZ ignores a semicolon in a node's label", () => {
  const prefix = "↪ ";
  const value = String.raw`\tikz[baseline] \node {a; β};`;
  assert.deepEqual(scanInlineCode(prefix + value + " next sentence.", "latex"), [
    { from: prefix.length, to: prefix.length + value.length, value },
  ]);
});

test("LaTeX discretionary hyphens keep separate source and display text", () => {
  const prefix = String.raw`\\- 🧪 co`;
  assert.deepEqual(scanInlineCode(prefix + String.raw`\-operate`, "latex"), [
    { from: prefix.length, to: prefix.length + 2, value: String.raw`\-`, visible: "\u00ad" },
  ]);
});

test("Typst raw code keeps escaped delimiters and leaves following escapes independent", () => {
  const prefix = "🧪 ";
  const value = "``α\\`` \\# β``";
  const end = prefix.length + value.length;
  assert.deepEqual(scanInlineCode(prefix + value + " \\# suite", "typst"), [
    { from: prefix.length, to: end, value, visible: "α\\`` \\# β", code: true },
    { from: end + 1, to: end + 3, value: "\\#", visible: "#", code: false },
  ]);
});

test("unsupported LaTeX commands consume overlays and arguments before following prose", () => {
  const prefix = "🧪 ";
  const value = String.raw`\custom*<{x>y}\>z>[hint="]"] {naïve {日本語}}`;
  const tail = String.raw` $\hidden{α}$ % \commented{β}`;
  assert.deepEqual(scanUnknownInline(prefix + value + tail, "latex", supportedLatexCommands), [
    { from: prefix.length, to: prefix.length + value.length, value },
  ]);
});

test("protected LaTeX footnote marks retain their optional number", () => {
  const prefix = "Café ";
  const value = String.raw`\protect\footnotemark[12]`;
  assert.deepEqual(scanUnknownInline(prefix + value + ".", "latex", supportedLatexCommands), [
    { from: prefix.length, to: prefix.length + value.length, value },
  ]);
});

test("unsupported Typst calls retain member access, content and labels", () => {
  const prefix = "🧪 ";
  const value = '#custom.format("a\\\" ) β")[日本語] <fig:example>';
  assert.deepEqual(scanUnknownInline(prefix + value + " applies.", "typst", supportedTypstCommands), [
    { from: prefix.length, to: prefix.length + value.length, value },
  ]);
});

test("Typst URL masking leaves emphasis closers and prose punctuation in place", () => {
  const url = "https://example.org/a(b)/item";
  const prefix = "🧪 *See ";
  const source = prefix + url + "*), puis.";
  assert.deepEqual(typstLinks(source), [{ from: prefix.length, to: prefix.length + url.length + 1 }]);
  assert.equal(coverTypstLinks(source), prefix + "x".repeat(url.length) + "*), puis.");
});

test("Typst raw and math markers do not truncate a strong wrapper", () => {
  const content = "été `α*β` $a*b$ 日本語";
  const prefix = "🧪 ";
  const from = prefix.length;
  assert.deepEqual(scanNestedMarkWrappers(prefix + "*" + content + "*.", "typst"), [
    { from, to: from + content.length + 2, contentFrom: from + 1, contentTo: from + content.length + 1, markType: "strong", open: "*", close: "*" },
  ]);
});

test("Typst bracket tracking crosses lines without counting brackets in quoted arguments", () => {
  const count = typstBrackets();
  assert.equal(count("Texte [ en prose. #custom("), 1);
  assert.equal(count('  "é ) ]", [日本語],'), 0);
  assert.equal(count(") puis [ en prose."), -1);
});

test("LaTeX keeps the original explicit break and CRLF without swallowing the next star", () => {
  const prefix = "🧪 " + String.raw`\% `;
  const value = String.raw`\\*[-.5em]` + " \r\n  {}";
  assert.deepEqual(scanLatexLineBreaks(prefix + value + "*été"), [
    { from: prefix.length, to: prefix.length + value.length, hardBreak: true, value },
  ]);
});
