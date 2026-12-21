// From web/, run node --test tools/compiler-visual/ux/matrix.test.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import scenarios from "./scenarios.mjs";
import orgWorkflows from "./org-workflows.mjs";

const formats = ["markdown", "quarto", "typst", "latex", "html"];

function list(deep) {
  const env = { ...process.env, LIST: "1", DEEP: deep, CASES: "^(workflow|journey)-" };
  delete env.UX_Q2;
  delete env.RECORD;
  delete env.REPLAY;
  return execFileSync(process.execPath, [fileURLToPath(new URL("./run.mjs", import.meta.url))], {
    env, encoding: "utf8",
  }).trim().split("\n").map(line => JSON.parse(line));
}

test("normal and deep listings cover each shared and format-specific workflow exactly once", () => {
  const rows = [...list("0"), ...list("1")];
  const workflows = [...scenarios.keys()].filter(id => id.startsWith("workflow-"));
  assert.equal(workflows.length, 13);
  const journeys = [...scenarios.keys()].filter(id => id.startsWith("journey-"));
  assert.ok(journeys.length >= 25, "expected at least 25 distinct journeys");
  const expected = [
    ...[...workflows, ...journeys].flatMap(id => formats.map(format => format + "/" + id)),
    ...orgWorkflows.map(({ id }) => "org/" + id),
    ...["markdown", "quarto"].map(format => format + "/workflow-10-preamble-bibliography-style"),
    ...["latex", "typst", "html", "org"].map(format => format + "/workflow-10-preamble-source-object"),
  ];
  const actual = rows.map(({ id, format, unsupported }) => {
    if (unsupported !== undefined) assert.ok(typeof unsupported === "string" && unsupported.trim(), format + "/" + id);
    return format + "/" + id;
  });
  assert.deepEqual(actual.sort(), expected.sort());
});
