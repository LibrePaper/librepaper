import assert from "node:assert/strict";
import test from "node:test";
import { evaluate, parseRecords } from "./performance-report.mjs";

const summary = (count, medianMs = 2, p95Ms = 3, maxMs = 4) => ({ count, medianMs, p95Ms, maxMs });
const liveRecord = () => ({
  format: "markdown",
  workload: "short-article",
  status: "ok",
  warmTrials: Array.from({ length: 5 }, (_, index) => ({
    trial: index + 1,
    transactions: 2,
    sync: summary(2),
    inputToPaint: summary(2),
  })),
  warmAggregate: {
    synchronousTransactionMs: summary(10),
    inputToPaintApproximationMs: summary(10),
  },
  layout: { frames: 3, maxDeltaCssPx: { top: 0, left: 0 } },
});

function liveRow(record) {
  return parseRecords(`PM_PERF ${JSON.stringify(record)}\n`, "live.log");
}

test("live rows require every trial sample count to match its transactions", () => {
  const record = liveRecord();
  record.warmTrials[2].sync.count = 1;
  record.warmTrials[3].inputToPaint.count = undefined;
  const { records, problems } = liveRow(record);
  assert.deepEqual(problems, []);
  const result = evaluate(records[0]);
  assert.ok(result.failed.includes("measurement"));
  assert.match(result.violations.find(item => item.gate === "measurement").measured,
    /trial 3 sync count 1 does not match 2 transactions/);
  assert.match(result.violations.find(item => item.gate === "measurement").measured,
    /trial 4 input-to-paint count is missing/);
});

test("live aggregate sample counts must equal the sum of recorded trial transactions", () => {
  const record = liveRecord();
  record.warmAggregate.synchronousTransactionMs.count = 9;
  record.warmAggregate.inputToPaintApproximationMs.count = 0;
  const { records } = liveRow(record);
  const result = evaluate(records[0]);
  assert.ok(result.failed.includes("measurement"));
  const measured = result.violations.find(item => item.gate === "measurement").measured;
  assert.match(measured, /warm aggregate sync count 9 does not match 10 transactions/);
  assert.match(measured, /warm aggregate input-to-paint count must be a positive integer/);
});

test("partial live runs validate recorded trials without requiring missing trials", () => {
  const record = liveRecord();
  record.status = "failed";
  record.failedPhase = "paste";
  record.warmTrials = record.warmTrials.slice(0, 2);
  record.warmAggregate.synchronousTransactionMs.count = 4;
  record.warmAggregate.inputToPaintApproximationMs.count = 4;
  const { records, problems } = liveRow(record);
  assert.deepEqual(problems, []);
  assert.deepEqual(records[0].sampleProblems, []);
  assert.equal(records[0].trials, 2);
  assert.ok(evaluate(records[0]).failed.includes("measurement"), "the partial run is still not a passing measurement");
});

test("archived PM_PERF_REPORT rows without sample counts remain readable", () => {
  const record = liveRecord();
  for (const trial of record.warmTrials) {
    delete trial.sync.count;
    delete trial.inputToPaint.count;
  }
  delete record.warmAggregate.synchronousTransactionMs.count;
  delete record.warmAggregate.inputToPaintApproximationMs.count;
  const { records, problems } = parseRecords(`PM_PERF_REPORT ${JSON.stringify({ records: [record] })}\n`, "archive.log");
  assert.deepEqual(problems, []);
  assert.deepEqual(records[0].sampleProblems, []);
  assert.deepEqual(evaluate(records[0]).failed, [], "legacy timing summaries keep their prior verdict");
});

const csv = dispatchCount => `revision,format,workload,dispatch_count,dispatch_median_ms,dispatch_p95_ms,paint_proxy_p95_ms,trials,frames,max_shift_css_px\nrev1,markdown,short-article,${dispatchCount},2,3,4,5,3,0\n`;

test("CSV dispatch counts must be nonzero when present", () => {
  const zero = parseRecords(csv("0"), "dispatch.csv");
  assert.deepEqual(zero.problems, []);
  assert.ok(evaluate(zero.records[0]).failed.includes("measurement"));
  assert.match(evaluate(zero.records[0]).violations.find(item => item.gate === "measurement").measured,
    /dispatch_count must be a positive integer/);

  const positive = parseRecords(csv("100"), "dispatch.csv");
  assert.deepEqual(positive.records[0].sampleProblems, []);
  assert.ok(!evaluate(positive.records[0]).failed.includes("measurement"));
});

test("CSV archives without a dispatch_count column retain compatibility", () => {
  const text = "revision,format,workload,dispatch_median_ms,dispatch_p95_ms,paint_proxy_p95_ms,trials,frames,max_shift_css_px\nrev1,markdown,short-article,2,3,4,5,3,0\n";
  const { records, problems } = parseRecords(text, "old.csv");
  assert.deepEqual(problems, []);
  assert.equal(records[0].sync.count, null);
  assert.deepEqual(records[0].sampleProblems, []);
  assert.deepEqual(evaluate(records[0]).failed, []);
});

const sourceHash = "a".repeat(64);
const metadata = records => ({
  benchmark: "prosemirror-section-8",
  revision: "abc123",
  parameters: { formats: ["markdown"], workloads: ["short-article"], keystrokesPerTrial: 20 },
  records,
});
const metadataRecord = (record = liveRecord(), digest = sourceHash) => ({
  ...record,
  sourceSha256: digest,
  warmTrials: record.warmTrials.map(trial => ({
    ...trial,
    transactions: 20,
    sync: summary(20),
    inputToPaint: summary(20),
  })),
  warmAggregate: {
    synchronousTransactionMs: summary(record.warmTrials.length * 20),
    inputToPaintApproximationMs: summary(record.warmTrials.length * 20),
  },
});
const metadataPrefix = data => `PM_PERF_META ${JSON.stringify(data)}\n`;

test("metadata bounds the expected pairs to its selected formats and workloads", () => {
  const selected = metadataRecord();
  const expected = metadata([
    { format: "markdown", workload: "short-article", sourceSha256: sourceHash },
    { format: "quarto", workload: "citation-heavy", sourceSha256: "b".repeat(64) },
  ]);
  const { records, problems } = parseRecords(
    metadataPrefix(expected) + `PM_PERF ${JSON.stringify(selected)}\n`, "selected.log");
  assert.equal(records.length, 1);
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /expected pair quarto\/citation-heavy/);

  const partial = metadata([{ format: "markdown", workload: "short-article", sourceSha256: sourceHash }]);
  const complete = parseRecords(metadataPrefix(partial) + `PM_PERF ${JSON.stringify(selected)}\n`, "partial.log");
  assert.deepEqual(complete.problems, [], "unselected pairs are not required for a partial run");
  assert.deepEqual(complete.records[0].sampleProblems, []);
});

test("metadata source digests must match the measured record", () => {
  const record = metadataRecord(liveRecord(), "c".repeat(64));
  const meta = metadata([{ format: record.format, workload: record.workload, sourceSha256: sourceHash }]);
  const { records, problems } = parseRecords(metadataPrefix(meta) + `PM_PERF ${JSON.stringify(record)}\n`, "digest.log");
  assert.deepEqual(problems, []);
  assert.ok(records[0].sampleProblems.some(issue => /source digest .* does not match PM_PERF_META/.test(issue)));
  assert.ok(evaluate(records[0]).failed.includes("measurement"));
});

test("metadata keystroke count catches equally short dispatch and paint samples", () => {
  const record = metadataRecord(liveRecord(), sourceHash);
  for (const trial of record.warmTrials) {
    trial.transactions = 18;
    trial.sync = summary(18);
    trial.inputToPaint = summary(18);
  }
  record.warmAggregate.synchronousTransactionMs = summary(90);
  record.warmAggregate.inputToPaintApproximationMs = summary(90);
  const meta = metadata([{ format: record.format, workload: record.workload, sourceSha256: sourceHash }]);
  const { records, problems } = parseRecords(metadataPrefix(meta) + `PM_PERF ${JSON.stringify(record)}\n`, "short-samples.log");
  assert.deepEqual(problems, []);
  assert.ok(evaluate(records[0]).failed.includes("measurement"));
  assert.ok(records[0].sampleProblems.some(issue => /measured 18 transactions, fewer than 20 keystrokes/.test(issue)));
});
