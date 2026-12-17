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

export function comparisonReport(jsonl) {
  const records = jsonl.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const header = records.shift();
  requireValue(header?.type === 'run', 'Missing run header');
  const params = header.parameters;
  for (const key of ['formats','workloads']) requireValue(Array.isArray(params?.[key]) && params[key].length && params[key].every(value => typeof value === 'string' && value.length) && new Set(params[key]).size === params[key].length, `Invalid ${key}`);
  for (const key of ['trials','timeoutMs','keys','warmup']) requireValue(positive(params[key]), `Invalid ${key}`);
  requireValue(positive(params.viewport?.width) && positive(params.viewport?.height) && typeof params.headless === 'boolean', 'Invalid browser parameters');
  for (const variant of ['legacy','pm']) requireValue(/^[a-f0-9]{40}$/.test(header.revisions?.[variant]?.revision) && header.revisions[variant].dirty === false, `Invalid or dirty ${variant} revision`);
  requireValue(header.hardware && typeof header.hardware.cpu === 'string' && positive(header.hardware.logicalCpus) && positive(header.hardware.memoryBytes), 'Missing hardware');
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
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    let input = '';
    if (process.argv[2]) input = await readFile(process.argv[2], 'utf8');
    else { process.stdin.setEncoding('utf8'); for await (const chunk of process.stdin) input += chunk; }
    process.stdout.write(JSON.stringify(comparisonReport(input),null,2)+'\n');
  } catch (error) { process.stderr.write(`Comparison rejected: ${error.message}\n`); process.exitCode=1; }
}
