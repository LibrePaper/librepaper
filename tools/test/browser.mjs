import childProcess from "node:child_process";
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const runner = fileURLToPath(import.meta.url);
const root = resolve(dirname(runner), "../..");

// Run via tools/test/suite browser [case.mjs ...] after Chromium and pins setup.
// LIBREPAPER_BROWSER_WORKERS accepts 1–6 (default 4). Set
// LIBREPAPER_BROWSER_REPORT to an output path to retain timing history between
// runs. Logs and diagnostic artifacts stay in the run directory. A fixture
// skip is optional unless it reports a missing pinned WASM asset or build,
// or a missing app or database when LIBREPAPER_BROWSER_REQUIRE_DB=1.
// LIBREPAPER_BROWSER_REQUIRE_LATEX=1 also requires the LaTeX mirror scenarios.

const latexCases = new Set([
  "agent-compile-browser.mjs", "latex-browser.mjs", "latex-html-browser.mjs", "live-preview-browser.mjs",
]);

// These fixtures bind a server to a randomly selected fixed-range port
// or measure typing latency.
const exclusive = new Set([
  "agent-compile-browser.mjs", "latex-html-browser.mjs", "live-preview-browser.mjs",
  "offline-reload-browser.mjs", "transport-browser.mjs",
  "typst-viewer.mjs", "viewer.mjs", "tip-browser.mjs", "visual-typing-budget-browser.mjs",
]);

const longCases = [
  "latex-browser.mjs", "exports-browser.mjs",
  "visual-screenshots.mjs", "editor-browser.mjs",
  "prosemirror-browser.mjs", "offline-reload-browser.mjs",
];

// Publish only known fixture names in the CI artifact, never raw deployment logs.
function ciSkipReason(line) {
  return /MinIO|S3|PostgreSQL|LIBREPAPER_TEST_POSTGRES_URL|LIBREPAPER_BIN|binary|OpenSSL|LATEXML_MIRROR_URL|wasm-latex|corpus PDFs|web\/dist|wasm|Typst|LaTeX/i.exec(line)?.[0] ?? "other skip";
}

// Keep retained CI reports useful without copying arbitrary fixture output.
function ciDiagnostic(lines, name) {
  const text = lines.join("\n");
  const categories = [
    [/Chromium (?:startup timed out|did not expose a page target)/i, "Chromium startup"],
    [/\bENOTEMPTY\b/, "ENOTEMPTY"], [/\bEBUSY\b/, "EBUSY"],
    [/\bEACCES\b/, "EACCES"], [/\bEPERM\b/, "EPERM"],
    [/\bENOENT\b/, "ENOENT"], [/AssertionError/, "AssertionError"],
    [/(?:timed out|timeout)/i, "timeout"],
  ];
  const category = categories.find(([pattern]) => pattern.test(text))?.[1] ?? "other failure";
  const locations = [];
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const locationPattern = new RegExp(`(?:${escaped}|browser-driver\\.mjs):(\\d+):(\\d+)`, "g");
  for (const match of text.matchAll(locationPattern)) {
    const location = match[0];
    if (!locations.includes(location)) locations.push(location);
    if (locations.length === 3) break;
  }
  return `${category}${locations.length ? ` at ${locations.join(", ")}` : ""}`;
}

function killGroup(pid, signal) {
  if (pid === undefined) return;
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

function runCase({ name, web, scratch, env, timeoutMs, active, replay }) {
  const start = performance.now();
  const temporary = mkdtempSync(join(scratch, "w-"));
  const log = join(scratch, name + ".log");
  const descriptor = openSync(log, "w");
  const caseEnv = { ...env, BROWSER: "chromium", TMPDIR: temporary, LIBREPAPER_BROWSER_MANAGED: "1" };
  const args = name === "latex-browser.mjs" ? ["chromium"] : [];
  if (name === "visual-screenshots.mjs") args.push("--out", join(scratch, "screenshots"));
  let child;
  try {
    child = childProcess.spawn(process.execPath, [join(web, "tests/browser", name), ...args], {
      cwd: web,
      env: caseEnv,
      detached: true,
      stdio: ["ignore", descriptor, descriptor],
    });
  } finally {
    closeSync(descriptor);
  }
  let status;
  let escalation;
  function stop(reason) {
    if (status) return;
    status = reason;
    killGroup(child.pid, "SIGTERM");
    escalation = setTimeout(() => killGroup(child.pid, "SIGKILL"), 2000);
  }
  active.add(stop);
  const timer = setTimeout(() => stop("timeout"), timeoutMs);

  return new Promise((done) => {
    child.once("error", (error) => appendFileSync(log, error.message + "\n"));
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      clearTimeout(escalation);
      active.delete(stop);
      killGroup(child.pid, "SIGKILL");
      const lines = readFileSync(log, "utf8").trim().split("\n");
      const output = lines.filter((line) => !/^\s*(?:\(node:\d+\) .*Warning:|\(Use `node |Warning:)/i.test(line));
      const skips = output.filter((line) =>
        /\bskipp(?:ing|ed)\b|\bskip\s{2,}/i.test(line) && !/^ℹ skipped 0$/.test(line) && !line.includes("skipped or repeated:") && !line.includes("[paraglide-js] Compilation skipped"),
      );
      if (!status) {
        const missingRequired = skips.some((line) =>
          /no pinned .*wasm|missing wasm|web\/wasm|web\/dist|typst completion skipped: (?:no typst module|module has no complete export)/i.test(line) ||
          (env.LIBREPAPER_BROWSER_REQUIRE_LATEX === "1" && latexCases.has(name)) ||
          (env.LIBREPAPER_BROWSER_REQUIRE_DB === "1" &&
            /\bno (?:librepaper )?binary\b|\bLIBREPAPER_BIN is not set\b|\bset LIBREPAPER_TEST_POSTGRES_URL\b/i.test(line)));
        if (missingRequired) status = "missing-prerequisite";
        else if (code !== 0) status = "failed";
        else if (skips.length === 1 && output.length === 1) status = "skipped";
        else status = "passed";
      }
      let retained = status !== "passed" && status !== "skipped";
      let cleanupDiagnostic;
      if (!retained) {
        try {
          rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        } catch (error) {
          retained = true;
          const known = ["ENOTEMPTY", "EBUSY", "EACCES", "EPERM", "ENOENT"].includes(error.code);
          cleanupDiagnostic = known ? `runner cleanup: ${error.code}` : "runner cleanup";
          if (env.CI === "true") console.warn(`Could not remove fixture temporary directory (${cleanupDiagnostic})`);
          else console.warn(`Could not remove ${temporary}: ${error.message}`);
        }
      }
      const durationMs = Math.round(performance.now() - start);
      const diagnostic = retained && env.CI === "true"
        ? cleanupDiagnostic ?? ciDiagnostic(lines, name)
        : undefined;
      console.log(`${name}: ${status} (${(durationMs / 1000).toFixed(1)}s)`);
      if (status === "skipped" && env.CI !== "true") console.log(`  ${skips[0]}`);
      if (status === "passed" && skips.length) {
        console.log(`  Partial skips (${skips.length} messages). See ${log}`);
      }
      if (retained && env.CI === "true") {
        console.error(`  Exit: ${signal ?? code ?? "unknown"}\n  Diagnostic: ${diagnostic}\n  Replay: ${replay}`);
      } else if (retained) {
        console.error(`  Log: ${log}\n  Replay: ${replay}\n${lines.slice(-40).map((line) => "    " + line).join("\n")}`);
      }
      done({ name, status, durationMs, code, signal, log, replay, diagnostic, skips: env.CI === "true" ? skips.map(ciSkipReason) : skips, temporary: retained ? temporary : null });
    });
  });
}

export async function runBrowserSuite({
  names = [],
  web = join(root, "web"),
  env = process.env,
  timeoutMs = 900_000,
} = {}) {
  const workerSetting = env.LIBREPAPER_BROWSER_WORKERS ?? "4";
  if (!/^[1-6]$/.test(workerSetting)) {
    throw new Error("LIBREPAPER_BROWSER_WORKERS must be an integer between 1 and 6");
  }
  const workers = Number(workerSetting);
  const available = readdirSync(join(web, "tests/browser"), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".mjs")).map((entry) => entry.name).sort();
  const selected = names.length ? [...new Set(names)] : available;
  for (const name of selected) {
    if (!available.includes(name)) throw new Error(`Unknown browser test: ${name}`);
  }
  if (!names.length && env.LIBREPAPER_BROWSER_REQUIRE_LATEX === "1") {
    for (const name of latexCases) {
      if (!available.includes(name)) throw new Error(`Missing required browser test: ${name}`);
    }
  }
  if (!selected.length) throw new Error("No browser tests found");

  const scratch = mkdtempSync(resolve(env.TMPDIR || tmpdir(), "lp-b-"));
  const reportPath = join(scratch, "report.json");
  const configuredReport = env.LIBREPAPER_BROWSER_REPORT ? resolve(env.LIBREPAPER_BROWSER_REPORT) : undefined;
  const previous = new Map();
  try {
    const report = JSON.parse(readFileSync(configuredReport ?? reportPath, "utf8"));
    for (const [name, ms] of Object.entries(report?.durations ?? {})) {
      if (available.includes(name) && Number.isFinite(ms) && ms >= 0) previous.set(name, ms);
    }
    const priorResults = Array.isArray(report?.results) ? report.results : [];
    for (const result of priorResults) {
      if (result?.status === "passed" && available.includes(result.name) &&
          Number.isFinite(result.durationMs) && result.durationMs >= 0) {
        previous.set(result.name, result.durationMs);
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  const estimated = new Map(longCases.map((name, index) => [name, 15_000 * (longCases.length - index)]));
  const rank = (name) => previous.get(name) ?? estimated.get(name) ?? 0;
  selected.sort((a, b) => rank(b) - rank(a));
  const active = new Set();
  let interruption;
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  const listeners = signals.map((signal) => () => {
    interruption ??= signal;
    for (const stop of active) stop("interrupted");
  });
  signals.forEach((signal, index) => process.on(signal, listeners[index]));

  const startedAt = new Date().toISOString();
  const started = performance.now();
  const results = new Map();
  async function consume(queue) {
    while (!interruption && queue.length) {
      const name = queue.shift();
      const requireDb = env.LIBREPAPER_BROWSER_REQUIRE_DB === "1" ? "LIBREPAPER_BROWSER_REQUIRE_DB=1 " : "";
      const requireLatex = env.LIBREPAPER_BROWSER_REQUIRE_LATEX === "1" ? "LIBREPAPER_BROWSER_REQUIRE_LATEX=1 " : "";
      const replay = `${requireDb}${requireLatex}LIBREPAPER_BROWSER_WORKERS=1 tools/test/suite browser '${name.replaceAll("'", "'\\''")}'`;
      results.set(name, await runCase({ name, web, scratch, env, timeoutMs, active, replay }));
    }
  }
  const shared = selected.filter((name) => !exclusive.has(name));
  const serial = selected.filter((name) => exclusive.has(name));
  const order = [...shared, ...serial];
  try {
    // Drain the pool before running each exclusive fixture on its own.
    await Promise.all(Array.from({ length: workers }, () => consume(shared)));
    await consume(serial);
    for (const result of results.values()) {
      if (result.status === "passed") previous.set(result.name, result.durationMs);
    }
    const report = {
      startedAt,
      revision: childProcess.spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout?.trim() || null,
      durations: Object.fromEntries(previous),
      workers,
      interruption: interruption ?? null,
      durationMs: Math.round(performance.now() - started),
      results: order.map((name) => results.get(name) ?? { name, status: "not-run" }),
    };
    const contents = JSON.stringify(report, null, 2) + "\n";
    writeFileSync(reportPath, contents);
    if (configuredReport) {
      mkdirSync(dirname(configuredReport), { recursive: true });
      writeFileSync(configuredReport, contents);
    }
    const passed = report.results.filter(({ status }) => status === "passed").length;
    const skipped = report.results.filter(({ status }) => status === "skipped").length;
    const unsuccessful = report.results.length - passed - skipped;
    console.log(`Browser tests: ${passed} passed, ${skipped} skipped, ${unsuccessful} unsuccessful. Report: ${reportPath}`);
    return interruption ? { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 }[interruption] : Number(unsuccessful > 0);
  } finally {
    signals.forEach((signal, index) => process.removeListener(signal, listeners[index]));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === runner) {
  try {
    process.exitCode = await runBrowserSuite({ names: process.argv.slice(2) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
