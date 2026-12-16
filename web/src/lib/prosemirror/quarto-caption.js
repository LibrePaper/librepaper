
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
