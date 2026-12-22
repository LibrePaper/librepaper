import { encodeYamlEdit, yamlLiteral } from "./yaml.js";
import { escapeAt } from "../../prosemirror-shared/escapes.js";

const prefixes = new Map([["mermaid", "%%|"], ["dot", "//|"], ["ojs", "//|"]]);
// Only escapes that captionEscape decodes are allowed; other values stay protected.
const quoted = /"(?:[^"\\]|\\"|\\\\(?:\\\\|[!#-/:-@[\]-`{-~]))*"|'(?:[^'\\]|''|\\[^'])*'/.source;
// One space after the prefix: a deeper key belongs to another option's value.
const captionOption = new RegExp(`^ (?:fig-cap|tbl-cap|lst-cap|code-summary): +(?:${quoted}) *$`);
const inlineList = new RegExp(`^ (?:fig|tbl)-subcap: +\\[ *(?:${quoted})(?: *, *(?:${quoted}))* *\\] *$`);
const quotes = { double: '"', single: "'" };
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
  return [...captions, ...cellValueLines(source, lines, prefix, from)].sort((a, b) => a.from - b.from);
}

/** Whether every escape in a caption can be decoded, and no Markdown can reach another line of a block scalar. */
function captionText(source, { from, to, style }) {
  if (style in quotes) return new RegExp(`^(?:${quoted})$`).test(source.slice(from - 1, to + 1));
  const bare = source.slice(from, to).replace(/\\[!#-/:-@[-`{-~]/g, "");
  return !(style === "block" ? /[\\*_`$[{^~]|<[A-Za-z!/]/ : /\\/).test(bare);
}
// Literal fig-alt, caption and subcaption values over several lines, and inline lists of quoted
// subcaptions. All ranges refer to the original cell. `scalar` marks a value that holds Markdown.
function cellValueLines(source, lines, prefix, from) {
  const rows = []; let offset = from;
  for (const raw of lines) { rows.push({ from: offset + prefix.length, text: raw.replace(/\r$/, "").slice(prefix.length), prefixed: raw.startsWith(prefix) }); offset += raw.length + 1; }
  const result = [];
  for (let index = 1; index < rows.length && rows[index].prefixed; index++) {
    const { from: at, text } = rows[index];
    if (inlineList.test(text) && !unsafe.test(text)) for (const item of text.matchAll(new RegExp(quoted, "g"))) {
      const scalar = { from: at + item.index + 1, to: at + item.index + item[0].length - 1, style: item[0][0] === '"' ? "double" : "single" };
      result.push({ from: scalar.from, to: scalar.to, quote: item[0][0], scalar });
    }
    const display = /^ (?:lst-cap|code-summary): +/.exec(text);
    if (display && !captionOption.test(text)) {
      const value = yamlLiteral(source, at + display[0].length - 1, at + text.length);
      if (value && captionText(source, value.yaml)) result.push({ from: value.yaml.from, to: value.yaml.to,
        quote: quotes[value.yaml.style] ?? "", scalar: value.yaml });
    }
    const header = /^ (?:(fig-alt)|(?:fig|tbl)-(sub)?cap|lst-cap|code-summary): *(?:([|>][-+]?) *(?:#.*)?)?$/.exec(text);
    if (!header || header[2] && header[3] || /^ (?:lst-cap|code-summary):/.test(text) && !header[3]) continue;
    const found = [], alt = Boolean(header[1]), block = Boolean(header[3]); let valid = true;
    while (index + 1 < rows.length && rows[index + 1].prefixed && /^ {3}/.test(rows[index + 1].text)) {
      const row = rows[++index];
      const lead = (block ? /^ {3}(?=\S)/ : alt ? /^(?: {3}- | {5})(?=\S)/ : /^ {3}- /).exec(row.text);
      if (!lead) { valid = false; continue; }
      const start = row.from + lead[0].length, end = row.from + row.text.length;
      const value = yamlLiteral(source, block ? start : start - 1, end, block ? "block" : null);
      if (!value || !alt && !captionText(source, value.yaml)) { valid = false; continue; }
      if (!alt) {
        found.push({ from: value.yaml.from, to: value.yaml.to, quote: quotes[value.yaml.style] ?? "", scalar: value.yaml });
        continue;
      }
      // A plain list line can continue onto the next line. Quoting just one
      // line would change that structure, so unsafe replacements are refused.
      if (!block && value.yaml.style === "plain") value.yaml.noQuote = true;
      if (!block && value.yaml.style !== "plain" && /^ {5}/.test(rows[index + 1]?.text || "")) valid = false;
      found.push({ from: value.yaml.from, to: value.yaml.to, ...value });
    }
    // After a blank or oddly indented line, a caption could still continue.
    if (!alt && rows[index + 1]?.prefixed && !/^ \S/.test(rows[index + 1].text)) valid = false;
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

/** Add YAML quoting to an edit that already carries its Markdown escapes. `quote` is a quote character or a scalar of cellValueLines. */
export function encodeCaptionEdit(quote, encoded, source) {
  if (quote?.style === "html-attribute") return unsafe.test(encoded.insert) || encoded.insert.includes(quote.quote) || /[<>&]/.test(encoded.insert) ? null : encoded;
  if (typeof quote === "object") {
    // Bare script markers would protect a block scalar, see captionText.
    const insert = quote.style === "block" ? encoded.insert.replace(/[\^~]/g, "\\$&") : encoded.insert;
    return encodeYamlEdit(source, { yaml: quote }, encoded.from, encoded.to, insert);
  }
  if (unsafe.test(encoded.insert)) return null;
  const insert = quote === "'" ? encoded.insert.replaceAll("'", "''") : encoded.insert.replace(/[\\"]/g, "\\$&");
  return { ...encoded, insert, caret: encoded.from + insert.length };
}
