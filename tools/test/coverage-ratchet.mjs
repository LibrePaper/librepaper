import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Line and branch percentages measured with the focused coverage.sh suite.
export const floors = {
  "project-session": [98.40, 91.33],
  "document-session": [100.00, 92.68],
  "editor-controller": [100.00, 95.08],
  "edit-transactions": [99.68, 94.61],
  "edit-history": [100.00, 88.89],
  "offline-persistence": [94.23, 82.16],
};

export function regressions(tap, baseline = floors) {
  const rows = new Map();
  for (const [, module, line, branch] of tap.matchAll(/^#\s+([\w-]+)\.js[ \t]+\|[ \t]+(\d+\.\d+)[ \t]+\|[ \t]+(\d+\.\d+)[ \t]+\|/gm)) {
    if (!Object.hasOwn(baseline, module)) continue;
    if (rows.has(module)) throw new Error(`Duplicate coverage row for ${module}.js`);
    rows.set(module, [Number(line), Number(branch)]);
  }

  const failures = [];
  for (const [module, minimum] of Object.entries(baseline)) {
    const actual = rows.get(module);
    if (!actual) {
      failures.push(`No coverage reported for ${module}.js`);
      continue;
    }
    for (const [index, metric] of ["line", "branch"].entries()) {
      if (actual[index] < minimum[index]) {
        failures.push(`${module}.js ${metric} coverage ${actual[index].toFixed(2)}% fell below ${minimum[index].toFixed(2)}%`);
      }
    }
  }
  return failures;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [input] = process.argv.slice(2);
  try {
    const failures = regressions(readFileSync(input, "utf8"));
    for (const failure of failures) console.error(failure);
    if (failures.length) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
