import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { reportMarkdown, runFixtures } from "./edits-lib.mjs";

const FIXTURES = new URL("../syntax-inventory/edits/fixtures.json", import.meta.url);
const GAPS = new URL("./edits-known-gaps.json", import.meta.url);

if (!existsSync(FIXTURES)) throw new Error("edits/fixtures.json is missing: run bun tools/syntax-inventory/edits/build.mjs");
const results = runFixtures(JSON.parse(readFileSync(FIXTURES, "utf8")));
const names = new Set(results.map((r) => r.name));

const failing = results
  .filter((r) => !r.ok)
  .map((r) => [r.name, r.reason])
  .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
const actualGaps = Object.fromEntries(failing);
const readGaps = () => (existsSync(GAPS) ? JSON.parse(readFileSync(GAPS, "utf8")) : {});

if (process.env.EDITS_UPDATE === "1") writeFileSync(GAPS, `${JSON.stringify(actualGaps, null, 2)}\n`);
const known = process.env.EDITS_UPDATE === "1" ? actualGaps : readGaps();

test("known gaps name checks that exist", () => {
  for (const name of Object.keys(known)) {
    assert.ok(names.has(name), `${name} is not a check any more: remove it from edits-known-gaps.json`);
  }
});

for (const r of results) {
  test(r.name, () => {
    const gapped = Object.hasOwn(known, r.name);
    if (r.ok) {
      assert.ok(!gapped, "fixed: remove it from edits-known-gaps.json");
      return;
    }
    if (!gapped) assert.fail(`[${r.reason}] ${r.message}`);
  });
}

if (process.env.EDITS_REPORT) writeFileSync(process.env.EDITS_REPORT, reportMarkdown(results));
