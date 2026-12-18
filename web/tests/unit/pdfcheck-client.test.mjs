// Which PDF/UA failures reach the writer. The worker and the wasm module are
// not loaded here; diagnosticsOf is the pure part of checkPdf.
import assert from "node:assert/strict";
import test from "node:test";
import { diagnosticsOf } from "../../src/lib/pdfcheck/client.js";

test("conformance-claim rules are dropped", () => {
  const failures = [
    { rule: "ISO 14289-1:2014:5:1", message: "claims PDF/UA without a declaration" },
    { rule: "ISO 14289-1:2014:5:2", message: "another conformance claim" },
    { rule: "ISO 14289-1:2014:7.1:10", message: "artifact tagging claim" },
  ];
  assert.deepEqual(diagnosticsOf(failures), []);
});

test("content failures are grouped with original distinct rule records", () => {
  const failures = [
    { rule: "ISO 14289-1:2014:7.1:9", message: "missing document title" },
    { rule: "ISO 14289-1:2014:7.2:1", message: "reading order is wrong" },
  ];
  const diagnostics = diagnosticsOf(failures);
  assert.equal(diagnostics.length, 2);
  assert.deepEqual(diagnostics.map(({ severity }) => severity), ["error", "error"]);
  assert.equal(diagnostics[0].accessibility, true);
  assert.ok(diagnostics[0].message.length);
  assert.deepEqual(diagnostics[0].details, [failures[0]]);
  assert.deepEqual(diagnostics[1].details, [failures[1]]);
  assert.ok(Array.isArray(diagnostics[0].hints));
});

test("same rule on distinct embedded pages retains each record", () => {
  const failures = [
    { rule: "ISO 14289-1:2014:7.3:1", message: "Page 1: Figure has no /Alt" },
    { rule: "ISO 14289-1:2014:7.3:1", message: "Page 2: Figure has no /Alt" },
    { rule: "ISO 14289-1:2014:7.3:1", message: "Page 1: Figure has no /Alt" },
  ];
  const [diagnostic] = diagnosticsOf(failures);
  assert.equal(diagnostic.severity, "error");
  assert.equal(diagnostic.details.length, 2);
  assert.deepEqual(diagnostic.details, failures.slice(0, 2).map(({ rule, message }) => ({ rule, message })));
  assert.ok(diagnostic.hints.length);
});

test("ISO structure bundle applies when the structure root is missing", () => {
  const failures = [
    { rule: "ISO 14289-1:2014:7.1:11", message: "Structure root missing" },
    { rule: "ISO 14289-1:2014:6.2:1", message: "Marked content" },
    { rule: "ISO 14289-1:2014:7.1:3", message: "Structure element" },
  ];
  const diagnostics = diagnosticsOf(failures);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].details.length, 3);
  assert.equal(diagnosticsOf(failures.slice(1)).length, 2);
  const [latex] = diagnosticsOf(failures, "latex");
  assert.ok(latex.hints.some((hint) => hint.includes(String.raw`\DocumentMetadata{tagging=on`)));
});

test("metadata and title failures are grouped when metadata is absent", () => {
  const failures = [
    { rule: "ISO 14289-1:2014:7.1:8", message: "Metadata missing" },
    { rule: "ISO 14289-1:2014:7.1:9", message: "Title missing" },
  ];
  const diagnostics = diagnosticsOf(failures);
  assert.equal(diagnostics.length, 1);
  assert.deepEqual(diagnostics[0].details, failures);
});

test("only the conformance rules are filtered out of a mixed list", () => {
  const failures = [
    { rule: "ISO 14289-1:2014:5:3", message: "dropped" },
    { rule: "ISO 14289-1:2014:7.1:10", message: "also dropped" },
    { rule: "ISO 14289-1:2014:7.1:1", message: "kept content failure" },
    { rule: "ISO 14289-1:2014:7.1:10.1", message: "a different rule that merely starts with the dropped id" },
  ];
  const diagnostics = diagnosticsOf(failures);
  assert.equal(diagnostics.length, 2);
  assert.ok(diagnostics[0].message.includes("kept content failure"));
  assert.ok(diagnostics[1].message.includes("a different rule"));
});

test("an empty report has no diagnostics", () => {
  assert.deepEqual(diagnosticsOf([]), []);
});

test("unknown failures retain their validator guidance", () => {
  const failure = {
    rule: "ISO 14289-1:2014:9.9:99",
    message: "A validator-specific issue",
    possible_cause: "Unknown cause",
    suggested_fix: "Unknown fix",
  };
  const [diagnostic] = diagnosticsOf([failure]);
  assert.deepEqual(diagnostic.details, [{ rule: failure.rule, message: failure.message }]);
  assert.ok(diagnostic.message === failure.possible_cause);
  assert.ok(diagnostic.hints.includes(failure.suggested_fix));
});
