import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const usage = "Usage: node tools/test/history.mjs [--json] REPORT... (oldest first)";
const statuses = new Set(["passed", "skipped", "failed", "timeout", "missing-prerequisite", "interrupted", "not-run"]);
const unexpected = new Set(["failed", "timeout", "missing-prerequisite"]);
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

  const names = new Set();
  function validOutcome(result) {
    return statuses.has(result?.status) &&
      (result.status === "not-run" ? result.durationMs === undefined || validDuration(result.durationMs) : validDuration(result.durationMs));
  }
  for (const result of report.results) {
    if (!validOutcome(result) || typeof result.name !== "string" || !result.name || names.has(result.name)) {
      invalid("expected unique named results with a valid status and duration");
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
    const { workers, durationMs, results } = readReport(path);
    if (!groups.has(workers)) groups.set(workers, { workers, runs: 0, totalDurationMs: 0, outcomes: {} });
    const group = groups.get(workers);
    group.runs++;
    group.totalDurationMs += durationMs;

    for (const { name, status, durationMs } of results) {
      if (!files.has(name)) files.set(name, { name, outcomes: {}, observations: [] });
      const file = files.get(name);
      increment(group.outcomes, status);
      increment(file.outcomes, status);
      file.observations.push({ report: path, workers, status, durationMs: durationMs ?? null });
    }
    return { path, workers, durationMs };
  });

  const orderedFiles = [...files.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const file of orderedFiles) {
    const durations = file.observations.filter(({ status }) => status === "passed").map(({ durationMs }) => durationMs);
    file.firstPassedDurationMs = durations[0] ?? null;
    file.lastPassedDurationMs = durations.at(-1) ?? null;
    file.passedDurationChangeMs = durations.length > 1 ? durations.at(-1) - durations[0] : null;
    file.intermittent = Boolean(file.outcomes.passed && [...unexpected].some((status) => file.outcomes[status]));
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
      .map(({ status, durationMs }) => durationMs === null ? status : `${durationMs} ms (${status})`)
      .join(" → ");
    const intermittent = file.intermittent ? ", intermittent" : "";
    lines.push(`  ${file.name}: ${trend}${intermittent}`);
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
