import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Line and branch percentages measured with the focused coverage.sh suite.
export const floors = {
  "project-session": [98.40, 91.33],
  "document-session": [100.00, 92.68],
  "editor-controller": [100.00, 95.08],
  "edit-transactions": [99.68, 93.49],
  "edit-history": [100.00, 88.89],
  "offline-persistence": [94.23, 82.16],
};

const webRoot = fileURLToPath(new URL("../../web/", import.meta.url));

function percentage(covered, total) {
  if (!Number.isSafeInteger(total) || total <= 0 ||
      !Number.isSafeInteger(covered) || covered < 0 || covered > total) {
    throw new Error("Invalid Node coverage counters");
  }
  return (100 * covered / total).toFixed(2);
}

export function regressions(summary, baseline = floors) {
  if (!Array.isArray(summary?.files)) throw new Error("No Node coverage summary");
  const rows = new Map();
  for (const file of summary.files) {
    const path = resolve(webRoot, file.path);
    if (rows.has(path)) throw new Error(`Duplicate coverage row for ${file.path}`);
    rows.set(path, file);
  }

  const failures = [];
  for (const [module, [lineFloor, branchFloor]] of Object.entries(baseline)) {
    const file = rows.get(resolve(webRoot, "src/lib", `${module}.js`));
    if (!file) {
      failures.push(`No coverage reported for ${module}.js`);
      continue;
    }
    const metrics = [
      ["line", percentage(file.coveredLineCount, file.totalLineCount), lineFloor],
      ["branch", percentage(file.coveredBranchCount, file.totalBranchCount), branchFloor],
    ];
    for (const [metric, actual, minimum] of metrics) {
      if (Number(actual) < minimum) {
        failures.push(`${module}.js ${metric} coverage ${actual}% fell below ${minimum.toFixed(2)}%`);
      }
    }
  }
  return failures;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [coverage, counts] = process.argv.slice(2);
  try {
    const tests = JSON.parse(readFileSync(counts, "utf8"));
    if (!Number.isSafeInteger(tests.passed) || tests.passed <= 0) throw new Error("No workspace tests passed");
    const failures = regressions(JSON.parse(readFileSync(coverage, "utf8")));
    for (const failure of failures) console.error(failure);
    if (failures.length) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
