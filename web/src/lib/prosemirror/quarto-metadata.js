// Deliberately bounded scanner for literal Quarto front-matter prose. Each
// editable value has one contiguous source span; comments and complex YAML
// values are left untouched.
import { parseYamlBlockScalar, replaceYamlBlockScalar } from "./metadata-title.js";
import { encodeNestedMetadata, nestedMetadataFields } from "./quarto-metadata-nested.js";

const authorNameKinds = new Map([
  ["name", "author-name"], ["given", "author-given"], ["family", "author-family"],
  ["dropping-particle", "author-dropping-particle"], ["email", "author-email"], ["orcid", "author-orcid"],
]);
const affiliationKinds = new Map([
  ["name", "author-affiliation-name"],
  ["department", "author-affiliation-department"], ["address", "author-affiliation-address"],
  ["city", "author-affiliation-city"], ["state", "author-affiliation-state"],
  ["postal-code", "author-affiliation-postal-code"], ["country", "author-affiliation-country"],
]);

function yamlInlineValue(rest, valueStart) {
  if (!rest || /^[|>{}\[\]&*!]/.test(rest) || /\\/.test(rest)) return null;
  if (rest[0] === "'" || rest[0] === '"') {
    const quote = rest[0], end = rest.indexOf(quote, 1);
    if (end < 1 || !/^[ \t]*(?:#.*)?$/.test(rest.slice(end + 1))) return null;
    return { value: rest.slice(1, end), from: valueStart + 1, to: valueStart + end, quote };
  }
  if (/(?:^|[ \t])#/.test(rest) || /:(?:[ \t]|$)/.test(rest)) return null;
  const value = rest.replace(/[ \t]+$/, "");
  if (!value) return null;
  return { value, from: valueStart, to: valueStart + value.length, quote: "" };
}

function authorPlainScalar(value) {
  return Boolean(value) && !/[\r\n]/.test(value) && !/^[\s]|[\s]$|^(?:[-?:](?:[\s]|$)|[,\[\]{}#&*!|>'"%@`])|(?:^|[\s])#|:(?:[\s]|$)|^(?:null|true|false|[-?])/i.test(value);
}

function authorMapFields(lines, headerIndex, headerOffset) {
  const fields = [], stack = [];
  let offset = headerOffset + lines[headerIndex].length, endIndex = headerIndex + 1;
  for (let i = headerIndex + 1; i < lines.length - 1; i++) {
    const raw = lines[i].replace(/\r?\n$/, "");
    if (!raw.trim()) { offset += lines[i].length; endIndex = i + 1; continue; }
    if (/^(?:---|\.\.\.)[ \t]*$/.test(raw)) break;
    if (!/^\s/.test(raw)) break;
    const entry = /^( *)(-\s+)?([A-Za-z_][\w-]*)[ \t]*:[ \t]*(.*)$/.exec(raw);
    if (!entry) { offset += lines[i].length; endIndex = i + 1; continue; }
    const indent = entry[1].length + (entry[2]?.length || 0);
    const isListItem = Boolean(entry[2]), key = entry[3], rest = entry[4];
    while (stack.length && stack.at(-1).indent >= indent) stack.pop();
    const path = [...stack.map(item => item.key), key];
    if (!rest || /^[|>]/.test(rest)) {
      stack.push({ indent, key: rest ? null : key });
      offset += lines[i].length;
      endIndex = i + 1;
      continue;
    }
    let kind = null;
    if (path.length === 1 && ["name", "email", "orcid"].includes(key)) kind = authorNameKinds.get(key);
    else if (path.length === 2 && path[0] === "name" && ["given", "family", "dropping-particle"].includes(key)) kind = authorNameKinds.get(key);
    else if (path.length === 2 && path[0] === "affiliations") kind = affiliationKinds.get(key) || null;
    const valueColumn = raw.indexOf(":", entry[1].length + (entry[2]?.length || 0)) + 1;
    const whitespace = /^[ \t]*/.exec(raw.slice(valueColumn))[0].length;
    const parsed = kind && yamlInlineValue(rest, offset + valueColumn + whitespace);
    if (parsed) fields.push({ ...parsed, kind, fieldFrom: offset, fieldTo: offset + lines[i].length, line: offset, indent, ...(isListItem ? { listItem: true } : {}) });
    offset += lines[i].length;
    endIndex = i + 1;
  }
  return { fields, endIndex, fieldTo: offset };
}

export function quartoMetadata(source, { includeAuthor = true } = {}) {
  const front = /^---[ \t]*\r?\n[\s\S]*?^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m.exec(source);
  if (!front || front.index !== 0) return [];
  const lines = front[0].match(/[^\n]*\n|[^\n]+$/g) || [];
  const fields = [];
  let offset = lines[0]?.length || 0;
  for (let i = 1; i < lines.length - 1; i++) {
    const line = lines[i].replace(/\r?\n$/, "");
    const key = (includeAuthor ? /^(subtitle|date|abstract|keywords|doi|funding|author)[ \t]*:[ \t]*/ : /^(subtitle|date|abstract|keywords|doi|funding)[ \t]*:[ \t]*/).exec(line);
    if (!key) {
      fields.push(...nestedMetadataFields(lines, i, offset));
      offset += lines[i].length;
      continue;
    }
    const kind = key[1], rest = line.slice(key[0].length);
    if (includeAuthor && kind === "author" && rest === "") {
      const parsed = authorMapFields(lines, i, offset);
      fields.push(...parsed.fields);
      offset = parsed.fieldTo;
      i = parsed.endIndex - 1;
      continue;
    }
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
  if (!field.nested && (/[\\"]/.test(value) || (field.quote === "'" && value.includes("'")))) return null;
  let encoded;
  if (field.nested) encoded = encodeNestedMetadata(field, value);
  else if (field.kind === "abstract" && field.indent) {
    if (/[\r\n]/.test(value)) return null;
    encoded = value;
  } else if (field.kind?.startsWith("author-") && !field.quote && authorPlainScalar(value)) encoded = value;
  else encoded = yamlScalar(value, field.quote, field.kind);
  if (encoded == null) return null;
  return source.slice(0, field.from) + encoded + source.slice(field.to);
}
