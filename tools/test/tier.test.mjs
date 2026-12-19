import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { plan } from "./tier.mjs";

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
  for (const path of ["web/tests/helpers/ts-resolve.mjs", "Cargo.lock", "web/tests/unit/removed.mjs"]) {
    assert.deepEqual(plan("affected", [path]), plan("full", []));
  }
  assert.throws(() => plan("affected", []), /Missing selector/);
});

test("failed replays browser failures and rejects unavailable or empty selections", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "librepaper-tier-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "report.json");
  const fixture = (results) => writeFileSync(path, JSON.stringify({ results }));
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
  fixture([{ name: "missing.mjs", status: "failed" }]);
  assert.throws(() => plan("failed", [path]), /Unknown browser test/);
  fixture([]);
  assert.throws(() => plan("failed", [path]), /no failed tests/);
});

test("fast adds editing, offline and workspace coverage", () => {
  const [fast] = plan("fast", []);
  const [editing] = plan("focused", ["editing"]);
  assert.ok(editing.includes("tests/unit/edit-history.mjs"));
  assert.ok(!editing.includes("tests/unit/track-changes.mjs"));
  for (const file of ["edit-history.mjs", "offline-persistence.mjs", "workspace-trace.mjs", "track-changes.mjs"]) {
    assert.ok(fast.includes(`tests/unit/${file}`));
  }
});

test("PR, nightly and release include distinct higher-risk scenarios", () => {
  assert.ok(plan("pr", []).some((command) => command.join(" ") === "tools/test/suite workspace"));
  assert.ok(plan("pr", []).some((command) => command.join(" ") === "tools/test/suite integration"));
  assert.ok(plan("pr", []).some((command) => command.includes("offline-reload-browser.mjs")));
  assert.ok(plan("nightly", []).some((command) => command.join(" ") === "tools/dev/db test"));
  assert.ok(plan("release", []).some((command) => command.join(" ") === "tools/test/suite backup"));
  assert.ok(plan("release", []).some((command) => command.join(" ") === "tools/test/suite throughput"));
});
