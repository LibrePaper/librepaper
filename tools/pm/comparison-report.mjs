import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const requireValue = (condition, message) => { if (!condition) throw new Error(message); };
const positive = value => Number.isSafeInteger(value) && value > 0;
const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const pixels = value => typeof value === 'number' ? value : typeof value === 'string' && /^\d+(?:\.\d+)?px$/.test(value) ? Number(value.slice(0,-2)) : NaN;
const summary = values => {
  const sorted = [...values].sort((a,b) => a-b);
  return { count: sorted.length, median: sorted[Math.ceil(sorted.length * .5)-1], p95: sorted[Math.ceil(sorted.length * .95)-1] };
};

function validateHeader(header) {
  requireValue(header?.type === 'run', 'Missing run header');
  const params = header.parameters;
  for (const key of ['formats','workloads']) requireValue(Array.isArray(params?.[key]) && params[key].length && params[key].every(value => typeof value === 'string' && value.length) && new Set(params[key]).size === params[key].length, `Invalid ${key}`);
  for (const key of ['trials','timeoutMs','keys','warmup']) requireValue(positive(params[key]), `Invalid ${key}`);
  requireValue(positive(params.viewport?.width) && positive(params.viewport?.height) && typeof params.headless === 'boolean', 'Invalid browser parameters');
  for (const variant of ['legacy','pm']) requireValue(/^[a-f0-9]{40}$/.test(header.revisions?.[variant]?.revision) && header.revisions[variant].dirty === false, `Invalid or dirty ${variant} revision`);
  requireValue(header.hardware && typeof header.hardware.cpu === 'string' && positive(header.hardware.logicalCpus) && positive(header.hardware.memoryBytes), 'Missing hardware');
  return params;
}

export function comparisonReport(jsonl) {
  const records = jsonl.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const header = records.shift();
  const params = validateHeader(header);
  const expectedCount = params.formats.length * params.workloads.length * params.trials * 2;
  requireValue(records.length === expectedCount, 'Incomplete or extra records');
  const groups = [], digests = new Map();
  let cursor = 0, browser;
  for (const format of params.formats) for (const workload of params.workloads) {
    const check = (condition, message) => requireValue(condition, `${format}/${workload}: ${message}`);
    const samples = {legacy: [], pm: []};
    for (let pair = 0; pair < params.trials; pair++) {
      const order = pair % 2 ? ['pm','legacy'] : ['legacy','pm'];
      const partners = [];
      for (const [orderIndex,variant] of order.entries()) {
        const row = records[cursor++];
        check(row.type === 'trial' && row.status === 'ok' && row.format === format && row.workload === workload && row.pair === pair && row.orderIndex === orderIndex && row.variant === variant, 'Failed, duplicate, partial or unordered trial');
        check(row.undo === true && row.redo === true, 'Undo/redo failed');
        check(/^[a-f0-9]{64}$/.test(row.sourceSha256) && positive(row.sourceChars), 'Invalid source identity');
        const key = `${format}/${workload}`;
        const identity = `${row.sourceSha256}/${row.sourceChars}`;
        if (!digests.has(key)) digests.set(key,identity);
        check(digests.get(key) === identity, 'Source mismatch');
        const identityBrowser = JSON.stringify(row.browser);
        check(row.browser?.name === 'chromium' && typeof row.browser.version === 'string' && row.browser.version.length, 'Missing browser');
        browser ??= identityBrowser;
        check(browser === identityBrowser, 'Browser mismatch');
        check(number(row.coldMs), 'Invalid cold timing');
        for (const key of ['workMs','paintMs']) check(Array.isArray(row[key]) && row[key].length === params.keys && row[key].every(number), `Invalid ${key} samples`);
        const g = row.geometry;
        check(g && typeof g.font === 'string' && g.font.length && ['width','anchorWidth'].every(key => number(g[key]) && g[key] > 0) && Number.isFinite(pixels(g.lineHeight)) && pixels(g.lineHeight) > 0, 'Missing geometry');
        check(['scrollShift','blockShift'].every(key => typeof g[key] === 'number' && Number.isFinite(g[key]) && Math.abs(g[key]) <= 1), 'Geometry moved');
        partners.push(row); samples[variant].push(row);
      }
      const [a,b] = partners.map(row => row.geometry);
      check(a.font === b.font && Math.abs(a.width-b.width) <= 1 && Math.abs(a.anchorWidth-b.anchorWidth) <= 1 && Math.abs(pixels(a.lineHeight)-pixels(b.lineHeight)) <= 1, 'Incomparable paired geometry');
    }
    groups.push({format,workload,source:digests.get(`${format}/${workload}`),variants:Object.fromEntries(Object.entries(samples).map(([variant,rows]) => [variant,{coldMs:summary(rows.map(row=>row.coldMs)),workMs:summary(rows.flatMap(row=>row.workMs)),paintMs:summary(rows.flatMap(row=>row.paintMs))}]))});
  }
  return {revisions:header.revisions,parameters:params,hardware:header.hardware,browser:JSON.parse(browser),groups};
}
export function comparisonDiagnostics(jsonl) {
  const records = jsonl.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const header = records.shift(), params = validateHeader(header);
  const groups = [];
  let cursor = 0, browserIdentity;
  for (const format of params.formats) for (const workload of params.workloads) {
    const rows = [], statusCounts = {}, reasons = new Set();
    for (let pair = 0; pair < params.trials; pair++) {
      const order = pair % 2 ? ['pm', 'legacy'] : ['legacy', 'pm'];
      for (const [orderIndex, variant] of order.entries()) {
        const row = records[cursor];
        if (!row) { statusCounts.missing = (statusCounts.missing || 0) + 1; reasons.add('Incomplete group'); continue; }
        requireValue(row.type === 'trial' && row.format === format && row.workload === workload && row.pair === pair && row.orderIndex === orderIndex && row.variant === variant,
          'Extra, duplicate or unordered diagnostic record');
        cursor++;
        rows.push(row);
        requireValue(['ok', 'failed'].includes(row.status), 'Unknown trial status');
        statusCounts[row.status] = (statusCounts[row.status] || 0) + 1;
        if (row.status !== 'ok') {
          reasons.add(row.failure === 'timeout' ? 'Trial timeout' : 'Trial failed');
          if (row.cleanup) reasons.add('Cleanup failed');
        }
      }
    }
    if (!reasons.size) {
      try {
        // Strict validation owns every timing, identity, history and geometry
        // requirement. Diagnostics never computes a partial paired summary.
        const subset = {...header, parameters: {...params, formats:[format], workloads:[workload]}};
        const report = comparisonReport([subset, ...rows].map(row => JSON.stringify(row)).join('\n'));
        const identity = JSON.stringify(report.browser);
        requireValue(browserIdentity == null || browserIdentity === identity, 'Browser mismatch between groups');
        browserIdentity ??= identity;
        groups.push({...report.groups[0], status:'ok', statusCounts});
      } catch (error) {
        reasons.add(error.message);
      }
    }
    if (reasons.size) groups.push({format, workload, status:'failed', statusCounts, reasons:[...reasons]});
  }
  requireValue(cursor === records.length, 'Unaccounted diagnostic records');
  return {revisions:header.revisions, parameters:params, hardware:header.hardware,
    status:groups.some(group => group.status === 'failed') ? 'failed' : 'ok', groups};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    let input = '';
    const diagnostics = process.argv.slice(2).includes('--diagnostics');
    const args = process.argv.slice(2).filter(arg => arg !== '--diagnostics');
    requireValue(args.length <= 1, 'Expected at most one input file');
    if (args[0]) input = await readFile(args[0], 'utf8');
    else { process.stdin.setEncoding('utf8'); for await (const chunk of process.stdin) input += chunk; }
    const report = diagnostics ? comparisonDiagnostics(input) : comparisonReport(input);
    process.stdout.write(JSON.stringify(report,null,2)+'\n');
    if (diagnostics && report.status !== 'ok') process.exitCode = 1;
  } catch (error) { process.stderr.write(`Comparison rejected: ${error.message}\n`); process.exitCode=1; }
}
