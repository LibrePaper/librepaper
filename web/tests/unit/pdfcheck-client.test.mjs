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

test("content failures are kept and reported as errors", () => {
  const failures = [
    { rule: "ISO 14289-1:2014:7.1:9", message: "figure has no alternative text" },
    { rule: "ISO 14289-1:2014:7.2:1", message: "reading order is wrong" },
  ];
  const diagnostics = diagnosticsOf(failures);
  assert.equal(diagnostics.length, 2);
  assert.deepEqual(diagnostics.map(({ severity }) => severity), ["error", "error"]);
  assert.ok(diagnostics[0].message.includes("figure has no alternative text"));
  assert.ok(diagnostics[1].message.includes("reading order is wrong"));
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
