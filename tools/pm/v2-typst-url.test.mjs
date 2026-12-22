import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

/** What the editor shows: decoded text, objects in double brackets, blocks separated by a bar. */
function shown(source, format = "typst") {
  const visit = block => block.kind === "opaque" ? `[[${block.text}]]`
    : (block.children || []).map(visit).join("|") +
      (block.inline || []).map(item => item.kind === "opaque" ? `[[${item.text}]]` : item.value ?? item.text).join("");
  return parseDocument(source, format).blocks.map(visit).join("|");
}
/** Bars in `marked` give the caret, or both ends of the selection. */
function edit(marked, op, format = "typst") {
  const [head, selected, tail] = marked.split("|"), caret = tail === undefined;
  const source = marked.replaceAll("|", ""), from = head.length, to = from + (caret ? 0 : selected.length);
  const snapshot = parseDocument(source, format);
  const field = snapshot.fields.find(field => field.value == null && field.from <= from && to <= field.to);
  assert.equal(Boolean(field), true, `${marked}: the target is editable`);
  return planEdit(snapshot, { id: field.id, from: from - field.from, to: to - field.from, ...op });
}
function accepts(marked, text, expected, visible = expected, format = "typst") {
  const plan = edit(marked, { kind: "replace", text }, format);
  assert.equal(plan?.source, expected, marked);
  assert.equal(shown(expected, format), visible, `${marked}: shown after parsing again`);
  const { caret } = plan, next = `${expected.slice(0, caret)}|${expected.slice(caret)}`;
  assert.equal(edit(next, { kind: "replace", text: "k" }, format)?.source, next.replace("|", "k"), `${marked}: typing goes on`);
}
const refuses = (marked, text) => assert.equal(edit(marked, { kind: "replace", text }), null, marked);

test("a bare Typst URL is literal text of its paragraph", () => {
  for (const source of [
    "See https://x.org/a#b for more.", "See https://x.org/a$b$c for more.", "See https://x.org/a_b_ for more.",
    "See https://x.org/*a* for more.", "See https://x.org/@a for more.", "See https://x.org/~a for more.",
    "See https://x.org/a--b---c for more.", "See https://x.org/a...b-?c for more.", "See https://x.org/a//b/*c for more.",
    "See https://x.org/a(b)[c]#d for more.", "See (https://x.org/a#b) for more.", "See https://x.org/a#b. Next.",
    "https://x.org/#a starts and ends with http://y.org/$b", "One https://x.org/#a, two https://y.org/$b!",
  ]) {
    const { fields } = parseDocument(source, "typst");
    assert.deepEqual(fields.map(field => [field.text, field.value]), [[source, undefined]]);
  }
  assert.equal(shown("See https://x.org..."), "See https://x.org…");
});
test("a URL does not extend its paragraph or close the styles around it", () => {
  assert.equal(shown("See https://x.org/#f(a\nb) end"), "See https://x.org/#f(a|b) end");
  for (const source of ["So _see https://x.org/a_ b_ now", "So #emph[see https://x.org/a_ b] now"]) {
    const { fields } = parseDocument(source, "typst");
    assert.deepEqual(fields.map(field => [field.text, field.marks]), [["So ", []], ["see https://x.org/a_ b", ["em"]], [" now", []]]);
  }
  assert.equal(shown("/ https://x.org/a: def"), "https://x.org/a def");
});
test("a URL in a caption ends at the bracket that closes the caption", () => {
  const caption = '#figure(\n  image("a.png"),\n  caption: [see https://x.org/a#b$c],\n)';
  assert.deepEqual(parseDocument(caption, "typst").fields.map(field => field.text), ["see https://x.org/a#b$c"]);
  assert.equal(edit(caption.replace("$c]", "$c|]"), { kind: "replace", text: "#d" })?.source, caption.replace("$c]", "$c#d]"));
});
test("URLs in calls, raw text and comments keep their owner", () => {
  assert.equal(shown('See #link("https://x.org/a#b")[text] now.'), "See text now.");
  assert.equal(shown('See #link("https://x.org/a#b") now.'), 'See [[#link("https://x.org/a#b")]] now.');
  const raw = "Run `https://x.org/#a` now.";
  assert.equal(shown(raw), "Run https://x.org/#a now.");
  const rawField = parseDocument(raw, "typst").fields.find(field => field.text === "https://x.org/#a");
  assert.deepEqual(rawField.marks, ["code"]);
  const [extent] = rawField.extents;
  assert.equal(raw.slice(extent.from, extent.to), "`https://x.org/#a`");
  assert.equal(shown("Text // see https://x.org/#a"), "Text ");
  assert.equal(shown("Go https://x.org/a#b // note"), "Go https://x.org/a#b ");
  assert.equal(shown("Go https://x.org/a#b /* note */ on"), "Go https://x.org/a#b  on");
});
test("special characters typed in or after a URL stay bare", () => {
  for (const text of ["#", "#x", "$", "_", "*", "@", "@x", "~", "--", "/", "//", "/*", "(", "'", "a...b"]) {
    accepts("See https://x.org/a|b now.", text, `See https://x.org/a${text}b now.`);
  }
  for (const text of ["#", "#x", "$", "_", "*", "@", "~", "--", "/", ".", "?"]) {
    accepts("See https://x.org| now.", text, `See https://x.org${text} now.`);
  }
  accepts("See https://x.org/#a|, or https://y.org/$b", "#", "See https://x.org/#a#, or https://y.org/$b");
});
test("text typed before a URL or ending it is escaped as prose", () => {
  accepts("See |https://x.org/a#b", "x", "See xhttps://x.org/a#b");
  accepts("See |https://x.org/a#b", "#", "See \\#https://x.org/a#b", "See #https://x.org/a#b");
  accepts("See https://x.org/a|b now.", "[", "See https://x.org/a\\[b now.", "See https://x.org/a[b now.");
  accepts("See https://x.org/a| now.", " #", "See https://x.org/a \\# now.", "See https://x.org/a # now.");
  accepts("See a|b now.", "//", "See a\\//b now.", "See a//b now.");
});
test("a URL typed one character at a time, or at once, is native", () => {
  const url = "https://x.org/#ab_c$d";
  let source = "See  now.", caret = 4;
  for (const text of url) {
    const plan = edit(`${source.slice(0, caret)}|${source.slice(caret)}`, { kind: "replace", text });
    assert.equal(plan === null, false, text);
    ({ source, caret } = plan);
  }
  assert.equal(source, `See ${url} now.`);
  assert.equal(shown(source), source);
  accepts("See | now.", url, `See ${url} now.`);
});
test("splitting a URL is refused when its second half would become markup", () => {
  accepts("See https://x.org/a|b now.", " ", "See https://x.org/a b now.");
  accepts("See https://x.org/a|b_c now.", " ", "See https://x.org/a b_c now.");
  for (const rest of ["#b", "b$c", "_b", "*b", "@b", "~b", "b--c", "b//c", "b...c"]) {
    refuses(`See https://x.org/a|${rest} now.`, " ");
    if (rest !== "_b") refuses(`See https://x.org/a|${rest} now.`, "é");
  }
  refuses("See https://x.org/a|#b now.", "x\ny");
  assert.equal(edit("See https://x.org/a|#b now.", { kind: "split" }), null);
  assert.equal(edit("See https://x.org/a|b now.", { kind: "split" })?.source, "See https://x.org/a\n\nb now.");
});
test("an underscore after the end of a URL stays text only inside a word", () => {
  for (const letter of ["é", "𝐀", "कि"]) accepts("See https://x.org/a|_b now.", letter, `See https://x.org/a${letter}_b now.`);
  assert.equal(edit("See https://x.org/a|é|_b now.", { kind: "replace", text: "" })?.source, "See https://x.org/a_b now.");
  for (const other of ["漢", "かな", "한", "e\u0301", "🙂"]) refuses("See https://x.org/a|_b now.", other);
  for (const [source, expected] of [
    ["aé_b_ c 𝐀_b", [["aé_b_ c 𝐀_b", []]]],
    ["这是_强调_文字", [["这是", []], ["强调", ["em"]], ["文字", []]]],
    ["a_强调_b", [["a", []], ["强调", ["em"]], ["b", []]]],
  ]) assert.deepEqual(parseDocument(source, "typst").fields.map(field => [field.text, field.marks]), expected);
});
test("joining the next word to a URL is refused when the word holds markup", () => {
  accepts("See https://x.org| |next", "", "See https://x.orgnext");
  accepts("See https://x.org| |a_b", "", "See https://x.orga_b");
  accepts("See https://x.org| |\\#tag", "", "See https://x.org\\#tag", "See https://x.org#tag");
  for (const rest of ["*b* c", "#f() c", "$y$ c", "@ref c", "~c", "// note", "/* note */ c"]) refuses(`See https://x.org| |${rest}`, "");
});
test("breaking or restoring the scheme keeps the meaning of the rest", () => {
  assert.equal(edit("See http|s|://x.org/a#b", { kind: "replace", text: "" })?.source, "See http://x.org/a#b");
  refuses("See http|://x.org/a", "k");
  accepts("See https:/|/|x.org/a", "", "See https:/x.org/a");
  accepts("See https:/|x.org/a", "/", "See https://x.org/a");
  accepts("See |https://|x.org/a", "", "See x.org/a");
  refuses("See |h|ttps://x.org/a", "");
  refuses("See https:/|/|x.org/a#b", "");
  refuses("See https:/|x.org/a#b", "/");
  refuses("See https://x.org/...|a|", "");
});
test("style marks are refused where the URL would absorb them", () => {
  const strong = { kind: "mark", mark: "strong" };
  assert.equal(edit("See |https://x.org here| now", strong)?.source, "See *https://x.org here* now");
  assert.equal(edit("See |https://x.org| now", strong), null);
  assert.equal(edit("See https://x.org/|abc| now", { kind: "mark", mark: "em" }), null);
});
test("CRLF and neighboring paragraphs keep their bytes", () => {
  accepts("See https://x.org/a|b\r\n\r\nNext $y$ end.\r\n", "#", "See https://x.org/a#b\r\n\r\nNext $y$ end.\r\n", "See https://x.org/a#b|Next [[$y$]] end.");
});
test("Markdown URLs keep the Markdown escapes", () => {
  accepts("See https://x.org/a|b now.", "#", "See https://x.org/a\\#b now.", "See https://x.org/a#b now.", "markdown");
});
