// From web/, run node --test tools/compiler-visual/ux/matrix.test.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import scenarios from "./scenarios.mjs";

const formats = ["markdown", "quarto", "typst", "latex", "html"];

function list(deep) {
  const env = { ...process.env, LIST: "1", DEEP: deep, CASES: "^(workflow|journey)-" };
  delete env.RECORD;
  delete env.REPLAY;
  return execFileSync(process.execPath, [fileURLToPath(new URL("./run.mjs", import.meta.url))], {
    env, encoding: "utf8",
  }).trim().split("\n").map(line => JSON.parse(line));
}

test("normal and deep listings cover every workflow and journey in all five formats", () => {
  const rows = [...list("0"), ...list("1")];
  const workflows = [...scenarios.keys()].filter(id => id.startsWith("workflow-"));
  assert.equal(workflows.length, 13);
  const journeys = [...scenarios.keys()].filter(id => id.startsWith("journey-"));
  assert.ok(journeys.length >= 25, "expected at least 25 distinct journeys");
  const counts = new Map();
  for (const { id, format, unsupported } of rows) {
    assert.ok([...workflows, ...journeys].includes(id), "unknown case " + id);
    assert.ok(formats.includes(format), "unknown format " + format);
    if (unsupported !== undefined) assert.ok(typeof unsupported === "string" && unsupported.trim(), format + "/" + id);
    const key = format + "/" + id;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const id of [...workflows, ...journeys]) {
    for (const format of formats) {
      const key = format + "/" + id;
      assert.equal(counts.get(key) ?? 0, 1, key);
    }
  }
});
