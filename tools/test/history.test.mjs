import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { formatHistory, summarizeHistory } from "./history.mjs";

const cli = fileURLToPath(new URL("./history.mjs", import.meta.url));

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "librepaper-browser-history-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return {
    dir,
    report(name, data) {
      const path = join(dir, name);
      writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data));
      return path;
    },
  };
}

test("summarizes actual observations in argument order and groups wall times by workers", (t) => {
  const { report } = fixture(t);
  const oldest = report("z.json", {
    workers: 2,
    durationMs: 120,
    revision: "abc",
    startedAt: "2026-01-01T00:00:00.000Z",
    durations: { "cached.mjs": 23 },
    results: [
      { name: "alpha.mjs", status: "passed", durationMs: 30 },
      { name: "beta.mjs", status: "not-run" },
      { name: "gamma.mjs", status: "missing-prerequisite", durationMs: 1, skips: ["Missing WASM asset"] },
    ],
  });
  const middle = report("b.json", {
    workers: 1,
    durationMs: 90,
    revision: "abc",
    results: [{ name: "alpha.mjs", status: "failed", durationMs: 10 }],
  });
  const newest = report("a.json", {
    workers: 2,
    durationMs: 100,
    revision: "def",
    results: [
      { name: "alpha.mjs", status: "passed", durationMs: 40 },
      { name: "beta.mjs", status: "skipped", durationMs: 2 },
      { name: "gamma.mjs", status: "passed", durationMs: 12, skips: ["Skipped optional scenario"] },
    ],
  });

  const history = summarizeHistory([oldest, middle, newest]);
  assert.deepEqual(history.reports.map(({ path }) => path), [oldest, middle, newest]);
  assert.deepEqual(history.workerCounts, [
    { workers: 1, runs: 1, totalDurationMs: 90, outcomes: { failed: 1 } },
    { workers: 2, runs: 2, totalDurationMs: 220, outcomes: { passed: 3, "not-run": 1, "missing-prerequisite": 1, skipped: 1 } },
  ]);
  const [alpha, beta, gamma] = history.files;
  assert.equal(history.files.length, 3);
  assert.deepEqual(alpha.durationChanges, [
    { workers: 2, skips: [], firstDurationMs: 30, lastDurationMs: 40, passes: 2, changeMs: 10 },
  ]);
  assert.equal(alpha.observations[0].revision, "abc");
  assert.equal(alpha.observations[0].startedAt, "2026-01-01T00:00:00.000Z");
  assert.equal(alpha.intermittent, true);
  assert.equal(beta.intermittent, false);
  assert.equal(beta.observations[0].durationMs, null);
  assert.equal(gamma.intermittent, false);
  assert.deepEqual(gamma.observations[0].skips, ["Missing WASM asset"]);
  assert.deepEqual(gamma.observations[1].skips, ["Skipped optional scenario"]);
  assert.match(formatHistory(history), /gamma\.mjs: 1 ms \(missing-prerequisite\) → 12 ms \(passed, 1 partial skip\)/);
  assert.match(formatHistory(history), /alpha\.mjs: 30 ms \(passed\) → 10 ms \(failed\) → 40 ms \(passed\), intermittent/);

  const result = spawnSync(process.execPath, [cli, "--json", oldest, middle, newest], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), history);
});

test("reports missing inputs and identifies invalid report paths", (t) => {
  const { dir, report } = fixture(t);
  const malformed = report("malformed.json", "{");
  const invalid = report("invalid.json", { workers: 1, durationMs: 1, results: [null] });

  assert.throws(() => summarizeHistory([]), /Usage:.*REPORT/);
  assert.throws(() => summarizeHistory([join(dir, "missing.json")]), /Cannot read browser report .*missing\.json/);
  assert.throws(() => summarizeHistory([malformed]), /Invalid browser report .*malformed\.json: malformed JSON/);
  const result = spawnSync(process.execPath, [cli, invalid], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid browser report .*invalid\.json: expected unique named results/);
});

test("splits timings by worker count and skipped scenarios and requires a shared revision for intermittency", (t) => {
  const { report } = fixture(t);
  const inputs = [
    { workers: 1, status: "passed", durationMs: 20, skips: ["a", "b"] },
    { workers: 2, status: "passed", durationMs: 10, skips: ["a", "b"] },
    { workers: 1, status: "passed", durationMs: 25, skips: ["a"], revision: "a" },
    { workers: 1, status: "passed", durationMs: 30, skips: ["b", "a"] },
    { workers: 1, status: "failed", durationMs: 50 },
    { workers: 1, status: "timeout", durationMs: 60, revision: "b" },
  ];
  const paths = inputs.map(({ workers, revision, ...result }, index) =>
    report(`${index}.json`, { workers, revision, durationMs: 100, results: [{ name: "case.mjs", ...result }] }));
  const [file] = summarizeHistory(paths).files;
  assert.equal(file.intermittent, false);
  assert.equal(file.observations[0].revision, null);
  assert.equal(file.observations[0].startedAt, null);
  assert.deepEqual(file.durationChanges, [
    { workers: 1, skips: ["a", "b"], firstDurationMs: 20, lastDurationMs: 30, passes: 2, changeMs: 10 },
  ]);
});
