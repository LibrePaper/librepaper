// Run the same live editor workload as the ad hoc benchmark with a fixed matrix.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const formats = ["latex", "typst", "markdown", "quarto", "org"];
const positions = ["plain-interior", "rich-marker", "plain-end"];
const bytes = 32 * 1024;
const samples = 150;
const budget = process.env.CI ? { inputHandler: 50, frame: 100 } : { inputHandler: 25, frame: 50 };

// Inherited trial selectors can choose a different browser or driver, replace
// the benchmark entirely, or reduce its workload to one format.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^LIBREPAPER_PM_/i.test(key)));
env.LIBREPAPER_PM_V2_BENCH = "1";
env.LIBREPAPER_PM_V2_BYTES = String(bytes);
const browserTest = fileURLToPath(new URL("./prosemirror-browser.mjs", import.meta.url));
const result = spawnSync(process.execPath, [browserTest], { env, encoding: "utf8" });
process.stdout.write(result.stdout || "");
process.stderr.write(result.stderr || "");
if (result.error) throw result.error;
assert.equal(result.status, 0, `Visual typing benchmark failed${result.signal ? ` with ${result.signal}` : ""}`);

const report = result.stdout.split(/\r?\n/).find((line) => line.startsWith('{"v2AppBench":'));
assert.ok(report, "Visual typing benchmark did not emit timing evidence");
const { v2AppBench } = JSON.parse(report);
assert.ok(Array.isArray(v2AppBench));
const nameOf = ({ format, kind }) => `${format}/${kind}`;
assert.deepEqual(
  v2AppBench.map(nameOf).sort(),
  formats.flatMap((format) => positions.map((kind) => nameOf({ format, kind }))).sort(),
  "Visual typing benchmark must report exactly one result per format and position",
);

const failures = [];
for (const entry of v2AppBench) {
  const name = nameOf(entry);
  if (!Number.isInteger(entry.characters) || entry.characters < bytes) {
    failures.push(`${name} used ${entry.characters} characters, expected at least ${bytes} ASCII characters`);
  }
  for (const [metric, limit] of Object.entries(budget)) {
    const { count, p95 } = entry[metric] ?? {};
    if (count !== samples || !Number.isFinite(p95) || p95 < 0) {
      failures.push(`${name} ${metric} needs ${samples} samples and a finite p95 (got count ${count}, p95 ${p95})`);
    } else if (p95 > limit) {
      failures.push(`${name} ${metric} p95 was ${p95} ms (limit ${limit} ms)`);
    }
  }
}

console.log(JSON.stringify({
  visualTypingBudget: {
    cases: v2AppBench.length,
    samplesPerCase: samples,
    minimumBytes: bytes,
    p95BudgetMs: budget,
    failures,
  },
}));
assert.deepEqual(failures, [], "Visual typing exceeded its budget or produced incomplete timing evidence");
