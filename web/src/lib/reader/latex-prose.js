import { parseSourcepos } from '../sourcepos.js';

const unsafe = /[\\{}%#$&_~^<>\r\n]/;
const escapeHtml = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Optimistically patch one verbatim prose paragraph; full compilation still reconciles it. */
export function patchLatexProse(previousTree, nextTree, html, sources) {
  if (!Array.isArray(sources) || !previousTree || !nextTree || typeof html !== 'string' ||
      typeof previousTree.main !== 'string' || previousTree.main !== nextTree.main ||
      !previousTree.texts || !nextTree.texts || !previousTree.digests || !nextTree.digests) return null;
  const paths = new Set([...Object.keys(previousTree.texts), ...Object.keys(nextTree.texts)]);
  const assets = new Set([...Object.keys(previousTree.digests), ...Object.keys(nextTree.digests)]);
  if ([...assets].some(path => previousTree.digests[path] !== nextTree.digests[path])) return null;
  const changed = [...paths].filter(path => previousTree.texts[path] !== nextTree.texts[path]);
  if (changed.length !== 1) return null;
  const path = changed[0], before = previousTree.texts[path], after = nextTree.texts[path];
  if (typeof before !== 'string' || typeof after !== 'string' || !/\.tex$/i.test(path)) return null;
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let oldEnd = before.length, newEnd = after.length;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) { oldEnd--; newEnd--; }
  const removed = before.slice(start, oldEnd), inserted = after.slice(start, newEnd);
  if ((!removed && !inserted) || unsafe.test(removed) || unsafe.test(inserted)) return null;
  const begin = '\\begin{document}';
  const body = before.indexOf(begin);
  if ((path === previousTree.main && body < 0) ||
      (body >= 0 && start < body + begin.length) || before.slice(0, start).includes('\\end{document}')) return null;
  // Require a plain source line. This excludes macro arguments, math, comments and
  // structural commands without attempting to interpret TeX expansion.
  const lineStart = before.lastIndexOf('\n', start - 1) + 1;
  const nextBreak = before.indexOf('\n', oldEnd);
  const lineEnd = nextBreak < 0 ? before.length : nextBreak;
  const line = before.slice(lineStart, lineEnd);
  if (unsafe.test(line) || !line.trim()) return null;
  const sourceLine = before.slice(0, lineStart).split('\n').length;
  const needle = escapeHtml(line);
  const replacement = escapeHtml(before.slice(lineStart, start) + inserted + before.slice(oldEnd, lineEnd));
  const hits = [];
  for (const paragraph of html.matchAll(/<p\b[^>]*>[\s\S]*?<\/p\s*>/gi)) {
    const opening = paragraph[0].match(/^<p\b[^>]*>/i)[0];
    const classes = opening.match(/\bclass\s*=\s*(["'])(.*?)\1/i);
    if (!classes || !classes[2].split(/\s+/).includes('ltx_p')) continue;
    const attribute = opening.match(/\bdata-sourcepos\s*=\s*(["'])(.*?)\1/i);
    const position = parseSourcepos(attribute?.[2]);
    if (!position || sources[position.tag] !== path ||
        position.from !== sourceLine || position.to !== sourceLine) continue;
    // Only direct text children qualify; nested math and spans remain opaque.
    const content = paragraph[0].slice(opening.length, paragraph[0].lastIndexOf('</'));
    let depth = 0, cursor = 0;
    for (const tag of content.matchAll(/<[^>]*>/g)) {
      if (depth === 0) collect(content.slice(cursor, tag.index), paragraph.index + opening.length + cursor);
      if (/^<\//.test(tag[0])) depth--;
      else if (!/^<!/.test(tag[0]) && !/\/\s*>$/.test(tag[0]) && !/^<(?:br|hr|img|input|wbr)\b/i.test(tag[0])) depth++;
      cursor = tag.index + tag[0].length;
    }
    if (depth === 0) collect(content.slice(cursor), paragraph.index + opening.length + cursor);
  }
  function collect(text, offset) {
    let position = text.indexOf(needle);
    while (position >= 0) {
      hits.push(offset + position);
      position = text.indexOf(needle, position + 1);
    }
  }
  if (hits.length !== 1) return null;
  return html.slice(0, hits[0]) + replacement + html.slice(hits[0] + needle.length);
}
