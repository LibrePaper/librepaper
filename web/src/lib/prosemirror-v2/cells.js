import { yamlLiteral } from "./yaml.js";
import { escapeAt } from "./escapes.js";

const prefixes = new Map([["mermaid", "%%|"], ["dot", "//|"], ["ojs", "//|"]]);
// One space after the prefix: a deeper key belongs to another option's value.
// Only escapes that captionEscape decodes are allowed; other values stay protected.
const captionOption = /^ (?:fig-cap|tbl-cap): +(?:"(?:[^"\\]|\\"|\\\\(?:\\\\|[!#-/:-@[\]-`{-~]))*"|'(?:[^'\\]|''|\\[^'])*') *$/;
const unsafe = /[\x00-\x1f\x7f-\x9f\u2028\u2029\ufeff]/;

/** Ranges inside the quotes of literal captions in one closed Quarto cell. */
export function cellCaptions(source, from, to) {
  const lines = source.slice(from, to).split("\n");
  const open = /^( {0,3})`{3,}[ \t]*\{([A-Za-z][\w-]*)(?:[\s,][^{}]*)?\}[ \t]*\r?$/.exec(lines[0]);
  if (!open) return [];
  const prefix = open[1] + (prefixes.get(open[2]) ?? "#|"), captions = [];
  let at = from + lines[0].length + 1;
  for (const raw of lines.slice(1)) {
    if (!raw.startsWith(prefix)) break;
    const line = raw.replace(/\r$/, ""), option = line.slice(prefix.length);
    if (captionOption.test(option) && !unsafe.test(option)) {
      const quote = line.trimEnd().at(-1);
      captions.push({ from: at + line.indexOf(quote) + 1, to: at + line.trimEnd().length - 1, quote });
    }
    at += raw.length + 1;
  }
  return [...captions, ...cellAltLines(source, lines, prefix, from)].sort((a, b) => a.from - b.from);
}

// Literal fig-alt block/list lines. All ranges refer to the original cell.
function cellAltLines(source, lines, prefix, from) {
  const rows = []; let offset = from;
  for (const raw of lines) { rows.push({ from: offset + prefix.length, text: raw.replace(/\r$/, "").slice(prefix.length), prefixed: raw.startsWith(prefix) }); offset += raw.length + 1; }
  const result = [];
  for (let index = 1; index < rows.length && rows[index].prefixed; index++) {
    const header = /^ fig-alt: *(?:([|>][-+]?) *(?:#.*)?)?$/.exec(rows[index].text);
    if (!header) continue;
    const found = []; let valid = true;
    while (index + 1 < rows.length && rows[index + 1].prefixed && /^ {3}/.test(rows[index + 1].text)) {
      const row = rows[++index], block = Boolean(header[1]);
      const lead = block ? /^ {3}(?=\S)/.exec(row.text) : /^(?: {3}- | {5})(?=\S)/.exec(row.text);
      if (!lead) { valid = false; continue; }
      const start = row.from + lead[0].length, end = row.from + row.text.length;
      const value = yamlLiteral(source, block ? start : start - 1, end, block ? "block" : null);
      if (!value) { valid = false; continue; }
      // A plain list line can continue onto the next line. Quoting just one
      // line would change that structure, so unsafe replacements are refused.
      if (!block && value.yaml.style === "plain") value.yaml.noQuote = true;
      if (!block && value.yaml.style !== "plain" && /^ {5}/.test(rows[index + 1]?.text || "")) valid = false;
      found.push({ from: value.yaml.from, to: value.yaml.to, ...value });
    }
    if (valid) result.push(...found);
  }
  return result;
}

/** One escape inside a recognized caption: YAML quoting around Markdown escapes. */
export function captionEscape(source, at, quote) {
  if (quote === "'") return source.startsWith("''", at) ? { to: at + 2, value: "'" } : escapeAt(source, at, "quarto");
  if (source[at] !== "\\") return null;
  if (source[at + 1] === '"') return { to: at + 2, value: '"' };
  return source[at + 2] === "\\" ? { to: at + 4, value: "\\" } : { to: at + 3, value: source[at + 2] };
}

/** Add YAML quoting to an edit that already carries its Markdown escapes. */
export function encodeCaptionEdit(quote, encoded) {
  if (unsafe.test(encoded.insert)) return null;
  const insert = quote === "'" ? encoded.insert.replaceAll("'", "''") : encoded.insert.replace(/[\\"]/g, "\\$&");
  return { ...encoded, insert, caret: encoded.from + insert.length };
}
