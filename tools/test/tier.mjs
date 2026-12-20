#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { accessSync, constants, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const suites = {
  editing: [
    "document-session.mjs", "editor-controller.mjs", "editing-imports.mjs",
    "edit-transactions.mjs", "editor-selection.mjs", "edit-history.mjs", "transaction-trace.mjs",
  ],
  session: ["project-session.mjs", "collab-awareness.mjs", "reader-races.mjs"],
  render: ["render-coordinator.mjs", "render-identity.mjs", "render-diagnostics.mjs"],
};
const fastExtras = ["track-changes.mjs", "offline-persistence.mjs", "workspace-trace.mjs"];
const criticalBrowser = [
  "editor-browser.mjs",
  "offline-reload-browser.mjs",
  "transport-browser.mjs",
  "changes-browser.mjs",
  "frame-isolation-browser.mjs",
  "exports-browser.mjs",
];
const browserBuild = ["make", "dist/librepaper"];
const workspace = ["tools/test/suite", "workspace"];
const full = [["make", "check"], workspace];
const nightly = [
  ...full,
  ["tools/dev/db", "test"],
  ["tools/test/suite", "fuzz"],
  ["tools/test/suite", "external"],
  ["tools/test/suite", "windows-vm"],
];
const tiers = {
  pr: [
    ["make", "test", "dist/librepaper"],
    ["tools/test/suite", "integration"],
    ["tools/test/suite", "browser", ...criticalBrowser],
    workspace,
  ],
  full,
  nightly,
  release: [
    ...nightly,
    ["tools/test/suite", "loro-differential"],
    ["tools/test/suite", "deploy-install"],
    ["tools/test/suite", "backup"],
    ["tools/test/suite", "throughput"],
  ],
};

const usage = `Usage: node tools/test/tier.mjs [--list] fast|pr|full|nightly|release
       node tools/test/tier.mjs [--list] focused editing|session|render|UNIT_FILE [...]
       node tools/test/tier.mjs [--list] affected CHANGED_PATH [...]
       node tools/test/tier.mjs [--list] failed BROWSER_REPORT.json

Pass repository-relative paths for focused and affected. --list prints the plan without running it.
Affected selects individual tests only when every path is an existing top-level unit
or browser test. Source changes, deleted tests and other paths select the full tier.`;

const unitPath = /^web\/tests\/unit\/[\w.-]+\.(?:mjs|js)$/;
const browserPath = /^web\/tests\/browser\/[\w.-]+\.mjs$/;

function isFile(path) {
  return statSync(resolve(root, path), { throwIfNoEntry: false })?.isFile() ?? false;
}

function unitCommand(paths) {
  for (const path of paths) {
    if (!unitPath.test(path) || !isFile(path)) throw new Error(`Unknown unit test: ${path}`);
  }
  return ["node", "--experimental-transform-types", "--import", "./tests/helpers/ts-resolve.mjs",
    "--test", ...new Set(paths.map((path) => path.slice("web/".length)))];
}

function unitPaths(subsystem) {
  return Object.hasOwn(suites, subsystem)
    ? suites[subsystem].map((file) => `web/tests/unit/${file}`)
    : [subsystem];
}

function browserCommand(paths) {
  for (const path of paths) {
    if (!browserPath.test(path) || !isFile(path)) throw new Error(`Unknown browser test: ${path}`);
  }
  return ["tools/test/suite", "browser", ...new Set(paths.map((path) => path.split("/").at(-1)))];
}

function affected(paths) {
  if (paths.some((path) => !isFile(path) || !(unitPath.test(path) || browserPath.test(path)))) {
    return full;
  }
  const units = paths.filter((path) => unitPath.test(path));
  const browsers = paths.filter((path) => browserPath.test(path));
  return [
    ...(units.length ? [unitCommand(units)] : []),
    ...(browsers.length ? [browserBuild, browserCommand(browsers)] : []),
  ];
}

function readBrowserReport(reportPath) {
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  if (!Array.isArray(report?.results) || report.results.some((result) =>
    typeof result?.name !== "string" || typeof result.status !== "string")) {
    throw new Error("Expected a browser report with name and status for each result");
  }
  return report;
}

export function validateReplayReport(reportPath, selected) {
  const { interruption, results } = readBrowserReport(reportPath);
  if (interruption) throw new Error(`Browser replay was interrupted: ${interruption}`);
  const statuses = new Map(results.map(({ name, status }) => [name, status]));
  for (const name of selected) {
    const status = statuses.get(name);
    if (status !== "passed") throw new Error(`Browser replay did not pass ${name}: ${status ?? "missing result"}`);
  }
}

export function sameReportFile(sourceReport, configuredReport) {
  const source = statSync(sourceReport, { throwIfNoEntry: false });
  const destination = statSync(configuredReport, { throwIfNoEntry: false });
  return Boolean(source && destination && source.dev === destination.dev && source.ino === destination.ino);
}

function failed(reportPath) {
  const { results } = readBrowserReport(reportPath);
  const retryable = new Set(["failed", "timeout", "missing-prerequisite", "interrupted", "not-run", "intermittent"]);
  const failures = results.filter(({ status }) => retryable.has(status));
  if (!failures.length) throw new Error("Browser report contains no failed tests");
  return [browserBuild, browserCommand(failures.map(({ name }) => `web/tests/browser/${name}`))];
}

export function plan(tier, paths) {
  if (tier === "fast" && !paths.length) {
    return [unitCommand([...Object.values(suites).flat(), ...fastExtras].map((file) => `web/tests/unit/${file}`))];
  }
  if (Object.hasOwn(tiers, tier) && !paths.length) return tiers[tier];
  if (!paths.length) throw new Error(`Missing selector or unknown tier: ${tier ?? ""}`);
  if (tier === "focused") return [unitCommand(paths.flatMap(unitPaths))];
  if (tier === "affected") return affected(paths);
  if (tier === "failed" && paths.length === 1) return failed(paths[0]);
  throw new Error(`Invalid selection for tier: ${tier}`);
}

function main(args) {
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
    console.log(usage);
    return;
  }
  const list = args[0] === "--list";
  const [tier, ...paths] = list ? args.slice(1) : args;
  const commands = plan(tier, paths);
  const env = { ...process.env };
  delete env.LIBREPAPER_TEST_POSTGRES_URL;
  delete env.LIBREPAPER_DATABASE_URL;
  delete env.LIBREPAPER_TEST_BINARY;
  delete env.LIBREPAPER_BIN;

  if (tier === "nightly" || tier === "release") {
    env.LIBREPAPER_REQUIRE_QUARTO = "1";
    if (list) console.log("LIBREPAPER_REQUIRE_QUARTO=1");
  }

  if (tier === "release") {
    delete env.LIBREPAPER_BENCHMARK_SECONDS;
    delete env.LIBREPAPER_LORO_SEED;
    env.LIBREPAPER_REQUIRE_ROLLBACK = "1";
    env.LIBREPAPER_BROWSER_REQUIRE_LATEX = "1";
    env.LIBREPAPER_WORKSPACE_CORE_ONLY = "0";
    if (list) {
      console.log("Requires LIBREPAPER_PREVIOUS_BINARY with an absolute executable path");
      console.log("LIBREPAPER_REQUIRE_ROLLBACK=1");
      console.log("LIBREPAPER_BROWSER_REQUIRE_LATEX=1");
    } else {
      const previous = env.LIBREPAPER_PREVIOUS_BINARY;
      if (!previous || !isAbsolute(previous) || !isFile(previous)) {
        throw new Error("Release requires LIBREPAPER_PREVIOUS_BINARY with an absolute executable path");
      }
      accessSync(previous, constants.X_OK);
    }
  }

  for (const [command, ...commandArgs] of commands) {
    const web = command === "node";
    const browser = command === "tools/test/suite" && commandArgs[0] === "browser";
    const integration = command === "tools/test/suite" && commandArgs[0] === "integration";
    const workspaceRun = command === "tools/test/suite" && commandArgs[0] === "workspace";
    const backup = command === "tools/test/suite" && commandArgs[0] === "backup";
    const releaseThroughput = tier === "release" && command === "tools/test/suite" && commandArgs[0] === "throughput";
    const makeCheck = command === "make" && commandArgs[0] === "check";
    const binary = resolve(root, "dist/librepaper");
    const commandEnv = {
      ...(browser || makeCheck ? { LIBREPAPER_BROWSER_REQUIRE_DB: "1" } : {}),
      ...(browser || integration || workspaceRun || backup ? { LIBREPAPER_TEST_BINARY: binary, LIBREPAPER_BIN: binary } : {}),
      ...(releaseThroughput ? { LIBREPAPER_REQUIRE_THROUGHPUT: "1" } : {}),
    };
    if (list) {
      const assignments = Object.entries(commandEnv).map(([name, value]) => `${name}=${value}`);
      const prefix = assignments.length ? `${assignments.join(" ")} ` : "";
      console.log(`${web ? "web/" : "./"} ${prefix}${[command, ...commandArgs].join(" ")}`);
      continue;
    }
    const replay = browser && tier === "failed";
    const configuredReport = replay && env.LIBREPAPER_BROWSER_REPORT
      ? resolve(root, env.LIBREPAPER_BROWSER_REPORT)
      : undefined;
    const scratch = replay && (!configuredReport || sameReportFile(paths[0], configuredReport))
      ? mkdtempSync(join(tmpdir(), "librepaper-tier-"))
      : undefined;
    try {
      const replayReport = scratch ? join(scratch, "report.json") : configuredReport;
      if (replayReport) commandEnv.LIBREPAPER_BROWSER_REPORT = replayReport;
      const result = spawnSync(command, commandArgs, {
        cwd: web ? resolve(root, "web") : root,
        env: { ...env, ...commandEnv },
        stdio: "inherit",
      });
      if (result.error) throw result.error;
      if (result.status !== 0) return result.status ?? 1;
      if (replayReport) {
        try {
          validateReplayReport(replayReport, commandArgs.slice(1));
        } catch (error) {
          console.error(error.message);
          return 1;
        }
      }
    } finally {
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2)) ?? 0;
  } catch (error) {
    console.error(error.message);
    console.error(usage);
    process.exitCode = 2;
  }
}
