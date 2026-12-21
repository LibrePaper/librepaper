// From web/: node tools/compiler-visual/ux/matrix.mjs [--report-only] <output-dir>
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const reportOnly = args[0] === "--report-only";
if (reportOnly) args.shift();
if (args.length !== 1 || args[0].startsWith("-")) {
  throw Error("Usage: node matrix.mjs [--report-only] <output-dir>");
}

const [directory] = args;
const script = name => fileURLToPath(new URL(name + ".mjs", import.meta.url));
const parse = text => text.split("\n").filter(line => line.trim()).map(line => JSON.parse(line));
const key = row => row.format + "/" + row.id;
const modes = [["normal", "0"], ["deep", "1"]];
const logs = modes.map(([name]) => join(directory, name + ".jsonl"));
const report = join(directory, "index.html");
const env = { ...process.env, CASES: "^(workflow|journey)-" };
delete env.RECORD;
delete env.REPLAY;
const planned = new Set();
const recorded = new Set();

function problem(message) {
  console.error(message);
  process.exitCode = 1;
}

if (!reportOnly) mkdirSync(directory);

for (const [i, [name, deep]] of modes.entries()) {
  const path = logs[i];
  const run = [script("run")];
  const plan = parse(execFileSync(process.execPath, run, {
    env: { ...env, DEEP: deep, LIST: "1" }, encoding: "utf8",
  }));
  const remaining = new Set();
  for (const row of plan) {
    const cell = key(row);
    if (planned.has(cell)) problem("Duplicate planned cell: " + cell);
    planned.add(cell);
    remaining.add(cell);
  }
  if (!reportOnly) {
    const fd = openSync(path, "wx");
    try {
      const result = spawnSync(process.execPath, run, {
        env: { ...env, DEEP: deep, LIST: "0" }, stdio: ["ignore", fd, "inherit"],
      });
      if (result.status !== 0) problem(name + " run failed: " + (result.error ?? result.signal ?? result.status));
    } finally {
      closeSync(fd);
    }
  }
  for (const row of parse(readFileSync(path, "utf8"))) {
    const cell = key(row);
    if (recorded.has(cell)) problem("Duplicate result: " + cell);
    else if (!remaining.delete(cell)) problem("Unexpected " + name + " result: " + cell);
    recorded.add(cell);
    if (row.status !== "pass" && row.status !== "unsupported") problem("Failed: " + cell);
  }
  for (const cell of remaining) problem("Missing " + name + " result: " + cell);
}

const html = execFileSync(process.execPath, [script("report"), ...logs], { maxBuffer: 32 * 1024 * 1024 });
writeFileSync(report, html, { flag: reportOnly ? "w" : "wx" });
console.log(report);
