import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const wrapper = fileURLToPath(new URL("./measure.mjs", import.meta.url));

function measure(t, command, options = []) {
  const directory = mkdtempSync(join(tmpdir(), "measure-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const invocation = spawnSync(
    process.execPath,
    [wrapper, "--out", directory, "--label", "fixture", ...options, "--", ...command],
    { encoding: "utf8", env: { ...process.env, MEASURE_TEST_SECRET: "environment-only-value" } },
  );
  const json = readFileSync(join(directory, "fixture.json"), "utf8");
  const summary = readFileSync(join(directory, "fixture.txt"), "utf8");
  assert.equal(summary, invocation.stdout);
  assert.doesNotMatch(json + summary, /environment-only-value|MEASURE_TEST_SECRET/);
  return {
    invocation, report: JSON.parse(json), summary,
    log: readFileSync(join(directory, "fixture.log"), "utf8"),
  };
}

test("records a successful command and captures both output streams", t => {
  const command = [process.execPath, "-e", "console.log('out'); console.error('err');"];
  const { invocation, report, log } = measure(t, command);
  assert.equal(invocation.status, 0);
  assert.equal(report.status, "passed");
  assert.deepEqual(report.command, command);
  assert.equal(report.exitCode, 0);
  assert.ok(report.durationMs >= 0);
  assert.ok(report.peakRssBytes === null || report.peakRssBytes > 0);
  assert.equal(report.os.platform, process.platform);
  assert.equal(log, "out\nerr\n");
});

test("preserves the command's failure code and prints how to repeat it", t => {
  const { invocation, report, summary, log } = measure(t, [
    process.execPath, "-e", "console.error('first failure'); process.exit(9);",
  ]);
  assert.equal(invocation.status, 9);
  assert.equal(report.status, "failed");
  assert.equal(report.exitCode, 9);
  assert.match(summary, /^Repeat: cd /m);
  assert.match(log, /first failure/);
});

test("distinguishes required launch failure from an optional prerequisite skip", t => {
  const missing = "librepaper-measure-nonexistent-test-command";
  const failure = measure(t, [missing]);
  assert.equal(failure.invocation.status, 1);
  assert.equal(failure.report.status, "failed");
  assert.equal(failure.report.spawnError, "ENOENT");
  assert.equal(failure.report.exitCode, null);

  const skipped = measure(t, [missing], ["--optional-prerequisite", missing]);
  assert.equal(skipped.invocation.status, 0);
  assert.equal(skipped.report.status, "skipped");
  assert.deepEqual(skipped.report.missingOptionalPrerequisites, [missing]);
  assert.equal(skipped.report.exitCode, null);
});

test("repeating the same label retains the first failure", t => {
  const directory = mkdtempSync(join(tmpdir(), "measure-repeat-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const args = [wrapper, "--out", directory, "--label", "fixture", "--", process.execPath, "-e"];
  const first = spawnSync(process.execPath, [...args, "console.error('failure'); process.exit(9);"]);
  const second = spawnSync(process.execPath, [...args, "console.log('success');"]);

  assert.equal(first.status, 9);
  assert.equal(second.status, 0);
  assert.equal(readFileSync(join(directory, "fixture.log"), "utf8"), "failure\n");
  assert.equal(readFileSync(join(directory, "fixture.2.log"), "utf8"), "success\n");
  assert.equal(JSON.parse(readFileSync(join(directory, "fixture.json"), "utf8")).status, "failed");
  assert.equal(JSON.parse(readFileSync(join(directory, "fixture.2.json"), "utf8")).status, "passed");
  assert.match(readFileSync(join(directory, "fixture.txt"), "utf8"), /^fixture: failed/);
  assert.match(readFileSync(join(directory, "fixture.2.txt"), "utf8"), /^fixture: passed/);
});

test("missing required prerequisites fail before the command and take precedence over skips", t => {
  const required = "librepaper-measure-missing-required";
  const optional = "librepaper-measure-missing-optional";
  const { invocation, report, log } = measure(t, [process.execPath, "-e", "console.log('command started');"], [
    "--optional-prerequisite", optional,
    "--required-prerequisite", process.execPath,
    "--required-prerequisite", required,
  ]);
  assert.equal(invocation.status, 1);
  assert.equal(report.status, "failed");
  assert.deepEqual(report.requiredPrerequisites, [process.execPath, required]);
  assert.deepEqual(report.missingRequiredPrerequisites, [required]);
  assert.deepEqual(report.missingOptionalPrerequisites, [optional]);
  assert.equal(report.exitCode, null);
  assert.doesNotMatch(log, /command started/);
});
