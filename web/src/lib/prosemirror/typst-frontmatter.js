import { maskTypstMetadataProse } from "./typst-metadata-scan.js";
import { splitTypstArgs } from "./tables.js";
import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";

/** Decode Typst's common quoted-string escapes while retaining every boundary. */
export function decodeTypstString(raw, sourceStart) {
  let value = "", offsets = [0];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "\\" && (raw[i + 1] === "\\" || raw[i + 1] === '"')) {
      value += raw[++i];
    } else {
      if (raw[i] === "\\") return null;
      value += raw[i];
    }
    offsets.push(i + 1);
  }
  return { value, offsets, from: sourceStart, to: sourceStart + raw.length };
}

export function encodeTypstString(value) {
  return String(value).replace(/[\\"]/g, char => `\\${char}`);
}

/** Literal bracket fields retain source boundaries for escaped punctuation. */
export function decodeTypstProse(raw, from) {
  let value = "";
  const offsets = [0];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "\\") {
      if (i + 1 >= raw.length || /[A-Za-z0-9\s]/.test(raw[i + 1])) return null;
      value += raw[++i];
    } else {
      if (/[#\[\]]/.test(raw[i])) return null;
      value += raw[i];
    }
    offsets.push(i + 1);
  }
  return { value, offsets, from, to: from + raw.length };
}
export const encodeTypstProse = value => String(value).replace(/[\\#\[\]$*_`<>/@~]/g, character => "\\" + character);

/** A complete bounded literal only; computed expressions never become prose. */
function literal(source, from, to, kind, scanned) {
  const raw = source.slice(from, to);
  const leading = /^\s*/.exec(raw)[0].length;
  const text = raw.trim();
  const start = from + leading;
  let decoded, encoding;
  if (/^"(?:\\[\\"]|[^"\\\r\n])*"$/.test(text)) {
    decoded = decodeTypstString(text.slice(1, -1), start + 1);
    encoding = "string";
  } else if (text.startsWith("[") && balancedGroupEnd(scanned, start, "[", "]") === start + text.length) {
    const body = text.slice(1, -1);
    // Abstracts retain their established whitespace/markup policy. Newly
    // projected metadata is literal content only, including authored spaces.
    if (kind !== "abstract" && /(?:^|[^\\])(?:\\\\)*[*_$`@~<>]|\/\/|\/\*/.test(body)) return null;
    const value = kind === "abstract" ? body.trim() : body;
    decoded = decodeTypstProse(value, start + 1 + (kind === "abstract" ? body.indexOf(value) : 0));
    encoding = "prose";
  }
  return decoded ? {kind, encoding, ...decoded, fieldFrom:from, fieldTo:to} : null;
}

/** Literal author-facing fields from a single leading template wrapper. */
export function typstFrontmatter(prefix) {
  const source = String(prefix ?? "");
  const scanned = maskTypstMetadataProse(source);
  const header = /^#show\s*:\s*[A-Za-z_][\w.-]*\.with\s*\(/m.exec(source);
  if (!header) return [];
  const open = header.index + header[0].lastIndexOf("(");
  const end = balancedGroupEnd(scanned, open, "(", ")");
  if (end == null) return [];
  const args = splitTypstArgs(scanned, open + 1, end - 1);
  if (!args) return [];
  const results = [];
  const add = (from, to, kind, fieldFrom = from) => { const field = literal(source, from, to, kind, scanned); if (field) results.push({...field, fieldFrom}); };
  for (const arg of args) {
    const raw = source.slice(arg.from, arg.to);
    const field = /^\s*(abstract|affiliation|keywords|index-terms|authors)\s*:\s*/.exec(raw);
    if (!field) continue;
    const kind = ["keywords", "index-terms"].includes(field[1]) ? "keyword" : field[1];
    const start = arg.from + field[0].length;
    const value = source.slice(start, arg.to).trim();
    if (kind === "authors" || kind === "keyword") {
      const close = value.startsWith("(") ? balancedGroupEnd(scanned, start, "(", ")") : null;
      if (close !== start + value.length) continue;
      for (const item of splitTypstArgs(scanned, start + 1, close - 1) || []) {
        if (kind === "keyword") { add(item.from, item.to, kind); continue; }
        const entry = source.slice(item.from, item.to);
        const at = item.from + /^\s*/.exec(entry)[0].length;
        if (source[at] !== "(") { add(item.from, item.to, "author"); continue; }
        const end = balancedGroupEnd(scanned, at, "(", ")");
        if (end == null || source.slice(end, item.to).trim()) continue;
        for (const member of splitTypstArgs(scanned, at + 1, end - 1) || []) {
          const key = /^\s*(name|affiliation)\s*:\s*/.exec(source.slice(member.from, member.to));
          if (key) add(member.from + key[0].length, member.to, key[1] === "name" ? "author" : "affiliation", member.from);
        }
      }
    } else add(start, arg.to, kind, arg.from);
  }
  return results;
}
