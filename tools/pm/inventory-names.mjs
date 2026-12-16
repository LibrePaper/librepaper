import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { typstSymbols } from "../../web/src/lib/prosemirror/typst-symbols.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const INVENTORY = join(ROOT, "tools/syntax-inventory/names");

function rows(path) {
  if (!existsSync(path)) return [];
  const [headerLine, ...lines] = readFileSync(path, "utf8").replace(/^\ufeff/, "").trimEnd().split(/\r?\n/);
  const headers = headerLine.split("\t");
  return lines.filter(Boolean).map((line, index) => {
    const values = line.split("\t");
    return { row: index + 2, ...Object.fromEntries(headers.map((header, column) => [header, values[column] ?? ""])) };
  });
}

function constructNames(records) {
  const names = new Map(["typst", "quarto", "latex", "markdown"].map(language => [language, new Map()]));
  for (const rec of records) {
    const language = /^(typst|quarto|latex|markdown)\./.exec(String(rec.id || ""))?.[1];
    if (!language) continue;
    for (const name of Array.isArray(rec.names) ? rec.names : []) {
      if (typeof name !== "string" || !name.trim()) continue;
      const key = name.trim();
      const matches = names.get(language).get(key) || [];
      matches.push(rec.id);
      names.get(language).set(key, matches);
    }
  }
  return names;
}

const unsupportedModule = module => /^(?:control|invisible|whitespace)$/.test(module || "");

/** Compare visible Typst symbol/emoji TSV rows with the editor's generated literal map. */
export function typstGlyphCoverage({ map = typstSymbols, symbolRows = rows(join(INVENTORY, "typst/symbols.tsv")), details = false } = {}) {
  const aliasesByGlyph = new Map();
  const missing = [], wrong = [], unsupported = [];
  let eligible = 0, covered = 0, aliasRows = 0;
  for (const row of symbolRows) {
    if (!/^(?:sym|emoji)\./.test(row.path || "")) { aliasRows++; continue; }
    const name = `#${row.path}`;
    const character = row.character || "";
    if (unsupportedModule(row.module)) {
      unsupported.push({ row: row.row, name, character, reason: row.module });
      continue;
    }
    // Mirror the generator's Unicode safety filter; rows excluded by it are reported separately.
    if (!character || [...character].some(char => /[\p{Cc}\p{Cf}\p{Z}\s]/u.test(char)) || /^\p{M}/u.test(character)) {
      unsupported.push({ row: row.row, name, character, reason: "control-or-invisible-character" });
      continue;
    }
    eligible++;
    if (!map.has(name)) {
      missing.push({ row: row.row, name, expected: character });
      continue;
    }
    const actual = map.get(name);
    if (actual !== character) wrong.push({ row: row.row, name, expected: character, actual });
    else covered++;
    const aliases = aliasesByGlyph.get(character) || [];
    aliases.push(name);
    aliasesByGlyph.set(character, aliases);
  }
  const aliases = [...aliasesByGlyph].filter(([, names]) => names.length > 1)
    .map(([character, names]) => ({ character, names }));
  return {
    sourceRows: symbolRows.length,
    aliasRowCount: aliasRows,
    eligibleCount: eligible,
    coveredCount: covered,
    aliasGlyphCount: aliases.length,
    unsupportedCount: unsupported.length,
    missingCount: missing.length,
    wrongCount: wrong.length,
    ...(details ? { aliases, unsupported, missing, wrong } : {}),
  };
}

/**
 * Compare construct `names` against the checked-in language/name TSVs.
 * Exact matches indicate name overlap only; they do not imply editor support.
 * @param {Array<Record<string, unknown>>} records Construct records from loadRecords().entries.map(x => x.rec).
 */
export function extractedNames(records, { details = false } = {}) {
  const expected = constructNames(records);
  const specs = [
    { file: "typst/library.tsv", language: "typst", match: () => true, key: row => row.path },
    { file: "typst/symbols.tsv", language: "typst", match: () => true, key: row => row.path },
    { file: "typst/params.tsv", language: "typst", match: () => false, key: row => row.path, note: "Parameters are not independent functions." },
    ...readdirSync(join(INVENTORY, "quarto")).filter(file => file.endsWith(".tsv")).sort().map(file => ({
      file: `quarto/${file}`, language: "quarto", match: row => Boolean(row.name || row.prefix || row.key || row.extension || row.path),
      key: row => row.name || row.prefix || row.key || row.extension || row.path,
    })),
    { file: "latex/all.tsv", language: "latex", match: row => Boolean(row.name), key: row => row.name },
  ];
  const markdownDir = join(INVENTORY, "markdown");
  const markdownFiles = existsSync(markdownDir)
    ? readdirSync(markdownDir).filter(file => file.endsWith(".tsv")).sort()
    : [];
  for (const file of markdownFiles) specs.push({
    file: `markdown/${file}`, language: "markdown", match: row => Boolean(row.name || row.path), key: row => row.name || row.path,
  });

  const files = specs.map(spec => {
    const path = join(INVENTORY, spec.file);
    const allRows = rows(path);
    const namedRows = allRows.filter(spec.match).map(row => ({ row: row.row, name: String(spec.key(row)).trim(), kind: row.kind || "" }));
    const matched = [];
    const unresolved = [];
    for (const entry of namedRows) {
      const recordIds = expected.get(spec.language)?.get(entry.name);
      const result = { ...entry, ...(recordIds ? { recordIds: [...recordIds] } : {}) };
      (recordIds ? matched : unresolved).push(result);
    }
    return {
      file: spec.file,
      rowCount: allRows.length,
      candidateCount: namedRows.length,
      matchedCount: matched.length,
      unresolvedCount: unresolved.length,
      ...(spec.note ? { note: spec.note } : {}),
      ...(details ? { matches: matched, unresolved } : {}),
    };
  });
  return {
    recordsCompared: [...expected.values()].reduce((n, names) => n + names.size, 0),
    files: files.map(({ file, rowCount, candidateCount, matchedCount, unresolvedCount, note }) => ({ file, rowCount, candidateCount, matchedCount, unresolvedCount, ...(note ? { note } : {}) })),
    totals: files.reduce((sum, file) => ({
      rowCount: sum.rowCount + file.rowCount,
      candidateCount: sum.candidateCount + file.candidateCount,
      matchedCount: sum.matchedCount + file.matchedCount,
      unresolvedCount: sum.unresolvedCount + file.unresolvedCount,
    }), { rowCount: 0, candidateCount: 0, matchedCount: 0, unresolvedCount: 0 }),
    ...(details ? { details: files } : {}),
    typstGlyphs: typstGlyphCoverage({ map: typstSymbols, details }),
    note: "Exact language-specific name matches show inventory overlap only, not parser, editor, or renderer support. Typst library paths include every listed kind; aliases and params remain their inventory rows, not inferred functions.",
  };
}
