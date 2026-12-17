// Probe native source coverage for annotated manuscript line spans.
// Usage: node tools/pm/manuscript-coverage.mjs <fixture-root> [manifest.json] [--json]
import fs from "node:fs";
import { manuscriptExpectedReplacements } from "./manuscript-expected-replacements.mjs";
import { manuscriptSpanRanges } from "./manuscript-span-ranges.mjs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const args = process.argv.slice(2);
const jsonOutput = args.at(-1) === "--json";
if (jsonOutput) args.pop();
const log = (...values) => { if (!jsonOutput) console.log(...values); };
const root = args[0];
if (!root) throw new Error("Usage: node tools/pm/manuscript-coverage.mjs <fixture-root> [manifest.json]");
const here = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = args[1] || path.join(here, "manuscript-spans.json");
const documents = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const totals = Object.fromEntries(["latex", "markdown", "quarto", "typst"].map(format => [format, { ok: 0, n: 0, misses: {}, failures: [] }]));

const formats = {};
const measurements = [];

const blockType = (doc, pos) => {
  const $pos = doc.resolve(pos);
  return $pos.parent.type.name;
};

for (const item of documents) {
  const { file, format, url, spans, sha256 } = item;
  if (!file || !["latex", "markdown", "quarto", "typst"].includes(format) || !Array.isArray(spans)) throw new Error(`Invalid manifest record: ${JSON.stringify(item)}`);
  const fullPath = path.resolve(root, file);
  const source = fs.readFileSync(fullPath, "utf8");
  const digest = crypto.createHash("sha256").update(source).digest("hex");
  if (!sha256 || digest !== sha256.toLowerCase()) throw new Error(`${file}: SHA-256 mismatch (manifest ${sha256 ?? "missing"}, actual ${digest})`);
  const parsed = parse(source, format);
  const doc = schema.nodeFromJSON(parsed);
  const before = EditorState.create({ doc });
  const map = createPositionMap(doc, source, format);
  const row = { ok: 0, n: 0, failures: [] };
  const failures = [];
  let nonTextAtoms = 0;
  doc.descendants(node => { if (!node.isText && node.isAtom) nonTextAtoms++; });
  const ranges = manuscriptSpanRanges(source, spans);
  const expectedReplacements = manuscriptExpectedReplacements(source, ranges, item.expectedReplacements);
  for (const { lineNo, from, to, offset, line } of ranges) {
      for (let local = from; local < to;) {
        const char = String.fromCodePoint(line.codePointAt(local));
        const sourceOffset = offset + local;
        local += char.length;
        if (char === "\r") continue;
        const visual = map.toVisual(sourceOffset, 1), next = map.toVisual(sourceOffset + char.length, -1);
        const type = visual == null ? "unmapped" : blockType(doc, visual);
        let ok = visual != null && next != null && next > visual && doc.textBetween(visual, next, "") === char;
        if (ok) {
          const replacement = char === "X" ? "Y" : "X";
          const tr = before.tr.insertText(replacement, visual, next);
          const plan = planTransaction({ before, after: before.apply(tr), source, format, map, transactions: [tr] });
          const nativeReplacement = expectedReplacements.get(`${lineNo}:${local - char.length}`) ?? replacement;
          ok = plan?.source === source.slice(0, sourceOffset) + nativeReplacement + source.slice(sourceOffset + char.length);
        }
        const bucket = totals[format].misses[type] ??= { ok: 0, n: 0 };
        bucket.n++; totals[format].n++; row.n++;
        if (ok) { bucket.ok++; totals[format].ok++; row.ok++; }
        else if (jsonOutput) failures.push({ sourceOffset, line: lineNo, column: local - char.length, type });
        else {
          totals[format].failures.push(`${file}:${lineNo}:${local - char.length + 1}:${type}`);
          row.failures.push(`${lineNo}:${type}`);
        }
      }
  }
  measurements.push({ file, format, sha256: digest, sourceCodepoints: [...source].length,
    topLevelBlocks: doc.childCount, nonTextAtoms, ok: row.ok, n: row.n,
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
      worst: worst ? { file: worst.file, ok: worst.ok, n: worst.n, ratio: worst.ratio } : null };
    continue;
  }
  if (worst) log(`worst ${format}: ${worst.file}: ${worst.ok}/${worst.n} (${(100 * worst.ok / worst.n).toFixed(1)}%)`);
  log(`pooled ${format}: ${row.ok}/${row.n} (${pct}%)`);
  for (const [type, counts] of Object.entries(row.misses)) log(`  ${type}: ${counts.ok}/${counts.n}`);
  if (row.failures.length) log(`  failures: ${row.failures.slice(0, 12).join(", ")}${row.failures.length > 12 ? ` … ${row.failures.length - 12} more` : ""}`);
}
log("Coverage measures whether a single annotated source codepoint can be replaced through the native PM planner. It does not measure IME, collaboration, or representative corpus quality.");

if (jsonOutput) console.log(JSON.stringify({ files: measurements, formats }));
