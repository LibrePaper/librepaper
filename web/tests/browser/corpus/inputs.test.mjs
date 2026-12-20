import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { selectInputs, loadInput } from './inputs.mjs';

test('selects deterministic balanced inputs and honors explicit paths', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corpus-inputs-'));
  try {
    const rows = [];
    for (const language of ['typst', 'latex']) {
      for (let i = 0; i < 6; i++) {
        const file = `${language}/${i}.tex`;
        await mkdir(path.dirname(path.join(root, file)), { recursive: true });
        await writeFile(path.join(root, file), `source ${i}`);
        rows.push({ language, kind: 'document', path: file, bytes: i * 10 });
      }
    }
    rows.push({ language: 'latex', kind: 'document', path: 'missing.tex', withdrawn_stub: true });
    await writeFile(path.join(root, 'manifest.jsonl'), rows.map(JSON.stringify).join('\n'));
    const selected = await selectInputs(root, { limit: 4, kind: 'document' });
    assert.equal(selected.length, 4);
    assert.deepEqual(selected.map((row) => row.language), ['latex', 'typst', 'latex', 'typst']);
    assert.deepEqual((await selectInputs(root, { paths: ['typst/3.tex'] })).map((row) => row.path), ['typst/3.tex']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('loads project text and base64 assets while skipping symlinks', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corpus-project-'));
  try {
    const project = path.join(root, 'typst', 'projects', 'demo');
    await mkdir(path.join(project, 'img'), { recursive: true });
    await writeFile(path.join(project, 'main.typ'), '#include "part.typ"');
    await writeFile(path.join(project, 'part.typ'), 'body');
    await writeFile(path.join(project, 'refs.bib'), '@book{x}');
    await writeFile(path.join(project, 'img', 'plot.png'), Buffer.from([1, 2, 3]));
    const result = await loadInput(root, { kind: 'project', path: 'typst/projects/demo', entry_files: ['main.typ'] });
    assert.equal(result.main, 'main.typ');
    assert.equal(result.texts['refs.bib'], '@book{x}');
    assert.equal(result.assets['img/plot.png'], Buffer.from([1, 2, 3]).toString('base64'));
  } finally { await rm(root, { recursive: true, force: true }); }
});
