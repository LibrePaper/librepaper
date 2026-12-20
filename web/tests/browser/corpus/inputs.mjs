import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const DEFAULT_ROOT = path.join(os.homedir(), 'Downloads', 'corpus');
const TEXT_EXTENSIONS = new Set(['.typ', '.tex', '.bib', '.bbl', '.sty', '.cls', '.bst', '.txt', '.md', '.yaml', '.yml', '.json', '.toml', '.csv', '.xml', '.html', '.css', '.js', '.lua']);
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.pdf', '.ttf', '.otf', '.woff', '.woff2']);

function rowPath(root, value) {
  if (typeof value !== 'string' || !value || path.isAbsolute(value)) return null;
  const resolved = path.resolve(root, value);
  return resolved.startsWith(`${path.resolve(root)}${path.sep}`) ? resolved : null;
}

function excluded(row) {
  return row.withdrawn_stub || row.expects_error || row.expected_error || row.status === 'withdrawn' || row.error;
}

function size(row) {
  return Number(row.bytes ?? row.size_bytes ?? row.size ?? 0) || 0;
}

function balancedSample(rows, limit) {
  const groups = new Map();
  for (const row of rows) {
    const lang = row.language ?? 'unknown';
    if (!groups.has(lang)) groups.set(lang, []);
    groups.get(lang).push(row);
  }
  for (const group of groups.values()) group.sort((a, b) => size(a) - size(b) || a.path.localeCompare(b.path));
  const languages = [...groups.keys()].sort();
  const selected = [];
  while (selected.length < limit) {
    let progressed = false;
    for (const lang of languages) {
      const group = groups.get(lang);
      if (!group.length || selected.length >= limit) continue;
      // Select across each language's full size range, using stratum midpoints.
      const index = Math.floor((selected.length + 0.5) / limit * group.length);
      selected.push(group.splice(Math.min(index, group.length - 1), 1)[0]);
      progressed = true;
    }
    if (!progressed) break;
  }
  return selected;
}

export async function selectInputs(root = DEFAULT_ROOT, { limit = 50, format = 'both', kind = 'document', maxBytes = 150000, paths = [] } = {}) {
  const manifest = path.join(root, 'manifest.jsonl');
  const contents = await fs.readFile(manifest, 'utf8');
  const allRows = contents.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  const explicit = new Set(paths);
  const rows = allRows.filter((row) => {
    if (!rowPath(root, row.path)) return false;
    if (explicit.size) return explicit.has(row.path);
    if (excluded(row) || (kind !== 'both' && row.kind !== kind)) return false;
    if (format !== 'both' && row.language !== format) return false;
    if (size(row) > maxBytes) return false;
    if (row.kind === 'project' && !(row.entry_files?.length || row.main_files?.length)) return false;
    return true;
  });
  const requested = explicit.size ? rows : balancedSample(rows, Math.max(0, limit));
  return requested;
}

export async function loadInput(root = DEFAULT_ROOT, row, maxBytes = 150000) {
  if (!row || !rowPath(root, row.path)) throw new Error('Input path must stay inside corpus root');
  if (row.kind !== 'project') {
    const file = rowPath(root, row.path);
    const info = await fs.lstat(file);
    if (!info.isFile()) throw new Error('Expected a regular document file');
    if (info.size > maxBytes) throw new Error(`Input exceeds ${maxBytes} byte limit: ${row.path}`);
    const text = await fs.readFile(file, 'utf8');
    const main = path.basename(file);
    return { main, texts: { [main]: text }, assets: {} };
  }
  const projectRoot = rowPath(root, row.path);
  const candidates = row.entry_files ?? row.main_files ?? [];
  let main = null;
  for (const candidate of candidates) {
    const resolved = rowPath(projectRoot, candidate);
    if (!resolved) continue;
    try { if ((await fs.lstat(resolved)).isFile()) { main = candidate; break; } } catch {}
  }
  if (!main) throw new Error(`No project entry file found for ${row.path}`);
  const texts = {};
  const assets = {};
  let total = 0;
  async function walk(dir, relative = '') {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const rel = path.posix.join(relative, entry.name);
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) { await walk(absolute, rel); continue; }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!TEXT_EXTENSIONS.has(ext) && !IMAGE_EXTENSIONS.has(ext)) continue;
      const info = await fs.stat(absolute);
      total += info.size;
      if (total > maxBytes) throw new Error(`Project exceeds ${maxBytes} byte limit: ${row.path}`);
      const data = await fs.readFile(absolute);
      if (TEXT_EXTENSIONS.has(ext)) texts[rel] = data.toString('utf8');
      else assets[rel] = data.toString('base64');
    }
  }
  await walk(projectRoot);
  if (!Object.hasOwn(texts, main)) throw new Error(`Project entry is not a readable text file: ${main}`);
  return { main, texts, assets };
}
