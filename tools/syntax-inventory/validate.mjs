#!/usr/bin/env bun
// Validate the curated construct records under constructs/, and with --compile
// build every example and variant as a separate document.
//
//   bun validate.mjs
//   bun validate.mjs --compile --tmp DIR [--lang latex] [--only id-prefix] [--jobs 6] [--skip-cached]

import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CONSTRUCTS = join(HERE, 'constructs');
const ASSETS = join(HERE, 'assets');
const CONCEPTS = join(HERE, 'concepts.txt');
const QUARTO_READER = join(HERE, 'quarto-reader.lua');

export const LANGS = ['latex', 'typst', 'markdown', 'quarto'];
const CONTEXTS = ['preamble', 'block', 'inline', 'math', 'table', 'metadata', 'cell'];
const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];
const BEHAVIORS = ['text', 'container', 'inline-object', 'block-object', 'generated', 'protected'];
const ENGINES = ['pdflatex', 'lualatex', 'xelatex'];
const REQUIRED = ['id', 'concept', 'name', 'syntax', 'names', 'context', 'priority', 'behavior', 'example', 'source'];
const OPTIONAL = ['editable', 'requires', 'class', 'engine', 'setup', 'variants', 'body', 'extensions', 'notes', 'validate'];
const ALLOWED = new Set([...REQUIRED, ...OPTIONAL]);
const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*){2,}$/;
const COMPILE_TIMEOUT_MS = 90_000;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const firstLine = (s) => String(s ?? '').split('\n').find((l) => l.trim())?.trim() ?? '';
const firstNonEmpty = (s) => firstLine(s);
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function walkYaml(dir) {
  const out = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walkYaml(path)));
    else if (entry.isFile() && entry.name.endsWith('.yaml')) out.push(path);
  }
  return out;
}

// Reads every constructs/**/*.yaml. Returns the parsed entries plus any file-level problems.
export async function loadRecords() {
  if (!(await exists(CONSTRUCTS))) throw new Error(`no constructs directory at ${CONSTRUCTS}`);
  const files = await walkYaml(CONSTRUCTS);
  const entries = [];
  const problems = [];
  for (const file of files) {
    const rel = relative(HERE, file);
    let data;
    try {
      data = Bun.YAML.parse(await readFile(file, 'utf8'));
    } catch (err) {
      problems.push({ level: 'error', file: rel, id: '-', message: `YAML parse failed: ${firstLine(err.message)}` });
      continue;
    }
    if (!Array.isArray(data)) {
      problems.push({ level: 'error', file: rel, id: '-', message: 'top level must be a YAML list of records' });
      continue;
    }
    data.forEach((rec, index) => entries.push({ rec, file: rel, index }));
  }
  return { files: files.map((f) => relative(HERE, f)), entries, problems };
}

export async function readConcepts() {
  const text = await readFile(CONCEPTS, 'utf8');
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

export function validateEntries(entries, conceptList) {
  const concepts = new Set(conceptList);
  const problems = [];
  const warnings = [];
  const ids = new Map();
  const examples = new Map();

  for (const { rec, file, index } of entries) {
    const label = () => (isPlainObject(rec) && typeof rec.id === 'string' ? rec.id : `#${index}`);
    const fail = (message) => problems.push({ level: 'error', file, id: label(), message });
    const warn = (message) => warnings.push({ level: 'warning', file, id: label(), message });

    if (!isPlainObject(rec)) {
      fail('record is not a mapping');
      continue;
    }
    for (const key of REQUIRED) if (!(key in rec)) fail(`missing field "${key}"`);
    for (const key of Object.keys(rec)) if (!ALLOWED.has(key)) fail(`unknown field "${key}"`);

    for (const key of ['id', 'concept', 'name', 'syntax', 'source', 'example', 'class', 'setup', 'body', 'notes']) {
      if (key in rec && typeof rec[key] !== 'string') fail(`${key} must be a string`);
    }
    for (const key of ['names', 'requires', 'editable', 'variants', 'extensions']) {
      if (key in rec && (!Array.isArray(rec[key]) || rec[key].some((x) => typeof x !== 'string'))) {
        fail(`${key} must be a list of strings`);
      }
    }
    const oneOf = (key, values) => {
      if (key in rec && !values.includes(rec[key])) fail(`${key} "${rec[key]}" must be one of ${values.join(', ')}`);
    };
    oneOf('context', CONTEXTS);
    oneOf('priority', PRIORITIES);
    oneOf('behavior', BEHAVIORS);
    oneOf('engine', ENGINES);
    if ('validate' in rec && typeof rec.validate !== 'boolean') fail('validate must be true or false');

    if (typeof rec.id === 'string') {
      const id = rec.id;
      if (!ID_RE.test(id)) fail(`id "${id}" is not <language>.<topic>.<name> in lowercase, hyphen-joined words`);
      const lang = id.split('.')[0];
      if (!LANGS.includes(lang)) fail(`id prefix "${lang}" is not an allowed language (${LANGS.join(', ')})`);
      if (ids.has(id)) fail(`duplicate id (first defined in ${ids.get(id)})`);
      else ids.set(id, file);
    }

    if (typeof rec.example === 'string') {
      const text = rec.example.trim();
      // The same text can be legal in two languages or with two packages.
      const norm = text && JSON.stringify([String(rec.id).split('.')[0], rec.requires, rec.class, rec.setup, text]);
      if (!norm) fail('example is empty');
      else if (examples.has(norm)) fail(`duplicate example (same as ${examples.get(norm)})`);
      else examples.set(norm, label());
    }
    if (Array.isArray(rec.variants)) {
      rec.variants.forEach((v, i) => {
        if (typeof v === 'string' && !v.trim()) fail(`variant ${i + 1} is empty`);
      });
    }

    if (typeof rec.source === 'string') {
      let https = false;
      try {
        https = new URL(rec.source).protocol === 'https:';
      } catch {}
      if (!https) fail(`source is not an https URL: ${rec.source}`);
    }

    if (typeof rec.concept === 'string' && !concepts.has(rec.concept)) {
      warn(`concept "${rec.concept}" is not in concepts.txt`);
    }
  }
  return { problems, warnings };
}

function bump(map, key) {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function printCounts(entries) {
  const tallies = {
    language: new Map(),
    context: new Map(),
    priority: new Map(),
    behavior: new Map(),
  };
  for (const { rec } of entries) {
    if (!isPlainObject(rec)) continue;
    bump(tallies.language, typeof rec.id === 'string' ? rec.id.split('.')[0] : '(no id)');
    bump(tallies.context, String(rec.context ?? '(none)'));
    bump(tallies.priority, String(rec.priority ?? '(none)'));
    bump(tallies.behavior, String(rec.behavior ?? '(none)'));
  }
  for (const [name, map] of Object.entries(tallies)) {
    console.log(`\nBy ${name}:`);
    for (const [key, n] of [...map].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
      console.log(`  ${key.padEnd(18)} ${n}`);
    }
  }
}

// ---- compile mode -------------------------------------------------------

function parseRequire(s) {
  const m = /^\[([^\]]*)\]\s*(.+)$/.exec(s.trim());
  return m ? { opts: m[1] || null, name: m[2].trim() } : { opts: null, name: s.trim() };
}

function buildLatex(rec, text) {
  const body = text.replace(/\s+$/, '');
  let source;
  if (/\\documentclass\b/.test(text)) {
    // A bare \documentclass example still needs a body to compile.
    source = /\\begin\{document\}/.test(body)
      ? `${body}\n`
      : `${body}\n\\begin{document}\n${(rec.body ?? 'Text.').trimEnd()}\n\\end{document}\n`;
  } else {
    const cls = rec.class ?? 'article';
    const reqs = (rec.requires ?? []).map(parseRequire);
    const lines = [`\\documentclass{${cls}}`];
    if (cls !== 'beamer' && !reqs.some((r) => r.name === 'graphicx')) lines.push('\\usepackage{graphicx}');
    for (const r of reqs) {
      lines.push(r.opts === null ? `\\usepackage{${r.name}}` : `\\usepackage[${r.opts}]{${r.name}}`);
    }
    if (reqs.some((r) => r.name === 'biblatex')) lines.push('\\addbibresource{references.bib}');
    if (rec.setup) lines.push(rec.setup.replace(/\s+$/, ''));
    if (rec.context === 'preamble') {
      lines.push(body, '\\begin{document}', (rec.body ?? 'Text.').replace(/\s+$/, ''));
    } else {
      lines.push('\\begin{document}', body);
    }
    lines.push('\\end{document}');
    source = `${lines.join('\n')}\n`;
  }
  return { kind: 'latex', tool: rec.engine ?? 'pdflatex', main: 'main.tex', source };
}

function buildTypst(rec, text) {
  const parts = (rec.requires ?? []).map((r) => `#import "${r}": *`);
  if (rec.setup) parts.push(rec.setup.replace(/\s+$/, ''));
  parts.push(text.replace(/\s+$/, ''));
  if (rec.body) parts.push(rec.body.replace(/\s+$/, ''));
  let source = `${parts.join('\n')}\n`;
  if (/(@smith2020|@jones2019|@lee2021|#cite\()/.test(source) && !source.includes('bibliography(')) {
    source += '#bibliography("references.bib")\n';
  }
  return { kind: 'typst', tool: 'typst', main: 'main.typ', source };
}

function buildMarkup(rec, text) {
  const format = rec.id.startsWith('quarto.')
    ? QUARTO_READER
    : ['markdown', ...(rec.extensions ?? [])].join('+');
  // Drop blank lines only: leading spaces on the first line can be syntax.
  const trimmed = text.replace(/^(?:[ \t]*\n)+/, '');
  if (rec.context !== 'metadata' || trimmed.startsWith('%')) {
    return { kind: 'markup', tool: 'quarto', main: 'main.qmd', format, source: `${trimmed.trimEnd()}\n`, yamlError: null };
  }
  let source;
  let yamlText;
  let yamlError = null;
  const lines = trimmed.split('\n');
  if (lines[0].trim() === '---') {
    source = `${trimmed.trimEnd()}\n`;
    const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
    if (end < 0) yamlError = 'front matter has no closing ---';
    else yamlText = lines.slice(1, end).join('\n');
  } else {
    yamlText = trimmed.trimEnd();
    source = `---\n${yamlText}\n---\n`;
  }
  if (yamlText !== undefined) {
    try {
      Bun.YAML.parse(yamlText);
    } catch (err) {
      yamlError = `YAML: ${firstLine(err.message)}`;
    }
  }
  return { kind: 'markup', tool: 'quarto', main: 'main.qmd', format, source, yamlError };
}

function buildUnit(rec, text) {
  const lang = rec.id.split('.')[0];
  if (lang === 'latex') return buildLatex(rec, text);
  if (lang === 'typst') return buildTypst(rec, text);
  return buildMarkup(rec, text);
}

// execFile without a shell, with the per-compile timeout.
function exec(cmd, args, cwd) {
  return new Promise((done) => {
    execFile(
      cmd,
      args,
      { cwd, timeout: COMPILE_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', windowsHide: true },
      (error, stdout, stderr) => {
        if (!error) return done({ code: 0, stdout, stderr, problem: null });
        if (error.code === 'ENOENT') return done({ code: null, stdout: '', stderr: '', problem: `command not found: ${cmd}` });
        if (error.killed) {
          return done({ code: null, stdout: stdout ?? '', stderr: stderr ?? '', problem: `timed out after ${COMPILE_TIMEOUT_MS / 1000} s` });
        }
        done({
          code: typeof error.code === 'number' ? error.code : 1,
          stdout: stdout ?? '',
          stderr: stderr ?? '',
          problem: null,
        });
      },
    );
  });
}

function latexProblem(text, code) {
  const lines = text.split('\n');
  const i = lines.findIndex((l) => l.startsWith('!'));
  if (i < 0) return `pdflatex exited with code ${code}`;
  let msg = lines[i].trim();
  const j = lines.slice(i + 1, i + 12).findIndex((l) => l.startsWith('l.'));
  if (j >= 0) msg += ` | ${lines[i + 1 + j].trim()}`;
  return msg;
}

async function runLatex(dir, built) {
  const res = await exec(built.tool, ['-interaction=nonstopmode', '-halt-on-error', '-no-shell-escape', built.main], dir);
  if (res.problem) return res.problem;
  if (res.code !== 0) return latexProblem(`${res.stdout}\n${res.stderr}`, res.code);
  // Declarations such as \title print nothing, so a clean run without pages passes.
  if (await exists(join(dir, 'main.pdf'))) return null;
  return /No pages of output/.test(res.stdout) ? null : 'no main.pdf produced';
}

async function runTypst(dir) {
  const res = await exec('typst', ['compile', 'main.typ', 'out.pdf'], dir);
  if (res.problem) return res.problem;
  if (res.code !== 0) {
    const line = `${res.stderr}\n${res.stdout}`.split('\n').find((l) => /^error/i.test(l.trim()));
    return line?.trim() || firstNonEmpty(res.stderr) || `typst exited with code ${res.code}`;
  }
  return (await exists(join(dir, 'out.pdf'))) ? null : 'no out.pdf produced';
}

// `quarto --paths` prints the bin directory, then the share directory.
let quartoShare;
async function findQuartoShare() {
  const res = await exec('quarto', ['--paths'], HERE);
  return res.stdout.trim().split('\n').at(-1);
}

async function runMarkup(dir, built) {
  if (built.yamlError) return built.yamlError;
  process.env.QUARTO_SHARE ??= await (quartoShare ??= findQuartoShare());
  const res = await exec('quarto', ['pandoc', 'main.qmd', '-f', built.format, '-t', 'native'], dir);
  if (res.problem) return res.problem;
  await writeFile(join(dir, 'native.txt'), res.stdout);
  if (res.code !== 0) {
    return firstNonEmpty(res.stderr) || firstNonEmpty(res.stdout) || `quarto exited with code ${res.code}`;
  }
  if (res.stderr.trim()) return `warning: ${firstNonEmpty(res.stderr)}`;
  return null;
}

const RUNNERS = {
  latex: runLatex,
  typst: (dir) => runTypst(dir),
  markup: runMarkup,
};

async function runUnit({ rec, unit, text }, ctx) {
  const dir = join(ctx.tmp, rec.id, unit);
  const base = { id: rec.id, unit, dir };
  if (typeof text !== 'string' || !text.trim()) {
    return { ...base, ok: false, cached: false, problem: 'example is empty' };
  }
  const built = buildUnit(rec, text);
  const key = sha256(JSON.stringify([built.tool, built.main, built.source, built.format, ctx.assetDigest]));
  if (ctx.skipCached && ctx.cache[key]) {
    return { ...base, ...ctx.cache[key], cached: true };
  }

  const started = performance.now();
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  for (const name of ctx.assetNames) await copyFile(join(ASSETS, name), join(dir, name));
  await writeFile(join(dir, built.main), built.source);
  const problem = await RUNNERS[built.kind](dir, built);
  const seconds = Math.round((performance.now() - started) / 100) / 10;

  const outcome = { ok: !problem, problem: problem ?? null, seconds };
  ctx.cache[key] = outcome;
  return { ...base, ...outcome, cached: false };
}

async function pool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

async function loadCache(tmp) {
  try {
    return JSON.parse(await readFile(join(tmp, 'cache.json'), 'utf8'));
  } catch {
    return {};
  }
}

async function compileMode(opts, entries) {
  const tmp = resolve(opts.tmp);
  await mkdir(tmp, { recursive: true });

  const assetNames = [];
  const digest = createHash('sha256');
  for (const name of (await readdir(ASSETS)).sort()) {
    const bytes = await readFile(join(ASSETS, name));
    assetNames.push(name);
    digest.update(name).update(bytes);
  }

  const units = [];
  let records = 0;
  let skippedNoValidate = 0;
  for (const { rec } of entries) {
    if (!isPlainObject(rec) || typeof rec.id !== 'string') continue;
    const lang = rec.id.split('.')[0];
    if (opts.lang && lang !== opts.lang) continue;
    if (opts.only && !rec.id.startsWith(opts.only)) continue;
    if (rec.validate === false) {
      skippedNoValidate++;
      continue;
    }
    records++;
    units.push({ rec, unit: 'example', text: rec.example });
    (Array.isArray(rec.variants) ? rec.variants : []).forEach((v, i) => {
      units.push({ rec, unit: `variant-${i + 1}`, text: v });
    });
  }

  const ctx = {
    tmp,
    assetNames,
    assetDigest: digest.digest('hex'),
    skipCached: opts.skipCached,
    cache: await loadCache(tmp),
  };
  const results = await pool(units, opts.jobs, (u) => runUnit(u, ctx));
  await writeFile(join(tmp, 'cache.json'), JSON.stringify(ctx.cache, null, 2));

  const failed = results.filter((r) => !r.ok);
  const cached = results.filter((r) => r.cached).length;
  const summary = {
    records,
    units: results.length,
    passed: results.length - failed.length,
    failed: failed.length,
    cached,
    skippedValidateFalse: skippedNoValidate,
  };
  await writeFile(join(tmp, 'results.json'), JSON.stringify({ summary, results }, null, 2));

  for (const r of failed) {
    console.log(`FAIL ${r.id} ${r.unit.replace('-', ' ')}: ${r.problem}`);
  }
  console.log(
    `\nCompiled ${summary.units} units from ${records} records: ${summary.passed} passed, ${summary.failed} failed, ${cached} from cache. Skipped ${skippedNoValidate} records with validate: false. Results in ${join(tmp, 'results.json')}`,
  );
  return failed.length;
}

// ---- main ----------------------------------------------------------------

function usage(message) {
  if (message) console.error(message);
  console.error(
    'usage: bun validate.mjs [--compile --tmp DIR [--lang L] [--only id-prefix] [--jobs N] [--skip-cached]]',
  );
  process.exit(2);
}

function parseArgs(argv) {
  const o = { compile: false, tmp: null, lang: null, only: null, jobs: 6, skipCached: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) usage(`${a} needs a value`);
      return v;
    };
    switch (a) {
      case '--compile':
        o.compile = true;
        break;
      case '--skip-cached':
        o.skipCached = true;
        break;
      case '--tmp':
        o.tmp = value();
        break;
      case '--lang':
        o.lang = value();
        break;
      case '--only':
        o.only = value();
        break;
      case '--jobs': {
        const n = Number(value());
        if (!Number.isInteger(n) || n < 1) usage('--jobs needs a positive integer');
        o.jobs = n;
        break;
      }
      case '-h':
      case '--help':
        usage();
        break;
      default:
        usage(`unknown argument ${a}`);
    }
  }
  if (o.compile && !o.tmp) usage('--compile needs --tmp DIR');
  if (!o.compile && (o.tmp || o.lang || o.only || o.skipCached)) usage('--tmp, --lang, --only and --skip-cached need --compile');
  if (o.lang && !LANGS.includes(o.lang)) usage(`--lang must be one of ${LANGS.join(', ')}`);
  return o;
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const { files, entries, problems: fileProblems } = await loadRecords();
  const { problems, warnings } = validateEntries(entries, await readConcepts());
  const all = [...fileProblems, ...problems, ...warnings];

  for (const p of all) {
    const tag = p.level === 'error' ? 'ERROR' : 'WARN ';
    console.log(`${tag} ${p.file} ${p.id}: ${p.message}`);
  }
  const errors = fileProblems.length + problems.length;
  console.log(
    `\n${entries.length} records in ${files.length} files: ${errors} errors, ${warnings.length} warnings (concepts not in concepts.txt)`,
  );

  let failedUnits = 0;
  if (opts.compile) {
    failedUnits = await compileMode(opts, entries);
  } else {
    printCounts(entries);
  }
  process.exit(errors > 0 || failedUnits > 0 ? 1 : 0);
}

if (import.meta.main) {
  await main();
}
