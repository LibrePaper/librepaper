import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";

registerHooks({ resolve(specifier, context, next) {
  if (/^(?:prosemirror-|@codemirror\/)/.test(specifier)) throw new Error(`Native Listing tests imported ${specifier}`);
  return next(specifier, context);
} });
const { parseDocument } = await import("../../web/src/lib/prosemirror-v2/parse.js");
const { planEdit } = await import("../../web/src/lib/prosemirror-v2/model.js");
const { sourceRange } = await import("../../web/src/lib/prosemirror-v2/clipboard.js");

for (const format of ["markdown", "quarto"]) {
  for (const newline of ["\n", "\r\n"]) {
    test(`${format}: Listing caption edits preserve native attributes and protected code ${JSON.stringify(newline)}`, () => {
      const source = ['Before.', '', '<Listing number="7" file-name="sample.rs" caption="A *small* `code` example">', '',
        '```rust', 'let untouched = "kept";', '```', '', '</Listing>', '', 'Following.'].join(newline);
      const snapshot = parseDocument(source, format), listing = snapshot.blocks.find(block => block.role === "listing");
      assert.equal(Boolean(listing), true);
      assert.equal(source.slice(listing.from, listing.to).trimEnd().endsWith("</Listing>"), true);
      assert.equal(snapshot.fields.some(field => field.text.includes("untouched") || field.text.includes("sample.rs")), false);
      const caption = snapshot.fields.find(field => field.text === "small");
      assert.equal(caption?.marks.includes("em"), true);
      const plan = planEdit(snapshot, { kind: "replace", id: caption.id, from: 0, to: 5, text: "clear" });
      const expected = source.replace("*small*", "*clear*");
      assert.equal(plan?.source, expected);
      assert.equal(plan?.changes.length, 1);
      assert.equal(plan.changes[0].expected, "small");
      const fresh = parseDocument(expected, format), updated = fresh.fields.find(field => field.text === "clear");
      assert.equal(planEdit(fresh, { kind: "replace", id: updated.id, from: 5, to: 5, text: "er" })?.source, expected.replace("*clear*", "*clearer*"));
      for (const text of ['"', "<", ">", "&", "\n"]) {
        assert.equal(planEdit(fresh, { kind: "replace", id: updated.id, from: 2, to: 2, text }) === null, true);
      }
      assert.equal(planEdit(fresh, { kind: "split", id: updated.id, from: 2 }) === null, true);
      const following = fresh.fields.find(field => field.text === "Following.");
      const range = sourceRange(fresh, [{ id: updated.id, from: 0, to: updated.text.length }, { id: following.id, from: 0, to: 4 }]);
      assert.equal(range.from, listing.from);
      assert.equal(expected.slice(range.from, range.to).includes('let untouched = "kept";'), true);
      assert.equal(planEdit(fresh, { kind: "replace", id: following.id, from: 9, to: 9, text: "X" })?.source, expected.replace("Following.", "FollowingX."));
    });
  }
}
test("single quoted caption retains quoting and refuses its closing delimiter", () => {
  const source = "<Listing caption='Literal words' id='example'>\n`kept`\n</Listing>";
  const snapshot = parseDocument(source, "markdown"), field = snapshot.fields.find(field => field.text === "Literal words");
  assert.equal(Boolean(field), true);
  assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 8, to: 13, text: "text" })?.source, source.replace("Literal words", "Literal text"));
  assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: 2, to: 2, text: "'" }) === null, true);
});
test("malformed, computed and unknown HTML captions remain protected", () => {
  for (const opening of ['<Listing caption="Broken>', '<Listing caption="One" caption="Two">',
    '<Listing caption="A &amp; B">', '<Unknown caption="Literal words">', '<Listing caption={value}>']) {
    const source = `${opening}\nProtected body.\n</${opening.startsWith("<Unknown") ? "Unknown" : "Listing"}>`;
    assert.equal(parseDocument(source, "markdown").fields.length, 0, opening);
  }
  assert.equal(parseDocument('<Listing caption="Unclosed">\nProtected body.', "markdown").fields.some(field => field.caption), false);
});


test("cross-block copy includes the real Listing owner and clearing a marked caption keeps its quotes", () => {
  const source = 'Before.\n\n<Listing id="original" caption="**Words**">\n```text\nkept\n```\n</Listing>\n\nFollowing.';
  const snapshot = parseDocument(source, "markdown"), field = snapshot.fields.find(item => item.text === "Words");
  const listing = snapshot.blocks.find(block => block.role === "listing");
  assert.equal(listing.extents.length, 1);
  assert.equal(listing.extents[0].from, source.indexOf("<Listing"));
  assert.equal(source.slice(listing.extents[0].from, listing.extents[0].to), '<Listing id="original" caption="**Words**">\n```text\nkept\n```\n</Listing>\n');
  const following = snapshot.fields.find(item => item.text === "Following.");
  const copied = sourceRange(snapshot, [{ id: field.id, from: 2, to: 5 }, { id: following.id, from: 0, to: 4 }]);
  assert.equal(source.slice(copied.from, copied.to), '<Listing id="original" caption="**Words**">\n```text\nkept\n```\n</Listing>\n\nFoll');
  const cleared = planEdit(snapshot, { kind: "replace", id: field.id, from: 0, to: 5, text: "" });
  assert.equal(cleared?.source, source.replace('caption="**Words**"', 'caption=""'));
  assert.equal(cleared.changes[0].expected, "**Words**");
  const fresh = parseDocument(cleared.source, "markdown"), empty = fresh.fields.find(item => item.caption && item.text === "");
  assert.equal(Boolean(empty), true);
  assert.equal(planEdit(fresh, { kind: "replace", id: empty.id, from: 0, to: 0, text: "Refilled" })?.source,
    source.replace('caption="**Words**"', 'caption="Refilled"'));
});
