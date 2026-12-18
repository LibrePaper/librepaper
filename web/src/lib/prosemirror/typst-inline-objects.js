import { balancedGroupEnd, scanInlineCode, typstLinks } from "../prosemirror-shared/inline-scanner.js";
import { scanTypstScripts } from "./typst-script.js";
import { scanSymbols } from "./symbols.js";

function escaped(source, index) {
  let count = 0;
  for (let at = index - 1; at >= 0 && source[at] === "\\"; at--) count++;
  return count % 2 === 1;
}

/** Strings in Typst code. Quotes in prose are text, so a link between them stays a link. */
function codeStrings(source) {
  const ranges = [], open = [], string = /"(?:\\.|[^"\\])*"/y;
  for (let at = 0; at < source.length; at++) {
    const char = source[at], code = "({".includes(open.at(-1) || "[");
    if (char === "\\") at++;
    else if (char === '"' && (code || source[at - 1] === "#")) {
      string.lastIndex = at;
      if (!string.test(source)) continue;
      ranges.push({ from: at, to: string.lastIndex });
      at = string.lastIndex - 1;
    } else if (char === "[" || "({".includes(char) && (code || /(?:(?<!\\)#|\)\.)[\w.-]*$/.test(source.slice(Math.max(0, at - 80), at)))) open.push(char);
    else if ({ "[": "]", "(": ")", "{": "}" }[open.at(-1)] === char) open.pop();
  }
  return ranges;
}

function ignoredRanges(source, strings = Array.from(source.matchAll(/"(?:\\.|[^"\\])*"/g), match => ({ from: match.index, to: match.index + match[0].length }))) {
  const ranges = [...scanInlineCode(source, "typst"), ...scanTypstScripts(source)]
    .map(({ from, to }) => ({ from, to }));
  ranges.push(...strings);
  for (const match of source.matchAll(/(?<![:\\])\/\/[^\n]*/g)) ranges.push({ from: match.index, to: match.index + match[0].length });
  return ranges;
}

function isIgnored(index, ranges) {
  return ranges.some(range => range.from <= index && index < range.to);
}

/** Keep Typst's invisible semicolon boundary with a bare embedded expression. */
export function scanTypstSemicolonWords(source) {
  if (!source.includes(";")) return [];
  const plain = coverTypstBareUrls(source);
  const ignored = [
    ...ignoredRanges(plain),
    ...Array.from(plain.matchAll(/\$[^$\n]+\$/g), match => ({ from: match.index, to: match.index + match[0].length })),
  ];
  const knownSymbolStarts = new Set(scanSymbols(source, "typst").map(symbol => symbol.from));
  const found = [];
  for (const match of plain.matchAll(/#([A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*);/g)) {
    const from = match.index;
    if (escaped(source, from) || isIgnored(from, ignored) || knownSymbolStarts.has(from)) continue;
    const to = from + match[0].length;
    const separatesText = /[\p{L}\p{N}_]/u.test(source[to] || "");
    found.push({ from, to, raw: true, value: source.slice(from, separatesText ? to - 1 : to) });
  }
  return found;
}

/** Keep a bounded multiline literal method chain as one native source object. */
export function scanTypstMultilineMethodChains(source) {
  if (!source.includes("\n") || !source.includes("#(")) return [];
  const plain = coverTypstBareUrls(source);
  const ignored = [
    ...ignoredRanges(plain),
    ...Array.from(plain.matchAll(/\$[^$\n]+\$/g), match => ({ from: match.index, to: match.index + match[0].length })),
  ];
  const found = [];
  for (const match of source.matchAll(/#\(/g)) {
    const from = match.index;
    if (escaped(source, from) || isIgnored(from, ignored)) continue;
    const end = balancedGroupEnd(source, from + 1, "(", ")");
    if (end == null) continue;
    const body = source.slice(from + 2, end - 1);
    if (!/[\r\n]/.test(body)) continue;
    let at = /^\s*"(?:[^"\\]|\\.)*"/.exec(body)?.[0].length;
    if (at == null) continue;
    let methods = 0, safe = true;
    while (at < body.length) {
      while (/\s/.test(body[at] || "")) at++;
      if (at === body.length) break;
      if (body[at] !== ".") { safe = false; break; }
      const member = /^\.[A-Za-z_][\w-]*/.exec(body.slice(at));
      if (!member) { safe = false; break; }
      at += member[0].length;
      while (/[ \t\r\n]/.test(body[at] || "")) at++;
      const open = body[at], close = open === "(" ? ")" : open === "[" ? "]" : null;
      if (!close) { safe = false; break; }
      const argumentEnd = balancedGroupEnd(body, at, open, close);
      if (argumentEnd == null || /(?:#(?:let|set|show|import|include)\b|\/\/|\/\*)/.test(body.slice(at + 1, argumentEnd - 1))) {
        safe = false; break;
      }
      at = argumentEnd;
      methods++;
    }
    if (safe && methods > 0) found.push({ from, to: end, raw: true, value: source.slice(from, end) });
  }
  return found;
}

/** Links outside Typst strings, comments, code and scripts, also one of which only `https://` is typed. */
function bareLinks(source) {
  const links = typstLinks(source).filter(({ from }) => !escaped(source, from));
  // A `#` or a slash pair inside a link starts nothing.
  const ignored = links.length ? ignoredRanges(source, codeStrings(source)).filter(range => !links.some(link => link.from < range.from && range.from < link.to)) : [];
  return links.filter(({ from }) => !isIgnored(from, ignored));
}

/** Find plain URLs outside Typst strings, comments, code, and script expressions. */
export const scanTypstBareUrls = source => bareLinks(source).map(({ from, to }) => ({ from, to, value: source.slice(from, to) }))
  .filter(({ value }) => /\/\/./.test(value));

/**
 * Typst source of the same length with its bare links covered, so that nothing in them reads as code, math or a comment.
 * It only tells where things are: what is shown or saved comes from the source.
 */
export function coverTypstBareUrls(source) {
  let text = "", at = 0;
  for (const { from, to } of bareLinks(source)) {
    text += source.slice(at, from) + "x".repeat(to - from);
    at = to;
  }
  return text + source.slice(at);
}

/** Find Typst @key citations with an optional native locator bracket. */
export function scanTypstCitations(source) {
  if (!source.includes("@")) return [];
  const ignored = ignoredRanges(coverTypstBareUrls(source));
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
    const value = source.slice(at, to);
    // An escaped next word ends a reference key without adding visible punctuation.
    if (source[to] === "\\" && /[\p{L}\p{N}_]/u.test(source[to + 1] || "")) to++;
    found.push({ from: at, to, value, key, locator });
    at = to - 1;
  }
  return found;
}

/** Preserve a bounded placement call as an inline native object beside prose. */
export function scanTypstPlaceCalls(source) {
  if (!source.includes("#place")) return [];
  const ignored = ignoredRanges(coverTypstBareUrls(source));
  const found = [];
  for (const match of source.matchAll(/#place\s*\(/g)) {
    const from = match.index;
    if (escaped(source, from) || isIgnored(from, ignored)) continue;
    const end = balancedGroupEnd(source, from + match[0].length - 1, "(", ")");
    if (end == null) continue;
    let to = end;
    if (source[to] === "[") {
      to = balancedGroupEnd(source, to, "[", "]");
      if (to == null) continue;
    }
    found.push({ from, to, raw: true, value: source.slice(from, to) });
  }
  return found;
}
