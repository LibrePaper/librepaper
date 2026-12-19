import { spawn, spawnSync } from "node:child_process";
import { accessSync, closeSync, constants, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { arch, constants as osConstants, platform, release } from "node:os";
import { delimiter, join } from "node:path";
import { performance } from "node:perf_hooks";

function options(args) {
  const usage = "Usage: node tools/test/measure.mjs --out DIR --label NAME [--optional-prerequisite EXE] -- COMMAND [ARGS...]";
  const separator = args.indexOf("--");
  if (separator < 0) throw new Error(usage);
  const command = args.slice(separator + 1);
  const prerequisites = [];
  let out, label;
  for (let index = 0; index < separator; index += 2) {
    const value = args[index + 1];
    if (!value || value.startsWith("--")) throw new Error(usage);
    switch (args[index]) {
      case "--out": out = value; break;
      case "--label": label = value; break;
      case "--optional-prerequisite": prerequisites.push(value); break;
      default: throw new Error(usage);
    }
  }
  if (!out || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(label ?? "") || !command[0]) throw new Error(usage);
  return { out, label, command, prerequisites };
}

function executable(name) {
  const paths = /[/\\]/.test(name) ? [name] : (process.env.PATH ?? "").split(delimiter).map(dir => join(dir, name));
  return paths.some(path => {
    try {
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch {
      return false;
    }
  });
}

function aggregateRss(rootPid) {
  let pids;
  try {
    pids = readdirSync("/proc").filter(name => /^\d+$/.test(name));
  } catch {
    return null;
  }
  const children = new Map();
  for (const pid of pids) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const parent = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1];
      const siblings = children.get(parent) ?? [];
      siblings.push(pid);
      children.set(parent, siblings);
    } catch {
      // A process can exit while /proc is being sampled.
    }
  }
  const descendants = [String(rootPid)];
  let bytes = null;
  for (const pid of descendants) {
    descendants.push(...(children.get(pid) ?? []));
    try {
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      const rss = status.match(/^VmRSS:\s+(\d+) kB$/m);
      if (rss) bytes = (bytes ?? 0) + Number(rss[1]) * 1024;
    } catch {
      // Exited processes contribute no memory to this sample.
    }
  }
  return bytes;
}

async function run(command, logFd) {
  const start = performance.now();
  const detached = platform() !== "win32";
  const child = spawn(command[0], command.slice(1), { detached, stdio: ["inherit", logFd, logFd] });
  let peakRssBytes = null;
  let interrupted = null;
  let cleanup;
  let spawnError;
  const sample = () => {
    const bytes = aggregateRss(child.pid);
    if (bytes !== null) peakRssBytes = Math.max(peakRssBytes ?? 0, bytes);
  };
  const sampler = platform() === "linux" && child.pid ? setInterval(sample, 200) : null;
  if (sampler) sample();

  const signalChild = signal => {
    if (!child.pid) return;
    try {
      process.kill(detached ? -child.pid : child.pid, signal);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  };
  const signals = ["SIGINT", "SIGTERM"];
  const handlers = signals.map(signal => () => {
    if (interrupted) return;
    interrupted = signal;
    signalChild(signal);
    cleanup = setTimeout(() => signalChild("SIGKILL"), 1000);
  });
  signals.forEach((signal, index) => process.on(signal, handlers[index]));
  child.once("error", error => { spawnError = error.code ?? error.name; });
  const { exitCode, signal } = await new Promise(resolve => {
    child.once("close", (exitCode, signal) => resolve({ exitCode, signal }));
  });
  if (interrupted) signalChild("SIGKILL");
  clearTimeout(cleanup);
  clearInterval(sampler);
  signals.forEach((signal, index) => process.off(signal, handlers[index]));
  return {
    exitCode: spawnError ? null : exitCode,
    signal: interrupted ?? signal,
    spawnError: spawnError ?? null,
    durationMs: Math.round(performance.now() - start),
    peakRssBytes,
  };
}

function shellQuote(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function reserveAttempt(out, label) {
  for (let attempt = 1; ; attempt++) {
    const stem = join(out, attempt === 1 ? label : `${label}.${attempt}`);
    const logPath = stem + ".log";
    try {
      return { stem, logPath, logFd: openSync(logPath, "wx") };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const { out, label, command, prerequisites } = options(args);
  mkdirSync(out, { recursive: true });
  const { stem, logPath, logFd } = reserveAttempt(out, label);
  const missing = prerequisites.filter(name => !executable(name));
  let result;
  try {
    result = missing.length ? {
      exitCode: null, signal: null, spawnError: null, durationMs: 0, peakRssBytes: null,
    } : await run(command, logFd);
    if (missing.length) writeFileSync(logFd, `Missing optional prerequisites: ${missing.join(", ")}\n`);
    if (result.spawnError) writeFileSync(logFd, `Could not start command (${result.spawnError}).\n`);
  } finally {
    closeSync(logFd);
  }

  const status = missing.length ? "skipped" : result.exitCode === 0 && !result.signal ? "passed" : "failed";
  const revision = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const report = {
    label,
    status,
    command,
    cwd: process.cwd(),
    revision: revision.status === 0 ? revision.stdout.trim() : null,
    os: { platform: platform(), release: release(), arch: arch() },
    optionalPrerequisites: prerequisites,
    missingOptionalPrerequisites: missing,
    logPath,
    ...result,
  };
  const human = [
    `${label}: ${status} (${report.durationMs} ms)`,
    `Command: ${command.map(shellQuote).join(" ")}`,
    `OS: ${report.os.platform} ${report.os.release} (${report.os.arch})`,
    `Revision: ${report.revision ?? "unavailable"}`,
    `Peak sampled process-tree RSS: ${report.peakRssBytes === null ? "unavailable" : `${report.peakRssBytes} bytes`}`,
    `Log: ${logPath}`,
  ];
  if (status === "skipped") human.push(`Missing optional prerequisites: ${missing.join(", ")}`);
  if (status === "failed") {
    human.push(`Failure: ${report.spawnError ?? report.signal ?? `exit ${report.exitCode}`}`);
    human.push(`Repeat: cd ${shellQuote(report.cwd)} && ${[process.execPath, process.argv[1], ...args].map(shellQuote).join(" ")}`);
  }
  const summary = human.join("\n") + "\n";
  writeFileSync(stem + ".json", JSON.stringify(report, null, 2) + "\n");
  writeFileSync(stem + ".txt", summary);
  process.stdout.write(summary);
  if (status === "failed") {
    process.exitCode = report.signal ? 128 + (osConstants.signals[report.signal] ?? 0) : report.exitCode ?? 1;
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
