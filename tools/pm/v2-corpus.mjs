// Probe V2 source coverage for annotated manuscript line spans.
// Usage: node tools/pm/v2-corpus.mjs <fixture-root> [manifest.json] [--json]
// Same metric as tools/pm/manuscript-coverage.mjs, using parseDocument and planEdit from the V2 modules.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { manuscriptExpectedReplacements } from "./manuscript-expected-replacements.mjs";
import { manuscriptSpanRanges } from "./manuscript-span-ranges.mjs";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const args = process.argv.slice(2);
const jsonOutput = args.at(-1) === "--json";
if (jsonOutput) args.pop();
const log = (...values) => { if (!jsonOutput) console.log(...values); };
const root = args[0];
if (!root) throw new Error("Usage: node tools/pm/v2-corpus.mjs <fixture-root> [manifest.json] [--json]");
const here = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = args[1] || path.join(here, "manuscript-expanded.json");
const documents = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const formatNames = ["latex", "markdown", "quarto", "typst"];
const totals = Object.fromEntries(formatNames.map(format => [format, { ok: 0, n: 0, kinds: {}, misses: { unmapped: 0, refused: 0, inexact: 0 }, failures: [] }]));

const formats = {};
const measurements = [];

// Offset indexes so lookups cost O(1) instead of fields x characters.
// fieldAt holds 1-based field indexes (0 = none); blockAt holds ids into blockKinds (0 = none).
// Zero-width fields cover no offset and are skipped by construction.
function buildIndexes(snapshot, length) {
  const fieldAt = new Int32Array(length), blockAt = new Int32Array(length), blockKinds = ["none"];
  snapshot.fields.forEach((field, index) => { for (let at = field.from; at < field.to; at++) fieldAt[at] = index + 1; });
  // Parents are visited before children, so the deepest block that contains an offset wins.
  const visit = blocks => {
    for (const block of blocks) {
      if (!Number.isInteger(block.from) || !Number.isInteger(block.to)) continue;
      blockKinds.push(block.kind);
      const id = blockKinds.length - 1;
      for (let at = Math.max(0, block.from); at < Math.min(length, block.to); at++) blockAt[at] = id;
      if (block.children) visit(block.children);
    }
  };
  visit(snapshot.blocks);
  return { fieldAt, blockAt, blockKinds };
}

// Non-text leaves in the V2 tree: opaque blocks and opaque inline runs (the V1 metric counted PM atoms).
function countOpaque(blocks) {
  let count = 0;
  for (const block of blocks) {
    if (block.kind === "opaque") count++;
    for (const item of block.inline || []) if (item.kind === "opaque") count++;
    if (block.children) count += countOpaque(block.children);
  }
  return count;
}

// Judge one source codepoint. Returns { ok, type, kind, block }.
// Escape fields (value != null) show only their decoded value. The backslash is not shown, so it is inexact.
// The value character is replaceable only as the whole native spelling, which drops the escape, so it is
// judged by the same planEdit comparison and comes out inexact. Codepoints outside any field are unmapped.
function judge(snapshot, index, source, sourceOffset, char, replacement, expected) {
  const { fieldAt, blockAt, blockKinds } = index;
  const block = blockKinds[blockAt[sourceOffset]];
  const id = fieldAt[sourceOffset];
  const field = id && fieldAt[sourceOffset + char.length - 1] === id ? snapshot.fields[id - 1] : null;
  if (!field) return { ok: false, type: "unmapped", kind: "unmapped", block };
  const local = sourceOffset - field.from, escape = field.value != null;
  const shown = escape ? field.value === char : field.text.slice(local, local + char.length) === char;
  if (!shown) return { ok: false, type: "inexact", kind: field.kind, block };
  const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: escape ? 0 : local,
    to: escape ? field.text.length : local + char.length, text: replacement });
  if (!plan) return { ok: false, type: "refused", kind: field.kind, block };
  return { ok: plan.source === expected, type: plan.source === expected ? null : "inexact", kind: field.kind, block };
}

for (const item of documents) {
  const { file, format, url, spans, sha256 } = item;
  if (!file || !formatNames.includes(format) || !Array.isArray(spans)) throw new Error(`Invalid manifest record: ${JSON.stringify(item)}`);
  const fullPath = path.resolve(root, file);
  const source = fs.readFileSync(fullPath, "utf8");
  const digest = crypto.createHash("sha256").update(source).digest("hex");
  if (!sha256 || digest !== sha256.toLowerCase()) throw new Error(`${file}: SHA-256 mismatch (manifest ${sha256 ?? "missing"}, actual ${digest})`);
  const snapshot = parseDocument(source, format);
  const index = buildIndexes(snapshot, source.length);
  const row = { ok: 0, n: 0, failures: [] };
  const failures = [];
  const ranges = manuscriptSpanRanges(source, spans);
  const expectedReplacements = manuscriptExpectedReplacements(source, ranges, item.expectedReplacements);
  for (const { lineNo, from, to, offset, line } of ranges) {
    for (let local = from; local < to;) {
      const char = String.fromCodePoint(line.codePointAt(local));
      const sourceOffset = offset + local, column = local;
      local += char.length;
      if (char === "\r") continue;
      const replacement = char === "X" ? "Y" : "X";
      const nativeReplacement = expectedReplacements.get(`${lineNo}:${column}`) ?? replacement;
      const expected = source.slice(0, sourceOffset) + nativeReplacement + source.slice(sourceOffset + char.length);
      const { ok, type, kind, block } = judge(snapshot, index, source, sourceOffset, char, replacement, expected);
      const bucket = totals[format], kindKey = type === "unmapped" ? "unmapped" : kind;
      const counts = bucket.kinds[kindKey] ??= { ok: 0, n: 0 };
      counts.n++; bucket.n++; row.n++;
      if (ok) { counts.ok++; bucket.ok++; row.ok++; continue; }
      bucket.misses[type]++;
      const label = type === "unmapped" ? `unmapped:${block}` : type;
      if (jsonOutput) failures.push({ sourceOffset, line: lineNo, column, type, block });
      else {
        bucket.failures.push(`${file}:${lineNo}:${column + 1}:${label}`);
        row.failures.push(`${lineNo}:${label}`);
      }
    }
  }
  measurements.push({ file, format, sha256: digest, sourceCodepoints: [...source].length,
    topLevelBlocks: snapshot.blocks.length, nonTextAtoms: countOpaque(snapshot.blocks), ok: row.ok, n: row.n,
    ratio: row.n ? row.ok / row.n : null, failures });
  log(`${file} exclusions: ${item.exclusions || "not specified"}`);
  if (row.failures.length) log("Uneditable lines", [...new Set(row.failures)].join(", "));
  const percent = row.n ? (100 * row.ok / row.n).toFixed(1) : "n/a";
  log(`${url || file} [${format}]: ${row.ok}/${row.n} (${percent}%)`);
}
for (const [format, row] of Object.entries(totals)) {
  const pct = row.n ? (100 * row.ok / row.n).toFixed(1) : "n/a";
  const candidates = measurements.filter(item => item.format === format && item.n);
  const worst = candidates.reduce((found, item) => !found || item.ok / item.n < found.ok / found.n ? item : found, null);
  if (jsonOutput) {
    formats[format] = { ok: row.ok, n: row.n, ratio: row.n ? row.ok / row.n : null,
      sourceCodepoints: candidates.reduce((sum, item) => sum + item.sourceCodepoints, 0),
      topLevelBlocks: candidates.reduce((sum, item) => sum + item.topLevelBlocks, 0),
      nonTextAtoms: candidates.reduce((sum, item) => sum + item.nonTextAtoms, 0),
      worst: worst ? { file: worst.file, ok: worst.ok, n: worst.n, ratio: worst.ratio } : null,
      kinds: row.kinds, misses: row.misses };
    continue;
  }
  if (worst) log(`worst ${format}: ${worst.file}: ${worst.ok}/${worst.n} (${(100 * worst.ok / worst.n).toFixed(1)}%)`);
  log(`pooled ${format}: ${row.ok}/${row.n} (${pct}%)`);
  for (const [kind, counts] of Object.entries(row.kinds)) log(`  ${kind}: ${counts.ok}/${counts.n}`);
  log(`  misses: ${Object.entries(row.misses).map(([type, count]) => `${type} ${count}`).join(", ")}`);
  if (row.failures.length) log(`  failures: ${row.failures.slice(0, 12).join(", ")}${row.failures.length > 12 ? ` … ${row.failures.length - 12} more` : ""}`);
}
log("Coverage measures whether a single annotated source codepoint can be replaced through the native V2 planner (planEdit) with the exact source result. It does not measure IME, collaboration, or representative corpus quality.");

if (jsonOutput) console.log(JSON.stringify({ files: measurements, formats }));
