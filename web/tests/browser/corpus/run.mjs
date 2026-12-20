#!/usr/bin/env node
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { requireChromiumExecutable } from '../../helpers/browser-executable.mjs';
import { selectInputs, loadInput } from './inputs.mjs';
import { inspectSource } from './source.mjs';
import { startServer } from './server.mjs';
import { writeReport } from './summary.mjs';

function options(argv) {
  const values = { root: path.join(os.homedir(), 'Downloads/corpus'), limit: 50, format: 'both', kind: 'document', maxBytes: 150000, paths: [], out: null, mirror: null, sourceOnly: false, screenshots: false, timeout: 30000 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--source-only' || arg === '--screenshots') values[arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = true;
    else if (arg.startsWith('--')) {
      const key = arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      const value = argv[++i];
      if (value === undefined) throw new Error(`Missing value for ${arg}`);
      if (key === 'path') values.paths.push(value);
      else if (['limit', 'maxBytes', 'timeout'].includes(key)) values[key] = Number(value);
      else if (['root', 'format', 'kind', 'out', 'mirror'].includes(key)) values[key] = value;
      else throw new Error(`Unknown option ${arg}`);
    } else throw new Error(`Unexpected argument: ${arg}`);
  }
  for (const key of ['limit', 'timeout', 'maxBytes']) {
    if (!Number.isSafeInteger(values[key]) || values[key] < 1) throw new Error(`Invalid ${key}`);
  }
  if (!values.out) throw new Error('--out is required');
  if (!['both', 'latex', 'typst'].includes(values.format)) throw new Error('--format must be both, latex, or typst');
  if (!['document', 'project'].includes(values.kind)) throw new Error('--kind must be document or project');
  return values;
}

const opts = options(process.argv.slice(2));
await fs.mkdir(opts.out, { recursive: true });
const reportPath = path.join(opts.out, 'results.jsonl');
const handle = await fs.open(reportPath, 'w');
const rows = [];
const server = opts.sourceOnly ? null : await startServer({ mirror: opts.mirror });
let browser;
try {
  const inputs = await selectInputs(opts.root, opts);
  if (!inputs.length) throw new Error('No matching corpus rows');
  if (!opts.sourceOnly) browser = await chromium.launch({ executablePath: await requireChromiumExecutable(), headless: true, args: ["--enable-precise-memory-info"] });
  let page;
  for (const row of inputs) {
    const format = row.language;
    const record = { path: row.path, format };
    try {
      const tree = await loadInput(opts.root, row, opts.maxBytes);
      try { record.source = inspectSource(tree.texts[tree.main], format); }
      catch (error) { record.source = { status: 'error', error: String(error) }; }
      if (!opts.sourceOnly) {
        if (!page) {
          const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1640, height: 1000 } });
          page = await context.newPage();
          await page.context().route('**/*', (route) => {
            const url = route.request().url();
            if (url.startsWith(server.url) || (server.latexUrl && url.startsWith(server.latexUrl)) || url.startsWith('blob:') || url.startsWith('data:')) return route.continue();
            return route.abort();
          });
          page.on('pageerror', error => console.error(error.message));
          await page.goto(server.url);
          await page.waitForFunction(() => typeof window.inspectCase === 'function');
        }
        try {
          let timer;
          const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Case timed out after ${opts.timeout} ms`)), opts.timeout); });
          const observed = await Promise.race([page.evaluate(({ tree, format }) => window.inspectCase(tree, format), { tree, format }), timeout]).finally(() => clearTimeout(timer));
          Object.assign(record, observed);
          if (opts.screenshots) {
            const screenshot = `${rows.length}.png`;
            await page.screenshot({ path: path.join(opts.out, screenshot) });
            record.screenshot = screenshot;
          }
        } catch (error) {
          record.error = String(error);
          await page.context().close().catch(() => {});
          page = undefined;
        }
      }
    } catch (error) { record.error = String(error); }
    rows.push(record);
    await handle.write(`${JSON.stringify(record)}\n`);
  }
  await writeReport(rows, opts.out);
} finally {
  await handle.close();
  await browser?.close();
  await server?.close();
}
