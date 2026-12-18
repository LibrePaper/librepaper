import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";

const inside = (ranges, at) => ranges.some(([from, to]) => from <= at && at < to);

/** Native Typst punctuation and Unicode escape spellings rendered as symbols. */
export function scanTypstMarkup(source, blocked = []) {
  if (!/(?:--|-\?|\.\.\.|~|\\u\{)/.test(source)) return [];
  const out = [];
  const functions = [];
  for (let at = 0; at < source.length; at++) {
    if (source[at] !== "#" || !/[A-Za-z_]/.test(source[at + 1] || "") || inside(blocked, at)) continue;
    let end = at + 1; while (/[\w-]/.test(source[end] || "")) end++;
    while (/[ \t]/.test(source[end] || "")) end++;
    if (source[end] === "(") end = balancedGroupEnd(source, end, "(", ")") ?? end;
    while (/[ \t]/.test(source[end] || "")) end++;
    if (source[end] === "[") end = balancedGroupEnd(source, end, "[", "]") ?? end;
    if (end > at + 1) functions.push([at, end]);
  }
  blocked = [...blocked, ...functions];
  for (let at = 0; at < source.length;) {
    if (inside(blocked, at)) { at++; continue; }
    if (source[at] === "\\" && source[at + 1] !== "u") { at += 2; continue; }
    if (source.startsWith("\\u{", at)) {
      const end = source.indexOf("}", at + 3);
      const hex = end < 0 ? "" : source.slice(at + 3, end);
      if (/^[0-9a-fA-F]{1,6}$/.test(hex)) {
        const value = Number.parseInt(hex, 16);
        if (value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff)) {
          out.push({ from: at, to: end + 1, raw: source.slice(at, end + 1), value: String.fromCodePoint(value) });
          at = end + 1; continue;
        }
      }
    }
    if (source[at] === "\\" && source[at + 1] === "u") { at += 2; continue; }
    if (source.startsWith("...", at)) { out.push({ from: at, to: at + 3, raw: "...", value: "…" }); at += 3; continue; }
    if (source.startsWith("-?", at)) { out.push({ from: at, to: at + 2, raw: "-?", value: "\u00ad" }); at += 2; continue; }
    if (source[at] === "-") {
      let end = at + 1; while (source[end] === "-") end++;
      const count = end - at;
      if (count === 2 || count === 3) out.push({ from: at, to: end, raw: source.slice(at, end), value: count === 2 ? "–" : "—" });
      at = end; continue;
    }
    if (source[at] === "~") out.push({ from: at, to: at + 1, raw: "~", value: "\u00a0" });
    at++;
  }
  return out;
}
