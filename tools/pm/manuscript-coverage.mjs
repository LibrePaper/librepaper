// Probe native source coverage for annotated manuscript line spans.
// Usage: node tools/pm/manuscript-coverage.mjs <fixture-root> [manifest.json]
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

const root = process.argv[2];
if (!root) throw new Error("Usage: node tools/pm/manuscript-coverage.mjs <fixture-root> [manifest.json]");
const here = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = process.argv[3] || path.join(here, "manuscript-spans.json");
const documents = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const totals = Object.fromEntries(["latex", "markdown", "quarto", "typst"].map(format => [format, { ok: 0, n: 0, misses: {}, failures: [] }]));

const documentResults = [];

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
        else { totals[format].failures.push(`${file}:${lineNo}:${local - char.length + 1}:${type}`); row.failures.push(`${lineNo}:${type}`); }
      }
  }
  documentResults.push({ file, format, ...row });
  console.log(`${file} exclusions: ${item.exclusions || "not specified"}`);
  if (row.failures.length) console.log("Uneditable lines", [...new Set(row.failures)].join(", "));
  const percent = row.n ? (100 * row.ok / row.n).toFixed(1) : "n/a";
  console.log(`${url || file} [${format}]: ${row.ok}/${row.n} (${percent}%)`);
}
for (const [format, row] of Object.entries(totals)) {
  const pct = row.n ? (100 * row.ok / row.n).toFixed(1) : "n/a";
  const candidates = documentResults.filter(item => item.format === format && item.n);
  const worst = candidates.reduce((found, item) => !found || item.ok / item.n < found.ok / found.n ? item : found, null);
  if (worst) console.log(`worst ${format}: ${worst.file}: ${worst.ok}/${worst.n} (${(100 * worst.ok / worst.n).toFixed(1)}%)`);
  console.log(`pooled ${format}: ${row.ok}/${row.n} (${pct}%)`);
  for (const [type, counts] of Object.entries(row.misses)) console.log(`  ${type}: ${counts.ok}/${counts.n}`);
  if (row.failures.length) console.log(`  failures: ${row.failures.slice(0, 12).join(", ")}${row.failures.length > 12 ? ` … ${row.failures.length - 12} more` : ""}`);
}
console.log("Coverage measures whether a single annotated source codepoint can be replaced through the native PM planner. It does not measure IME, collaboration, or representative corpus quality.");
