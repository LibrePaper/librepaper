import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  assert.deepEqual(local.commands, ["make test-web-unit"]);
  assert.equal(mixed.suite, "integration-mixed");
  assert.ok(mixed.commands.includes("tools/test/suite integration"));
  assert.ok(report.overlaps.includes(mixed.path));
  assert.ok(report.ciGaps.includes("web/tests/e2e/workspace-rollback.mjs"));
  assert.ok(report.ciGaps.includes("web/editors/bridge.integration.test.mjs"));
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
  assert.deepEqual(inventory(cwd).errors, [
    "unclassified test: web/tests/integration/new.js",
    "missing test: web/tests/e2e/browser-smoke.mjs",
    "unclassified test: web/tests/e2e/new.mjs",
  ]);
});
