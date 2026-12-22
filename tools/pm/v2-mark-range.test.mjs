import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planMarkRange, markState } from "../../web/src/lib/compiler-visual/source/mark-range.js";
import { loadOrgSyntaxForTests } from "../../web/tests/helpers/org-syntax.mjs";

const get = (snapshot, text) => snapshot.fields.find(field => field.text === text);
function range(snapshot, fields) {
  return fields.map(({ text, from = 0, to }) => {
    const field = get(snapshot, text);
    assert.ok(field, `missing field ${text}`);
    return { id: field.id, from, to: to ?? field.text.length };
  });
}
function apply(snapshot, result) {
  assert.ok(result && Array.isArray(result.changes));
  assert.equal(typeof result.source, "string");
  assert.ok(Number.isInteger(result.caret));
  let source = snapshot.source;
  for (const change of [...result.changes].reverse()) {
    assert.equal(source.slice(change.from, change.to), change.expected);
    source = source.slice(0, change.from) + change.insert + source.slice(change.to);
  }
  assert.equal(source, result.source);
  return result.source;
}

test("partial italic removal leaves the rest of a marked run intact", () => {
  const snapshot = parseDocument("Before *italic words* after.", "markdown");
  const pieces = range(snapshot, [{ text: "italic words", from: 0, to: 6 }]);
  assert.equal(apply(snapshot, planMarkRange(snapshot, pieces, "em")), "Before italic *words* after.");
});

test("mixed selection toggles the mark on across fields", () => {
  const snapshot = parseDocument("*First*\n\nSecond", "markdown");
  const pieces = range(snapshot, [{ text: "First" }, { text: "Second" }]);
  const state = markState(snapshot, pieces);
  assert.equal(state.activeMarks.includes("em"), false);
  assert.ok(state.mixedMarks.includes("em"));
  assert.equal(apply(snapshot, planMarkRange(snapshot, pieces, "em")), "*First*\n\n*Second*");
});

test("whitespace at the selection edges stays outside wrappers", () => {
  const snapshot = parseDocument("A words here.", "markdown");
  const pieces = range(snapshot, [{ text: "A words here.", from: 1, to: 8 }]);
  assert.equal(apply(snapshot, planMarkRange(snapshot, pieces, "strong")), "A **words** here.");
});

test("paragraph selections preserve paragraph boundaries", () => {
  const snapshot = parseDocument("Alpha\n\nbeta", "markdown");
  const pieces = range(snapshot, [{ text: "Alpha" }, { text: "beta" }]);
  assert.equal(apply(snapshot, planMarkRange(snapshot, pieces, "strong")), "**Alpha**\n\n**beta**");
});

test("superscript and subscript stay mutually exclusive", () => {
  const snapshot = parseDocument("H^2^O", "markdown");
  const pieces = range(snapshot, [{ text: "2" }]);
  assert.equal(apply(snapshot, planMarkRange(snapshot, pieces, "subscript")), "H~2~O");
});

test("code spans are preserved when applying a text mark", () => {
  const snapshot = parseDocument("Before `code` after", "markdown");
  const pieces = range(snapshot, [{ text: "code" }]);
  assert.equal(planMarkRange(snapshot, pieces, "em"), null);
});

test("Org supports its native text styles", async () => {
  await loadOrgSyntaxForTests();
  const snapshot = parseDocument("Before /words/ after", "org");
  const pieces = range(snapshot, [{ text: "words" }]);
  assert.ok(markState(snapshot, pieces).activeMarks.includes("em"));
  const source = apply(snapshot, planMarkRange(snapshot, pieces, "strong"));
  const marked = parseDocument(source, "org").fields.find(field => field.text === "words");
  assert.ok(marked.marks.includes("strong"));
  assert.ok(marked.marks.includes("em"));
});

function visibleRange(snapshot, phrase) {
  const visible = snapshot.fields.map(field => field.text).join("");
  const start = visible.indexOf(phrase);
  assert.notEqual(start, -1, `missing phrase ${phrase}`);
  let position = 0;
  const pieces = [];
  for (const field of snapshot.fields) {
    const from = Math.max(start - position, 0);
    const to = Math.min(start + phrase.length - position, field.text.length);
    if (from < to) pieces.push({ id: field.id, from, to });
    position += field.text.length;
  }
  return pieces;
}

function toggle(snapshot, phrase, mark) {
  const source = apply(snapshot, planMarkRange(snapshot, visibleRange(snapshot, phrase), mark));
  return parseDocument(source, snapshot.format);
}

function wordMarks(snapshot, expected) {
  for (const [word, marks] of Object.entries(expected)) {
    for (const { id } of visibleRange(snapshot, word)) {
      const field = snapshot.fields.find(field => field.id === id);
      assert.deepEqual([...field.marks].sort(), [...marks].sort(), word);
    }
  }
}

for (const [format, italicized] of [
  ["latex", String.raw`\emph{The quick brown fox}`],
  ["typst", "_The quick brown fox_"],
  ["markdown", "*The quick brown fox*"],
  ["quarto", "*The quick brown fox*"],
  ["org", "/The quick brown fox/"],
]) {
  test(`${format}: remove italic from the middle of an italic phrase`, async () => {
    if (format === "org") await loadOrgSyntaxForTests();
    const snapshot = parseDocument(`Before ${italicized} after.`, format);
    const updated = toggle(snapshot, "quick brown", "em");
    wordMarks(updated, { Before: [], The: ["em"], quick: [], brown: [], fox: ["em"], after: [] });
  });

  test(`${format}: bold an overlapping phrase, then remove italic independently`, async () => {
    if (format === "org") await loadOrgSyntaxForTests();
    const snapshot = parseDocument("Before The quick brown fox after.", format);
    const italic = toggle(snapshot, "The quick brown", "em");
    const overlap = toggle(italic, "brown fox", "strong");
    wordMarks(overlap, { Before: [], The: ["em"], quick: ["em"], brown: ["em", "strong"], fox: ["strong"], after: [] });
    const updated = toggle(overlap, "quick brown", "em");
    wordMarks(updated, { Before: [], The: ["em"], quick: [], brown: ["strong"], fox: ["strong"], after: [] });
  });
}

test("a mixed prose and inline code selection styles only prose", () => {
  const snapshot = parseDocument("Untouched before `code` after untouched.", "markdown");
  const marked = toggle(snapshot, "before code after", "strong");
  wordMarks(marked, { Untouched: [], before: ["strong"], code: ["code"], after: ["strong"], untouched: [] });
  assert.ok(marked.source.includes("`code`"));
});
