import { parseQuarto } from "../engines/quarto.js";

const R_HEADER = /^( {0,3}(?:`{3,}|~{3,})[ \t]*\{[rR])(?:[ \t]*,[ \t]*|[ \t]+)([a-z.0-9=, \t]+)(\}[ \t]*)(\r?\n)$/;
const DIMENSION = /^fig\.(width|height)[ \t]*=[ \t]*(\d+(?:\.\d+)?)$/;

function blankDimensions(source, path) {
  const { cells, frontMatter } = parseQuarto(source, { path });
  const chunks = [];
  let cursor = 0;
  for (const cell of cells) {
    if (cell.sourceStart < frontMatter.end) continue;
    const header = R_HEADER.exec(source.slice(cell.sourceStart, cell.codeStart));
    if (!header) continue;
    const [, start, options, end, newline] = header;
    const entries = options.split(",");
    const dimensions = new Set();
    for (const option of entries) {
      const match = DIMENSION.exec(option.trim());
      if (!match || dimensions.has(match[1])) break;
      dimensions.add(match[1]);
    }
    // Other knitr options and ambiguous dimensions stay on the fallback path.
    if (dimensions.size !== entries.length) continue;
    // Figure dimensions affect executed output, which this projection never
    // produces. Preserve byte offsets and columns for the original source.
    const replacement = start + end + " ".repeat(header[0].length - start.length - end.length - newline.length) + newline;
    chunks.push(source.slice(cursor, cell.sourceStart), replacement);
    cursor = cell.codeStart;
  }
  return cursor ? chunks.join("") + source.slice(cursor) : null;
}

export async function retryLegacyKnitr(tree, request, error) {
  const texts = { ...tree.texts };
  let changed = false;
  for (const [path, source] of Object.entries(tree.texts)) {
    if (!path.endsWith(".qmd") || !/fig\.(height|width)/.test(source)) continue;
    const patched = blankDimensions(source, path);
    if (patched == null) continue;
    texts[path] = patched;
    changed = true;
  }
  if (!changed) throw error;
  return request({ ...tree, texts });
}

// Restrict the retry to a whole-line construct whose attribute list contains
// the compiler's reported column. The rest of the source stays byte-identical.
const ATTRIBUTE_LINE = /^( {0,3}(?::{3,}[ \t]+|!?\[[^\[\]`\\<>]*\](?:\([^() \t\\<>]+\))?))\{([^{}\r\n]+)\}([ \t]*\r?)$/;
const ATTRIBUTE = /(?:#[A-Za-z0-9_][\w.:-]*|\.[A-Za-z0-9_][\w:-]*|[A-Za-z_][\w.:-]*=(?:"[^"\\{}\r\n]*"|'[^'\\{}\r\n]*'|[A-Za-z0-9_.%+:/-]+))(?=[ \t]|$)/y;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const ATTRIBUTE_ORDER = /\[(Q-2-(?:3|55|56))\][^\r\n]*\r?\n[ \t]*╭─\[ (\/[^\r\n]+):([1-9]\d*):([1-9]\d*) \]/g;
const INVERSION = { "Q-2-3": [2, 1], "Q-2-55": [1, 0], "Q-2-56": [2, 0] };

function attributeLine(line, column, code) {
  const construct = ATTRIBUTE_LINE.exec(line);
  if (!construct) return null;
  const [, prefix, attributes, suffix] = construct;
  const firstColumn = [...prefix].length + 1;
  if (column < firstColumn || column > firstColumn + [...attributes].length + 1) return null;
  const groups = [[], [], []];
  const keys = new Set();
  const spaces = attributes.match(/^[ \t]*/)[0];
  let cursor = spaces.length;
  let result = spaces;
  const separators = [];
  const [before, after] = INVERSION[code];
  let inversion = false;
  while (cursor < attributes.length) {
    ATTRIBUTE.lastIndex = cursor;
    const token = ATTRIBUTE.exec(attributes)?.[0];
    if (!token) return null;
    const group = token[0] === "#" ? 0 : token[0] === "." ? 1 : 2;
    if (group === 0 && groups[0].length) return null;
    if (group === 2) {
      const key = token.slice(0, token.indexOf("="));
      if (keys.has(key) || key === "id" || key === "class") return null;
      keys.add(key);
    }
    if (group === after && groups[before].length) inversion = true;
    groups[group].push(token);
    const separator = attributes.slice(ATTRIBUTE.lastIndex).match(/^[ \t]*/)[0];
    separators.push(separator);
    cursor = ATTRIBUTE.lastIndex + separator.length;
  }
  if (!inversion) return null;
  for (const [i, token] of groups.flat().entries()) result += token + separators[i];
  return prefix + "{" + result + "}" + suffix;
}

function repairAttributeLines(source, path, diagnostics) {
  const { frontMatter } = parseQuarto(source, { path });
  const lines = source.split("\n");
  let offset = 0;
  let fence = null;
  let changed = false;
  for (const [i, line] of lines.entries()) {
    offset += line.length + 1;
    if (offset <= frontMatter.end) continue;
    const marker = FENCE.exec(line);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1].startsWith(fence) && !marker[2].trim()) fence = null;
      continue;
    }
    if (!fence && diagnostics.has(i + 1)) {
      const { column, code } = diagnostics.get(i + 1);
      const patched = attributeLine(line, column, code);
      if (patched != null) {
        lines[i] = patched;
        changed = true;
      }
    }
  }
  return changed ? lines.join("\n") : null;
}

export async function retryAttributeOrder(tree, request, error) {
  const locations = new Map();
  for (const [, code, filename, line, column] of error.message.matchAll(ATTRIBUTE_ORDER)) {
    const path = filename.slice(1);
    if (!/\.(?:qmd|md)$/.test(path) || !Object.hasOwn(tree.texts, path)) continue;
    if (!locations.has(path)) locations.set(path, new Map());
    locations.get(path).set(Number(line), { code, column: Number(column) });
  }
  const texts = { ...tree.texts };
  let changed = false;
  for (const [path, diagnostics] of locations) {
    const patched = repairAttributeLines(texts[path], path, diagnostics);
    if (patched == null) continue;
    texts[path] = patched;
    changed = true;
  }
  if (!changed) throw error;
  return request({ ...tree, texts });
}
