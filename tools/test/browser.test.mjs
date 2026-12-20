import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runBrowserSuite } from "./browser.mjs";

function fixture(t, scripts) {
  const directory = mkdtempSync(join(tmpdir(), "browser-scheduler-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const web = join(directory, "web");
  const browser = join(web, "tests", "browser");
  mkdirSync(browser, { recursive: true });
  for (const [name, source] of Object.entries(scripts)) writeFileSync(join(browser, name), source);
  const reportPath = join(directory, "artifacts", "report.json");
  return {
    directory,
    options: {
      web,
      env: { ...process.env, TMPDIR: directory, LIBREPAPER_BROWSER_REQUIRE_DB: "0", LIBREPAPER_BROWSER_REQUIRE_LATEX: "0", LIBREPAPER_BROWSER_WORKERS: "2", LIBREPAPER_BROWSER_REPORT: reportPath },
    },
    report: () => JSON.parse(readFileSync(reportPath, "utf8")),
  };
}

test("runs each selection once with isolated temporary directories and Chromium settings", async (t) => {
  const source = `console.log(JSON.stringify({ arguments: process.argv.slice(2), browser: process.env.BROWSER, temporary: process.env.TMPDIR, cwd: process.cwd() }));`;
  const { options, report } = fixture(t, { "a.mjs": source, "latex-browser.mjs": source, "unused.mjs": "process.exit(7);" });
  const status = await runBrowserSuite({ ...options, names: ["a.mjs", "latex-browser.mjs", "a.mjs"] });
  assert.equal(status, 0);
  const { results, workers } = report();
  assert.equal(workers, 2);
  assert.deepEqual(results.map(({ name }) => name), ["latex-browser.mjs", "a.mjs"]);
  const [latex, ordinary] = results.map(({ log }) => JSON.parse(readFileSync(log, "utf8")));
  assert.deepEqual(latex.arguments, ["chromium"]);
  assert.deepEqual(ordinary.arguments, []);
  assert.equal(latex.browser, "chromium");
  assert.equal(ordinary.cwd, options.web);
  assert.notEqual(latex.temporary, ordinary.temporary);
});

test("runs ordinary fixtures concurrently and drains workers before the typing budget", async (t) => {
  const typing = "visual-typing-budget-browser.mjs";
  const script = `
    import { appendFileSync, readFileSync } from "node:fs";
    import { basename } from "node:path";
    import { setTimeout as delay } from "node:timers/promises";
    const name = basename(process.argv[1]);
    const events = process.env.EVENTS;
    appendFileSync(events, "start " + name + "\\n");
    if (name !== "${typing}") {
      for (let attempt = 0; attempt < 250; attempt++) {
        if (readFileSync(events, "utf8").split("\\n").filter((line) => line.startsWith("start ")).length === 2) break;
        if (attempt === 249) process.exit(3);
        await delay(10);
      }
    }
    appendFileSync(events, "end " + name + "\\n");
  `;
  const { directory, options } = fixture(t, { "a.mjs": script, "b.mjs": script, [typing]: script });
  const events = join(directory, "events");
  options.env.EVENTS = events;
  assert.equal(await runBrowserSuite(options), 0);
  const lines = readFileSync(events, "utf8").trim().split("\n");
  assert.deepEqual(lines.slice(0, 2).sort(), ["start a.mjs", "start b.mjs"]);
  assert.deepEqual(lines.slice(-2), ["start " + typing, "end " + typing]);
});

test("retains failure logs and reports optional skips and missing pinned assets", async (t) => {
  const { options, report } = fixture(t, {
    "build.mjs": "console.log('no built viewer at web/dist; skipping');",
    "failure.mjs": "console.log('injected failure'); process.exit(7);",
    "optional.mjs": "console.warn('Warning: an unrelated warning'); console.log('no executable; skipping');",
    "prerequisite.mjs": "console.log('markdown ok'); console.log('typst skipped (missing wasm typst.wasm)');",
    "typing.mjs": "console.log('markdown ok'); console.log('typst 300 skip    missing wasm typst.wasm');",
  });
  assert.equal(await runBrowserSuite(options), 1);
  const [build, failure, optional, prerequisite, typing] = report().results;
  assert.equal(build.status, "missing-prerequisite");
  assert.equal(failure.status, "failed");
  assert.equal(failure.code, 7);
  assert.match(failure.replay, /tools\/test\/suite browser 'failure\.mjs'/);
  assert.match(readFileSync(failure.log, "utf8"), /injected failure/);
  assert.equal(optional.status, "skipped");
  assert.equal(prerequisite.status, "missing-prerequisite");
  assert.equal(typing.status, "missing-prerequisite");
  const originalReport = join(dirname(failure.log), "report.json");
  assert.equal(await runBrowserSuite({ ...options, names: ["optional.mjs"] }), 0);
  assert.equal(report().results.length, 1);
  const originalFailure = JSON.parse(readFileSync(originalReport, "utf8")).results[1];
  assert.deepEqual(originalFailure, failure);
});

test("publishes CI diagnostics for failed fixtures without their sensitive output", async (t) => {
  const secret = "sensitive fixture payload";
  const { options, report } = fixture(t, {
    "fixture.mjs": `const secret = ${JSON.stringify(secret)};\nthrow Object.assign(new Error("ENOTEMPTY: ${secret}"), { code: "ENOTEMPTY" });`,
    "startup.mjs": `throw new Error("chromium startup timed out: ENOENT");`,
  });
  options.env.CI = "true";
  assert.equal(await runBrowserSuite(options), 1);
  const results = report().results;
  const result = results[0];
  assert.equal(result.status, "failed");
  assert.match(result.diagnostic, /ENOTEMPTY/);
  assert.match(result.diagnostic, /fixture\.mjs:2:\d+/);
  assert.match(results[1].diagnostic, /^Chromium startup/);
  assert.doesNotMatch(JSON.stringify(report()), new RegExp(secret));
});

test("managed fixtures leave cleanup to the runner while standalone cleanup works", async (t) => {
  const driver = new URL("../../web/tests/helpers/browser-driver.mjs", import.meta.url).href;
  const source = (outcome) => `
    import { mkdirSync, writeFileSync, existsSync } from "node:fs";
    import { join } from "node:path";
    import { removeTemporary } from ${JSON.stringify(driver)};
    const owned = join(process.env.TMPDIR, "owned");
    mkdirSync(owned);
    writeFileSync(join(owned, "marker"), "kept");
    removeTemporary(owned);
    console.log(owned);
    if (${JSON.stringify(outcome)} === "fail") process.exit(7);
    if (!existsSync(join(owned, "marker"))) process.exit(9);
  `;
  const { options, report } = fixture(t, {
    "managed-failure.mjs": source("fail"),
    "managed-success.mjs": source("pass"),
  });
  assert.equal(await runBrowserSuite(options), 1);
  const [failure, success] = report().results;
  assert.equal(failure.status, "failed");
  assert.equal(success.status, "passed");
  assert.ok(failure.temporary);
  const retained = join(failure.temporary, "owned");
  assert.equal(readFileSync(join(retained, "marker"), "utf8"), "kept");
  assert.throws(() => readdirSync(readFileSync(success.log, "utf8").trim()), { code: "ENOENT" });
  const { removeTemporary } = await import(driver);
  removeTemporary(retained);
  assert.throws(() => readdirSync(retained), { code: "ENOENT" });
  assert.equal(success.temporary, null);
});

test("required deployments fail on missing binaries and PostgreSQL while optional fixtures can skip", async (t) => {
  const { options, report } = fixture(t, {
    "binary.mjs": "console.log('no librepaper binary at /tmp/app; skipping (set LIBREPAPER_BIN)');",
    "database.mjs": "console.log('set LIBREPAPER_TEST_POSTGRES_URL to run an integration test against a real deployment; skipping');",
    "desktop.mjs": "console.log('no binary at /tmp/app; skipping (build it or set LIBREPAPER_TEST_BINARY)');",
    "no-env.mjs": "console.log('LIBREPAPER_BIN is not set; skipping (set it to the librepaper binary)');",
    "completion.mjs": "console.log('typst completion skipped: no typst module at /tmp/custom.wasm');",
    "optional-corpus.mjs": "console.log('viewer: no corpus PDFs; skipping');",
    "optional-latex.mjs": "console.log('no LATEXML_MIRROR_URL; skipping LaTeX');",
    "optional-s3.mjs": "console.log('transport ok'); console.log('6 S3: skipped (no deployment)');",
  });
  options.env.LIBREPAPER_BROWSER_REQUIRE_DB = "1";
  assert.equal(await runBrowserSuite(options), 1);
  assert.deepEqual(Object.fromEntries(report().results.map(({ name, status }) => [name, status])), {
    "binary.mjs": "missing-prerequisite",
    "completion.mjs": "missing-prerequisite",
    "database.mjs": "missing-prerequisite",
    "desktop.mjs": "missing-prerequisite",
    "no-env.mjs": "missing-prerequisite",
    "optional-corpus.mjs": "skipped",
    "optional-latex.mjs": "skipped",
    "optional-s3.mjs": "passed",
  });
});

test("release requires the LaTeX browser scenarios while unrelated fixtures remain optional", async (t) => {
  const { options, report } = fixture(t, {
    "agent-compile-browser.mjs": "console.log('no wasm-latex mirror next to this checkout; skipping');",
    "latex-browser.mjs": "console.log('no LaTeX mirror at /tmp/mirror; skipping');",
    "latex-html-browser.mjs": "console.log('no wasm-latex engine build or mirror next to this checkout; skipping');",
    "live-preview-browser.mjs": "console.log('no openssl for the HTTPS mirror; skipping');",
    "controls.mjs": "console.log('ℹ skipped 0');",
    "viewer.mjs": "console.log('viewer: no corpus PDFs; skipping');",
    "transport-browser.mjs": "console.log('transport ok'); console.log('6 S3: skipped (no deployment)');",
  });
  assert.equal(await runBrowserSuite(options), 0);
  options.env.LIBREPAPER_BROWSER_REQUIRE_LATEX = "1";
  assert.equal(await runBrowserSuite(options), 1);
  const results = Object.fromEntries(report().results.map((result) => [result.name, result]));
  for (const name of ["agent-compile-browser.mjs", "latex-browser.mjs", "latex-html-browser.mjs", "live-preview-browser.mjs"]) {
    assert.equal(results[name].status, "missing-prerequisite", name);
    assert.match(results[name].replay, /LIBREPAPER_BROWSER_REQUIRE_LATEX=1 /);
  }
  assert.equal(results["viewer.mjs"].status, "skipped");
  assert.equal(results["transport-browser.mjs"].status, "passed");
  assert.deepEqual(results["controls.mjs"].skips, []);
  rmSync(join(options.web, "tests/browser/latex-browser.mjs"));
  await assert.rejects(runBrowserSuite(options), /Missing required browser test: latex-browser/);
});

test("retains visual screenshots outside per-case temporary directories", async (t) => {
  const { options, report } = fixture(t, {
    "visual-screenshots.mjs": `
      import { mkdirSync, writeFileSync } from "node:fs";
      import { join } from "node:path";
      const out = process.argv[process.argv.indexOf("--out") + 1];
      mkdirSync(out);
      writeFileSync(join(out, "image.png"), "screenshot");
    `,
  });
  assert.equal(await runBrowserSuite(options), 0);
  const scratch = dirname(report().results[0].log);
  assert.equal(readFileSync(join(scratch, "screenshots", "image.png"), "utf8"), "screenshot");
});

test("ignores malformed timing history", async (t) => {
  const { options, report } = fixture(t, { "a.mjs": "", "latex-browser.mjs": "" });
  const path = options.env.LIBREPAPER_BROWSER_REPORT;
  mkdirSync(dirname(path), { recursive: true });
  for (const invalid of [
    "not JSON",
    "null",
    '{"results":{}}',
    '{"results":[null,{"status":"passed","name":"a.mjs","durationMs":"999999"}]}',
  ]) {
    writeFileSync(path, invalid);
    assert.equal(await runBrowserSuite(options), 0);
    assert.deepEqual(report().results.map(({ name }) => name), ["latex-browser.mjs", "a.mjs"]);
  }
});

test("bounds a fixture with a timeout", async (t) => {
  const { options, report } = fixture(t, { "hang.mjs": "setInterval(() => {}, 1000);" });
  assert.equal(await runBrowserSuite({ ...options, timeoutMs: 100 }), 1);
  assert.equal(report().results[0].status, "timeout");
});

test("interruption stops an active process group and leaves later fixtures unstarted", async (t) => {
  const script = `
    import { spawn } from "node:child_process";
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    console.log(child.pid);
    child.on("exit", () => process.exit(0));
    process.on("SIGTERM", () => {});
    console.log("ready");
    setInterval(() => {}, 1000);
  `;
  const { directory, options, report } = fixture(t, { "a.mjs": script, "later.mjs": "process.exit(7);" });
  options.env.LIBREPAPER_BROWSER_WORKERS = "1";
  const runner = fileURLToPath(new URL("./browser.mjs", import.meta.url));
  const launch = join(directory, "launch.mjs");
  // Wrap the runner to supply a fake browser directory without CLI test hooks.
  writeFileSync(launch, `import { runBrowserSuite } from ${JSON.stringify(runner)}; process.exitCode = await runBrowserSuite({ web: ${JSON.stringify(options.web)} });`);
  // A test-local TMPDIR lets us find the active fixture's log.
  const localTmp = join(directory, "tmp");
  mkdirSync(localTmp);
  const managed = spawn(process.execPath, [launch], {
    env: { ...options.env, TMPDIR: localTmp },
    stdio: ["ignore", "ignore", "ignore"],
  });
  const completed = once(managed, "close");
  t.after(() => managed.kill("SIGTERM"));
  let grandchild;
  for (let attempt = 0; attempt < 250 && !grandchild; attempt++) {
    const [scratch] = readdirSync(localTmp);
    if (scratch) {
      try {
        const log = readFileSync(join(localTmp, scratch, "a.mjs.log"), "utf8");
        const match = /^(\d+)\nready\n/.exec(log);
        if (match) grandchild = Number(match[1]);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    if (!grandchild) await delay(20);
  }
  assert.ok(grandchild, "fixture started its child before interruption");
  managed.kill("SIGTERM");
  assert.deepEqual(await completed, [143, null]);
  assert.throws(() => process.kill(grandchild, 0), { code: "ESRCH" });
  assert.equal(report().interruption, "SIGTERM");
  assert.deepEqual(report().results.map(({ status }) => status), ["interrupted", "not-run"]);
});
