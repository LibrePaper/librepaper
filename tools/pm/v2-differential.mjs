// Compare identical, independently annotated codepoints, not pooled percentages.
// Usage: node tools/pm/v2-differential.mjs <root> [manifest.json] [--json] [--samples=4]
// Runs the existing frozen V1 and current V2 coverage drivers with the SAME manifest.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { manuscriptSpanRanges } from "./manuscript-span-ranges.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2), json = args.includes("--json");
const sampleOption = args.find(arg => arg.startsWith("--samples="));
const sampleLimit = sampleOption ? Number(sampleOption.slice(10)) : 4;
const positional = args.filter(arg => arg !== "--json" && arg !== sampleOption);
if (positional.length < 1 || positional.length > 2 || !Number.isInteger(sampleLimit) || sampleLimit < 0 || sampleLimit > 100 || positional.some(arg => arg.startsWith("--")))
  throw new Error("Usage: node tools/pm/v2-differential.mjs <root> [manifest.json] [--json] [--samples=4]");
const root = path.resolve(positional[0]), manifest = path.resolve(positional[1] || path.join(here, "manuscript-expanded.json"));
const manifestBytes = fs.readFileSync(manifest), documents = JSON.parse(manifestBytes);
const digest = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
function coverage(script) {
  const result = spawnSync(process.execPath, [...process.execArgv, path.join(here, script), root, manifest, "--json"], { encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(`${script} failed: ${result.error?.message || result.stderr.trim() || `exit ${result.status}`}`);
  const report = JSON.parse(result.stdout);
  if (!Array.isArray(report.files)) throw new Error(`${script}: missing per-file outcomes`);
  const rows = new Map();
  for (const row of report.files) {
    const key = `${row.format}:${row.file}`;
    if (rows.has(key)) throw new Error(`${script}: duplicate file ${key}`);
    rows.set(key, row);
  }
  return rows;
}
const v1 = coverage("manuscript-coverage.mjs"), v2 = coverage("v2-corpus.mjs");
const counts = () => ({ both: 0, gained: 0, lost: 0, neither: 0, total: 0 });
const totals = counts(), formats = {}, files = [], seen = new Set();
for (const item of documents) {
  const key = `${item.format}:${item.file}`;
  if (seen.has(key)) throw new Error(`Duplicate manifest file ${key}`);
  seen.add(key);
  const source = fs.readFileSync(path.resolve(root, item.file), "utf8"), sha256 = digest(source);
  if (sha256 !== item.sha256?.toLowerCase()) throw new Error(`${key}: source digest differs from annotation`);
  const points = new Map();
  for (const range of manuscriptSpanRanges(source, item.spans)) for (let column = range.from; column < range.to;) {
    const char = String.fromCodePoint(range.line.codePointAt(column)), offset = range.offset + column;
    points.set(offset, { line: range.lineNo, column, codepoint: `U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}` });
    column += char.length;
  }
  const failures = (report, label) => {
    if (!report || report.sha256 !== sha256 || report.n !== points.size || !Array.isArray(report.failures) || report.failures.length !== report.n - report.ok)
      throw new Error(`${key}: ${label} digest/count/outcome mismatch`);
    const result = new Map();
    for (const failure of report.failures) {
      const point = points.get(failure.sourceOffset);
      if (!point || point.line !== failure.line || point.column !== failure.column || result.has(failure.sourceOffset))
        throw new Error(`${key}: ${label} failure outside the exact annotation partition`);
      result.set(failure.sourceOffset, failure.type);
    }
    return result;
  };
  const left = failures(v1.get(key), "V1"), right = failures(v2.get(key), "V2");
  const row = { file: item.file, format: item.format, sha256, ...counts(), lines: [], samples: { gained: [], lost: [], neither: [] } }, lines = new Map();
  const pooled = formats[item.format] ??= counts();
  for (const [sourceOffset, point] of points) {
    const first = left.has(sourceOffset), second = right.has(sourceOffset);
    const outcome = first ? second ? "neither" : "gained" : second ? "lost" : "both";
    if (!lines.has(point.line)) lines.set(point.line, { line: point.line, ...counts() });
    for (const bucket of [row, lines.get(point.line), pooled, totals]) { bucket[outcome]++; bucket.total++; }
    const samples = row.samples[outcome];
    if (samples && samples.length < sampleLimit) samples.push({ sourceOffset, line: point.line, column: point.column + 1,
      codepoint: point.codepoint, v1: first ? left.get(sourceOffset) : "ok", v2: second ? right.get(sourceOffset) : "ok" });
  }
  row.lines = [...lines.values()];
  files.push(row);
}
if (v1.size !== seen.size || v2.size !== seen.size) throw new Error("Coverage output contains files outside the shared manifest");
const report = { manifestSha256: digest(manifestBytes), units: "Unicode codepoints; sample columns are 1-based UTF-16", totals, formats, files };
if (json) console.log(JSON.stringify(report));
else {
  const show = row => `both=${row.both} gained=${row.gained} lost=${row.lost} neither=${row.neither} total=${row.total}`;
  for (const row of files) {
    console.log(`${row.file} [${row.format}] ${show(row)}`);
    for (const line of row.lines) console.log(`  line ${line.line}: ${show(line)}`);
    for (const [outcome, samples] of Object.entries(row.samples)) if (samples.length)
      console.log(`  ${outcome} samples: ${samples.map(point => `${point.line}:${point.column} ${point.codepoint} (${point.v1}->${point.v2})`).join(", ")}`);
  }
  for (const [format, row] of Object.entries(formats)) console.log(`pooled ${format}: ${show(row)}`);
  console.log(`total ${show(totals)}`);
  console.log("gained=V2 only; lost=V1 only; both=both exact; neither=neither exact. This is single-codepoint editing coverage, not browser/IME/collaboration parity.");
}
