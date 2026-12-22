#!/usr/bin/env node
// Native-only V2 coverage probe. Missing syntax is reported; accepted corrupt edits fail.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const formats = ["latex", "typst", "markdown", "quarto"];
const splice = (source, from, to, text) => source.slice(0, from) + text + source.slice(to);
// Independent expectations from edits-lib.mjs expectedTextEdit and its type checks.
const padding = (fixture, text) => fixture.id.startsWith("markdown.table.grid") ||
  ["markdown.table.simple", "markdown.table.simple-headerless", "markdown.table.multiline"].includes(fixture.id) &&
  ["Item", "Apple", "Pear", "Name", "Alpha", "Beta"].includes(text);
function expectedEdit(fixture, source, at, text, replacement, padded, shortcut = false) {
  let insert = replacement, to = at + text.length, visibleAt = at;
  if (fixture.format === "latex" && text === "." && /^[A-Za-z]/.test(replacement) &&
      /(?<!\\)(?:\\\\)*\\[A-Za-z@]+$/.test(source.slice(0, at))) { insert = "{}" + replacement; visibleAt += 2; }
  else if (fixture.format === "typst" && /^[\p{L}\p{N}_]/u.test(replacement)) {
    const before = source.slice(0, at);
    if (/@[\w:.-]+$/.test(before)) { insert = "\\" + replacement; visibleAt++; }
    else if (/#(?:[A-Za-z_][\w-]*)(?:\.[A-Za-z_][\w-]*)*$/.test(before)) { insert = ";" + replacement; visibleAt++; }
  }
  if (padded) {
    const spaces = /^ */.exec(source.slice(to))[0];
    to += spaces.length;
    insert = replacement.padEnd(text.length + spaces.length);
  }
  if (shortcut) insert = replacement + "][" + text;
  return { source: splice(source, at, to, insert), at: visibleAt };
}
function snapshot(source, format, label) {
  const parsed = parseDocument(source, format);
  assert.equal(parsed.source === source, true, `${label}: parser changed native source`);
  const ids = new Set();
  let previousEnd = 0;
  for (const field of parsed.fields) {
    assert.equal(typeof field.id, "string", `${label}: invalid field identity`);
    assert.equal(ids.has(field.id), false, `${label}: repeated field identity`);
    ids.add(field.id);
    assert.equal(Number.isInteger(field.from) && Number.isInteger(field.to) && field.from >= 0 && field.to >= field.from && field.to <= source.length, true, `${label}: field bounds`);
    assert.equal(field.from >= previousEnd, true, `${label}: field ownership overlaps or changes native order`);
    previousEnd = field.to;
    assert.equal(source.slice(field.from, field.to) === field.text, true, `${label}: field differs from native bytes`);
  }
  return parsed;
}
function fieldAt(parsed, at, text) {
  const matches = parsed.fields.filter(field => field.from <= at && field.to >= at + text.length &&
    field.text.slice(at - field.from, at - field.from + text.length) === text);
  return matches.length === 1 ? matches[0] : null;
}
function accepted(plan, source, expected, label) {
  assert.equal(typeof plan.source, "string", `${label}: accepted edit has no source`);
  assert.equal(Array.isArray(plan.changes) && plan.changes.length > 0, true, `${label}: accepted edit has no guarded changes`);
  const changes = [...plan.changes].sort((a, b) => a.from - b.from || a.to - b.to);
  let end = 0, actual = "";
  for (const change of changes) {
    assert.equal(Number.isInteger(change.from) && Number.isInteger(change.to) && change.from >= end && change.to >= change.from && change.to <= source.length, true, `${label}: overlapping or invalid change`);
    assert.equal(source.slice(change.from, change.to), change.expected, `${label}: stale native guard`);
    assert.equal(typeof change.insert, "string", `${label}: invalid inserted text`);
    actual += source.slice(end, change.from) + change.insert;
    end = change.to;
  }
  actual += source.slice(end);
  assert.equal(actual === plan.source, true, `${label}: applying changes differs from accepted source`);
  assert.equal(plan.source === expected, true, `${label}: accepted edit changed unexpected native bytes`);
}
async function main() {
  if (process.argv.length !== 2) throw new Error("Usage: node tools/pm/v2-inventory.mjs");
  const fixtures = JSON.parse(await readFile(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url), "utf8"));
  const rows = Object.fromEntries(formats.map(format => [format, { format, fixtures: 0, targets: 0, targetCodepoints: 0,
    editableTargets: 0, editableCodepoints: 0, acceptedEdits: 0, followupEdits: 0, missing: [], corruption: [] }]));
  for (const fixture of fixtures) {
    if (!rows[fixture.format]) continue;
    const row = rows[fixture.format]; row.fixtures++;
    let parsed;
    try { parsed = snapshot(fixture.source, fixture.format, fixture.id); }
    catch (error) { row.corruption.push({ id: fixture.id, phase: "parse", reason: error.message }); continue; }
    for (const target of fixture.type || []) {
      const { at, text } = target, units = [...text].length;
      row.targets++; row.targetCodepoints += units;
      assert.equal(fixture.source.slice(at, at + text.length), text, `${fixture.id}: invalid frozen type annotation`);
      const missing = reason => row.missing.push({ id: fixture.id, from: at, to: at + text.length, reason });
      const field = fieldAt(parsed, at, text);
      if (!field) { missing("unmapped-target"); continue; }
      row.editableTargets++; row.editableCodepoints += units;
      try {
        const plan = planEdit(parsed, { kind: "replace", id: field.id, from: at - field.from, to: at - field.from + text.length, text: "Zebra" });
        if (!plan) { missing("first-edit-refused"); continue; }
        const shortcut = fixture.id === "markdown.link.shortcut" && fixture.source.slice(at - 1, at + text.length + 1) === `[${text}]`;
        const expected = expectedEdit(fixture, fixture.source, at, text, "Zebra", padding(fixture, text), shortcut);
        accepted(plan, fixture.source, expected.source, `${fixture.id}/${at}/replace`);
        row.acceptedEdits++;
        const fresh = snapshot(plan.source, fixture.format, `${fixture.id}/${at}/reparse`);
        const nextField = fieldAt(fresh, expected.at, "Zebra");
        if (!nextField) { missing("followup-target-unmapped"); continue; }
        const followup = planEdit(fresh, { kind: "replace", id: nextField.id,
          from: expected.at - nextField.from, to: expected.at - nextField.from + 5, text: "ZebraX" });
        if (!followup) { missing("followup-edit-refused"); continue; }
        const nextExpected = expectedEdit(fixture, plan.source, expected.at, "Zebra", "ZebraX", padding(fixture, text));
        accepted(followup, plan.source, nextExpected.source, `${fixture.id}/${at}/followup`);
        const final = snapshot(followup.source, fixture.format, `${fixture.id}/${at}/followup-reparse`);
        if (!fieldAt(final, nextExpected.at, "ZebraX")) { missing("followup-result-unmapped"); continue; }
        row.followupEdits++;
      } catch (error) { row.corruption.push({ id: fixture.id, from: at, to: at + text.length, phase: "edit", reason: error.message }); }
    }
  }
  for (const row of Object.values(rows)) {
    row.targetRatio = row.targets ? row.editableTargets / row.targets : null;
    row.codepointRatio = row.targetCodepoints ? row.editableCodepoints / row.targetCodepoints : null;
    console.log(JSON.stringify(row));
  }
  if (Object.values(rows).some(row => row.corruption.length)) process.exitCode = 1;
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
