// Paired legacy/PM trials. Stdout is content-free JSONL; no manuscript text or errors are emitted.
import { createRequire } from "node:module";
import { dirname, resolve, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { cpus, totalmem, platform, release, arch } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { rmSync } from "node:fs";
import { ephemeralMirror } from "../../web/tests/helpers/ephemeral-mirror.mjs";
import { createHash } from "node:crypto";
import { FORMATS, WORKLOADS, bodyFor, sourceFor } from "./performance-browser-cases.mjs";
import { requireChromiumExecutable } from "../../web/tests/helpers/browser-executable.mjs";
import { startHost } from "./comparison-host.mjs";
import { runTrial } from "./comparison-trial.mjs";

const integration = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(resolve(integration, "web/package.json"));
const { chromium } = require("playwright-core");
const emit = record => process.stdout.write(JSON.stringify(record) + "\n");
const exec = promisify(execFile);
const select = (name, allowed) => {
  const items = process.env[name] ? process.env[name].split(",").map(item => item.trim()) : allowed;
  if (!items.length || items.some(item => !allowed.includes(item)) || new Set(items).size !== items.length) throw new Error("Invalid selection");
  return items;
};
const integer = (name, fallback) => {
  const raw = process.env[name];
  if (raw != null && !/^[1-9]\d*$/.test(raw)) throw new Error("Invalid numeric configuration");
  const value = raw == null ? fallback : Number(raw);
  if (!Number.isSafeInteger(value)) throw new Error("Invalid numeric configuration");
  return value;
};
const bounded = async (promise, ms) => {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(), { name: "ComparisonTimeout" })), ms); })]); }
  finally { clearTimeout(timer); }
};
async function revision(root) {
  const { stdout } = await exec("git", ["rev-parse", "HEAD"], { cwd: root, timeout: 5000 });
  const status = await exec("git", ["status", "--porcelain", "--untracked-files=normal", "--", "web/src", "web/tests", "tools/pm", "web/package.json", "web/bun.lock", "assets.lock"], { cwd: root, timeout: 5000 });
  return { revision: stdout.trim(), dirty: Boolean(status.stdout.trim()) };
}

async function main() {
  const legacy = process.argv[2];
  if (!legacy || !isAbsolute(legacy)) throw new Error("Expected absolute legacy root");
  const formats = select("PM_COMPARE_FORMATS", FORMATS), workloads = select("PM_COMPARE_WORKLOADS", WORKLOADS);
  const trials = integer("PM_COMPARE_TRIALS", 5), timeoutMs = integer("PM_COMPARE_TIMEOUT_MS", 120000);
  const executablePath = requireChromiumExecutable();
  const roots = { legacy, pm: integration }, hosts = {};
  const viewport = { width: 1280, height: 900 };
  emit({ type: "run", at: new Date().toISOString(), hardware: { cpu: cpus()[0]?.model, logicalCpus: cpus().length, memoryBytes: totalmem(), platform: platform(), release: release(), arch: arch() },
    revisions: { legacy: await revision(legacy), pm: await revision(integration) }, parameters: { formats, workloads, trials, timeoutMs, viewport, headless: true, keys: 20, warmup: 10 } });
  let mirror;
  const previousMirror = process.env.LATEXML_MIRROR_URL;
  try {
    if (process.env.MIRROR) {
      mirror = await ephemeralMirror(process.env.MIRROR);
      process.env.LATEXML_MIRROR_URL = mirror.latexUrl;
    }
    for (const variant of ["legacy", "pm"]) {
      const building = startHost(roots[variant], variant);
      try { hosts[variant] = await bounded(building, timeoutMs); }
      catch (error) {
        void building.then(host => host.close(), () => {});
        throw error;
      }
    }
    for (const format of formats) for (const workload of workloads) {
      const source = sourceFor(format, bodyFor(workload, format));
      const sourceSha256 = createHash("sha256").update(source).digest("hex");
      for (let pair = 0; pair < trials; pair++) {
        const order = pair % 2 ? ["pm", "legacy"] : ["legacy", "pm"];
        for (const [orderIndex, variant] of order.entries()) {
          let server, browser, page, stage = "launch", result;
          const started = Date.now(), remaining = () => Math.max(1, timeoutMs - (Date.now() - started));
          try {
            server = await bounded(chromium.launchServer({ executablePath, headless: true, timeout: remaining() }), remaining());
            browser = await bounded(chromium.connect(server.wsEndpoint()), remaining());
            stage = "navigate";
            page = await bounded(browser.newPage({ viewport, ...(mirror ? { ignoreHTTPSErrors: true } : {}) }), remaining());
            await bounded(page.goto(hosts[variant].url, { timeout: remaining() }), remaining());
            stage = "trial";
            const data = await bounded(runTrial(page, format, source, { keys: 20, warmup: 10 }), remaining());
            // Explicit whitelist avoids leaking arbitrary trial diagnostics/source.
            result = { status: "ok", browser: { name: "chromium", version: browser.version() }, coldMs: data.coldMs, workMs: data.workMs, paintMs: data.paintMs,
              geometry: Object.fromEntries(["width", "anchorWidth", "font", "lineHeight", "scrollShift", "blockShift"].map(key => [key, data.geometry?.[key]])), undo: typeof data.undo === "boolean" ? data.undo : null, redo: typeof data.redo === "boolean" ? data.redo : null };
          } catch (error) {
            result = { status: "failed", stage, failure: error?.name === "ComparisonTimeout" || error?.name === "TimeoutError" ? "timeout" : "trial-error" };
          } finally {
            try {
              stage = "page-close";
              if (page) await bounded(page.close(), remaining());
              if (browser) await bounded(browser.close(), remaining());
              if (server) await bounded(server.close(), remaining());
            } catch {
              result = { ...result, status: "failed", cleanup: "close-timeout-or-error" };
            } finally {
              // A hung renderer must not prevent later pairs from being recorded.
              const process = server?.process();
              if (process && process.exitCode == null) process.kill("SIGKILL");
            }
          }
          if (result.status !== "ok") process.exitCode = 1;
          emit({ type: "trial", format, workload, sourceSha256, sourceChars: source.length, pair, orderIndex, variant, ...result });
        }
      }
    }
  } finally {
    for (const [variant, host] of Object.entries(hosts)) {
      try { await bounded(Promise.resolve().then(() => host.close()), 5000); }
      catch { process.exitCode = 1; emit({ type: "host-close", variant, status: "failed" }); }
    }
    if (mirror) {
      mirror.server.closeAllConnections();
      try { await bounded(new Promise(resolve => mirror.server.close(resolve)), 5000); }
      finally { rmSync(mirror.tls, { recursive: true, force: true }); }
    }
    if (previousMirror == null) delete process.env.LATEXML_MIRROR_URL;
    else process.env.LATEXML_MIRROR_URL = previousMirror;
  }
}
main().catch(() => { emit({ type: "fatal", status: "failed", failure: "configuration-or-host-error" }); process.exitCode = 1; });
