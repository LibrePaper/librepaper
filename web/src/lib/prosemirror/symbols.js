import { scanTypstMarkup } from "./typst-markup.js";
import { balancedGroupEnd, coverTypstLinks } from "../prosemirror-shared/inline-scanner.js";
import { typstSymbols } from "./typst-symbols.js";

const latexSymbols = new Map([
  ["textellipsis", "…"], ["ldots", "…"], ["dots", "…"], ["copyright", "©"], ["textcopyright", "©"], ["textregistered", "®"],
  ["texttrademark", "™"], ["textdegree", "°"], ["textmu", "µ"], ["textnumero", "№"],
  ["textperiodcentered", "·"], ["textasteriskcentered", "∗"], ["textdagger", "†"],
  ["textdaggerdbl", "‡"], ["textsection", "§"], ["textparagraph", "¶"], ["textbrokenbar", "¦"],
  ["textquotesingle", "'"], ["pounds", "£"], ["textsterling", "£"], ["texteuro", "€"],
  ["textyen", "¥"], ["textdollar", "$"], ["textordfeminine", "ª"], ["textordmasculine", "º"],
  ["textonehalf", "½"], ["textonequarter", "¼"], ["textbraceleft", "{"], ["textbraceright", "}"],
  ["guillemotleft", "«"], ["guillemotright", "»"],
  ["aa", "å"], ["AA", "Å"], ["l", "ł"], ["L", "Ł"], ["i", "ı"], ["j", "ȷ"],
]);

const accentMarks = new Map([["'", "\u0301"], ["`", "\u0300"], ["^", "\u0302"], ['"', "\u0308"], ["~", "\u0303"], ["v", "\u030c"], ["c", "\u0327"], ["=", "\u0304"], [".", "\u0307"], ["u", "\u0306"]]);
const compose = (base, mark) => {
  const combined = (base + mark).normalize("NFC");
  return combined.length === 1 ? combined : null;
};

function addRange(ranges, start, end) {
  if (Number.isInteger(start) && Number.isInteger(end) && start < end) ranges.push([start, end]);
}
function escaped(source, index) {
  let slashes = 0;
  for (let at = index - 1; at >= 0 && source[at] === "\\"; at--) slashes++;
  return slashes % 2 === 1;
}
function protectedRanges(source, format) {
  const ranges = [];
  const math = format === "latex" ? /\${1,2}[\s\S]*?\${1,2}|\\\([\s\S]*?\\\)/g : /\$[^$\n]+\$/g;
  for (const match of (format === "typst" ? coverTypstLinks(source) : source).matchAll(math)) {
    if (escaped(source, match.index)) continue;
    addRange(ranges, match.index, match.index + match[0].length);
  }
  for (const match of source.matchAll(/(?:https?:\/\/|www\.)[^\s<>{}\[\]]+/gi)) addRange(ranges, match.index, match.index + match[0].length);
  if (format === "latex") {
    for (const match of source.matchAll(/\\verb\*?([^\s])([\s\S]*?)\1/g)) addRange(ranges, match.index, match.index + match[0].length);
    // In \foo{\AA} the braces delimit an argument, not a standalone glyph.
    for (const match of source.matchAll(/\\[A-Za-z@]+\*?[ \t]*\{\\(?:aa|AA|l|L)\}/g)) {
      if (!escaped(source, match.index)) addRange(ranges, match.index, match.index + match[0].length);
    }
    for (const match of source.matchAll(/\\(?:url|href)\*?/g)) {
      let at = match.index + match[0].length;
      while (/[ \t]/.test(source[at] || "")) at++;
      if (source[at] === "[") { const end = balancedGroupEnd(source, at, "[", "]"); if (end != null) at = end; }
      while (/[ \t]/.test(source[at] || "")) at++;
      if (source[at] === "{") { const end = balancedGroupEnd(source, at, "{", "}"); if (end != null) addRange(ranges, at, end); }
    }
  } else {
    for (let at = 0; at < source.length;) {
      if (source[at] !== "`") { at++; continue; }
      let size = 1;
      while (source[at + size] === "`") size++;
      const delimiter = "`".repeat(size), end = source.indexOf(delimiter, at + size);
      if (end < 0) { at += size; continue; }
      addRange(ranges, at, end + size);
      at = end + size;
    }
  }
  return ranges;
}

const inRanges = (ranges, at) => ranges.some(([from, to]) => from <= at && at < to);

/** Scan native text spellings that safely render as one visible symbol atom. */
export function scanSymbols(source, format) {
  if (format !== "latex" && format !== "typst") return [];
  const ranges = protectedRanges(source, format), matches = [];
  if (format === "latex") {
    const groupedRanges = [];
    for (const match of source.matchAll(/\{\\(aa|AA|l|L)\}/g)) {
      const at = match.index;
      if (inRanges(ranges, at) || escaped(source, at)) continue;
      matches.push({ from: at, to: at + match[0].length, raw: match[0], value: latexSymbols.get(match[1]) });
      addRange(groupedRanges, at, at + match[0].length);
    }
    // Punctuation accents may take one braced or unbraced letter. The c/v/u
    // accent commands are braced-only to avoid splitting ordinary commands.
    /** @type {Array<[RegExp, (match: RegExpMatchArray) => string[]]>} */
    const accents = [
      [/\\(['`"^~.=])(?:\{([A-Za-z])\}|([A-Za-z]))/g, match => [match[2] || match[3], match[1]]],
      [/\\(['`"^~.=])\{\\([ij])\}/g, match => [match[2], match[1]]],
      [/\\([vcu])\{([A-Za-z])\}/g, match => [match[2], match[1]]],
    ];
    const accentRanges = [];
    for (const [pattern, parts] of accents) for (const match of source.matchAll(pattern)) {
      const at = match.index;
      if (inRanges(ranges, at) || inRanges(groupedRanges, at) || escaped(source, at)) continue;
      const [base, markName] = parts(match), value = compose(base, accentMarks.get(markName));
      if (value) {
        matches.push({ from: at, to: at + match[0].length, raw: match[0], value });
        addRange(accentRanges, at, at + match[0].length);
      }
    }
    for (const match of source.matchAll(/\\(?: |,|:|;)/g)) {
      if (inRanges(ranges, match.index) || inRanges(groupedRanges, match.index) || escaped(source, match.index)) continue;
      const value = ({ " ": " ", ",": "\u2009", ":": "\u205f", ";": "\u2005" })[match[0][1]];
      matches.push({ from: match.index, to: match.index + 2, raw: match[0], value });
    }
    const command = /\\([A-Za-z@]+)/g;
    for (const match of source.matchAll(command)) {
      const at = match.index;
      if (inRanges(ranges, at) || inRanges(groupedRanges, at) || inRanges(accentRanges, at) || escaped(source, at)) continue;
      const value = latexSymbols.get(match[1]);
      if (!value) continue;
      let end = at + match[0].length;
      if (source.startsWith("{}", end)) end += 2;
      matches.push({ from: at, to: end, raw: source.slice(at, end), value });
    }
    for (let at = 0; at < source.length;) {
      if (inRanges(ranges, at) || source[at] !== "-" || escaped(source, at)) { at++; continue; }
      let end = at + 1;
      while (source[end] === "-") end++;
      const size = end - at;
      const value = size === 2 ? "–" : size === 3 ? "—" : null;
      if (value) matches.push({ from: at, to: end, raw: source.slice(at, end), value });
      at = end;
    }
    for (let at = 0; at < source.length; at++) {
      if (source[at] !== "~" || escaped(source, at) || inRanges(ranges, at)) continue;
      matches.push({ from: at, to: at + 1, raw: "~", value: "\u00a0" });
    }
    for (const [raw, value] of [["``", "“"], ["''", "”"]]) {
      for (let at = source.indexOf(raw); at >= 0; at = source.indexOf(raw, at + raw.length)) {
        if (!escaped(source, at) && !inRanges(ranges, at)) matches.push({ from: at, to: at + raw.length, raw, value });
      }
    }
    return matches.sort((a, b) => a.from - b.from || b.to - a.to);
  }

  const pattern = /#(?:sym|emoji)(?:\.[A-Za-z_][\w-]*)+/g;
  for (const match of source.matchAll(pattern)) {
    if (inRanges(ranges, match.index) || escaped(source, match.index)) continue;
    const raw = match[0];
    const value = typstSymbols.get(raw === "#emoji.face" ? "#emoji.face.grin" : raw);
    const end = match.index + raw.length;
    const suffix = source.slice(end);
    if (value == null || /^(?:[\p{ID_Continue}(\[\-]|\.[\p{ID_Start}_])/u.test(suffix)) continue;
    const to = end + (source[end] === ";" ? 1 : 0);
    matches.push({ from: match.index, to, raw: source.slice(match.index, to), value });
  }
  matches.push(...scanTypstMarkup(source, ranges));
  return matches.sort((a, b) => a.from - b.from || b.to - a.to);
}
