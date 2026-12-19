// Run from a prepared checkout: node tools/test/mutations.mjs
// Prepare web dependencies and messages with bun install and bun run i18n in web/.
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const webRoot = fileURLToPath(new URL("../../web/", import.meta.url));
const transactions = "tests/unit/edit-transactions.mjs";
const session = "tests/unit/project-session.mjs";
const replay = {
  suite: "tests/unit/workspace-trace.mjs",
  seed: 42,
  assertion: "transport acknowledgement versus durability",
};
const nodeTest = ["--experimental-transform-types", "--import", "./tests/helpers/ts-resolve.mjs", "--test", "--test-reporter=tap"];

export const pilot = [
  {
    name: "accept stale revision",
    file: "src/lib/edit-transactions.js",
    suites: [transactions],
    before: "plan.baseRevision !== live.revision || ",
    after: "",
  },
  {
    name: "allow read-only rename",
    file: "src/lib/project-session.js",
    suites: [session],
    before: "renameFile(id, path, kind) {\n      if (!mayEdit) throw new Error(m.common_project_read_only());",
    after: "renameFile(id, path, kind) {",
  },
  {
    name: "treat transport acknowledgement as durable",
    file: "src/lib/project-session.js",
    suites: [session],
    replay: true,
    before: "    acknowledge(upTo) {\n      if (left) return;",
    after: "    acknowledge(upTo) {\n      if (left) return;\n      mergeDurableCoverage(encode(doc.oplogVersion().encode()));",
  },
  {
    name: "drop boundary after isolated edit",
    file: "src/lib/edit-history.js",
    suites: [transactions, "tests/unit/edit-history.mjs"],
    before: "isolateUndo || currentManager === isolatedManager ? currentManager : null",
    after: "isolateUndo ? currentManager : null",
  },
];

export function substitute(source, { name, before, after }) {
  const first = source.indexOf(before);
  if (!before || before === after || first === -1 || source.indexOf(before, first + 1) !== -1) {
    throw new Error(`Stale mutation "${name}": expected exactly one substitution`);
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}

export function outcome({ status, signal, error, stdout = "" }) {
  if (error || signal) return "error";
  if (status === 0 && /^# pass [1-9]\d*$/m.test(stdout)) return "passed";
  if (status !== 1) return "error";

  const failures = stdout.split(/^not ok /m).slice(1);
  // Named node:test cases report the assertion in YAML. Older top-level
  // assertion scripts instead emit the uncaught assertion as a TAP comment.
  if (failures.length && failures.every(failure => /^  code: ['"]?ERR_ASSERTION['"]?\s*$/m.test(failure))) {
    return "killed";
  }
  if (failures.length === 1 && /^#\s+(?:code:\s+['"]ERR_ASSERTION['"]|AssertionError \[ERR_ASSERTION\]:)/m.test(stdout) &&
      /^  code: ['"]?ERR_TEST_FAILURE['"]?\s*$/m.test(failures[0])) {
    return "killed";
  }
  return "error";
}

function runSuite(workspace, suite, { args = [], env = process.env } = {}) {
  return spawnSync(process.execPath, [...nodeTest, ...args, suite], {
    cwd: workspace, env, encoding: "utf8", timeout: 120_000, maxBuffer: 4 * 1024 * 1024,
  });
}

function reportFailure(label, result) {
  process.stderr.write(`${label}\n${result.error?.message ?? result.signal ?? ""}\n${result.stdout ?? ""}${result.stderr ?? ""}`);
}

const replayPattern = `^workspace state trace seed ${replay.seed}$`;
function runReplay(workspace) {
  return runSuite(workspace, replay.suite, {
    args: [`--test-name-pattern=${replayPattern}`],
    env: { ...process.env, WORKSPACE_TRACE_SEED: String(replay.seed) },
  });
}

function replayEvidence(result) {
  if (outcome(result) !== "killed") return null;
  // The trace reports a pretty-printed JSON payload in the TAP assertion.
  const payload = /^([ \t]+)\{\r?\n[\s\S]*?^\1\}\r?$/m.exec(result.stdout);
  if (!payload) return null;
  try {
    const { seed, assertion, minimized } = JSON.parse(payload[0]);
    if (seed !== replay.seed || assertion !== replay.assertion || !Array.isArray(minimized) || !minimized.length) return null;
    return JSON.stringify({ seed, assertion, minimized });
  } catch {
    return null;
  }
}

function verifyReplay(workspace) {
  const first = runReplay(workspace);
  const second = runReplay(workspace);
  const evidence = replayEvidence(first);
  if (!evidence || evidence !== replayEvidence(second)) {
    reportFailure("Generated replay failed to reproduce the expected minimized assertion (first run)", first);
    reportFailure("Generated replay failed to reproduce the expected minimized assertion (second run)", second);
    return false;
  }
  console.log(`Generated replay reproduced twice: ${evidence}`);
  console.log("Replay from the repository root: node tools/test/mutations.mjs");
  return true;
}

async function main() {
  const workspace = await mkdtemp(join(tmpdir(), "librepaper-mutations-"));
  try {
    for (const entry of ["src", "tests", "package.json"]) {
      await cp(join(webRoot, entry), join(workspace, entry), { recursive: true });
    }
    await symlink(join(webRoot, "node_modules"), join(workspace, "node_modules"), "dir");

    const originals = await Promise.all(pilot.map(async mutation => {
      const file = join(workspace, mutation.file);
      const source = await readFile(file, "utf8");
      return { file, source, changed: substitute(source, mutation) };
    }));
    for (const suite of new Set(pilot.flatMap(mutation => mutation.suites))) {
      const control = runSuite(workspace, suite);
      if (outcome(control) !== "passed") {
        reportFailure(`Control failed: ${suite}`, control);
        return 1;
      }
      console.log(`Control passed: ${suite}`);
    }
    const controlReplay = runReplay(workspace);
    if (outcome(controlReplay) !== "passed") {
      reportFailure(`Control failed: ${replay.suite} seed ${replay.seed}`, controlReplay);
      return 1;
    }
    console.log(`Control passed: ${replay.suite} seed ${replay.seed}`);

    let failed = false;
    for (const [index, mutation] of pilot.entries()) {
      const { file, source, changed } = originals[index];
      await writeFile(file, changed);
      try {
        let killed = false;
        for (const suite of mutation.suites) {
          const result = runSuite(workspace, suite);
          const status = outcome(result);
          if (status === "error") {
            reportFailure(`Runner error: ${mutation.name} in ${suite}`, result);
            failed = true;
          } else {
            console.log(`${status === "passed" ? "Survived" : "Killed"}: ${mutation.name} in ${suite}`);
            killed ||= status === "killed";
          }
        }
        failed ||= !killed;
        if (mutation.replay && !verifyReplay(workspace)) failed = true;
      } finally {
        await writeFile(file, source);
      }
    }
    return Number(failed);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
