import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { projection } from "../../web/tests/fixtures/legacy-visual/projection.js";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit, planSpan } from "../../web/src/lib/prosemirror-v2/model.js";
import { sourceRange } from "../../web/tests/fixtures/legacy-visual/clipboard.js";
const fixture = JSON.parse(readFileSync(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url), "utf8")).find(item => item.id === "markdown.table.grid-spans");
assert.ok(fixture, "frozen grid-span fixture exists");
const tableOf = parsed => parsed.blocks.find(block => block.kind === "table");
function edit(source, format, word, replacement, expected) {
  const parsed = parseDocument(source, format), field = parsed.fields.find(field => field.text.includes(word));
  assert.ok(field, `missing editable ${word}`);
  assert.ok(field.fixed, `${word} keeps fixed-width ownership`);
  const local = field.text.indexOf(word), at = field.from + local;
  const plan = planEdit(parsed, { kind: "replace", id: field.id, from: local, to: local + word.length, text: replacement });
  assert.ok(plan, `refused edit of ${word}`);
  assert.equal(plan.source, expected);
  assert.equal(plan.changes.length, 1);
  const [change] = plan.changes;
  assert.equal(change.from, at);
  assert.equal(change.expected, source.slice(change.from, change.to));
  const lineEnd = source.indexOf("\n", at), right = Math.min(...[source.indexOf("|", at), source.indexOf("+", at), lineEnd].filter(offset => offset >= at));
  assert.ok(change.to <= right, `${word} edit stays before the next native column/rule`);
  assert.equal(/[\r\n]/.test(change.insert), false);
  return plan.source;
}
for (const format of ["markdown", "quarto"]) for (const nl of ["\n", "\r\n"]) {
  test(`${format}: grid colspan and rowspan remain actual cell geometry (${nl.length})`, () => {
    const source = fixture.source.replaceAll("\n", nl), parsed = parseDocument(source, format), table = tableOf(parsed);
    assert.ok(table);
    assert.equal(table.children.length, 4);
    assert.deepEqual(table.children.map(row => row.children.length), [2, 3, 2, 2]);
    assert.equal(table.children[0].children[0].colspan, 2);
    assert.equal(table.children[1].children[0].rowspan, 3);
    for (const word of ["Property", "Earth", "Temperature", "1961-1990", "min", "mean", "max", "-89.2 °C", "14 °C", "56.7 °C"])
      assert.ok(parsed.fields.some(field => field.fixed && field.text.includes(word)), `editable literal ${word}`);
    assert.equal(parsed.source, source);
  });
  test(`${format}: merged labels and neighboring Unicode values edit exactly (${nl.length})`, () => {
    let source = fixture.source.replaceAll("\n", nl);
    const changes = [
      ["Property", "Attribute", text => text.replace("Property            |", "Attribute           |")],
      ["Temperature", "Climate", text => text.replace("Temperature", "Climate    ")],
      ["Climate", "Atmosphere", text => text.replace("Climate     +", "Atmosphere  +")],
      ["1961-1990", "1961-1990s", text => text.replace("1961-1990   |", "1961-1990s  |")],
      ["Earth", "Mars", text => text.replace("Earth    |", "Mars     |")],
      ["min", "low", text => text.replace("min   |", "low   |")],
      ["mean", "avg", text => text.replace("mean  |", "avg   |")],
      ["max", "high", text => text.replace("max   |", "high  |")],
      ["14 °C", "16 °F", text => text.replace("14 °C", "16 °F")],
    ];
    for (const [word, replacement, expected] of changes) source = edit(source, format, word, replacement, expected(source));
    const parsed = parseDocument(source, format), after = parsed.fields.find(field => field.text === "After stays.");
    assert.ok(after);
    const plan = planEdit(parsed, { kind: "replace", id: after.id, from: 5, to: 5, text: "X" });
    assert.equal(plan?.source, source.replace("After", "AfterX"));
    source = edit(plan.source, format, "Attribute", "Property", plan.source.replace("Attribute           |", "Property            |"));
    const fresh = tableOf(parseDocument(source, format));
    assert.equal(fresh.children[0].children[0].colspan, 2);
    assert.equal(fresh.children[1].children[0].rowspan, 3);
  });
}

for (const format of ["markdown", "quarto"]) for (const nl of ["\n", "\r\n"]) test(`${format}: discontinuous rowspan copying keeps the whole grid (${nl.length})`, () => {
  const source = fixture.source.replaceAll("\n", nl), parsed = parseDocument(source, format);
  const temperature = parsed.fields.find(field => field.text === "Temperature"), year = parsed.fields.find(field => field.text === "1961-1990"), min = parsed.fields.find(field => field.text === "min");
  assert.ok(temperature); assert.ok(year); assert.ok(min);
  const piece = field => ({ id: field.id, from: 0, to: field.text.length });
  const within = sourceRange(parsed, [piece(temperature)]);
  assert.ok(within);
  assert.equal(source.slice(within.from, within.to), "Temperature");
  const partial = sourceRange(parsed, [{ id: year.id, from: 0, to: 4 }]);
  assert.ok(partial);
  assert.equal(source.slice(partial.from, partial.to), "1961");
  const across = sourceRange(parsed, [piece(temperature), piece(year)]);
  assert.ok(across);
  assert.equal(source.slice(across.from, across.to), fixture.example.replaceAll("\n", nl));
  const reverse = sourceRange(parsed, [piece(temperature), piece(min)]);
  assert.ok(reverse);
  assert.equal(source.slice(reverse.from, reverse.to), fixture.example.replaceAll("\n", nl), "reverse native cell order copies the complete grid");
  assert.equal(planSpan(parsed, { pieces: [piece(temperature), piece(min)], text: "" }), null, "copy support does not enable a cross-cell cut");
  const before = parsed.fields.find(field => field.text === "Before stays."), after = parsed.fields.find(field => field.text === "After stays.");
  const full = sourceRange(parsed, [piece(before), piece(temperature), piece(year), piece(min), piece(after)]);
  assert.ok(full);
  assert.equal(source.slice(full.from, full.to), source.slice(before.from, after.to), "valid outside prose survives a visual-order inversion inside the grid");
  assert.equal(sourceRange(parsed, [piece(temperature), piece(before)]), null, "an inversion that crosses the grid boundary still refuses");
  assert.equal(sourceRange(parsed, [piece(temperature), { id: temperature.id, from: 1, to: 5 }]), null, "overlap within one cell is not licensed");
});

for (const format of ["markdown", "quarto"]) for (const nl of ["\n", "\r\n"]) {
  for (const word of ["Property", "Earth", "Temperature", "1961-1990", "min", "mean", "max", "-89.2 °C", "14 °C", "56.7 °C"]) {
    test(`${format}: clear and refill ${word} preserves span geometry (${nl.length})`, () => {
      const source = fixture.source.replaceAll("\n", nl), parsed = parseDocument(source, format);
      const field = parsed.fields.find(field => field.text === word);
      assert.ok(field, `editable ${word}`);
      assert.ok(field.fixed);
      const cleared = planEdit(parsed, { kind: "replace", id: field.id, from: 0, to: field.text.length, text: "" });
      assert.ok(cleared, `clearing ${word} must be accepted`);
      const at = source.indexOf(word), expected = source.slice(0, at) + " ".repeat(word.length) + source.slice(at + word.length);
      assert.equal(cleared.source, expected, "clearing retains the original physical columns");
      const fresh = parseDocument(cleared.source, format), table = tableOf(fresh);
      assert.ok(table);
      assert.equal(table.children.length, 4);
      assert.deepEqual(table.children.map(row => row.children.length), [2, 3, 2, 2]);
      assert.equal(table.children[0].children[0].colspan, 2);
      assert.equal(table.children[1].children[0].rowspan, 3);
      const writable = fresh.fields.find(next => next.fixed && next.from === cleared.caret && next.to === cleared.caret);
      assert.ok(writable, `${word}: plan.caret owns a fresh empty field`);
      const refilled = planEdit(fresh, { kind: "replace", id: writable.id, from: 0, to: 0, text: word });
      assert.ok(refilled, `${word}: typing back at plan.caret must be accepted`);
      assert.equal(refilled.source, source, "typing the original text restores exact source bytes");
      const reopened = parseDocument(refilled.source, format), restored = reopened.fields.find(next => next.text === word && next.from === at);
      assert.ok(restored);
      assert.equal(tableOf(reopened).children[1].children[0].rowspan, 3);
    });
  }
}

test("native inversions outside a merged grid remain refused", () => {
  const source = "First **second** third.", parsed = parseDocument(source, "markdown");
  const first = parsed.fields.find(field => field.text.includes("First")), second = parsed.fields.find(field => field.text === "second");
  assert.ok(first); assert.ok(second);
  assert.equal(sourceRange(parsed, [{ id: second.id, from: 0, to: second.text.length }, { id: first.id, from: 0, to: 5 }]), null);
  assert.equal(sourceRange(parsed, [{ id: first.id, from: 0, to: 5 }, { id: first.id, from: 2, to: 5 }]), null);
});

for (const format of ["latex", "typst", "markdown", "quarto"]) test(`${format}: ordinary projection shares native and visual field order`, () => {
  const marked = format === "latex" ? "\\textbf{marked}" : format === "typst" ? "*marked*" : "**marked**";
  const snapshot = parseDocument(`Plain ${marked} $x$ tail.\n\nFollowing.`, format);
  const { nativeFields, visualFields } = projection(snapshot);
  const ranges = new Map(visualFields.map(({ field, range }) => [field.id, range]));
  assert.deepEqual(nativeFields.map(entry => entry.field.id), snapshot.fields.filter(field => ranges.has(field.id)).map(field => field.id));
  assert.equal(nativeFields.every(entry => entry.field === snapshot.fields.find(field => field.id === entry.field.id) && entry.range === ranges.get(entry.field.id)), true);
  assert.equal(visualFields === nativeFields, true, "monotone fields reuse the same array");
});
for (const format of ["markdown", "quarto"]) test(`${format}: rowspan projection separates native and visual field order`, () => {
  const snapshot = parseDocument(fixture.source, format), { nativeFields, visualFields } = projection(snapshot);
  const ranges = new Map(visualFields.map(({ field, range }) => [field.id, range]));
  assert.deepEqual(nativeFields.map(entry => entry.field.id), snapshot.fields.filter(field => ranges.has(field.id)).map(field => field.id));
  assert.equal(nativeFields.some((entry, index) => index > 0 && nativeFields[index - 1].range.from > entry.range.from), true, "real rowspan fixture has an inversion");
  assert.equal(visualFields === nativeFields, false);
  assert.deepEqual(visualFields.map(entry => entry.field.id), nativeFields.slice().sort((a, b) => a.range.from - b.range.from).map(entry => entry.field.id));
  assert.equal(visualFields.every(entry => nativeFields.includes(entry) && entry.range === ranges.get(entry.field.id)), true, "sorting retains exact field and range entries");
});
