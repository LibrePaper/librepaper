#!/usr/bin/env node
// Frozen object/hidden expectations, without using the V1 parser to locate V2 owners.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { planEdit } from "../../web/src/lib/prosemirror-v2/model.js";
import { fixtureAdjacency } from "./fixture-adjacency.mjs";
import { classify } from "./v2-authored.mjs";

const formats = ["latex", "typst", "markdown", "quarto"];
// Object statuses that fail the run. "refused", "tooBroad" and "unowned" are only reported.
const failing = new Set(["exposed", "unproven", "conflict", "unsafe"]);
const overlap = (a, b) => a.from < b.to && a.to > b.from;
function evidence(snapshot, source) {
  const objects = [], visible = [];
  const visit = block => {
    assert.equal(Number.isInteger(block.from) && Number.isInteger(block.to) && block.from >= 0 && block.to >= block.from && block.to <= source.length, true, "invalid block owner bounds");
    if (block.kind === "opaque") objects.push({ from: block.from, to: block.to });
    if (block.inline) {
      let text = "";
      for (const item of block.inline) {
        if (item.kind === "opaque") { objects.push({ from: item.from, to: item.to }); text += "\ufffc"; }
        else text += item.value ?? item.text;
      }
      visible.push(text);
    }
    for (const child of block.children || []) visit(child);
  };
  for (const block of snapshot.blocks) visit(block);
  return { objects, visible };
}
function objectKind(target, snapshot, objects) {
  if (snapshot.fields.some(field => overlap(field, target))) return "exposed";
  if (objects.some(owner => owner.from === target.from && owner.to === target.to)) return "exact";
  if (objects.some(owner => owner.from <= target.from && owner.to >= target.to)) return "tooBroad";
  const parts = objects.filter(owner => overlap(owner, target)).sort((a, b) => a.from - b.from);
  let end = target.from;
  for (const part of parts) { if (part.from > end) break; end = Math.max(end, part.to); }
  return end >= target.to ? "split" : "unowned";
}
function guardedSource(source, plan) {
  let output = "", end = 0;
  assert.equal(Array.isArray(plan.changes), true, "accepted prose edit has no changes");
  for (const change of [...plan.changes].sort((a, b) => a.from - b.from || a.to - b.to)) {
    assert.equal(Number.isInteger(change.from) && Number.isInteger(change.to) && change.from >= end && change.to >= change.from && change.to <= source.length, true, "invalid/overlapping edit");
    assert.equal(source.slice(change.from, change.to) === change.expected, true, "stale native guard");
    output += source.slice(end, change.from) + change.insert;
    end = change.to;
  }
  output += source.slice(end);
  assert.equal(output === plan.source, true, "guarded changes differ from accepted source");
  return output;
}
function proseStatus(snapshot, fixture, target) {
  const field = snapshot.fields.find(field => field.from <= target.at && field.to >= target.at + target.text.length);
  if (!field) return "unmapped";
  const replacement = "Fidelity prose.", plan = planEdit(snapshot, { kind: "replace", id: field.id,
    from: target.at - field.from, to: target.at - field.from + target.text.length, text: replacement });
  if (!plan) return "refused";
  const expected = fixture.source.slice(0, target.at) + replacement + fixture.source.slice(target.at + target.text.length);
  assert.equal(guardedSource(fixture.source, plan) === expected, true, "prose edit changed protected or surrounding bytes");
  const fresh = parseDocument(plan.source, fixture.format);
  assert.equal(fresh.source === expected, true, "reparse changed edited source");
  assert.equal(fresh.fields.some(field => field.from <= target.at && field.to >= target.at + replacement.length &&
    field.text.slice(target.at - field.from, target.at - field.from + replacement.length) === replacement), true, "accepted accompanying prose edit became inaccessible");
  return "isolated";
}
async function main() {
  const flags = new Set(process.argv.slice(2));
  if ([...flags].some(flag => !["--json", "--v1"].includes(flag))) throw new Error("Usage: node tools/pm/v2-fidelity.mjs [--json] [--v1]");
  const fixtures = JSON.parse(await readFile(new URL("../syntax-inventory/edits/fixtures.json", import.meta.url), "utf8"));
  const rows = Object.fromEntries(formats.map(format => [format, { format, fixtures: 0,
    rawExposed: 0, objects: { exact: 0, tooBroad: 0, split: 0, unowned: 0, decoded: 0, nested: 0, footnote: 0, context: 0, place: 0, bareUrl: 0,
      refused: 0, exposed: 0, unproven: 0, conflict: 0, unsafe: 0 }, annotations: { untyped: 0, uncovered: 0 },
    hidden: { protected: 0, exposed: 0 }, prose: { isolated: 0, missing: 0, refused: 0, unavailable: 0 }, corruption: 0 }]));
  const details = [];
  for (const fixture of fixtures) {
    const row = rows[fixture.format]; if (!row) continue;
    row.fixtures++;
    const record = (kind, status, bounds = {}) => details.push({ id: fixture.id, format: fixture.format, kind, status, ...bounds });
    try {
      const snapshot = parseDocument(fixture.source, fixture.format);
      assert.equal(snapshot.source === fixture.source, true, "parser changed native source");
      const { objects, visible } = evidence(snapshot, fixture.source);
      for (const target of fixture.objects || []) {
        assert.equal(fixture.source.slice(target.at, target.at + target.text.length) === target.text, true, "invalid frozen object annotation");
        const range = { from: target.at, to: target.at + target.text.length }, raw = objectKind(range, snapshot, objects);
        const result = classify({ source: fixture.source, format: fixture.format, target: range, fields: snapshot.fields, owners: objects,
          edit: (field, at, text) => {
            const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: at, to: at, text });
            return plan && guardedSource(fixture.source, plan);
          },
          reparse: source => {
            const fresh = parseDocument(source, fixture.format);
            assert.equal(fresh.source === source, true, "reparse changed edited source");
            return fresh.fields;
          } }) ?? { status: raw };
        // Where the annotations and the rule disagree: editable text without a target, or a target without a field.
        const typed = (fixture.type || []).filter(item => item.at >= range.from && item.at + item.text.length <= range.to);
        const uncovered = typed.filter(item => !snapshot.fields.some(field => overlap(field, { from: item.at, to: item.at + item.text.length }))).map(item => item.text);
        const untyped = raw === "exposed" && !typed.length;
        row.annotations.uncovered += uncovered.length; row.annotations.untyped += untyped ? 1 : 0;
        if (raw === "exposed") row.rawExposed++;
        row.objects[result.status]++;
        record("object", result.status, { ...range, raw, ...result, ...(untyped ? { untyped } : {}), ...(uncovered.length ? { uncovered } : {}) });
        if (failing.has(result.status)) row.corruption++;
      }
      // Like edits-lib, hidden means the WHOLE spelling must not appear as editable prose.
      // Do not ban literal prose merely because it lies within a larger hidden spelling.
      for (const hidden of fixture.hidden || []) {
        const exposed = visible.some(text => text.includes(hidden));
        row.hidden[exposed ? "exposed" : "protected"]++;
        record("hidden", exposed ? "exposed" : "protected");
        if (exposed) row.corruption++;
      }
      const sides = fixtureAdjacency(fixture.beside);
      const candidates = sides.map(side => {
        const text = side === "before" ? "Before stays." : "After stays.";
        return { text, at: side === "before" ? fixture.source.indexOf(text) : fixture.source.lastIndexOf(text) };
      }).filter(target => target.at >= 0);
      if (!candidates.length) { row.prose.unavailable++; continue; }
      const statuses = candidates.map(target => {
        const side = target.text === "Before stays." ? "before" : "after";
        try {
          const status = proseStatus(snapshot, fixture, target);
          record("prose", status, { side });
          return status;
        } catch (error) { record("failure", "corruption", { side, reason: error.message }); return "corruption"; }
      });
      // Every available side must stay editable: frozen neighbouring prose fails the run.
      if (statuses.includes("unmapped")) row.prose.missing++;
      else if (statuses.includes("refused")) row.prose.refused++;
      else if (!statuses.includes("corruption")) row.prose.isolated++;
      row.corruption += statuses.filter(status => status !== "isolated").length;
    } catch (error) { row.corruption++; record("failure", "corruption", { reason: error.message }); }
  }
  if (flags.has("--v1")) {
    // Opt-in: this runs the existing V1 edit harness, including its object-source/delete checks.
    // It describes V1 behavior, not independent expected positions for V2.
    const { runFixtures } = await import("./edits-lib.mjs");
    for (const result of runFixtures(fixtures)) {
      if (!["hidden", "object-source", "object-delete"].includes(result.kind) || !rows[result.format]) continue;
      const v1 = rows[result.format].v1 ||= {};
      const count = v1[result.kind] ||= { passed: 0, failed: 0 };
      count[result.ok ? "passed" : "failed"]++;
      if (!result.ok) details.push({ id: result.id, format: result.format, kind: `v1-${result.kind}`, status: result.reason });
    }
  }
  for (const row of Object.values(rows)) console.log(JSON.stringify(row));
  if (flags.has("--json")) console.log(JSON.stringify({ details }));
  if (Object.values(rows).some(row => row.corruption)) process.exitCode = 1;
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
