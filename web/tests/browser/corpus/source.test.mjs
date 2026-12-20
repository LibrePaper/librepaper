import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectSource } from "./source.mjs";

test("LaTeX source reports editable prose and round trips edits", () => {
  const report = inspectSource(String.raw`\section{Heading}
Readable prose.`, "latex");
  assert.ok(report.sourceChars > 0);
  assert.ok(report.fieldKinds.heading > 0);
  assert.ok(report.edits > 0);
  assert.equal(report.inexact, 0);
  assert.ok(report.exact > 0);
});

test("Typst source reports fields and protected opaque blocks", () => {
  const report = inspectSource(`#heading[Heading]\n\nReadable prose.\n\n$ x = 1 $`, "typst");
  assert.ok(report.fields > 0);
  assert.ok(report.sourceChars > report.editableChars);
  assert.equal(report.inexact, 0);
  assert.equal(report.issues.length, 0);
});
