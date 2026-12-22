import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";
for (const format of ["latex", "typst", "markdown", "quarto"]) for (const nl of ["\n", "\r\n"]) {
  test(`${format}: backward and forward joins remove only soft-wrap EOL (${nl.length})`, () => {
    const source = `Alpha${nl}beta.${nl}${nl}Following.`, parsed = parseDocument(source, format);
    const first = parsed.fields.find(field => field.text === "Alpha"), second = parsed.fields.find(field => field.text === "beta.");
    assert.ok(first); assert.ok(second);
    for (const op of [{ kind: "join", id: second.id }, { kind: "join", id: first.id, from: first.text.length, side: "next" }]) {
      const plan = planEdit(parsed, op);
      assert.equal(plan?.source, source.replace(nl, ""));
      assert.deepEqual(plan.changes, [{ from: 5, to: 5 + nl.length, expected: nl, insert: "" }]);
      assert.equal(plan.caret, 5);
      const fresh = parseDocument(plan.source, format), word = fresh.fields.find(field => field.text === "Alphabeta.");
      assert.ok(word);
      assert.equal(planEdit(fresh, { kind: "replace", id: word.id, from: 5, to: 5, text: "X" })?.source, plan.source.replace("Alphabeta", "AlphaXbeta"));
    }
  });
}
test("forward joins never cross structural siblings", () => {
  for (const [format, source] of [["markdown", "Alpha\n# Heading"], ["markdown", "Alpha\n- Item"], ["typst", "Alpha\n#unknown[body]"], ["latex", "Alpha\n\\section{Heading}"]]) {
    const parsed = parseDocument(source, format), first = parsed.fields.find(field => field.text === "Alpha");
    assert.ok(first);
    assert.equal(planEdit(parsed, { kind: "join", side: "next", id: first.id, from: first.text.length }), null);
  }
});
test("hard breaks, hidden comments and syntax-sensitive seams refuse", () => {
  for (const [format, source] of [["markdown", "Alpha  \nbeta."], ["markdown", "Alpha\\\nbeta."], ["latex", "Alpha\\\\\nbeta."],
    ["typst", "Alpha\\\nbeta."], ["markdown", "Alpha <!-- hidden -->\nbeta."], ["latex", "Alpha % hidden\nbeta."],
    ["markdown", "a *left\nright* tail"], ["markdown", "1.\n text"], ["typst", "a/\n/b"], ["markdown", "a<\nspan>tail"]]) {
    const parsed = parseDocument(source, format), first = parsed.fields.find(field => field.kind === "prose");
    assert.ok(first);
    assert.equal(planEdit(parsed, { kind: "join", side: "next", id: first.id, from: first.text.length }), null, format + ": " + source);
  }
});

const bold = { latex: word => `\\textbf{${word}}`, typst: word => `*${word}*`, markdown: word => `**${word}**`, quarto: word => `**${word}**` };
for (const format of Object.keys(bold)) for (const nl of ["\n", "\r\n"]) {
  for (const [left, right] of [
    [`${bold[format]("Bold")} Alpha`, "beta $x$."],
    ["$y$ Alpha", `beta ${bold[format]("Bold")}.`],
    [`${bold[format]("Bold")} $y$ Alpha`, `beta $x$ ${bold[format]("More")}.`],
  ]) test(`${format}: unrelated marks/math retain their bytes at a plain soft seam (${nl.length}, ${left})`, () => {
    const source = `${left}${nl}${right}${nl}${nl}Following.`, parsed = parseDocument(source, format);
    const first = parsed.fields.find(field => field.text.endsWith("Alpha")), second = parsed.fields.find(field => field.text.startsWith("beta"));
    assert.ok(first); assert.ok(second);
    assert.equal(first.extents.length, 0);
    assert.equal(second.extents.length, 0);
    const at = source.indexOf(nl);
    for (const op of [{ kind: "join", id: second.id }, { kind: "join", side: "next", id: first.id, from: first.text.length }]) {
      const plan = planEdit(parsed, op);
      assert.ok(plan, "a plain seam does not inherit unrelated objects' restrictions");
      const expected = source.slice(0, at) + source.slice(at + nl.length);
      assert.equal(plan.source, expected);
      assert.deepEqual(plan.changes, [{ from: at, to: at + nl.length, expected: nl, insert: "" }]);
      assert.equal(plan.caret, at);
      const fresh = parseDocument(plan.source, format), seam = fresh.fields.find(field => field.text.includes("Alphabeta"));
      assert.ok(seam);
      const local = seam.text.indexOf("Alphabeta") + 5;
      assert.equal(planEdit(fresh, { kind: "replace", id: seam.id, from: local, to: local, text: "X" })?.source, expected.replace("Alphabeta", "AlphaXbeta"));
    }
  });
  for (const [left, right] of [[bold[format]("Alpha"), "beta."], ["Alpha", bold[format]("beta")], ["Alpha $x$", "beta."], ["Alpha", "$x$ beta."]]) {
    test(`${format}: joins still require plain fields on both sides of the seam (${nl.length}, ${left})`, () => {
      const source = `${left}${nl}${right}`, parsed = parseDocument(source, format);
      const first = parsed.fields.find(field => field.text.includes("Alpha")), second = parsed.fields.find(field => field.text.includes("beta"));
      assert.ok(first); assert.ok(second);
      assert.equal(planEdit(parsed, { kind: "join", id: second.id }), null);
      assert.equal(planEdit(parsed, { kind: "join", side: "next", id: first.id, from: first.text.length }), null);
    });
  }
}
for (const format of ["markdown", "quarto", "typst"]) test(`${format}: unrelated marks do not license newly formed syntax across a soft wrap`, () => {
  const marker = format === "typst" ? "_" : "*";
  const source = `${bold[format]("Bold")} before ${marker}Alpha\nbeta${marker} $x$.`, parsed = parseDocument(source, format);
  const first = parsed.fields.find(field => field.text.includes("Alpha")), second = parsed.fields.find(field => field.text.includes("beta"));
  assert.ok(first); assert.ok(second);
  assert.equal(planEdit(parsed, { kind: "join", id: second.id }), null);
  assert.equal(planEdit(parsed, { kind: "join", side: "next", id: first.id, from: first.text.length }), null);
});

for (const nl of ["\n", "\r\n"]) {
  for (const [format, left, right] of [
    ["typst", "A/", "/b disappears."],
    ["markdown", "See @smith", "Next words."],
    ["quarto", "See @smith", "Next words."],
    ["quarto", "A<", "span>hidden"],
  ]) test(`${format}: paragraph Backspace cannot create hidden syntax (${nl.length}, ${left})`, () => {
    const source = `${left}${nl}${nl}${right}`, snapshot = parseDocument(source, format);
    const field = snapshot.fields.find(field => field.from === left.length + nl.length * 2);
    assert.ok(field, "right paragraph is actual editable prose before joining");
    assert.equal(planEdit(snapshot, { kind: "join", id: field.id }), null);
    assert.equal(snapshot.source, source);
    for (const word of right.split(">")) assert.ok(snapshot.fields.some(field => field.text.includes(word)), "refusal retains all following prose");
  });
  for (const [format, left, right, special, native] of [
    ["latex", "A/ ", "/b remains.", "%", "\\%"],
    ["typst", "A/ ", "/b remains.", "#", "\\#"],
    ["markdown", "See @smith ", "Next words.", "*", "\\*"],
    ["quarto", "A< ", "span>visible", "*", "\\*"],
  ]) test(`${format}: safe nearby paragraph join is an exact reversible splice (${nl.length})`, () => {
    const source = `${left}${nl}${nl}${right}${nl}${nl}Following.`, snapshot = parseDocument(source, format);
    const field = snapshot.fields.find(field => field.from === left.length + nl.length * 2);
    assert.ok(field);
    const plan = planEdit(snapshot, { kind: "join", id: field.id });
    assert.ok(plan);
    const at = left.length;
    assert.deepEqual(plan.changes, [{ from: at, to: at + nl.length * 2, expected: nl.repeat(2), insert: "" }]);
    assert.equal(plan.source, left + right + nl.repeat(2) + "Following.");
    assert.equal(plan.caret, at);
    const change = plan.changes[0];
    assert.equal(plan.source.slice(0, change.from) + change.expected + plan.source.slice(change.from + change.insert.length), source,
      "inverse guarded splice restores exact original line endings");
    const fresh = parseDocument(plan.source, format), seam = fresh.fields.find(field => field.from <= at && field.to >= at);
    assert.ok(seam);
    const offset = at - seam.from, typed = planEdit(fresh, { kind: "replace", id: seam.id, from: offset, to: offset, text: special });
    assert.ok(typed);
    assert.equal(typed.source, left + native + right + nl.repeat(2) + "Following.");
    assert.ok(parseDocument(typed.source, format).fields.some(field => field.text.includes("Following")));
  });
}

for (const format of ["latex", "typst", "markdown", "quarto"]) for (const nl of ["\n", "\r\n"]) {
  test(`${format}: forward ordinary paragraph join matches Backspace (${nl.length})`, () => {
    const source = `Alpha${nl}${nl}beta.`, snapshot = parseDocument(source, format);
    const first = snapshot.fields.find(field => field.text === "Alpha"), second = snapshot.fields.find(field => field.text === "beta.");
    assert.ok(first); assert.ok(second);
    const forward = planEdit(snapshot, { kind: "join", side: "next", id: first.id, from: 5 });
    const backward = planEdit(snapshot, { kind: "join", id: second.id });
    assert.ok(forward); assert.deepEqual(forward, backward);
    assert.equal(forward.source, "Alphabeta.");
    assert.deepEqual(forward.changes, [{ from: 5, to: 5 + nl.length * 2, expected: nl.repeat(2), insert: "" }]);
    assert.equal(forward.caret, 5);
    for (const from of [undefined, -1, 0, 4, 6, 4.5]) assert.equal(planEdit(snapshot, { kind: "join", side: "next", id: first.id, from }), null);
  });
  for (const lines of [3, 4]) test(`${format}: forward paragraph join removes at most the adjacent empty paragraph (${lines} x ${nl.length})`, () => {
    const source = `Alpha${nl.repeat(lines)}beta.`, snapshot = parseDocument(source, format);
    const first = snapshot.fields.find(field => field.text === "Alpha");
    assert.ok(first);
    assert.ok(snapshot.fields.some(field => field.text === ""), "fixture contains a real empty paragraph");
    const plan = planEdit(snapshot, { kind: "join", side: "next", id: first.id, from: 5 });
    assert.ok(plan);
    assert.equal(plan.source, `Alpha${nl.repeat(2)}beta.`);
    assert.equal(plan.caret, 5);
    assert.equal(parseDocument(plan.source, format).blocks.filter(block => block.kind === "prose").length, 2);
  });
}
for (const [format, source] of [["markdown", "Alpha\n\n<!-- hidden -->\n\nbeta."], ["quarto", "Alpha\n\n<!-- hidden -->\n\nbeta."],
  ["latex", "Alpha\n\n% hidden\n\nbeta."], ["typst", "Alpha\n\n// hidden\n\nbeta."],
  ["typst", "A/\n\n/b disappears."], ["markdown", "See @smith\n\nNext words."], ["quarto", "A<\n\nspan>hidden"]]) {
  for (const nl of ["\n", "\r\n"]) test(`${format}: forward ordinary join retains hidden or syntax-sensitive boundary ${JSON.stringify(source)}, EOL ${nl.length}`, () => {
    const snapshot = parseDocument(source.replaceAll("\n", nl), format), first = snapshot.fields.find(field => field.kind === "prose");
    assert.ok(first);
    assert.equal(planEdit(snapshot, { kind: "join", side: "next", id: first.id, from: first.text.length }), null);
  });
}
