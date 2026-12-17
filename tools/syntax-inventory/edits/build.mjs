#!/usr/bin/env bun
// Joins each edit fixture to its construct record and writes fixtures.json.
// On any error it prints the problems, exits 1 and writes nothing.
//
//   bun build.mjs

import { readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRecords } from '../validate.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'fixtures.json');
const FIELDS = new Set(['id', 'type', 'objects', 'hidden', 'note']);
const WHOLE = '$whole';
const BEFORE = 'Before stays.';
const AFTER = 'After stays.';
const PREAMBLE = new Set(['preamble', 'metadata']);
const MATH = {
  latex: { test: /\$|\\\[|\\\(|\\begin\{(?:equation|align|gather|multline|displaymath|eqnarray|math)/, wrap: (t) => `\\[\n${t}\n\\]` },
  typst: { test: /\$/, wrap: (t) => `$\n${t}\n$` },
  markup: { test: /\$|\\\[|\\\(/, wrap: (t) => `$$\n${t}\n$$` },
};

const langOf = (rec) => rec.id.split('.')[0];
const family = (lang) => (lang === 'latex' || lang === 'typst' ? lang : 'markup');
const count = (text, part) => text.split(part).length - 1;

// The example as embedded: blank first lines and trailing whitespace dropped, math wrapped in its display.
export function exampleFor(rec) {
  let text = rec.example.replace(/^(?:[ \t]*\n)+/, '').trimEnd();
  const math = MATH[family(langOf(rec))];
  if (rec.context === 'math' && !math.test.test(text)) text = math.wrap(text);
  return text;
}

function requireLine(req) {
  const m = /^\[([^\]]*)\]\s*(.+)$/.exec(req.trim());
  return m && m[1] ? `\\usepackage[${m[1]}]{${m[2].trim()}}` : `\\usepackage{${(m ? m[2] : req).trim()}}`;
}

const setupLines = (rec) => (rec.setup ? [rec.setup.trimEnd()] : []);
const bodyText = (rec) => (rec.body ? `${rec.body.trimEnd()}\n\n` : '');

function latexDocument(rec, example) {
  if (/\\begin\{document\}/.test(example)) return { source: `${example}\n`, offset: 0, beside: false };
  if (/\\documentclass\b/.test(example)) {
    return { source: `${example}\n\\begin{document}\n\n${BEFORE}\n\n${AFTER}\n\n\\end{document}\n`, offset: 0, beside: true };
  }
  const head = [`\\documentclass{${rec.class ?? 'article'}}`, ...(rec.requires ?? []).map(requireLine), ...setupLines(rec)]
    .map((line) => `${line}\n`)
    .join('');
  if (PREAMBLE.has(rec.context)) {
    return {
      source: `${head}${example}\n\n\\begin{document}\n\n${BEFORE}\n\n${bodyText(rec)}${AFTER}\n\n\\end{document}\n`,
      offset: head.length,
      beside: true,
    };
  }
  const lead = `${head}\\begin{document}\n\n${BEFORE}\n\n`;
  if (/\\end\{document\}/.test(example)) {
    return { source: `${lead}${example}\n`, offset: lead.length, beside: 'before' };
  }
  return { source: `${lead}${example}\n\n${AFTER}\n\n\\end{document}\n`, offset: lead.length, beside: true };
}

function typstDocument(rec, example) {
  const head = [...(rec.requires ?? []).map((r) => `#import "${r}": *`), ...setupLines(rec)];
  const prefix = head.length ? `${head.join('\n')}\n\n` : '';
  if (PREAMBLE.has(rec.context)) {
    return { source: `${prefix}${example}\n\n${BEFORE}\n\n${bodyText(rec)}${AFTER}\n`, offset: prefix.length, beside: true };
  }
  const lead = `${prefix}${BEFORE}\n\n`;
  return { source: `${lead}${example}\n\n${AFTER}\n`, offset: lead.length, beside: true };
}

function markupDocument(rec, example) {
  const frontmatter = /^---[ \t]*\r?\n[\s\S]*?^---[ \t]*(?:\r?\n|$)/m.exec(example);
  if (frontmatter?.index === 0 && example.slice(frontmatter[0].length).trim()) {
    const header = frontmatter[0].replace(/\r?\n$/, "");
    const body = example.slice(frontmatter[0].length);
    const prefix = `${header}\n\n${BEFORE}\n\n`;
    const source = `${prefix}${body}\n\n${AFTER}\n`;
    const bodyStart = prefix.length;
    const splitAt = frontmatter[0].length;
    return {
      source,
      offset: 0,
      mapOffset: (index) => index < splitAt ? index : bodyStart + index - splitAt,
      beside: true,
    };
  }
  if (PREAMBLE.has(rec.context)) {
    const wrapped = !example.startsWith('%') && example.split('\n')[0].trim() !== '---';
    const front = wrapped ? `---\n${example}\n---` : example;
    return { source: `${front}\n\n${BEFORE}\n\n${bodyText(rec)}${AFTER}\n`, offset: wrapped ? 4 : 0, beside: true };
  }
  const lead = `${BEFORE}\n\n`;
  return { source: `${lead}${example}\n\n${AFTER}\n`, offset: lead.length, beside: true };
}

export function documentFor(rec, example) {
  const lang = langOf(rec);
  if (lang === 'latex') return latexDocument(rec, example);
  if (lang === 'typst') return typstDocument(rec, example);
  return markupDocument(rec, example);
}

// An entry is a string, or {text, nth} when the text repeats (nth counts from 1).
const entry = (value) => (typeof value === 'string' ? { text: value } : value);
const isEntry = (value) => typeof value === 'string' ||
  (value && typeof value.text === 'string' && Number.isInteger(value.nth) && value.nth > 0 && Object.keys(value).length === 2);

function nthIndex(text, part, nth = 1) {
  let at = -1;
  for (let i = 0; i < nth; i++) {
    at = text.indexOf(part, at + 1);
    if (at < 0) break;
  }
  return at;
}

// Validates one fixture item against its record. Returns the fixture, or null after recording problems.
function joinFixture(item, where, records, errors) {
  const problem = (message) => errors.push(`${where}: ${message}`);
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    problem('fixture is not a mapping');
    return null;
  }
  for (const key of Object.keys(item)) if (!FIELDS.has(key)) problem(`unknown field "${key}"`);
  if (typeof item.id !== 'string') {
    problem('id must be a string');
    return null;
  }
  const rec = records.get(item.id);
  if (!rec) {
    problem(`unknown id "${item.id}"`);
    return null;
  }
  if (item.note !== undefined && typeof item.note !== 'string') problem('note must be a string');

  const list = (key, valid, expected) => {
    const value = item[key] ?? [];
    if (!Array.isArray(value) || !value.every(valid)) {
      problem(`${key} must be a list of ${expected}`);
      return [];
    }
    if (new Set(value.map((x) => JSON.stringify(x))).size !== value.length) problem(`duplicate entry in ${key}`);
    return value;
  };
  const isString = (x) => typeof x === 'string';
  const hidden = list('hidden', isString, 'strings');

  const example = exampleFor(rec);
  const doc = documentFor(rec, example);
  const locate = (key) => list(key, isEntry, 'strings or {text, nth}').map((value) => {
    const { text, nth } = entry(value);
    if (text === WHOLE && key === 'objects') return { text: example, at: doc.offset };
    const n = count(example, text);
    if (nth === undefined && n !== 1) problem(`${key} ${JSON.stringify(text)} occurs ${n} times in the example: give nth`);
    if (nth > n) problem(`${key} ${JSON.stringify(text)} has no occurrence ${nth}`);
    const index = nthIndex(example, text, nth);
    return { text, at: doc.mapOffset ? doc.mapOffset(index) : doc.offset + index };
  });
  const type = locate('type');
  const objects = locate('objects');
  for (const text of hidden) {
    if (count(example, text) < 1) problem(`hidden ${JSON.stringify(text)} does not occur in the example`);
  }

  return {
    id: item.id,
    format: langOf(rec),
    context: rec.context,
    source: doc.source,
    example,
    offset: doc.offset,
    type,
    objects,
    hidden,
    note: item.note ?? null,
    beside: doc.beside,
  };
}

async function main() {
  const errors = [];
  const { entries, problems } = await loadRecords();
  for (const p of problems) errors.push(`${p.file} ${p.id}: ${p.message}`);
  const records = new Map();
  for (const { rec } of entries) if (rec && typeof rec.id === 'string' && !records.has(rec.id)) records.set(rec.id, rec);

  const fixtures = [];
  const seen = new Set();
  const names = (await readdir(HERE)).filter((name) => name.endsWith('.yaml')).sort();
  for (const name of names) {
    let items;
    try {
      items = Bun.YAML.parse(await readFile(join(HERE, name), 'utf8'));
    } catch (err) {
      errors.push(`edits/${name}: YAML parse failed: ${String(err.message).split('\n')[0]}`);
      continue;
    }
    if (!Array.isArray(items)) {
      errors.push(`edits/${name}: top level must be a YAML list`);
      continue;
    }
    items.forEach((item, index) => {
      const label = typeof item?.id === 'string' ? item.id : `#${index + 1}`;
      const where = `edits/${name} ${label}`;
      if (typeof item?.id === 'string') {
        if (seen.has(item.id)) errors.push(`${where}: duplicate id`);
        seen.add(item.id);
      }
      const fixture = joinFixture(item, where, records, errors);
      if (fixture) fixtures.push(fixture);
    });
  }

  for (const { rec, file } of entries) {
    if (rec?.priority === 'P0' && !seen.has(rec.id)) errors.push(`${file} ${rec.id}: P0 record has no fixture`);
  }

  if (errors.length) {
    for (const message of errors) console.log(`ERROR ${message}`);
    console.log(`\n${errors.length} errors; fixtures.json not written`);
    process.exit(1);
  }
  await writeFile(OUT, `${JSON.stringify(fixtures, null, 2)}\n`);
  console.log(`wrote ${fixtures.length} fixtures to ${OUT}`);
}

if (import.meta.main) await main();
