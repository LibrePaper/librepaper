// Summarize saved performance harness logs and dispatch CSVs against the
// section 8 gates. Parsing and evaluation are pure and exported; the CLI runs
// only when this file is the entry point. Never launches a browser.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FORMATS = ["latex", "typst", "markdown", "quarto"];
const WORKLOADS = ["short-article", "large-paper-100k", "long-chapter-1531", "book-sized", "citation-heavy", "hundreds-equations"];
const GATE_ORDER = ["sync", "paint", "geometry", "measurement"];
const DEFAULT_CSV = fileURLToPath(new URL("./dispatch-results.csv", import.meta.url));

// Limits from SPEC-visual-editor.md section 8 (Performance). Sync limits are
// strict: exactly 8 ms or 16 ms is a violation. Paint is a target, and the
// measured value approximates the second animation frame, not display time.
export const GATES = { syncMedianMs: 8, syncP95Ms: 16, paintP95Ms: 50, geometryPx: 1, minTrials: 5, trialNoteP95Ms: 16 };

const timing = value => ({ count: value?.count ?? null, medianMs: value?.medianMs ?? null, p95Ms: value?.p95Ms ?? null, maxMs: value?.maxMs ?? null });
const positiveCount = value => Number.isSafeInteger(value) && value > 0;

function logSampleProblems(item, { requireCounts = false, keystrokesPerTrial = null, expectedSourceSha256 = null } = {}) {
  const issues = [];
  const trials = Array.isArray(item.warmTrials) ? item.warmTrials : null;
  const checkCount = (where, count, expected = null, required = false) => {
    if (count == null) {
      if (required) issues.push(`${where} count is missing`);
      return;
    }
    if (!positiveCount(count)) {
      issues.push(`${where} count must be a positive integer`);
      return;
    }
    if (expected != null && count !== expected) issues.push(`${where} count ${count} does not match ${expected} transactions`);
  };

  let totalTransactions = 0;
  let hasTransactionCounts = Boolean(trials?.length);
  for (const [index, trial] of (trials ?? []).entries()) {
    const expected = trial?.transactions;
    const validExpected = positiveCount(expected);
    if (!validExpected) {
      hasTransactionCounts = false;
      if (requireCounts) issues.push(`trial ${index + 1} transactions must be a positive integer`);
    } else totalTransactions += expected;
    if (positiveCount(keystrokesPerTrial) && validExpected && expected < keystrokesPerTrial) {
      issues.push(`trial ${index + 1} measured ${expected} transactions, fewer than ${keystrokesPerTrial} keystrokes`);
    }
    const required = requireCounts && validExpected;
    checkCount(`trial ${index + 1} sync`, trial?.sync?.count, validExpected ? expected : null, required);
    checkCount(`trial ${index + 1} input-to-paint`, trial?.inputToPaint?.count, validExpected ? expected : null, required);
  }

  const aggregate = item.warmAggregate ?? {};
  const expectedAggregate = hasTransactionCounts ? totalTransactions : null;
  const requiredAggregate = requireCounts && expectedAggregate != null;
  checkCount("warm aggregate sync", aggregate.synchronousTransactionMs?.count, expectedAggregate, requiredAggregate);
  checkCount("warm aggregate input-to-paint", aggregate.inputToPaintApproximationMs?.count, expectedAggregate, requiredAggregate);
  if (expectedSourceSha256 && item.sourceSha256 !== expectedSourceSha256) {
    issues.push(`source digest ${item.sourceSha256 ?? "missing"} does not match PM_PERF_META ${expectedSourceSha256}`);
  }
  return issues;
}

function parseCsv(lines, name, problems) {
  // The CSV has no quoted fields, so a plain comma split is enough.
  const head = lines.findIndex(line => line.trim());
  const columns = lines[head].split(",").map(cell => cell.trim());
  const rows = [];
  lines.forEach((raw, index) => {
    const line = index + 1;
    if (index <= head || !raw.trim()) return;
    const cells = raw.split(",").map(cell => cell.trim());
    if (cells.length !== columns.length) {
      problems.push({ file: name, line, message: `expected ${columns.length} cells, found ${cells.length}` });
      return;
    }
    const cell = key => cells[columns.indexOf(key)];
    // An empty cell is missing data (null), never zero.
    const number = key => {
      if (!columns.includes(key)) return null;
      const text = cell(key);
      if (text === "") return null;
      const value = Number(text);
      if (!Number.isFinite(value)) throw new Error(`${key} is not a number: ${text}`);
      return value;
    };
    try {
      const format = cell("format"), workload = cell("workload");
      if (!FORMATS.includes(format) || !WORKLOADS.includes(workload)) throw new Error(`unknown pair ${format}/${workload}`);
      rows.push({
        kind: "csv", source: `${name}@${cell("revision")}`, file: name, revision: cell("revision"), line, format, workload,
        status: null, failedPhase: null, error: null, trials: number("trials"),
        coldMountMs: number("mount_ms"), pasteWallMs: number("paste_ms"), remoteBurstWallMs: number("remote_burst_ms"),
        sync: timing({ count: number("dispatch_count"), medianMs: number("dispatch_median_ms"), p95Ms: number("dispatch_p95_ms") }),
        sampleProblems: number("dispatch_count") != null && !positiveCount(number("dispatch_count"))
          ? ["CSV dispatch_count must be a positive integer when present"] : [],
        paint: timing({ p95Ms: number("paint_proxy_p95_ms") }),
        trialSyncP95Ms: [],
        geometry: { frames: number("frames"), components: { max_shift_css_px: number("max_shift_css_px") } },
      });
    } catch (error) {
      problems.push({ file: name, line, message: error.message });
    }
  });
  return rows;
}

function logRow(item, name, line, live = false, metadataRecord = null, keystrokesPerTrial = null) {
  if (!item || !FORMATS.includes(item.format) || !WORKLOADS.includes(item.workload)) return null;
  const aggregate = item.warmAggregate ?? {};
  const trials = Array.isArray(item.warmTrials) ? item.warmTrials : null;
  return {
    kind: "log", source: name, file: name, revision: null, line, format: item.format, workload: item.workload,
    status: item.status ?? null, failedPhase: item.failedPhase ?? null, error: item.error ?? null,
    trials: trials ? trials.length : null, coldMountMs: item.coldMountMs ?? null,
    pasteWallMs: item.paste?.wallMs ?? null, remoteBurstWallMs: item.remoteBurst?.wallMs ?? null,
    sync: timing(aggregate.synchronousTransactionMs), paint: timing(aggregate.inputToPaintApproximationMs),
    sampleProblems: logSampleProblems(item, {
      requireCounts: live,
      keystrokesPerTrial,
      expectedSourceSha256: metadataRecord?.sourceSha256 ?? null,
    }),
    trialSyncP95Ms: (trials ?? []).map(trial => trial?.sync?.p95Ms ?? null),
    geometry: item.layout ? { frames: item.layout.frames ?? null, components: item.layout.maxDeltaCssPx ?? null } : null,
  };
}

function parseLog(lines, name, problems) {
  // Live PM_PERF lines are the records. PM_PERF_REPORT repeats them, so it is
  // read only when the file has no live lines, to avoid counting twice.
  const marker = lines.some(line => line.includes("PM_PERF ")) ? "PM_PERF " : "PM_PERF_REPORT ";
  const rows = [];
  let activeMetadata = null;
  const metadataRuns = [];
  for (const [index, text] of lines.entries()) {
    const line = index + 1;
    const metaAt = text.indexOf("PM_PERF_META ");
    if (metaAt >= 0) {
      let parsed;
      try {
        parsed = JSON.parse(text.slice(metaAt + "PM_PERF_META ".length));
      } catch (error) {
        problems.push({ file: name, line, message: `malformed PM_PERF_META JSON: ${error.message}` });
        activeMetadata = null;
        continue;
      }
      if (!Array.isArray(parsed?.records)) {
        problems.push({ file: name, line, message: "PM_PERF_META has no records array" });
        activeMetadata = null;
        continue;
      }
      const expected = new Map();
      for (const record of parsed.records) {
        if (!FORMATS.includes(record?.format) || !WORKLOADS.includes(record?.workload)) {
          problems.push({ file: name, line, message: "PM_PERF_META record has unknown format or workload" });
          continue;
        }
        expected.set(`${record.format}/${record.workload}`, record);
      }
      activeMetadata = { line, expected, observed: new Set(), parameters: parsed.parameters ?? {} };
      metadataRuns.push(activeMetadata);
      continue;
    }

    const at = text.indexOf(marker);
    if (at < 0) continue;
    let parsed;
    try {
      parsed = JSON.parse(text.slice(at + marker.length));
    } catch (error) {
      problems.push({ file: name, line, message: `malformed JSON: ${error.message}` });
      continue;
    }
    const items = marker === "PM_PERF " ? [parsed] : parsed?.records;
    if (!Array.isArray(items)) {
      problems.push({ file: name, line, message: "PM_PERF_REPORT has no records array" });
      continue;
    }
    for (const item of items) {
      const key = `${item?.format}/${item?.workload}`;
      const metadataRecord = activeMetadata?.expected.get(key) ?? null;
      if (activeMetadata?.expected.has(key)) activeMetadata.observed.add(key);
      const row = logRow(item, name, line, marker === "PM_PERF ", metadataRecord,
        activeMetadata?.parameters?.keystrokesPerTrial ?? null);
      if (row) rows.push(row);
      else problems.push({ file: name, line, message: "record has unknown format or workload" });
    }
  }
  for (const metadata of metadataRuns) {
    for (const key of metadata.expected.keys()) {
      if (!metadata.observed.has(key)) problems.push({
        file: name, line: metadata.line,
        message: `PM_PERF_META expected pair ${key}, but no corresponding performance record was found`,
      });
    }
  }
  return rows;
}

/** Turn one file's text into normalized rows plus reported problems. */
export function parseRecords(text, name) {
  const problems = [];
  const lines = text.split(/\r?\n/);
  const fields = (lines.find(line => line.trim()) ?? "").split(",").map(cell => cell.trim());
  const isCsv = ["revision", "format", "workload"].every(column => fields.includes(column));
  const records = isCsv ? parseCsv(lines, name, problems) : parseLog(lines, name, problems);
  if (!records.length) problems.push({ file: name, line: null, message: "no PM_PERF records or CSV rows found" });
  return { records, problems };
}

/** Check one normalized row. Returns failed gates, violations, notes and the worst geometry component. */
export function evaluate(row) {
  const failed = new Set();
  const violations = [];
  const add = (gate, measured, limit) => { failed.add(gate); violations.push({ gate, measured, limit }); };
  const reasons = [];
  const components = row.geometry?.components ? Object.entries(row.geometry.components) : [];
  if (row.status && row.status !== "ok") reasons.push(`status ${row.status}${row.failedPhase ? ` during ${row.failedPhase}` : ""}`);
  if (row.sync.medianMs == null || row.sync.p95Ms == null) reasons.push("missing sync timings");
  if (row.paint.p95Ms == null) reasons.push("missing paint timings");
  if (row.trialSyncP95Ms.some(value => value == null)) reasons.push("missing trial sync timings");
  reasons.push(...(row.sampleProblems ?? []));
  if (row.trials == null || row.trials < GATES.minTrials) reasons.push(`${row.trials ?? "no"} warm trials, need ${GATES.minTrials}`);
  if (!row.geometry?.frames) reasons.push("no geometry frames");
  if (!components.length || components.some(([, value]) => value == null)) reasons.push("missing geometry components");
  if (reasons.length) add("measurement", reasons.join("; "), "status ok, full timings, >= 5 trials, geometry frames");

  const { medianMs, p95Ms } = row.sync;
  if (medianMs != null && medianMs >= GATES.syncMedianMs) add("sync", `median ${medianMs} ms`, `< ${GATES.syncMedianMs} ms`);
  if (p95Ms != null && p95Ms >= GATES.syncP95Ms) add("sync", `p95 ${p95Ms} ms`, `< ${GATES.syncP95Ms} ms`);
  if (row.paint.p95Ms != null && row.paint.p95Ms >= GATES.paintP95Ms) add("paint", `p95 ${row.paint.p95Ms} ms (approximation)`, `< ${GATES.paintP95Ms} ms`);

  const worst = components.filter(([, value]) => value != null)
    .reduce((best, entry) => (best == null || entry[1] > best[1] ? entry : best), null);
  if (worst && worst[1] > GATES.geometryPx) add("geometry", `${worst[0]} ${worst[1]} px`, `<= ${GATES.geometryPx} px`);

  // Trial notes are informational, so they do not affect the verdict.
  const notes = row.trialSyncP95Ms.flatMap((value, index) => (value != null && value >= GATES.trialNoteP95Ms
    ? [`trial ${index + 1} sync p95 ${value} ms`] : []));
  return {
    failed: GATE_ORDER.filter(gate => failed.has(gate)), violations, notes,
    worst: worst ? { name: worst[0], value: worst[1] } : null,
  };
}

const pairRank = row => FORMATS.indexOf(row.format) * WORKLOADS.length + WORKLOADS.indexOf(row.workload);
const cell = value => (value == null ? "-" : String(value));

function missingPairs(rows) {
  const seen = new Set(rows.map(row => `${row.format}/${row.workload}`));
  return FORMATS.flatMap(format => WORKLOADS.filter(workload => !seen.has(`${format}/${workload}`)).map(workload => ({ format, workload })));
}

function renderTable(rows) {
  const head = ["format", "workload", "trials", "sync med", "sync p95", "sync max", "paint p95", "geo px", "frames", "verdict"];
  const body = rows.map(row => [row.format, row.workload, cell(row.trials), cell(row.sync.medianMs), cell(row.sync.p95Ms),
    cell(row.sync.maxMs), cell(row.paint.p95Ms), cell(row.worst?.value), cell(row.geometry?.frames), row.verdict]);
  const all = [head, ...body];
  const widths = head.map((_, column) => Math.max(...all.map(line => line[column].length)));
  return all.map(line => line.map((text, column) => text.padEnd(widths[column])).join("  ").trimEnd()).join("\n");
}

function renderText(report) {
  const out = ["paint p95 approximates input to the second animation frame, not display presentation time.", ""];
  for (const source of report.sources) out.push(`== ${source.source} (${source.kind})`, renderTable(source.rows), "");
  out.push(`Violations (${report.violations.length})`);
  for (const v of report.violations) out.push(`  ${v.source} | ${v.format} | ${v.workload} | ${v.gate} | measured ${v.measured} | limit ${v.limit}`);
  out.push(`Notes (${report.notes.length})`);
  for (const n of report.notes) out.push(`  ${n.source} | ${n.format} | ${n.workload} | ${n.note}`);
  out.push(`Not measured (${report.counts.notMeasured})`);
  for (const source of report.sources) for (const pair of source.notMeasured) out.push(`  ${source.source} | ${pair.format} | ${pair.workload}`);
  out.push(`Problems (${report.problems.length})`);
  for (const p of report.problems) out.push(`  ${p.file}${p.line ? `:${p.line}` : ""}: ${p.message}`);
  out.push("", `Counts: ${Object.entries(report.counts).map(([key, value]) => `${key} ${value}`).join(", ")}`);
  return `${out.join("\n")}\n`;
}

function fail(message) {
  process.stderr.write(`${message}\nusage: node tools/pm/performance-report.mjs [--json] [file ...]\n`);
  process.exitCode = 2;
}

function main(argv) {
  const json = argv.includes("--json");
  const files = argv.filter(arg => arg !== "--json");
  const flag = files.find(arg => arg.startsWith("-"));
  if (flag) return fail(`unknown option ${flag}`);
  let inputs;
  try {
    if (files.length) inputs = files.map(name => ({ name, text: readFileSync(name, "utf8") }));
    else if (!process.stdin.isTTY) inputs = [{ name: "<stdin>", text: readFileSync(0, "utf8") }];
    else inputs = [{ name: DEFAULT_CSV, text: readFileSync(DEFAULT_CSV, "utf8") }];
  } catch (error) {
    return fail(`cannot read input: ${error.message}`);
  }

  const parsed = inputs.map(({ name, text }) => parseRecords(text, name));
  const records = parsed.flatMap(result => result.records);
  const problems = parsed.flatMap(result => result.problems);
  if (!records.length) return fail(["no usable records in input", ...problems.map(p => `${p.file}: ${p.message}`)].join("\n"));

  // Each source (a log file, or one CSV revision) is reported on its own.
  const bySource = new Map();
  for (const row of records) bySource.set(row.source, [...(bySource.get(row.source) ?? []), row]);
  const report = { sources: [], violations: [], notes: [], problems, counts: {} };
  for (const [source, rows] of bySource) {
    const table = [...rows].sort((a, b) => pairRank(a) - pairRank(b)).map(row => {
      const result = evaluate(row);
      for (const violation of result.violations) report.violations.push({ source, format: row.format, workload: row.workload, ...violation });
      for (const note of result.notes) report.notes.push({ source, format: row.format, workload: row.workload, note });
      return { ...row, verdict: result.failed.length ? result.failed.join(", ") : "ok", worst: result.worst };
    });
    // A CSV revision is a full 24-row history, so a missing pair is a violation.
    // A log may come from a run filtered on purpose, so its gaps are only listed.
    const missing = missingPairs(rows);
    const kind = rows[0].kind;
    if (kind === "csv") for (const pair of missing) report.violations.push({ source, ...pair, gate: "measurement", measured: "pair missing", limit: "one row per format and workload" });
    report.sources.push({ source, kind, rows: table, notMeasured: kind === "log" ? missing : [] });
  }
  const allRows = report.sources.flatMap(source => source.rows);
  report.counts = {
    records: records.length, sources: bySource.size, ok: allRows.filter(row => row.verdict === "ok").length,
    violations: report.violations.length, notes: report.notes.length,
    notMeasured: report.sources.reduce((sum, source) => sum + source.notMeasured.length, 0), problems: problems.length,
  };
  process.exitCode = report.violations.length || problems.length ? 1 : 0;
  process.stdout.write(json ? `${JSON.stringify(report, null, 2)}\n` : renderText(report));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
