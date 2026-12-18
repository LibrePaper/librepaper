import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planReplaceRange } from "../../web/src/lib/prosemirror-v2/replace-range.js";
import { loadOrgSyntaxForTests } from "../../web/tests/helpers/org-syntax.mjs";

function field(snapshot, text) {
  const result = snapshot.fields.find(item => item.text === text);
  assert.ok(result, `missing field ${text}`);
  return result;
}
function plan(snapshot, text, from = 0, to = text.length, extra = {}) {
  const item = field(snapshot, text);
  return planReplaceRange(snapshot, { pieces: [{ id: item.id, from, to }], from: item.from + from, to: item.from + to, text, ...extra });
}
function apply(snapshot, result) {
  assert.ok(result && Array.isArray(result.changes));
  let source = snapshot.source;
  for (const change of [...result.changes].reverse()) {
    assert.equal(source.slice(change.from, change.to), change.expected);
    source = source.slice(0, change.from) + change.insert + source.slice(change.to);
  }
  assert.equal(source, result.source);
  return source;
}

const formats = ["latex", "typst", "markdown", "quarto", "org"];
for (const format of formats) test(`${format}: mixed selection replacement preserves marked remainder`, async () => {
  if (format === "org") await loadOrgSyntaxForTests();
  const marked = format === "latex" ? String.raw`\emph{old words}`
    : format === "typst" ? "_old words_"
      : format === "org" ? "/old words/" : "*old words*";
  const source = `Before ${marked} after.`;
  const snapshot = parseDocument(source, format);
  const before = field(snapshot, "Before "), old = field(snapshot, "old words");
  const result = planReplaceRange(snapshot, { pieces: [
    { id: before.id, from: 0, to: 7 }, { id: old.id, from: 0, to: 3 },
  ], from: before.from, to: old.from + 3, text: "Fresh" });
  const updated = apply(snapshot, result);
  assert.equal(parseDocument(updated, format).fields.map(item => item.text).join(""), "Fresh words after.");
  const words = field(parseDocument(updated, format), "words");
  assert.ok(words.marks.includes("em"));
});

test("cross-paragraph deletion preserves outside words and marks", () => {
  const snapshot = parseDocument("**Keep** alpha\n\nbeta *stay* end", "markdown");
  const a = field(snapshot, " alpha"), b = field(snapshot, "beta ");
  const result = planReplaceRange(snapshot, { pieces: [{ id: a.id, from: 3, to: 6 }, { id: b.id, from: 0, to: 2 }], from: a.from + 3, to: b.from + 2, text: "" });
  const updated = apply(snapshot, result);
  const parsed = parseDocument(updated, "markdown");
  assert.equal(updated, "**Keep** alta *stay* end");
  assert.ok(parsed.fields.some(item => item.text === "Keep" && item.marks.includes("strong")));
  assert.ok(parsed.fields.some(item => item.text === "stay" && item.marks.includes("em")));
});

test("replacement refuses a range crossing a hidden comment", () => {
  const snapshot = parseDocument("Before <!-- secret --> after", "markdown");
  const before = field(snapshot, "Before "), after = field(snapshot, " after");
  assert.equal(planReplaceRange(snapshot, { pieces: [{ id: before.id, from: 0, to: 7 }, { id: after.id, from: 0, to: 6 }], from: before.from, to: after.from + 6, text: "changed" }), null);
});
