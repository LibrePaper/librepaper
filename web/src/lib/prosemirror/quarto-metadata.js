// Deliberately bounded scanner for literal Quarto front-matter prose. Each
// editable value has one contiguous source span; comments and complex YAML
// values are left untouched.
import { parseYamlBlockScalar, replaceYamlBlockScalar } from "./metadata-title.js";

export function quartoMetadata(source, { includeAuthor = false } = {}) {
  const front = /^---[ \t]*\r?\n[\s\S]*?^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m.exec(source);
  if (!front || front.index !== 0) return [];
  const lines = front[0].match(/[^\n]*\n|[^\n]+$/g) || [];
  const fields = [];
  let offset = lines[0]?.length || 0;
  for (let i = 1; i < lines.length - 1; i++) {
    const line = lines[i].replace(/\r?\n$/, "");
    const key = (includeAuthor ? /^(subtitle|date|abstract|keywords|author)[ \t]*:[ \t]*/ : /^(subtitle|date|abstract|keywords)[ \t]*:[ \t]*/).exec(line);
    if (!key) { offset += lines[i].length; continue; }
    const kind = key[1], rest = line.slice(key[0].length);
    const block = kind === "subtitle" && /^([>|])[+-]?[ \t]*$/.exec(rest);
    if (block) {
      const parsed = parseYamlBlockScalar(lines, i, offset, block[1]);
      if (parsed) {
        fields.push({ ...parsed, kind, style: block[1] });
        offset = parsed.fieldTo;
        i = parsed.endIndex - 1;
        continue;
      }
      offset += lines[i].length;
      continue;
    }
    if (kind === "abstract" && /^\|[+-]?[ \t]*(?:#.*)?$/.test(rest)) {
      offset += lines[i].length;
      for (let j = i + 1; j < lines.length - 1 && /^ {2,}\S/.test(lines[j]); j++, i++) {
        const content = lines[j].replace(/\r?\n$/, "");
        const indent = /^ */.exec(content)[0].length;
        const value = content.slice(indent);
        if (/^(?:---|\.\.\.)/.test(value)) break;
        fields.push({ kind, value, from: offset + indent, to: offset + indent + value.length, fieldFrom: offset, fieldTo: offset + lines[j].length, line: offset, indent });
        offset += lines[j].length;
      }
      continue;
    }
    if (kind === "keywords" && rest === "") {
      offset += lines[i].length;
      for (let j = i + 1; j < lines.length - 1; j++) {
        const item = /^( *)(-)[ \t]+(.+?)[ \t]*\r?\n?$/.exec(lines[j]);
        if (!item || item[1].length < 1) break;
        const value = item[3];
        if (/[#'"`]/.test(value) || /^[!&*|>{}\[\],?]/.test(value)) break;
        const from = offset + item[1].length + 1 + lines[j].slice(item[1].length + 1).indexOf(value);
        fields.push({ kind, value, from, to: from + value.length, fieldFrom: offset, fieldTo: offset + lines[j].length, line: offset, indent: item[1].length });
        offset += lines[j].length;
        i = j;
      }
      continue;
    }
    const valueStart = offset + key[0].length;
    if (!rest || (!/^['"]/.test(rest) && /(?:^|[ \t])#/.test(rest)) || /^[|>{}\[\]&*!]/.test(rest) || /:(?:[ \t]|$)/.test(rest)) {
      offset += lines[i].length;
      continue;
    }
    let value = rest, from = valueStart, to = valueStart + rest.length, quote = "";
    if (rest[0] === "'" || rest[0] === '"') {
      quote = rest[0];
      if (rest.includes("\\")) { offset += lines[i].length; continue; }
      const end = rest.indexOf(quote, 1);
      if (end < 1 || !/^[ \t]*(?:#.*)?$/.test(rest.slice(end + 1))) { offset += lines[i].length; continue; }
      value = rest.slice(1, end); from++; to = from + value.length;
    }
    fields.push({ kind, value, from, to, fieldFrom: offset, fieldTo: offset + lines[i].length, quote, line: offset });
    offset += lines[i].length;
  }
  return fields;
}

export function markdownMetadataFields(source) {
  return quartoMetadata(source, { includeAuthor: true }).filter(field => field.kind === "subtitle" || field.kind === "author");
}

function yamlScalar(value, originalQuote = "", kind = "") {
  if (/[\r\n]/.test(value)) return null;
  if (originalQuote === "'") return value.replace(/'/g, "''");
  if (originalQuote === '"') return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  if (kind === "date" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return /^[\s]|[\s]$|[:#\[\]{}&,*!|>'"%@`]|^(?:null|true|false|[-?])/i.test(value)
    ? `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
    : value;
}

export function replaceQuartoMetadata(source, field, value) {
  // Escaped YAML quotes and backslashes are intentionally outside this
  // scanner's decoded subset. Decline edits that would create a spelling the
  // scanner cannot read back as the same visible value.
  if (field.style === "|" || field.style === ">") return replaceYamlBlockScalar(source, field, value);
  if (/[\\"]/.test(value) || (field.quote === "'" && value.includes("'"))) return null;
  let encoded;
  if (field.kind === "abstract" && field.indent) {
    if (/[\r\n]/.test(value)) return null;
    encoded = value;
  } else encoded = yamlScalar(value, field.quote, field.kind);
  if (encoded == null) return null;
  return source.slice(0, field.from) + encoded + source.slice(field.to);
}
