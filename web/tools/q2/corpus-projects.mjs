import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

const maxProjects = 25;
const maxSiblings = 8;
const siblingBudget = 4 * 1024 * 1024;
const noLinks = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

async function isPhysicalDirectory(path) {
  if (!(await lstat(path)).isDirectory()) return false;
  const parent = dirname(path);
  return parent === path || isPhysicalDirectory(parent);
}

async function* documents(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && (await lstat(path)).isDirectory()) {
      yield* documents(path);
    } else if (entry.isFile() && /\.qmd$/i.test(entry.name)) {
      const stat = await lstat(path);
      if (stat.isFile()) yield { path, bytes: stat.size };
    }
  }
}

async function readRegular(path, limit) {
  const file = await open(path, noLinks);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) return;
    const content = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < content.length) {
      const { bytesRead } = await file.read(content, offset, content.length - offset, offset);
      if (!bytesRead) return;
      offset += bytesRead;
    }
    return content.toString("utf8");
  } finally {
    await file.close();
  }
}

function siblingNames(source) {
  const names = new Set();
  function add(raw, ext) {
    const name = raw.trim().replace(/^(["'])(.*)\1$/, "$2");
    if (name && !/[\/\\:\r\n\0]/.test(name) && name.toLowerCase().endsWith(ext)) names.add(name);
  }
  const frontMatter = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(source);
  if (frontMatter?.index === 0) {
    let list = false;
    for (const line of frontMatter[1].split(/\r?\n/)) {
      const entry = /^bibliography\s*:\s*(.*)$/.exec(line);
      const csl = /^csl\s*:\s*(.*)$/.exec(line);
      if (csl) {
        list = false;
        add(csl[1], ".csl");
      } else if (entry) {
        const value = entry[1].trim();
        list = !value;
        if (value.startsWith("[") && value.endsWith("]")) {
          for (const item of value.slice(1, -1).split(",")) add(item, ".bib");
        } else if (value) add(value, ".bib");
      } else if (list) {
        const item = /^\s+-\s+(.+)$/.exec(line);
        if (item) add(item[1], ".bib");
        else if (/^\S/.test(line)) list = false;
      }
    }
  }
  for (const include of source.matchAll(/^[ \t]*\{\{<[ \t]+include[ \t]+([^\r\n]+?)[ \t]+>\}\}[ \t]*\r?$/gm))
    add(include[1], ".qmd");
  return [...names];
}

export async function* corpusProjects(root) {
  const dir = resolve(root);
  if (!(await isPhysicalDirectory(dir))) throw Error("Corpus root must be a physical directory");
  const largest = [];
  for await (const item of documents(dir)) {
    largest.push(item);
    largest.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
    if (largest.length > maxProjects) largest.pop();
  }

  for (const [index, { path, bytes }] of largest.entries()) {
    const name = "corpus-" + String(index + 1).padStart(2, "0");
    try {
      const folder = dirname(path);
      if (!(await isPhysicalDirectory(folder))) throw Error();
      const main = basename(path);
      const source = await readRegular(path, bytes);
      if (source === undefined) throw Error();
      const texts = Object.create(null);
      texts[main] = source;
      let loaded = 0, skipped = 0, remaining = siblingBudget;
      for (const file of siblingNames(source)) {
        if (file === main) continue;
        if (loaded >= maxSiblings || remaining <= 0) { skipped++; continue; }
        try {
          const text = await readRegular(join(folder, file), remaining);
          if (text === undefined) { skipped++; continue; }
          texts[file] = text;
          remaining -= Buffer.byteLength(text);
          loaded++;
        } catch { skipped++; }
      }
      yield { name, main, texts, corpus: { loaded, skipped } };
    } catch {
      yield { name, corpusError: "document-read-failed" };
    }
  }
}
