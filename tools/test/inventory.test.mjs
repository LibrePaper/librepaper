import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { inventory } from "./inventory.mjs";

const root = resolve(import.meta.dirname, "../..");

test("inventory describes the current entry points and gaps", () => {
  const report = inventory(root);
  assert.deepEqual(report.errors, []);
  const entries = new Map(report.tests.map((test) => [test.path, test]));
  const local = entries.get("web/tests/integration/local-service.mjs");
  const mixed = entries.get("web/tests/integration/backups-authorization.mjs");
  assert.deepEqual(local.commands, ["make test-web-unit", "tools/test/suite integration"]);
  assert.equal(mixed.suite, "integration-mixed");
  assert.ok(mixed.commands.includes("tools/test/suite integration"));
  assert.ok(report.overlaps.includes(mixed.path));
  assert.ok(report.ciGaps.includes("web/tests/e2e/workspace-rollback.mjs"));
  assert.ok(!report.ciGaps.includes("web/tests/browser/completion-browser.mjs"));
  assert.ok(!report.ciGaps.includes("web/tests/browser/transport-browser.mjs"));
  const bridge = "web/editors/bridge.integration.test.mjs";
  const offline = "web/tests/e2e/workspace-offline.mjs";
  assert.equal(entries.get(bridge).ci, "browser");
  assert.equal(entries.get(offline).ci, "browser");
  assert.equal(local.ci, "browser");
  for (const path of [bridge, offline, mixed.path]) {
    assert.ok(!report.ciGaps.includes(path));
    assert.ok(report.baselineCiGaps.includes(path));
  }
  assert.ok(report.ciGaps.includes("web/tests/e2e/visual-review-browser.mjs"));
  const viewer = entries.get("web/tests/browser/viewer.mjs");
  assert.equal(viewer.ci, "test");
  assert.ok(viewer.commands.includes("tools/test/suite browser viewer.mjs"));
  assert.ok(viewer.expectedSkip.full);
  assert.ok(!report.ciGaps.includes(viewer.path));
  assert.ok(report.baselineCiGaps.includes(viewer.path));
  assert.ok(entries.get("web/tests/browser/completion-browser.mjs").expectedSkip.partial);
});

test("corpus diagnostics and unit tests stay outside the browser suite", () => {
  const { tests } = inventory(root);
  const corpus = tests.filter(({ path }) => path.startsWith("web/tests/browser/corpus/"));
  assert.equal(corpus.filter(({ suite }) => suite === "corpus-unit").length, 4);
  assert.equal(corpus.find(({ path }) => path.endsWith("/run.mjs")).suite, "corpus-local");
  for (const { commands, ci } of corpus) {
    assert.equal(ci, null);
    assert.ok(!commands.includes("tools/test/suite browser"));
  }
});

test("deployment suite lists match the inventory", () => {
  const { tests } = inventory(root);
  for (const suite of ["integration", "e2e", "workspace"]) {
    const listed = execFileSync(process.execPath, ["tools/test/inventory.mjs", suite], {
      cwd: root,
      encoding: "utf8",
    }).trim().split("\n");
    const expected = tests.filter(({ commands }) => commands.includes(`tools/test/suite ${suite}`))
      .map(({ path }) => path);
    assert.ok(expected.length > 0);
    assert.deepEqual(listed.sort(), expected.sort());
  }
});

test("new test files and stale declarations are surfaced", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "librepaper-inventory-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const name of ["integration", "e2e"]) {
    const directory = `web/tests/${name}`;
    cpSync(join(root, directory), join(cwd, directory), { recursive: true });
  }
  writeFileSync(join(cwd, "web/tests/integration/new.js"), "");
  writeFileSync(join(cwd, "web/tests/e2e/new.mjs"), "");
  rmSync(join(cwd, "web/tests/e2e/browser-smoke.mjs"));
  writeFileSync(join(cwd, "web/tests/integration/unsupported.ts"), "");
  mkdirSync(join(cwd, "web/tests/browser/corpus"), { recursive: true });
  writeFileSync(join(cwd, "web/tests/browser/unsupported.js"), "");
  mkdirSync(join(cwd, "web/tests/unit/nested"), { recursive: true });
  writeFileSync(join(cwd, "web/tests/unit/nested/unsupported.mjs"), "");
  mkdirSync(join(cwd, "tools/pm/node_modules/dependency"), { recursive: true });
  writeFileSync(join(cwd, "tools/pm/node_modules/dependency/ignored.test.mjs"), "");
  mkdirSync(join(cwd, "web/tests/new-root"), { recursive: true });
  writeFileSync(join(cwd, "web/tests/new-root/test.mjs"), "");
  mkdirSync(join(cwd, "web/editors"), { recursive: true });
  writeFileSync(join(cwd, "web/editors/new.test.js"), "");
  writeFileSync(join(cwd, "tools/new.check.mjs"), "");
  assert.equal(inventory(cwd).counts.tools, undefined);
  assert.deepEqual(inventory(cwd).errors, [
    "unrecognized web test root: web/tests/new-root/test.mjs",
    "unsupported test path: web/tests/integration/unsupported.ts",
    "unclassified test: web/tests/integration/new.js",
    "missing test: web/tests/e2e/browser-smoke.mjs",
    "unclassified test: web/tests/e2e/new.mjs",
    "unsupported test path: web/tests/unit/nested/unsupported.mjs",
    "unsupported test path: web/tests/browser/unsupported.js",
    "unsupported editor test path: web/editors/new.test.js",
    "unclassified tool check: tools/new.check.mjs",
  ]);
  writeFileSync(join(cwd, "web/tests/browser/corpus/unknown.mjs"), "");
  assert.ok(inventory(cwd).errors.includes("unsupported test path: web/tests/browser/corpus/unknown.mjs"));
});
