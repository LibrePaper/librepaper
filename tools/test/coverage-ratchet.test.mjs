import assert from "node:assert/strict";
import test from "node:test";
import { regressions } from "./coverage-ratchet.mjs";

test("focused coverage ratchets each module and each metric independently", () => {
  const baseline = { offline: [90, 80], session: [90, 80] };
  const session = "#   session.js | 100.00 | 100.00 | 100.00 |";
  const offline = "#   offline.js | 90.00 | 80.00 | 60.00 | 4";
  assert.deepEqual(regressions([session, offline].join("\n"), baseline), []);
  const low = offline.replace("90.00", "89.99").replace("80.00", "79.99");
  assert.deepEqual(regressions([session, low].join("\n"), baseline), [
    "offline.js line coverage 89.99% fell below 90.00%",
    "offline.js branch coverage 79.99% fell below 80.00%",
  ]);
  assert.deepEqual(regressions(session, baseline), ["No coverage reported for offline.js"]);
  assert.throws(() => regressions([offline, offline].join("\n"), baseline), /Duplicate coverage row/);
});
