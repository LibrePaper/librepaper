import "./v2-native-core.mjs";
import assert from "node:assert/strict";
import test from "node:test";
const { parseDocument } = await import("../../web/src/lib/compiler-visual/source/parse.js");
const { planCitation } = await import("../../web/src/lib/compiler-visual/source/citations.js");
const { planEdit } = await import("../../web/src/lib/compiler-visual/source/model.js");

for (const [format, syntax] of [["latex", "\\cite{smith2020}"], ["typst", "#cite(<smith2020>)"], ["markdown", "[@smith2020]"], ["quarto", "[@smith2020]"]]) {
  test(`${format}: exact citation insertion and following edit`, () => {
    const source = "Body prose.\n\nFollowing prose.", snapshot = parseDocument(source, format);
    const plan = planCitation(snapshot, { anchor: 2, head: 2 }, "smith2020");
    assert.deepEqual(plan.changes, [{ from: 2, to: 2, expected: "", insert: syntax }]);
    assert.equal(plan.source, `Bo${syntax}dy prose.\n\nFollowing prose.`);
    assert.equal(plan.caret, 2 + syntax.length);
    const next = parseDocument(plan.source, format), field = next.fields.find(field => field.text.includes("Following"));
    assert.equal(planEdit(next, { kind: "replace", id: field.id, from: 9, to: 9, text: "X" })?.source,
      `Bo${syntax}dy prose.\n\nFollowingX prose.`);
    for (const key of ["bad key", "key}", "key\nnext", ""]) assert.equal(planCitation(snapshot, { anchor: 2, head: 2 }, key), null);
    assert.equal(planCitation(snapshot, { anchor: 2, head: 3 }, "smith2020"), null);
    assert.equal(planCitation(snapshot, { anchor: 2, head: 2 }, "smith2020", "Changed"), null);
    assert.equal(planCitation({ ...snapshot, source: source.replace("Body", "Gone") }, { anchor: 2, head: 2 }, "smith2020"), null);
  });
  test(`${format}: unsupported source and grapheme interiors refuse citation insertion`, () => {
    const source = "A e\u0301 👩‍🔬 end.", snapshot = parseDocument(source, format);
    for (const at of [3, source.indexOf("👩") + 1, source.indexOf("👩") + 2]) assert.equal(planCitation(snapshot, { anchor: at, head: at }, "smith2020"), null);
    const math = parseDocument("Before $x^2$ after.", format);
    assert.equal(planCitation(math, { anchor: 9, head: 9 }, "smith2020"), null);
  });
}
test("metadata scalar citation insertion stays unsupported", () => {
  const snapshot = parseDocument('---\ntitle: "Body"\n---\n\nFollowing.', "quarto"), at = snapshot.source.indexOf("Body") + 2;
  assert.equal(planCitation(snapshot, { anchor: at, head: at }, "smith2020"), null);
});

test("LaTeX title and Typst template metadata refuse native citations", () => {
  for (const [format, source] of [["latex", String.raw`\title{Body}`], ["typst", "#show: paper.with(title: [Body])"]]) {
    const snapshot = parseDocument(source, format), at = source.indexOf("Body") + 2;
    assert.equal(planCitation(snapshot, { anchor: at, head: at }, "smith2020"), null);
  }
});

for (const format of ["markdown", "quarto"]) {
  test(`${format}: bare citations retain both native seams`, () => {
    const edit = (source, from, to, text) => {
      const snapshot = parseDocument(source, format), field = snapshot.fields.find(item => item.from <= from && item.to >= to);
      assert.equal(Boolean(field), true, `literal owner for ${JSON.stringify([source, from, to])}`);
      return planEdit(snapshot, { kind: "replace", id: field.id, from: from - field.from, to: to - field.from, text });
    };
    for (const [source, citation] of [["Read @smith now.", "@smith"], ["See @sec-one.", "@sec-one"]]) {
      const start = source.indexOf(citation), end = start + citation.length;
      for (const [from, to, text] of [[start - 1, start, ""], [start - 1, start, "X"], [start, start, "X"], [end, end, "X"]]) {
        assert.equal(edit(source, from, to, text), null,
          `refuse citation absorption ${JSON.stringify([citation, from, to, text])}`);
      }
      if (source[end] === " ") assert.equal(edit(source, end, end + 1, ""), null, "do not extend a citation into the following word");
      for (const [from, to, text] of [[start - 1, start, ","], [start, start, "("], [0, start, "R "]]) {
        const expected = source.slice(0, from) + text + source.slice(to), plan = edit(source, from, to, text);
        assert.equal(plan?.source, expected, "punctuation and a retained space keep the citation protected");
        assert.deepEqual(plan?.changes, [{ from, to, expected: source.slice(from, to), insert: text }]);
        const fresh = parseDocument(expected, format);
        assert.equal(fresh.fields.some(field => field.text.includes(citation)), false, "citation is still protected after reparse");
      }
    }
    const email = "Mail jane@example.org for details.", at = email.indexOf("@");
    assert.equal(edit(email, at, at, "X")?.source, "Mail janeX@example.org for details.");
    const name = email.indexOf("jane");
    assert.equal(edit(email, name, name + 4, "jo")?.source, "Mail jo@example.org for details.");
  });
}

for (const format of ["markdown", "quarto"]) {
  const objects = blocks => blocks.flatMap(block => [
    ...(block.inline || []).filter(item => item.kind === "opaque").map(item => item.text),
    ...objects(block.children || []),
  ]);
  test(`${format}: Unicode bare citation keys stay whole through nearby edits`, () => {
    for (const key of ["Müller2020", "张2020", "𐐀smith3", "smith漢"]) {
      const citation = "@" + key, source = `Read ${citation} now.`, snapshot = parseDocument(source, format);
      assert.deepEqual(objects(snapshot.blocks), [citation], `whole UTF16 key ${key}`);
      assert.equal(snapshot.fields.some(field => field.text.includes(key)), false);
      const start = source.indexOf("@"), end = start + citation.length;
      for (const text of ["é", "𐐀"]) for (const at of [start, end]) {
        const field = snapshot.fields.find(field => field.from <= at && field.to >= at);
        assert.ok(field, `${key}: literal seam owner at ${at}`);
        assert.equal(planEdit(snapshot, { kind: "replace", id: field.id, from: at - field.from, to: at - field.from, text }), null,
          `${key}: ${text} cannot absorb a citation seam`);
      }
      const first = snapshot.fields.find(field => field.text.startsWith("Read"));
      assert.ok(first);
      const plan = planEdit(snapshot, { kind: "replace", id: first.id, from: 0, to: 4, text: "See" });
      assert.ok(plan);
      assert.deepEqual(plan.changes, [{ from: 0, to: 4, expected: "Read", insert: "See" }]);
      assert.equal(plan.source, `See ${citation} now.`);
      const fresh = parseDocument(plan.source, format), after = fresh.fields.find(field => field.text.includes("now"));
      assert.deepEqual(objects(fresh.blocks), [citation]);
      assert.ok(after);
      const at = after.text.indexOf("now"), next = planEdit(fresh, { kind: "replace", id: after.id, from: at, to: at + 3, text: "later" });
      assert.equal(next?.source, `See ${citation} later.`);
      assert.deepEqual(objects(parseDocument(next.source, format).blocks), [citation]);
    }
  });
  test(`${format}: Unicode letters immediately before at-sign keep ordinary text literal`, () => {
    for (const text of ["é@smith", "𐐀@smith"]) {
      const source = `Read ${text} now.`, snapshot = parseDocument(source, format);
      assert.deepEqual(objects(snapshot.blocks), []);
      assert.equal(snapshot.fields.map(field => field.value ?? field.text).join(""), source);
      const at = source.indexOf("@"), field = snapshot.fields.find(field => field.from <= at && field.to >= at);
      assert.ok(field);
      const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: at - field.from, to: at - field.from, text: "X" });
      assert.equal(plan?.source, source.replace("@", "X@"));
      assert.deepEqual(objects(parseDocument(plan.source, format).blocks), []);
    }
  });
}
