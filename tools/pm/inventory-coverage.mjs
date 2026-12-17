#!/usr/bin/env bun
import { fixtureAdjacency } from "./fixture-adjacency.mjs";
// Inventory parse, native round-trip and independent adjacent prose edits.
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractedNames } from "./inventory-names.mjs";
import { loadRecords } from "../syntax-inventory/validate.mjs";
import { exampleFor, documentFor } from "../syntax-inventory/edits/build.mjs";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { runFixtures } from "./edits-lib.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../syntax-inventory");
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const [{ entries, problems }, fixtureRows] = await Promise.all([
  loadRecords(), readFile(join(root, "edits/fixtures.json"), "utf8").then(JSON.parse),
]);
const editOutcomes = new Map();
for (const outcome of runFixtures(fixtureRows)) {
  const outcomes = editOutcomes.get(outcome.id) || [];
  outcomes.push(outcome);
  editOutcomes.set(outcome.id, outcomes);
}
function editEvidence(id) {
  const outcomes = editOutcomes.get(id) || [];
  if (!outcomes.length) return { classification: ["unknown"], checks: 0 };
  if (outcomes.some(outcome => !outcome.ok)) return { classification: ["broken"], checks: outcomes.length };
  const kinds = new Set(outcomes.map(outcome => outcome.kind));
  const classification = [];
  if (kinds.has("type") && kinds.has("typing")) classification.push("direct-typing-tested");
  if (kinds.has("hidden") || kinds.has("object-delete")) classification.push("structure-edit-tested");
  if (kinds.has("object-source")) classification.push("source-dialog-tested");
  return { classification: classification.length ? classification : ["unknown"], checks: outcomes.length };
}
const rawProjectionTypes = new Set(["raw_block", "raw_inline", "literal"]);
const structuredProjectionTypes = new Set([
  "blockquote", "bullet_list", "container", "citation", "figure", "heading", "list_item", "math_display",
  "math_inline", "metadata_field", "metadata_title", "ordered_list", "quarto_cell", "table",
]);
function variantClassification({ status, roundtrip, projection, adjacent, evidence }) {
  if (status !== "parsed" || !roundtrip || Object.values(adjacent).some(value => value !== "exact" && value !== "unavailable") ||
      evidence.classification.includes("broken")) return ["broken"];
  const classification = [];
  if (projection.some(type => rawProjectionTypes.has(type))) classification.push("projected-native-source/raw");
  if (projection.some(type => structuredProjectionTypes.has(type))) classification.push("structured-rendered-candidate");
  classification.push(...evidence.classification.filter(value => value !== "unknown"));
  return classification.length ? [...new Set(classification)] : ["unknown"];
}
const fixtureIds = new Set(fixtureRows.map(f => f.id));
const rows = [];
const variants = rec => [rec.example, ...(rec.variants || []).map(v => typeof v === "string" ? v : v?.example).filter(v => typeof v === "string")];
for (const { rec, file } of entries) {
  if (!rec?.id || !rec.example) continue;
  const format = rec.id.split(".")[0];
  for (const [variant, example] of variants(rec).entries()) {
    const document = documentFor(rec, exampleFor({ ...rec, example }));
    const source = document.source;
    let status = "parse-failed", roundtrip = false, projection = [], adjacent = { before: "unavailable", after: "unavailable" }, error = null;
    try {
      const json = parse(source, format);
      const doc = schema.nodeFromJSON(json);
      doc.check();
      roundtrip = serialize(doc.toJSON(), format) === source;
      doc.descendants(node => {
        if (node.type.name === "paragraph" && fixtureAdjacency(document.beside).some(side => node.textContent === `${side === "before" ? "Before" : "After"} stays.`)) return false;
        projection.push(node.type.name);
      });
      const map = createPositionMap(doc, source, format);
      const state = EditorState.create({ schema, doc });
      for (const [marker, replacement, key] of [["Before stays.", "Before edited.", "before"], ["After stays.", "After edited.", "after"]]) {
        if (!fixtureAdjacency(document.beside).includes(key)) continue;
        const at = key === "before" ? source.indexOf(marker) : source.lastIndexOf(marker);
        if (at < 0) continue;
        const from = map.toVisual(at, 1), to = map.toVisual(at + marker.length, -1);
        if (from == null || to == null || map.toSource(from, 1) !== at || map.toSource(to, -1) !== at + marker.length) {
          adjacent[key] = "unmapped"; continue;
        }
        const tr = state.tr.insertText(replacement, from, to);
        const planned = planTransaction({ before: state, after: state.apply(tr), source, format, map, transactions: [tr] });
        const expected = source.slice(0, at) + replacement + source.slice(at + marker.length);
        adjacent[key] = planned.source === expected ? "exact" : planned.reason ? `declined:${planned.reason}` : "mismatch";
      }
      status = "parsed";
    } catch (e) { error = String(e.message).split("\n")[0]; status = "error"; }
    const uniqueProjection = [...new Set(projection)];
    const evidence = variant === 0 ? editEvidence(rec.id) : { classification: ["unknown"], checks: 0 };
    rows.push({ id: rec.id, format, variant, priority: rec.priority, context: rec.context, behavior: rec.behavior,
      status, roundtrip, projection: uniqueProjection, classification: variantClassification({ status, roundtrip, projection: uniqueProjection, adjacent, evidence }), adjacent,
      dedicatedEditFixture: variant === 0 && fixtureIds.has(rec.id), editEvidence: evidence,
      proposedBehavior: rec.editable || [], error, file });
  }
}
const summary = {};
const prioritySummary = {};
for (const row of rows) {
  const s = summary[row.format] ||= { constructs: 0, cases: 0, parsed: 0, exactRoundtrip: 0, beforeExact: 0, afterExact: 0, dedicatedFixtures: 0 };
  if (!row.variant) s.constructs++;
  s.cases++; if (row.status === "parsed") s.parsed++; if (row.roundtrip) s.exactRoundtrip++;
  if (row.adjacent.before === "exact") s.beforeExact++; if (row.adjacent.after === "exact") s.afterExact++;
  if (row.dedicatedEditFixture) s.dedicatedFixtures++;
  if (!row.variant) {
    const priority = prioritySummary[row.priority] ||= { constructs: 0, classifications: {
      "projected-native-source/raw": 0, "structured-rendered-candidate": 0,
      "direct-typing-tested": 0, "structure-edit-tested": 0, "source-dialog-tested": 0, unknown: 0, broken: 0,
    } };
    priority.constructs++;
    for (const classification of row.classification) priority.classifications[classification]++;
  }
}
const names = extractedNames(entries.map(({ rec }) => rec), { details: process.argv.includes("--names") });
console.log(JSON.stringify({ summary, prioritySummary, names, inventoryProblems: problems.length, limits: [
  "Adjacent edits exercise only generated Before/After sentinels and are not human-authored construct edits.",
  "Projection types describe parser output. Structured rendered candidates are node-shape classifications only and do not prove visual rendering or editability.",
  "Projected native source/raw identifies raw_block, raw_inline, and literal node projection; it does not prove a source fallback UI.",
  "Edit evidence summarizes passing planner fixtures: direct typing requires replacement and insertion; source-dialog-tested means only that the object-source planner fixture passed.",
  "Every example and variant has its own parse, roundtrip, adjacent-edit, projection, and classification result. Dedicated edit fixtures cover base record variants only; proposed editable fields remain separate.",
], rows: process.argv.includes("--json") ? rows : undefined }, null, 2));
if (names.typstGlyphs.missingCount || names.typstGlyphs.wrongCount || problems.length || [...editOutcomes.values()].flat().some(outcome => !outcome.ok) || rows.some(row => !row.roundtrip || row.status !== "parsed" ||
    Object.values(row.adjacent).some(value => value !== "exact" && value !== "unavailable"))) process.exitCode = 1;
