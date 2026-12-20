import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const usage = "Usage: node tools/test/history.mjs [--json] REPORT... (oldest first)";
const statuses = new Set(["passed", "skipped", "failed", "timeout", "missing-prerequisite", "interrupted", "not-run"]);
const failures = ["failed", "timeout"];
const validDuration = (value) => Number.isFinite(value) && value >= 0;

function readReport(path) {
  let contents;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(`Cannot read browser report ${path}: ${error.message}`);
  }

  let report;
  try {
    report = JSON.parse(contents);
  } catch {
    throw new Error(`Invalid browser report ${path}: malformed JSON`);
  }

  function invalid(reason) {
    throw new Error(`Invalid browser report ${path}: ${reason}`);
  }

  if (!Number.isInteger(report?.workers) || report.workers < 1 ||
      !validDuration(report.durationMs) || !Array.isArray(report.results)) {
    invalid("expected positive workers, nonnegative durationMs and a results array");
  }

  if (report.revision != null && (typeof report.revision !== "string" || !report.revision.trim())) {
    invalid("expected a nonempty revision or null");
  }
  if (report.startedAt != null && (typeof report.startedAt !== "string" || !Number.isFinite(Date.parse(report.startedAt)))) {
    invalid("expected a valid startedAt timestamp or null");
  }

  const names = new Set();
  function validOutcome(result) {
    return statuses.has(result?.status) &&
      (result.status === "not-run" ? result.durationMs === undefined || validDuration(result.durationMs) : validDuration(result.durationMs));
  }
  for (const result of report.results) {
    if (!validOutcome(result) || typeof result.name !== "string" || !result.name || names.has(result.name)) {
      invalid("expected unique named results with a valid status and duration");
    }
    if (result.skips !== undefined &&
        (!Array.isArray(result.skips) || result.skips.some((skip) => typeof skip !== "string"))) {
      invalid(`invalid skips for ${result.name}`);
    }
    names.add(result.name);
  }
  return report;
}

function increment(counts, status) {
  counts[status] = (counts[status] ?? 0) + 1;
}

export function summarizeHistory(paths) {
  if (!paths.length) throw new Error(usage);
  const files = new Map();
  const groups = new Map();
  const reports = paths.map((path) => {
    const { workers, durationMs, results, revision = null, startedAt = null } = readReport(path);
    if (!groups.has(workers)) groups.set(workers, { workers, runs: 0, totalDurationMs: 0, outcomes: {} });
    const group = groups.get(workers);
    group.runs++;
    group.totalDurationMs += durationMs;

    for (const { name, status, durationMs, skips = [] } of results) {
      if (!files.has(name)) files.set(name, { name, outcomes: {}, observations: [] });
      const file = files.get(name);
      increment(group.outcomes, status);
      increment(file.outcomes, status);
      file.observations.push({ report: path, workers, revision, startedAt, status, durationMs: durationMs ?? null, skips });
    }
    return { path, workers, durationMs, revision, startedAt };
  });

  const orderedFiles = [...files.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const file of orderedFiles) {
    const timings = new Map();
    const outcomesByRevision = new Map();
    for (const { workers, status, durationMs, skips, revision } of file.observations) {
      if (status === "passed") {
        const scenarios = [...new Set(skips)].sort();
        const key = JSON.stringify([workers, scenarios]);
        if (!timings.has(key)) {
          timings.set(key, { workers, skips: scenarios, firstDurationMs: durationMs, lastDurationMs: durationMs, passes: 0 });
        }
        const timing = timings.get(key);
        timing.lastDurationMs = durationMs;
        timing.passes++;
      }
      if (revision) {
        if (!outcomesByRevision.has(revision)) outcomesByRevision.set(revision, new Set());
        outcomesByRevision.get(revision).add(status);
      }
    }
    file.durationChanges = [...timings.values()]
      .filter(({ passes }) => passes > 1)
      .map((timing) => ({ ...timing, changeMs: timing.lastDurationMs - timing.firstDurationMs }));
    file.intermittent = [...outcomesByRevision.values()]
      .some((outcomes) => outcomes.has("passed") && failures.some((status) => outcomes.has(status)));
  }
  return { reports, workerCounts: [...groups.values()].sort((a, b) => a.workers - b.workers), files: orderedFiles };
}

function formatCounts(counts) {
  return Object.entries(counts).map(([status, count]) => `${count} ${status}`).join(", ");
}

export function formatHistory({ reports, workerCounts, files }) {
  const lines = [`Browser history (${reports.length} reports, oldest first)`];
  for (const group of workerCounts) {
    const outcomes = formatCounts(group.outcomes);
    const workers = group.workers === 1 ? "worker" : "workers";
    const runs = group.runs === 1 ? "run" : "runs";
    lines.push(`  ${group.workers} ${workers}: ${group.runs} ${runs}, ${group.totalDurationMs} ms total${outcomes ? `, ${outcomes}` : ""}`);
  }
  for (const file of files) {
    const trend = file.observations
      .map(({ status, durationMs, skips }) => {
        if (durationMs === null) return status;
        const label = skips.length === 1 ? "partial skip" : "partial skips";
        const partial = status === "passed" && skips.length ? `, ${skips.length} ${label}` : "";
        return `${durationMs} ms (${status}${partial})`;
      })
      .join(" → ");
    const intermittent = file.intermittent ? ", intermittent" : "";
    lines.push(`  ${file.name}: ${trend}${intermittent}`);
    for (const { workers, skips, changeMs } of file.durationChanges) {
      const sign = changeMs > 0 ? "+" : "";
      const scenarios = skips.length ? `; skips: ${skips.join(", ")}` : "";
      lines.push(`    ${sign}${changeMs} ms across passes (${workers} ${workers === 1 ? "worker" : "workers"}${scenarios})`);
    }
  }
  return lines.join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const paths = args.filter((arg) => arg !== "--json");
    if (paths.some((arg) => arg.startsWith("--"))) throw new Error(usage);
    const history = summarizeHistory(paths);
    console.log(args.includes("--json") ? JSON.stringify(history, null, 2) : formatHistory(history));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
