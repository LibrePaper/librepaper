import assert from "node:assert/strict";
import test from "node:test";
import { regressions } from "./coverage-ratchet.mjs";

test("focused coverage ratchets each module and metric independently", () => {
  const baseline = { offline: [90, 80], session: [90, 80] };
  const offline = {
    path: "src/lib/offline.js",
    coveredLineCount: 9000, totalLineCount: 10000,
    coveredBranchCount: 8000, totalBranchCount: 10000,
  };
  const session = {
    ...offline,
    path: "src/lib/session.js",
    coveredLineCount: 10000, coveredBranchCount: 10000,
  };
  assert.deepEqual(regressions({ files: [session, offline] }, baseline), []);

  const low = { ...offline, coveredLineCount: 8999, coveredBranchCount: 7999 };
  assert.deepEqual(regressions({ files: [session, low] }, baseline), [
    "offline.js line coverage 89.99% fell below 90.00%",
    "offline.js branch coverage 79.99% fell below 80.00%",
  ]);

  const otherPath = { ...offline, path: "src/other/offline.js" };
  assert.deepEqual(regressions({ files: [session, otherPath] }, baseline), ["No coverage reported for offline.js"]);
  assert.throws(() => regressions({ files: [offline, offline] }, baseline), /Duplicate coverage row/);
  assert.throws(() => regressions({ files: [{ ...offline, totalBranchCount: 0 }] }, baseline), /Invalid Node coverage counters/);
  assert.throws(() => regressions({}, baseline), /No Node coverage summary/);
});
