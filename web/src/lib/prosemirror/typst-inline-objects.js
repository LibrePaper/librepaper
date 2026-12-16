import { balancedGroupEnd, scanInlineCode } from "./inline-scanner.js";
import { scanTypstScripts } from "./typst-script.js";

function escaped(source, index) {
  let count = 0;
  for (let at = index - 1; at >= 0 && source[at] === "\\"; at--) count++;
  return count % 2 === 1;
}

function ignoredRanges(source) {
  const ranges = [...scanInlineCode(source, "typst"), ...scanTypstScripts(source)]
    .map(({ from, to }) => ({ from, to }));
  for (const match of source.matchAll(/"(?:\\.|[^"\\])*"/g)) ranges.push({ from: match.index, to: match.index + match[0].length });
  for (const match of source.matchAll(/(?<![:\\])\/\/[^\n]*/g)) ranges.push({ from: match.index, to: match.index + match[0].length });
  return ranges;
}

function isIgnored(index, ranges) {
  return ranges.some(range => range.from <= index && index < range.to);
}

/** Keep Typst's semicolon terminator with a bare embedded identifier atom. */
export function scanTypstSemicolonWords(source) {
  if (!source.includes(";")) return [];
  const ignored = [
    ...ignoredRanges(source),
    ...Array.from(source.matchAll(/\$[^$\n]+\$/g), match => ({ from: match.index, to: match.index + match[0].length })),
  ];
  const found = [];
  for (const match of source.matchAll(/#([A-Za-z_][\w-]*);/g)) {
    const from = match.index;
    if (escaped(source, from) || isIgnored(from, ignored)) continue;
    found.push({ from, to: from + match[0].length, raw: true, value: match[0] });
  }
  return found;
}

/** Find plain URLs outside Typst strings, comments, code, and script expressions. */
export function scanTypstBareUrls(source) {
  if (!/https?:\/\//i.test(source)) return [];
  const ignored = ignoredRanges(source);
  const found = [];
  const pattern = /https?:\/\/[^\s<>"']+/gi;
  for (const match of source.matchAll(pattern)) {
    const from = match.index;
    if (escaped(source, from) || isIgnored(from, ignored)) continue;
    let value = match[0];
    while (/[.,;:!?]$/.test(value)) value = value.slice(0, -1);
    while (/[)\]}]$/.test(value)) {
      const close = value.at(-1), open = close === ")" ? "(" : close === "]" ? "[" : "{";
      if ((value.match(new RegExp(`\\${open}`, "g")) || []).length >= (value.match(new RegExp(`\\${close}`, "g")) || []).length) break;
      value = value.slice(0, -1);
    }
    if (value) found.push({ from, to: from + value.length, value });
  }
  return found;
}

/** Find Typst @key citations with an optional native locator bracket. */
export function scanTypstCitations(source) {
  if (!source.includes("@")) return [];
  const ignored = ignoredRanges(source);
  const urls = scanTypstBareUrls(source);
  const found = [];
  for (let at = 0; at < source.length; at++) {
    if (source[at] !== "@" || escaped(source, at) || isIgnored(at, ignored) || urls.some(url => url.from <= at && at < url.to)) continue;
    if (/[\w@]/.test(source[at - 1] || "")) continue;
    const key = /^[\w:.-]+/.exec(source.slice(at + 1))?.[0].replace(/[.:]+$/, "");
    if (!key) continue;
    let to = at + 1 + key.length, locator = "";
    if (source[to] === "[") {
      const end = balancedGroupEnd(source, to, "[", "]");
      if (end == null || /[\r\n]/.test(source.slice(to, end))) continue;
      locator = source.slice(to + 1, end - 1);
      to = end;
    }
    found.push({ from: at, to, value: source.slice(at, to), key, locator });
    at = to - 1;
  }
  return found;
}
