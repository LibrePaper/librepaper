#!/usr/bin/env node
// Merge names/latex/<entry>.tsv into names/latex/all.tsv: one row per name with
// the packages and classes that define it. A package's own file also lists what
// its dependencies define, so an entry is dropped from a row when a dependency
// listed in the same row provides the name.
//
// Usage: node extract/latex-merge.mjs

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'names', 'latex');
const read = (file) =>
  readFileSync(path.join(dir, file), 'utf8').trimEnd().split('\n').slice(1).map((l) => l.split('\t'));

const names = new Map();
const loads = new Map();
for (const [entry, , status, also = ''] of read('index.tsv')) {
  if (status !== 'ok') continue;
  const name = entry.split(' ').at(-1);
  loads.set(name, new Set(also.split(' ').filter(Boolean)));
  for (const [command, kind, args] of read(`${entry.replace(' ', '-')}.tsv`)) {
    if (!names.has(command)) names.set(command, []);
    names.get(command).push({ name, kind, args });
  }
}

const rows = [...names].map(([command, defs]) => {
  const own = defs.filter((d) => !defs.some((o) => o !== d && loads.get(d.name).has(o.name)));
  const kept = own.length ? own : defs;
  const known = kept.find((d) => d.args !== 'unknown' && d.args) ?? kept[0];
  return [command, kept[0].kind, known.args || 'unknown', kept.map((d) => d.name).sort().join(' ')].join('\t');
});
rows.sort();
writeFileSync(path.join(dir, 'all.tsv'), `name\tkind\targs\tdefined_by\n${rows.join('\n')}\n`);
console.log(`${rows.length} names`);
