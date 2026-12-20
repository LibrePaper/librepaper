// The project search's matcher, its result shape and its replacement edits.
//
// The panel shows what searchProject returns and applies what replacementsFor
// returns, so these assertions pin the offsets and the context strings the
// editor and the list both depend on.
import assert from "node:assert/strict";
import { applySearchReplacements, compileQuery, readSearchReplacementText, replacementsFor, searchProject, searchRangesInCurrentText, snapshotSearchReplacements } from "../../src/lib/project-search.js";

const file = (id, path, text) => ({ id, path, text });
const one = (text, options) => searchProject([file("f", "f.tex", text)], options).groups[0]?.matches ?? [];

// Applies edits sorted by `from` descending, as the panel does.
function applyEdits(text, edits) {
  let out = text;
  for (const e of edits) out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  return out;
}

/* ------------------------------------------------------------- the matcher */

// Regex metacharacters in a plain query are literal.
{
  const text = "cost is $5.00 (approx) and 5x00";
  const matches = one(text, { query: "$5.00 (approx)" });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].from, 8);
  assert.equal(matches[0].to, 22);
  assert.equal(matches[0].text, "$5.00 (approx)");
  assert.equal(one(text, { query: "5.00" }).length, 1, "the dot is not a wildcard");
}

// Case: insensitive by default, sensitive on request.
{
  const text = "foo Foo FOO";
  assert.equal(one(text, { query: "foo" }).length, 3);
  const exact = one(text, { query: "Foo", caseSensitive: true });
  assert.equal(exact.length, 1);
  assert.equal(exact[0].from, 4);
}

// Whole word: a match inside a longer word is skipped, a word before an
// apostrophe still counts.
{
  const text = "cat concatenate cat's cat";
  const froms = one(text, { query: "cat", wholeWord: true }).map((m) => m.from);
  assert.deepEqual(froms, [0, 16, 22]);
}

// Regex mode with groups.
{
  const matches = one("10-20 and 3-4", { query: "(\\d+)-(\\d+)", regex: true });
  assert.deepEqual(matches.map((m) => m.text), ["10-20", "3-4"]);
}

// An invalid regex is reported, never thrown.
{
  assert.deepEqual(compileQuery({ query: "a(", regex: true }), { re: null, error: "invalid" });
  const result = searchProject([file("f", "f.tex", "a(")], { query: "a(", regex: true });
  assert.deepEqual(result, { groups: [], total: 0, capped: false, error: "invalid" });
  // Whole word must not turn a broken pattern into a valid one.
  assert.equal(compileQuery({ query: "a)(", regex: true, wholeWord: true }).error, "invalid");
}

// An empty query matches nothing and is not an error.
assert.deepEqual(compileQuery({ query: "" }), { re: null, error: "" });

// Whole word follows Unicode letters, not ASCII.
{
  assert.equal(one("un café noir", { query: "café", wholeWord: true }).length, 1);
  assert.equal(one("cafés", { query: "café", wholeWord: true }).length, 0);
}

// A pattern valid only without `u` still compiles, with whole word on.
{
  const matches = one("a-b", { query: "a\\-b", regex: true, wholeWord: true });
  assert.deepEqual(matches.map((m) => m.text), ["a-b"]);
}

// A pattern invalid both with and without `u` is reported.
assert.deepEqual(compileQuery({ query: "(", regex: true }), { re: null, error: "invalid" });

// Under `u`, a match is a whole code point, and offsets are UTF-16.
{
  const matches = one("😀x\n😀y", { query: "^.", regex: true });
  assert.deepEqual(matches.map((m) => m.text), ["😀", "😀"]);
  assert.deepEqual(matches.map((m) => m.from), [0, 4]);
  assert.ok(matches.every((m) => m.text.length === 2));
}

// Zero-length matches step past whole code points and terminate.
assert.equal(one("😀x", { query: "(?=x)", regex: true }).length, 0);

// Zero-length matches terminate and are not reported.
{
  const matches = one("baab", { query: "a*", regex: true });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].from, 1);
  assert.equal(matches[0].to, 3);
  assert.equal(one("x\ny", { query: "^", regex: true }).length, 0);
}

// Line and column are 1-based and counted across several lines.
{
  const text = "alpha\nbeta gamma\n  delta gamma";
  const [first, second] = one(text, { query: "gamma" });
  assert.equal(first.line, 2);
  assert.equal(first.column, 6);
  assert.equal(second.line, 3);
  assert.equal(second.column, 9);
}

// Context: 40 characters before, 80 after, with "…" where it was cut.
{
  const text = "x".repeat(50) + "TARGET" + "y".repeat(100);
  const [m] = one(text, { query: "TARGET" });
  assert.equal(m.before, "…" + "x".repeat(40));
  assert.equal(m.after, "y".repeat(80) + "…");
  assert.equal(m.text, "TARGET");
}

// The matched text is cut to 200 characters.
{
  const text = "a".repeat(250);
  const [m] = one(text, { query: "a".repeat(250) });
  assert.equal(m.text, "a".repeat(200) + "…");
}

// A match that spans lines shows only up to the first newline.
{
  const [m] = one("one two\nthree four", { query: "two\nthree" });
  assert.equal(m.text, "two…");
  assert.equal(m.line, 1);
  assert.equal(m.column, 5);
  assert.ok(!m.before.includes("\n") && !m.after.includes("\n"));
}

// Grouping: files with matches only, sorted by path with numeric order.
{
  const files = [
    file("10", "ch10.tex", "hit"),
    file("2", "ch2.tex", "hit hit"),
    file("n", "notes.md", "none"),
  ];
  const result = searchProject(files, { query: "hit" });
  assert.deepEqual(result.groups.map((g) => g.path), ["ch2.tex", "ch10.tex"]);
  assert.deepEqual(result.groups.map((g) => g.id), ["2", "10"]);
  assert.deepEqual(result.groups.map((g) => g.matches.length), [2, 1]);
  assert.equal(result.total, 3);
  assert.equal(result.capped, false);
  assert.equal(result.error, "");
}

// The cap: stops at the limit and says whether more existed.
{
  const five = searchProject([file("f", "f.tex", "a a a a a")], { query: "a" }, { limit: 3 });
  assert.equal(five.total, 3);
  assert.equal(five.capped, true);
  assert.equal(five.groups[0].matches.length, 3);

  const three = searchProject([file("f", "f.tex", "a a a")], { query: "a" }, { limit: 3 });
  assert.equal(three.total, 3);
  assert.equal(three.capped, false);

  const across = searchProject(
    [file("1", "a.tex", "a a"), file("2", "b.tex", "a a")],
    { query: "a" },
    { limit: 3 },
  );
  assert.equal(across.total, 3);
  assert.equal(across.capped, true);
}

// A pattern valid only without `u` never reports a match that splits a
// surrogate pair: `\-.` on "-😀" would end inside the emoji.
{
  const matches = one("-😀 -a", { query: "\\-.", regex: true });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].from, 4);
  assert.equal(matches[0].text, "-a");
}

// Whole word follows combining marks: the base letters of a decomposed "café"
// are not a whole word.
{
  const matches = one("café cafe", { query: "cafe", wholeWord: true });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].from, 6);
}

/* ------------------------------------------------------------ replacements */

// Literal replacement: `$` in the replacement is not special.
{
  const text = "foo bar foo";
  const options = { query: "foo" };
  const matches = searchProject([file("f", "f.tex", text)], options).groups[0].matches;
  const edits = replacementsFor(text, matches, "$1 & x", options);
  assert.deepEqual(edits, [
    { from: 8, to: 11, insert: "$1 & x" },
    { from: 0, to: 3, insert: "$1 & x" },
  ]);
  assert.equal(applyEdits(text, edits), "$1 & x bar $1 & x");
}

// Regex replacement with $1 and $2, edits in descending order.
{
  const text = "10-20 and 3-4";
  const options = { query: "(\\d+)-(\\d+)", regex: true };
  const matches = searchProject([file("f", "f.tex", text)], options).groups[0].matches;
  const edits = replacementsFor(text, matches, "$2-$1", options);
  assert.deepEqual(edits, [
    { from: 10, to: 13, insert: "4-3" },
    { from: 0, to: 5, insert: "20-10" },
  ]);
  assert.equal(applyEdits(text, edits), "20-10 and 4-3");
}

// Unmatched groups expand to the empty string.
{
  const text = "b";
  const options = { query: "(a)|(b)", regex: true };
  const matches = searchProject([file("f", "f.tex", text)], options).groups[0].matches;
  assert.equal(applyEdits(text, replacementsFor(text, matches, "[$1$2]", options)), "[b]");
}

// Named groups.
{
  const text = "2024-05";
  const options = { query: "(?<y>\\d{4})-(?<m>\\d{2})", regex: true };
  const matches = searchProject([file("f", "f.tex", text)], options).groups[0].matches;
  assert.equal(applyEdits(text, replacementsFor(text, matches, "$<m>/$<y>", options)), "05/2024");
}

// $$ is a dollar sign and $& is the whole match.
{
  const text = "cost 5";
  const options = { query: "\\d", regex: true };
  const matches = searchProject([file("f", "f.tex", text)], options).groups[0].matches;
  assert.equal(applyEdits(text, replacementsFor(text, matches, "$$$&", options)), "cost $5");
  assert.equal(applyEdits(text, replacementsFor(text, matches, "$&$&", options)), "cost 55");
}

// Lookahead: the bar after the match is part of the test, but not replaced.
{
  const text = "foo bar foo baz";
  const options = { query: "foo(?= bar)", regex: true };
  const matches = searchProject([file("f", "f.tex", text)], options).groups[0].matches;
  const edits = replacementsFor(text, matches, "qux", options);
  assert.deepEqual(edits, [{ from: 0, to: 3, insert: "qux" }]);
  assert.equal(applyEdits(text, edits), "qux bar foo baz");
}

// $` is the text before the match and $' the text after it.
{
  const text = "ab-cd";
  const options = { query: "-", regex: true };
  const matches = searchProject([file("f", "f.tex", text)], options).groups[0].matches;
  assert.equal(applyEdits(text, replacementsFor(text, matches, "[$`|$']", options)), "ab[ab|cd]cd");
}

// A match whose text changed since the search is skipped.
{
  const options = { query: "foo" };
  const matches = searchProject([file("f", "f.tex", "foo bar foo")], options).groups[0].matches;
  const edits = replacementsFor("foo bar fox", matches, "X", options);
  assert.deepEqual(edits, [{ from: 0, to: 3, insert: "X" }]);
}

// Without named groups, `$<` is literal and the tokens after it still expand.
{
  const text = "foo";
  const options = { query: "foo", regex: true };
  const matches = searchProject([file("f", "f.tex", text)], options).groups[0].matches;
  assert.equal(applyEdits(text, replacementsFor(text, matches, "$<$&>", options)), "$<foo>");
}

// With named groups, `$<name>` is still a token.
{
  const text = "foo";
  const options = { query: "(?<w>o+)", regex: true };
  const matches = searchProject([file("f", "f.tex", text)], options).groups[0].matches;
  assert.equal(applyEdits(text, replacementsFor(text, matches, "[$<w>]", options)), "f[oo]");
}

const replaceA = { query: "a" };
const replacementScope = (...ids) => snapshotSearchReplacements(
  ids.map((id) => file(id, id + ".tex", "a")),
  replaceA,
);

// A missing later target prevents any earlier writes.
{
  const targets = replacementScope("first", "second", "third");
  const result = applySearchReplacements(targets, replaceA, "b",
    (id) => id === "second" ? undefined : "a",
    () => assert.fail("Must validate every target before writing"),
  );
  assert.equal(result, "refused");

  // An editor refusal still stops the batch and retains earlier writes.
  const attempted = [];
  const partial = applySearchReplacements(targets, replaceA, "b", () => "a", (id, edits) => {
    assert.deepEqual(edits, [{ from: 0, to: 1, insert: "b" }]);
    attempted.push(id);
    return { accepted: id !== "second", committed: id !== "second" };
  });
  assert.equal(partial, "partial");
  assert.deepEqual(attempted, ["first", "second"]);
}

// A synchronous listener can change a later target after preflight.
{
  const targets = replacementScope("first", "second");
  const texts = { first: "a", second: "a" };
  const attempted = [];
  const result = applySearchReplacements(targets, replaceA, "b", (id) => texts[id], (id) => {
    attempted.push(id);
    texts.second = "newer text";
    return { accepted: true, committed: true };
  });
  assert.equal(result, "partial");
  assert.deepEqual(attempted, ["first"]);
}

// A recreated file with identical text still invalidates the replacement.
{
  const targets = replacementScope("file");
  const session = { pathOf: () => "file.md", textOf: () => ({ id: "new", toString: () => "a" }) };
  const read = (id) => readSearchReplacementText(session, id, "original");
  assert.equal(applySearchReplacements(
    targets, replaceA, "b", read, () => assert.fail("File identity changed"),
  ), "refused");
  assert.equal(applySearchReplacements(
    targets, replaceA, "b", () => "a", () => ({ accepted: false, committed: true }),
  ), "partial");
}

// Opening the editor may heal CRLF in the same container. Map the ranges to healed
// text and keep the original scope even if another file gains a match.
{
  const options = { query: "needle" };
  const targets = snapshotSearchReplacements([
    file("file", "file.tex", "head\r\nneedle"),
    file("other", "other.tex", "unmatched"),
  ], options);
  const texts = { file: "head\nneedle", other: "needle" };
  const result = applySearchReplacements(targets, options, "new", (id) => texts[id], (id, edits) => {
    texts[id] = applyEdits(texts[id], edits);
    return { accepted: true, committed: true };
  });
  assert.equal(result, "applied");
  assert.deepEqual(texts, { file: "head\nnew", other: "needle" });
}

// A peer edit to a previously matched file refuses the whole batch, even
// if the original match remains at the same offset.
{
  const targets = replacementScope("first", "second");
  const texts = { first: "a", second: "a peer edit" };
  assert.equal(applySearchReplacements(
    targets, replaceA, "b", (id) => texts[id],
    () => assert.fail("A changed target prevents all writes"),
  ), "refused");
}

// A regexp can change its match count when CRLF becomes LF.
{
  const options = { query: "\r?\n|a(?=\r)", regex: true };
  const targets = snapshotSearchReplacements([file("file", "file.tex", "a\r\n")], options);
  assert.equal(applySearchReplacements(
    targets, options, "b", () => "a\n",
    () => assert.fail("Normalization changed the number of matches"),
  ), "refused");
}

// CRLF normalization can move a regexp match while keeping the same count.
{
  const options = { query: "a(?=\r)|(?<=a\n)b", regex: true };
  const targets = snapshotSearchReplacements([file("file", "file.tex", "a\r\nb")], options);
  assert.equal(applySearchReplacements(
    targets, options, "X", () => "a\nb",
    () => assert.fail("Normalization changed which text matched"),
  ), "refused");
}

// Replace only the visible subset of a row, even when normalization shifts
// its offsets and the same row contains undisplayed matches.
{
  const options = { query: "needle" };
  const original = "head\r\nneedle needle\r\nnext needle";
  const text = "head\nneedle needle\nnext needle";
  const [target] = snapshotSearchReplacements([file("file", "file.tex", original)], options);
  target.matches = target.matches.slice(0, 1);
  const result = applySearchReplacements([target], options, "new", () => text, (_id, edits) => {
    assert.equal(applyEdits(text, edits), "head\nnew needle\nnext needle");
    return { accepted: true, committed: true };
  });
  assert.equal(result, "applied");

  const from = original.lastIndexOf("needle");
  const [range] = searchRangesInCurrentText(original, text, [{ from, to: from + "needle".length }]);
  assert.equal(text.slice(range.from, range.to), "needle");
  assert.equal(searchRangesInCurrentText(original, text + " peer edit", [{ from: 6, to: 12 }]), null);
}
