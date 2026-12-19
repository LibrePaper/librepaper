import { spawn, spawnSync } from "node:child_process";
import { accessSync, closeSync, constants, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { arch, constants as osConstants, cpus, platform, release, totalmem } from "node:os";
import { delimiter, join } from "node:path";
import { performance } from "node:perf_hooks";

function options(args) {
  const usage = "Usage: node tools/test/measure.mjs --out DIR --label NAME [--required-prerequisite EXE] [--optional-prerequisite EXE] -- COMMAND [ARGS...]";
  const separator = args.indexOf("--");
  if (separator < 0) throw new Error(usage);
  const command = args.slice(separator + 1);
  const requiredPrerequisites = [];
  const optionalPrerequisites = [];
  let out, label;
  for (let index = 0; index < separator; index += 2) {
    const value = args[index + 1];
    if (!value || value.startsWith("--")) throw new Error(usage);
    switch (args[index]) {
      case "--out": out = value; break;
      case "--label": label = value; break;
      case "--required-prerequisite": requiredPrerequisites.push(value); break;
      case "--optional-prerequisite": optionalPrerequisites.push(value); break;
      default: throw new Error(usage);
    }
  }
  if (!out || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(label ?? "") || !command[0]) throw new Error(usage);
  return { out, label, command, requiredPrerequisites, optionalPrerequisites };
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
  const signals = ["SIGHUP", "SIGINT", "SIGTERM"];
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
  const { out, label, command, requiredPrerequisites, optionalPrerequisites } = options(args);
  const gitOptions = { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] };
  const revision = spawnSync("git", ["rev-parse", "HEAD"], gitOptions);
  const gitStatus = spawnSync("git", ["status", "--porcelain"], gitOptions);
  mkdirSync(out, { recursive: true });
  const { stem, logPath, logFd } = reserveAttempt(out, label);
  const missingRequiredPrerequisites = requiredPrerequisites.filter(name => !executable(name));
  const missingOptionalPrerequisites = optionalPrerequisites.filter(name => !executable(name));
  const blocked = missingRequiredPrerequisites.length || missingOptionalPrerequisites.length;
  let result;
  try {
    result = blocked ? {
      exitCode: null, signal: null, spawnError: null, durationMs: 0, peakRssBytes: null,
    } : await run(command, logFd);
    if (missingRequiredPrerequisites.length) {
      writeFileSync(logFd, `Missing required prerequisites: ${missingRequiredPrerequisites.join(", ")}\n`);
    }
    if (missingOptionalPrerequisites.length) {
      writeFileSync(logFd, `Missing optional prerequisites: ${missingOptionalPrerequisites.join(", ")}\n`);
    }
    if (result.spawnError) writeFileSync(logFd, `Could not start command (${result.spawnError}).\n`);
  } finally {
    closeSync(logFd);
  }

  let status = "failed";
  if (!missingRequiredPrerequisites.length) {
    if (missingOptionalPrerequisites.length) status = "skipped";
    else if (result.exitCode === 0 && !result.signal) status = "passed";
  }
  const report = {
    label,
    status,
    command,
    cwd: process.cwd(),
    revision: revision.status === 0 ? revision.stdout.trim() : null,
    os: { platform: platform(), release: release(), arch: arch() },
    dirty: gitStatus.status === 0 ? Boolean(gitStatus.stdout.trim()) : null,
    cpuModel: cpus()[0]?.model || null,
    totalMemoryBytes: totalmem(),
    requiredPrerequisites,
    missingRequiredPrerequisites,
    optionalPrerequisites,
    missingOptionalPrerequisites,
    rssSamplingNote: "Sampled RSS adds RSS across the process tree, double counts shared pages, and excludes processes outside the tree.",
    logPath,
    ...result,
  };
  const human = [
    `${label}: ${status} (${report.durationMs} ms)`,
    `Command: ${command.map(shellQuote).join(" ")}`,
    `OS: ${report.os.platform} ${report.os.release} (${report.os.arch})`,
    `Revision: ${report.revision ?? "unavailable"}${report.dirty === true ? " (dirty working tree)" : ""}`,
    `CPU: ${report.cpuModel ?? "unavailable"}`,
    `RAM: ${report.totalMemoryBytes} bytes`,
    `Peak sampled process-tree RSS: ${report.peakRssBytes === null ? "unavailable" : `${report.peakRssBytes} bytes`}`,
    report.rssSamplingNote,
    `Log: ${logPath}`,
  ];
  if (missingRequiredPrerequisites.length) {
    human.push(`Missing required prerequisites: ${missingRequiredPrerequisites.join(", ")}`);
  }
  if (missingOptionalPrerequisites.length) {
    human.push(`Missing optional prerequisites: ${missingOptionalPrerequisites.join(", ")}`);
  }
  if (status === "failed") {
    if (!missingRequiredPrerequisites.length) {
      human.push(`Failure: ${report.spawnError ?? report.signal ?? `exit ${report.exitCode}`}`);
    }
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
