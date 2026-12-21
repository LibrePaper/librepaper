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
