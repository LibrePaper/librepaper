import { balancedGroupEnd } from "./inline-scanner.js";

const latexSymbols = new Map([
  ["textellipsis", "…"], ["ldots", "…"], ["dots", "…"], ["copyright", "©"], ["textcopyright", "©"], ["textregistered", "®"],
  ["texttrademark", "™"], ["textdegree", "°"], ["textmu", "µ"], ["textnumero", "№"],
  ["textperiodcentered", "·"], ["textasteriskcentered", "∗"], ["textdagger", "†"],
  ["textdaggerdbl", "‡"], ["textsection", "§"], ["textparagraph", "¶"], ["textbrokenbar", "¦"],
  ["textquotesingle", "'"], ["pounds", "£"], ["textsterling", "£"], ["texteuro", "€"],
  ["textyen", "¥"], ["textdollar", "$"], ["textordfeminine", "ª"], ["textordmasculine", "º"],
  ["textonehalf", "½"], ["textonequarter", "¼"], ["textbraceleft", "{"], ["textbraceright", "}"],
  ["guillemotleft", "«"], ["guillemotright", "»"],
]);

const typstSymbols = new Map([
  ["#sym.dash.en", "–"], ["#sym.dash.em", "—"], ["#sym.dash.fig", "‒"], ["#sym.dash.wave", "〜"],
  ["#sym.quote.l.double", "“"], ["#sym.quote.r.double", "”"], ["#sym.quote.l.single", "‘"], ["#sym.quote.r.single", "’"],
  ["#sym.quote.chevron.l.double", "«"], ["#sym.quote.chevron.r.double", "»"],
  ["#sym.trademark", "™\ufe0e"], ["#sym.trademark.registered", "®\ufe0e"], ["#sym.trademark.service", "℠"],
  ["#sym.section", "§"], ["#sym.dollar", "$"], ["#sym.euro", "€"], ["#sym.currency", "¤"],
  ["#sym.checkmark", "✓"], ["#sym.checkmark.heavy", "✔\ufe0e"], ["#sym.checkmark.light", "🗸"],
  ["#sym.ballot.check", "☑\ufe0e"], ["#sym.ballot.cross", "☒"], ["#sym.ballot", "☐"],
  ["#sym.arrow.r", "→"], ["#sym.arrow.l", "←"], ["#sym.arrow.t", "↑"], ["#sym.arrow.b", "↓"],
]);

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
  for (const match of source.matchAll(math)) {
    if (escaped(source, match.index)) continue;
    addRange(ranges, match.index, match.index + match[0].length);
  }
  for (const match of source.matchAll(/(?:https?:\/\/|www\.)[^\s<>{}\[\]]+/gi)) addRange(ranges, match.index, match.index + match[0].length);
  if (format === "latex") {
    for (const match of source.matchAll(/\\verb\*?([^\s])([\s\S]*?)\1/g)) addRange(ranges, match.index, match.index + match[0].length);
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
    const command = /\\([A-Za-z@]+)/g;
    for (const match of source.matchAll(command)) {
      const at = match.index;
      if (inRanges(ranges, at) || escaped(source, at)) continue;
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

  const pattern = /#sym(?:\.[A-Za-z_][\w-]*)+/g;
  for (const match of source.matchAll(pattern)) {
    if (inRanges(ranges, match.index) || escaped(source, match.index)) continue;
    const raw = match[0];
    const value = typstSymbols.get(raw);
    const next = source[match.index + raw.length] || "";
    const chained = next === "." && /[A-Za-z_]/.test(source[match.index + raw.length + 1] || "");
    if (value == null || /[\w(]/.test(next) || chained) continue;
    matches.push({ from: match.index, to: match.index + raw.length, raw, value });
  }
  return matches.sort((a, b) => a.from - b.from || b.to - a.to);
}
