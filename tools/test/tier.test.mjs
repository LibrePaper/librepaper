import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { plan, sameReportFile, validateReplayReport } from "./tier.mjs";

test("focused resolves subsystems and exact unit paths without duplicates", () => {
  const [command] = plan("focused", ["session", "web/tests/unit/project-session.mjs"]);
  assert.deepEqual(command.slice(5), [
    "tests/unit/project-session.mjs", "tests/unit/collab-awareness.mjs", "tests/unit/reader-races.mjs",
  ]);
  assert.throws(() => plan("focused", []), /Missing selector/);
  assert.throws(() => plan("focused", ["web/tests/unit/missing.mjs"]), /Unknown unit test/);
});

test("affected combines exact test paths and falls back for shared or unknown paths", () => {
  const commands = plan("affected", ["web/tests/unit/project-session.mjs", "web/tests/browser/editor-browser.mjs"]);
  assert.equal(commands[0].at(-1), "tests/unit/project-session.mjs");
  assert.deepEqual(commands[2], ["tools/test/suite", "browser", "editor-browser.mjs"]);
  for (const path of [
    "web/tests/helpers/ts-resolve.mjs", "Cargo.lock", "web/tests/unit/removed.mjs",
    "web/src/lib/document-session.js", "web/src/lib/editor-controller.js",
  ]) {
    assert.deepEqual(plan("affected", [path]), plan("full", []));
    assert.deepEqual(plan("affected", ["web/tests/browser/editor-browser.mjs", path]), plan("full", []));
  }
  assert.throws(() => plan("affected", []), /Missing selector/);
});

test("failed replays browser failures and rejects unavailable or empty selections", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "librepaper-tier-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "report.json");
  const fixture = (results, interruption = null) => writeFileSync(path, JSON.stringify({ results, interruption }));
  fixture([
    { name: "editor-browser.mjs", status: "failed" },
    { name: "offline-reload-browser.mjs", status: "timeout" },
    { name: "transport-browser.mjs", status: "passed" },
    { name: "changes-browser.mjs", status: "intermittent" },
  ]);
  assert.deepEqual(plan("failed", [path]), [
    ["make", "dist/librepaper"],
    ["tools/test/suite", "browser", "editor-browser.mjs", "offline-reload-browser.mjs", "changes-browser.mjs"],
  ]);
  fixture([
    { name: "editor-browser.mjs", status: "passed" },
    { name: "offline-reload-browser.mjs", status: "interrupted" },
    { name: "transport-browser.mjs", status: "not-run" },
  ], "SIGINT");
  assert.deepEqual(plan("failed", [path]).at(-1), [
    "tools/test/suite", "browser", "offline-reload-browser.mjs", "transport-browser.mjs",
  ]);
  fixture([{ name: "missing.mjs", status: "failed" }]);
  assert.throws(() => plan("failed", [path]), /Unknown browser test/);
  fixture([]);
  assert.throws(() => plan("failed", [path]), /no failed tests/);
});

test("browser replay requires a complete, passing report for the explicit selection", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "librepaper-tier-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "report.json");
  const name = "editor-browser.mjs";
  const fixture = (results, interruption = null) => writeFileSync(path, JSON.stringify({ results, interruption }));

  assert.throws(() => validateReplayReport(path, [name]), /ENOENT/);
  fixture([{ name, status: "passed" }]);
  validateReplayReport(path, [name]);
  fixture([]);
  assert.throws(() => validateReplayReport(path, [name]), /missing result/);
  for (const status of ["skipped", "not-run", "interrupted"]) {
    fixture([{ name, status }]);
    assert.throws(() => validateReplayReport(path, [name]), new RegExp(status));
  }
  fixture([{ name, status: "passed" }], "SIGINT");
  assert.throws(() => validateReplayReport(path, [name]), /interrupted: SIGINT/);
});

test("replay recognizes aliases of the source report", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "librepaper-tier-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const source = join(directory, "source.json");
  const symlink = join(directory, "symlink.json");
  const hardlink = join(directory, "hardlink.json");
  const distinct = join(directory, "distinct.json");
  writeFileSync(source, "{}");
  writeFileSync(distinct, "{}");
  symlinkSync(source, symlink);
  linkSync(source, hardlink);

  for (const destination of [source, symlink, hardlink]) {
    assert.equal(sameReportFile(source, destination), true);
  }
  for (const destination of [distinct, join(directory, "missing.json")]) {
    assert.equal(sameReportFile(source, destination), false);
  }
});

test("fast adds editing, offline and workspace coverage", () => {
  const [fast] = plan("fast", []);
  const [editing] = plan("focused", ["editing"]);
  for (const file of ["edit-history.mjs", "document-session.mjs", "editor-controller.mjs", "editing-imports.mjs"]) {
    assert.ok(editing.includes(`tests/unit/${file}`));
    assert.ok(fast.includes(`tests/unit/${file}`));
  }
  assert.ok(!editing.includes("tests/unit/track-changes.mjs"));
  for (const file of ["offline-persistence.mjs", "workspace-trace.mjs", "track-changes.mjs"]) {
    assert.ok(fast.includes(`tests/unit/${file}`));
  }
});

test("PR, nightly and release include distinct higher-risk scenarios", () => {
  assert.ok(plan("pr", []).some((command) => command.join(" ") === "tools/test/suite workspace"));
  assert.ok(plan("pr", []).some((command) => command.join(" ") === "tools/test/suite integration"));
  assert.ok(plan("pr", []).some((command) => command.includes("offline-reload-browser.mjs")));
  assert.ok(plan("nightly", []).some((command) => command.join(" ") === "tools/dev/db test"));
  assert.ok(plan("release", []).some((command) => command.join(" ") === "tools/test/suite backup"));
  assert.ok(plan("release", []).some((command) => command[1] === "throughput"));
});

test("tier plans expose required prerequisites despite inherited overrides", () => {
  const script = fileURLToPath(new URL("./tier.mjs", import.meta.url));
  const env = {
    ...process.env,
    LIBREPAPER_BROWSER_REQUIRE_DB: "0",
    LIBREPAPER_REQUIRE_QUARTO: "0",
    LIBREPAPER_BROWSER_REQUIRE_LATEX: "0",
    LIBREPAPER_REQUIRE_ROLLBACK: "0",
    LIBREPAPER_REQUIRE_THROUGHPUT: "0",
  };
  const list = (tier) => execFileSync(process.execPath, [script, "--list", tier], { env, encoding: "utf8" });
  assert.match(list("pr"), /LIBREPAPER_BROWSER_REQUIRE_DB=1 .*tools\/test\/suite browser/);
  assert.match(list("nightly"), /LIBREPAPER_REQUIRE_QUARTO=1/);
  const release = list("release");
  assert.match(release, /LIBREPAPER_REQUIRE_ROLLBACK=1/);
  assert.match(release, /LIBREPAPER_BROWSER_REQUIRE_LATEX=1/);
  assert.match(release, /tools\/test\/suite loro-differential$/m);
  assert.doesNotMatch(list("nightly"), /LIBREPAPER_BROWSER_REQUIRE_LATEX|loro-differential/);
  assert.match(release, /LIBREPAPER_REQUIRE_THROUGHPUT=1 tools\/test\/suite throughput$/m);
  assert.match(release, /LIBREPAPER_TEST_BINARY=\S*dist\/librepaper .*tools\/test\/suite backup$/m);
});

test("the Loro differential suite requires both exact ignored tests to pass", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "librepaper-tier-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const suiteDirectory = join(directory, "tools", "test");
  mkdirSync(suiteDirectory, { recursive: true });
  const suite = join(suiteDirectory, "suite");
  copyFileSync(fileURLToPath(new URL("./suite", import.meta.url)), suite);
  writeFileSync(join(directory, "cargo"), `#!/usr/bin/env bash
[[ "$*" == "test --locked -p librepaper-document --test loro $7 -- --exact --ignored --nocapture --color never" ]] || exit 99
case "$7" in
  seeded_rust_and_javascript_loro_histories_round_trip) passed=1 ;;
  concurrent_loro_edits_and_historical_anchors_match) passed="$FAKE_PASSED" ;;
  *) exit 99 ;;
esac
printf 'test result: ok. %s passed; 0 failed; 0 ignored; 0 measured; 0 filtered out\\n' "$passed"
`, { mode: 0o755 });
  const run = (passed) => spawnSync("bash", [suite, "loro-differential"], {
    env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, FAKE_PASSED: passed },
    encoding: "utf8",
  });
  const empty = run("0");
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /required test did not run and pass: concurrent_loro_edits_and_historical_anchors_match/);
  assert.equal(run("1").status, 0);
});
