
import { encodeNestedMetadata } from "./quarto-metadata-nested.js";
import { tableCaptionFields } from "./quarto-table-caption.js";

function quotedValue(source, valueStart) {
  const quote = source[valueStart];
  if (quote !== "'" && quote !== '"') return null;
  const end = source.indexOf(quote, valueStart + 1);
  if (end < 0) return null;
  const value = source.slice(valueStart + 1, end);
  if (/[\\\r\n]/.test(value)) return null;
  return { from: valueStart + 1, to: end, value, quote, end };
}

function parseOptionLine(line, lineOffset) {
  const key = /^[ \t]*#\|[ \t]+(fig-cap|tbl-cap|lst-cap):/.exec(line);
  if (!key) return null;
  const colon = key[0].lastIndexOf(":");
  let valueStart = colon + 1;
  while (/[ \t]/.test(line[valueStart] || "")) valueStart++;
  const value = quotedValue(line, valueStart);
  if (!value || !/^[ \t]*$/.test(line.slice(value.end + 1))) return { key: key[1], value: null };
  return { key: key[1], value: { ...value, from: lineOffset + value.from, to: lineOffset + value.to } };
}

function parseListingHeader(line, lineOffset) {
  const found = [];
  const keyPattern = /(?:^|[\s,])lst-cap\s*=/g;
  for (const key of line.matchAll(keyPattern)) {
    let valueStart = key.index + key[0].length;
    while (/[ \t]/.test(line[valueStart] || "")) valueStart++;
    const value = quotedValue(line, valueStart);
    if (!value || !/^[ \t,}]/.test(line.slice(value.end + 1))) {
      found.push({ key: "lst-cap", value: null });
      continue;
    }
    found.push({ key: "lst-cap", value: { ...value, from: lineOffset + value.from, to: lineOffset + value.to } });
  }
  return found;
}

const editableOptionKeys = new Set(["fig-alt", "tbl-cap", "fig-cap", "lst-cap", "fig-subcap", "tbl-subcap", "code-summary", "filename", "title"]);
const prefixes = ["#|", "//|", "%%|"];
const rawLines = source => {
  const out = [];
  let from = 0;
  while (from < source.length) {
    const newline = source.indexOf("\n", from);
    const to = newline < 0 ? source.length : newline + 1;
    out.push({ from, to, value: source.slice(from, to).replace(/\r?\n$/, "") });
    from = to;
  }
  return out;
};

function quotedItems(line, offset, prefix) {
  let at = prefix.length;
  const items = [];
  while (at < line.length) {
    while (/[ \t,]/.test(line[at] || "")) at++;
    if (line[at] === "]") return /^[ \t]*$/.test(line.slice(at + 1)) ? items : null;
    const value = quotedValue(line, at);
    if (!value) return null;
    items.push({ ...value, from: offset + value.from, to: offset + value.to });
    at = value.end + 1;
    while (/[ \t]/.test(line[at] || "")) at++;
    if (line[at] !== "," && line[at] !== "]") return null;
  }
  return null;
}

function parseOptionPrefix(line) {
  for (const prefix of prefixes) {
    const match = new RegExp(`^([ \\t]*${prefix.replace(/[|]/g, "\\|")}[ \\t])([A-Za-z][\\w-]*)[ \\t]*:[ \\t]*(.*)$`).exec(line);
    if (match) return { prefix, key: match[2], value: match[3], valueStart: match[1].length + match[2].length + (line.slice(match[1].length + match[2].length).match(/^[ \t]*:[ \t]*/)?.[0].length || 0) };
  }
  return null;
}

/** Find bounded visible Quarto option text, leaving executable code and option syntax opaque. */
export function quartoVisibleTextFields(raw) {
  if (typeof raw !== "string") return [];
  const rows = rawLines(raw);
  const fields = [];
  const keyCounts = new Map();
  for (const match of (rows[0]?.value || "").matchAll(/(?:^|[, \t])(fig\.cap|lst-cap)\s*=/g)) {
    const key = match[1].replace(".", "-");
    keyCounts.set(key, (keyCounts.get(key) || 0) + 1);
  }
  for (const row of rows.slice(1)) {
    if (!/^[ \t]*(?:#\||\/\/\||%%\|)/.test(row.value)) break;
    const option = parseOptionPrefix(row.value);
    if (option) keyCounts.set(option.key, (keyCounts.get(option.key) || 0) + 1);
  }
  const uniqueOption = key => keyCounts.get(key) === 1;
  const opener = rows[0]?.value || "";
  const headerCaption = /(?:^|[, \t])fig\.cap\s*=\s*/.exec(opener);
  if (headerCaption && uniqueOption("fig-cap")) {
    const from = headerCaption.index + headerCaption[0].length;
    const value = quotedValue(opener, from);
    if (value && /^[ \t,}]*$/.test(opener.slice(value.end + 1))) {
      fields.push({ ...value, from: value.from, to: value.to, kind: "fig-cap" });
    }
  }
  for (let index = 1; index < rows.length; index++) {
    const row = rows[index];
    const option = parseOptionPrefix(row.value);
    if (!option) break;
    if (!editableOptionKeys.has(option.key) || !uniqueOption(option.key)) continue;
    if (option.key === "tbl-cap" || option.key === "tbl-subcap") {
      const captions = tableCaptionFields(rows, index, option);
      if (captions) {
        fields.push(...captions.items.map(item => ({ ...item, kind: option.key })));
        index = captions.next - 1;
      }
      continue;
    }
    const offset = row.from + option.valueStart;
    if (["fig-cap", "fig-subcap"].includes(option.key) && option.value.startsWith("[")) {
      const list = quotedItems(option.value, offset, "[");
      if (list) fields.push(...list.map(field => ({ ...field, kind: option.key })));
      continue;
    }
    if ((["fig-cap", "fig-subcap", "fig-alt"].includes(option.key)) && /^(?:\|[+-]?)?[ \t]*$/.test(option.value)) {
      const block = /^\|[+-]?[ \t]*$/.test(option.value);
      const list = [];
      let next = index + 1;
      for (; next < rows.length; next++) {
        const continuation = rows[next];
        const prefixed = prefixes.map(prefix => new RegExp(`^([ \\t]*${prefix.replace(/[|]/g, "\\|")}[ \\t])(.*)$`).exec(continuation.value)).find(Boolean);
        if (!prefixed) break;
        const content = prefixed[2];
        if (block) {
          const indent = /^ {1,}(.*)$/.exec(content);
          if (!indent || !indent[1].trim()) break;
          const leading = indent[0].length - indent[1].length;
          const start = continuation.from + prefixed[1].length + leading;
          list.push({ from: start, to: start + indent[1].trimEnd().length, value: indent[1].trimEnd(), quote: "", kind: option.key });
        } else {
          const item = /^\s*-\s*(.*)$/.exec(content);
          if (!item) break;
          const itemStart = continuation.from + prefixed[1].length + item[0].indexOf(item[1]);
          const value = quotedValue(continuation.value, itemStart - continuation.from);
          if (!value || !/^[ \t]*$/.test(continuation.value.slice(value.end + 1))) break;
          list.push({ ...value, from: continuation.from + value.from, to: continuation.from + value.to, kind: option.key });
        }
      }
      if (list.length) {
        fields.push(...list);
        index = next - 1;
      }
      continue;
    }
    const quoted = quotedValue(row.value, option.valueStart);
    if (quoted && /^[ \t]*(?:#.*)?$/.test(row.value.slice(quoted.end + 1))) {
      fields.push({ ...quoted, from: row.from + quoted.from, to: row.from + quoted.to, kind: option.key });
    }
  }
  if (!fields.length && ![...keyCounts.values()].some(count => count > 1)) {
    const simple = quartoCaption(raw);
    if (simple) fields.push({ ...simple, kind: "caption" });
  }
  return fields;
}

/** The spelling of `value` inside the field's range, or null when the field cannot hold it. Table captions can hold escapes. */
export function spellQuartoVisibleText(field, value) {
  if (field.offsets) return encodeNestedMetadata(field, value);
  return /[\\\r\n]/.test(value) || field.quote && value.includes(field.quote) ? null : value;
}

export function replaceQuartoVisibleText(raw, fields, values) {
  if (typeof raw !== "string" || !Array.isArray(fields) || !Array.isArray(values) || fields.length !== values.length) return null;
  let output = raw;
  for (let index = fields.length - 1; index >= 0; index--) {
    const field = fields[index], value = values[index];
    if (!Number.isInteger(field.from) || !Number.isInteger(field.to) || field.from < 0 || field.to < field.from ||
        field.to > raw.length || !field.offsets && raw.slice(field.from, field.to) !== field.value || typeof value !== "string") return null;
    const spelled = spellQuartoVisibleText(field, value);
    if (spelled == null) return null;
    output = output.slice(0, field.from) + spelled + output.slice(field.to);
  }
  return output;
}

/** Locate one simple caption option at the start of a Quarto cell/listing block. */
export function quartoCaption(raw) {
  if (typeof raw !== "string") return null;
  const firstNewline = raw.indexOf("\n");
  const firstLine = (firstNewline < 0 ? raw : raw.slice(0, firstNewline)).replace(/\r$/, "");
  const opener = /^ {0,3}(`{3,}|~{3,})\s*\{/.exec(firstLine);
  if (!opener) return null;

  const found = parseListingHeader(firstLine, 0);
  let offset = firstNewline < 0 ? raw.length : firstNewline + 1;
  while (offset < raw.length) {
    const newline = raw.indexOf("\n", offset);
    const end = newline < 0 ? raw.length : newline;
    const line = raw.slice(offset, end).replace(/\r$/, "");
    if (!/^[ \t]*#\|/.test(line)) {
      break;
    }
    const option = parseOptionLine(line, offset);
    if (option) found.push(option);
    offset = newline < 0 ? raw.length : newline + 1;
  }
  if (found.length !== 1 || !found[0].value) return null;
  const { from, to, value, quote } = found[0].value;
  return { from, to, value, quote };
}

/** Replace only a caption that can remain a safe, single-line quoted value. */
export function replaceQuartoCaption(raw, value) {
  const range = quartoCaption(raw);
  if (!range || typeof value !== "string" || /[\r\n\\]/.test(value) || value.includes(range.quote)) return null;
  return raw.slice(0, range.from) + value + raw.slice(range.to);
}
