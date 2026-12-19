// Run from a prepared checkout: node tools/test/mutations.mjs
// Prepare web dependencies and messages with bun install and bun run i18n in web/.
// Add --extended for the larger campaign, --filter <substring> to select by
// mutation name, and --report <file> to write the results as JSON.
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const webRoot = fileURLToPath(new URL("../../web/", import.meta.url));
const transactions = "tests/unit/edit-transactions.mjs";
const session = "tests/unit/project-session.mjs";
const offline = "tests/unit/offline-persistence.mjs";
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
    file: "src/lib/browser-edit-history.js",
    suites: [transactions, "tests/unit/edit-history.mjs"],
    before: "      isolateNext = isolateUndo;",
    after: "      isolateNext = false;",
  },
  {
    name: "acknowledge a changed source at the old revision",
    file: "src/lib/edit-transactions.js",
    suites: [transactions],
    before: "result.revision > plan.baseRevision",
    after: "result.revision >= plan.baseRevision",
  },
  {
    name: "report undo success without applying the undo",
    file: "src/lib/edit-history.js",
    suites: [transactions, replay.suite],
    before: "  manager.undo();\n  return true;",
    after: "  return true;",
  },
  {
    name: "export an empty catch-up after reconnect",
    file: "src/lib/project-session.js",
    suites: [session, replay.suite],
    before: 'const whole = doc.export({ mode: "update", from });',
    after: 'const whole = doc.export({ mode: "update", from: doc.oplogVersion() });',
  },
  {
    name: "complete a join while a concurrent peer row is missing",
    file: "src/lib/project-session.js",
    suites: [session],
    before: "if (coverage !== 0 && coverage !== 1) {",
    after: "if (coverage === -1) {",
  },
  {
    name: "replace newer durable coverage with an older receipt",
    file: "src/lib/project-session.js",
    suites: [session],
    before: "durableCoverage = mergeVectors(durableCoverage, next);",
    after: "durableCoverage = next;",
  },
  {
    name: "discard deferred offline edits after receiving the server base",
    file: "src/lib/project-session.js",
    suites: [session],
    before: "          noteImport(doc.importBatch(deferred));",
    after: "",
  },
  {
    name: "hide an offline transaction abort from the caller",
    file: "src/lib/offline-persistence.js",
    suites: [offline],
    before: "            events.failed(error);\n            throw error;",
    after: "            events.failed(error);",
  },
  {
    name: "advance the offline vector without storing the edit",
    file: "src/lib/offline-persistence.js",
    suites: [offline],
    before: 'from: VersionVector.decode(persistedVector)',
    after: 'from: doc.oplogVersion()',
  },
  {
    name: "delete delta rows without folding them into the compacted snapshot",
    file: "src/lib/offline-persistence.js",
    suites: [offline],
    before: "merging.import(new Uint8Array(current.snapshot));\n              for (const item of pending) merging.import(new Uint8Array(item.update));",
    after: "merging.import(new Uint8Array(current.snapshot));",
  },
  {
    name: "skip the first byte of each update chunk",
    file: "src/lib/project-session.js",
    suites: [session],
    before: "update.subarray(from, Math.min(update.byteLength, from + UPDATE_CHUNK_BYTES))",
    after: "update.subarray(from + 1, Math.min(update.byteLength, from + UPDATE_CHUNK_BYTES))",
  },
  {
    name: "duplicate a file selected at a stale path",
    file: "src/lib/project-session.js",
    suites: [session],
    before: "const file = this.list().find((file) => file.kind === entry.kind && file.id === entry.id && file.path === entry.path);",
    after: "const file = this.list().find((file) => file.kind === entry.kind && file.id === entry.id);",
  },
  {
    name: "collapse a peer selection to its anchor",
    file: "src/lib/project-session.js",
    suites: [session],
    before: "const head = published.head ? offsetOf(Cursor.decode(published.head)) : from;",
    after: "const head = from;",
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

export async function campaign(extended = false) {
  if (!extended) return pilot;
  const modules = await Promise.all([
    import("./mutations-storage.mjs"),
    import("./mutations-editing.mjs"),
    import("./mutations-review.mjs"),
    import("./mutations-session.mjs"),
  ]);
  return [...pilot, ...modules.flatMap(module => module.mutations)];
}

export function options(args) {
  const parsed = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--extended") {
      parsed.extended = true;
    } else if (flag === "--filter" || flag === "--report") {
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error(`Missing value for ${flag}`);
      parsed[flag.slice(2)] = value;
    } else {
      throw new Error(`Unknown option: ${flag}`);
    }
  }
  return parsed;
}

async function runCampaign(selected, report) {
  const workspace = await mkdtemp(join(tmpdir(), "librepaper-mutations-"));
  try {
    for (const entry of ["src", "tests", "package.json"]) {
      await cp(join(webRoot, entry), join(workspace, entry), { recursive: true });
    }
    await symlink(join(webRoot, "node_modules"), join(workspace, "node_modules"), "dir");
    await symlink(join(webRoot, "vendor"), join(workspace, "vendor"), "dir");

    const controls = [...new Set(selected.flatMap(mutation => mutation.suites))]
      .map(suite => ({ label: suite, run: () => runSuite(workspace, suite) }));
    if (selected.some(mutation => mutation.replay)) {
      controls.push({ label: `${replay.suite} seed ${replay.seed}`, run: () => runReplay(workspace) });
    }
    for (const { label, run } of controls) {
      const control = run();
      const status = outcome(control);
      report.controls.push({ suite: label, status });
      if (status !== "passed") {
        reportFailure(`Control failed: ${label}`, control);
        return 1;
      }
      console.log(`Control passed: ${label}`);
    }

    for (const mutation of selected) {
      const entry = { name: mutation.name, file: mutation.file, status: "error", suites: [] };
      report.mutations.push(entry);
      const file = join(workspace, mutation.file);
      let source;
      let changed;
      try {
        source = await readFile(file, "utf8");
        changed = substitute(source, mutation);
      } catch (error) {
        entry.error = error.message;
        console.error(`Runner error: ${mutation.name}: ${error.message}`);
        continue;
      }

      await writeFile(file, changed);
      try {
        for (const suite of mutation.suites) {
          const result = runSuite(workspace, suite);
          const status = outcome(result);
          entry.suites.push({ suite, status });
          if (status === "error") {
            reportFailure(`Runner error: ${mutation.name} in ${suite}`, result);
          } else {
            console.log(`${status === "passed" ? "Passed" : "Killed"}: ${mutation.name} in ${suite}`);
          }
        }
        if (mutation.replay) entry.replay = verifyReplay(workspace) ? "reproduced" : "error";
        if (entry.replay === "error" || entry.suites.some(suite => suite.status === "error")) continue;
        entry.status = entry.suites.some(suite => suite.status === "killed") ? "killed" : "survived";
        if (entry.status === "survived") console.error(`Survived: ${mutation.name}`);
      } finally {
        await writeFile(file, source);
      }
    }
    return Number(report.mutations.some(mutation => mutation.status !== "killed"));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

async function main({ extended = false, filter, report: reportPath }) {
  const report = { campaign: extended ? "extended" : "pilot", filter: filter ?? null, controls: [], mutations: [] };
  try {
    const selected = (await campaign(extended)).filter(mutation => !filter || mutation.name.includes(filter));
    if (!selected.length) throw new Error(`No mutations match "${filter}"`);
    report.exitCode = await runCampaign(selected, report);
  } catch (error) {
    report.error = error.message;
    report.exitCode = 1;
    console.error(error.message);
  } finally {
    if (reportPath) await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  }
  return report.exitCode;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    process.exitCode = await main(options(process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
