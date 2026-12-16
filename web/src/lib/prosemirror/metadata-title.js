import { balancedGroupEnd } from "./inline-scanner.js";

function yamlTitle(source) {
  const front = /^---[ \t]*\r?\n[\s\S]*?^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m.exec(source);
  if (!front || front.index !== 0) return null;
  let offset = 0, found = null, count = 0;
  for (const line of front[0].match(/[^\n]*\n|[^\n]+$/g) || []) {
    const content = line.replace(/\r?\n$/, "");
    const key = /^title[ \t]*:[ \t]*/.exec(content);
    if (!key) { offset += line.length; continue; }
    count++;
    const rest = content.slice(key[0].length);
    let value, from, to, quote = "";
    if (rest.startsWith('"')) {
      const close = rest.indexOf('"', 1);
      if (close < 1 || rest.slice(1, close).includes("\\") || !/^[ \t]*(?:#.*)?$/.test(rest.slice(close + 1))) { offset += line.length; continue; }
      value = rest.slice(1, close); from = key[0].length + 1; to = key[0].length + close; quote = '"';
    } else if (rest.startsWith("'")) {
      const close = rest.indexOf("'", 1);
      if (close < 1 || !/^[ \t]*(?:#.*)?$/.test(rest.slice(close + 1))) { offset += line.length; continue; }
      value = rest.slice(1, close); from = key[0].length + 1; to = key[0].length + close; quote = "'";
    } else {
      const commentMatch = /(?:^|[ \t])#/.exec(rest);
      const comment = commentMatch ? commentMatch.index + commentMatch[0].lastIndexOf("#") : -1;
      const stop = comment < 0 ? rest.length : comment;
      const scalar = rest.slice(0, stop).trimEnd();
      value = scalar.trim();
      if (!value || /^[!&*|>{}\[\],?]/.test(value) || /:(?:[ \t]|$)/.test(value)) { offset += line.length; continue; }
      from = key[0].length + scalar.indexOf(value);
      to = from + value.length;
    }
    found = { kind: "yaml", value, from: offset + from, to: offset + to, fieldFrom: offset, fieldTo: offset + content.length, quote };
    offset += line.length;
  }
  return count === 1 ? found : null;
}

function latexTitle(source) {
  const matches = [];
  let depth = 0, scanAt = 0;
  while (scanAt < source.length) {
    let slashCount = 0;
    for (let i = scanAt - 1; i >= 0 && source[i] === "\\"; i--) slashCount++;
    if (source[scanAt] === "%" && slashCount % 2 === 0) {
      const end = source.indexOf("\n", scanAt);
      scanAt = end < 0 ? source.length : end + 1;
      continue;
    }
    if (source[scanAt] === "\\") {
      const verb = /^\\verb\*?([^\s])/.exec(source.slice(scanAt));
      if (verb) {
        const delimiter = verb[1], contentStart = scanAt + verb[0].length;
        const close = source.indexOf(delimiter, contentStart);
        scanAt = close < 0 ? source.length : close + 1;
        continue;
      }
      const verbatim = /^\\begin\{(verbatim|lstlisting|minted)\}/.exec(source.slice(scanAt));
      if (verbatim) {
        const close = source.indexOf(`\\end{${verbatim[1]}}`, scanAt + verbatim[0].length);
        scanAt = close < 0 ? source.length : close + verbatim[0].length;
        continue;
      }
      const command = /^\\([A-Za-z@]+)/.exec(source.slice(scanAt));
      if (command) {
        if (command[1] === "title" && depth === 0 && !/[A-Za-z@]/.test(source[scanAt + command[0].length] || "")) matches.push({ index: scanAt, 0: command[0] + (source.slice(scanAt + command[0].length).match(/^\s*/)?.[0] || "") });
        scanAt += command[0].length;
        continue;
      }
      scanAt += 2;
      continue;
    }
    if (source[scanAt] === "{") depth++;
    else if (source[scanAt] === "}") depth = Math.max(0, depth - 1);
    scanAt++;
  }
  if (matches.length !== 1) return null;
  let at = matches[0].index + matches[0][0].length;
  if (source[at] === "[") {
    const end = balancedGroupEnd(source, at, "[", "]");
    if (end == null) return null;
    at = end;
    while (/[ \t\r\n]/.test(source[at] || "")) at++;
  }
  if (source[at] !== "{") return null;
  const end = balancedGroupEnd(source, at, "{", "}");
  if (end == null) return null;
  const value = source.slice(at + 1, end - 1);
  if (!value.trim() || /[\\{}%$\r\n]/.test(value)) return null;
  return { kind: "latex", value, from: at + 1, to: end - 1, fieldFrom: matches[0].index, fieldTo: end };
}

function typstTitle(source) {
  const matches = [];
  let at = 0, depth = 0, quote = false;
  while (at < source.length) {
    if (quote) {
      if (source[at] === "\\") { at += 2; continue; }
      if (source[at] === '"') quote = false;
      at++;
      continue;
    }
    if (source[at] === '"') { quote = true; at++; continue; }
    if (source.startsWith("//", at)) {
      const end = source.indexOf("\n", at);
      at = end < 0 ? source.length : end + 1;
      continue;
    }
    if (source.startsWith("/*", at)) {
      let nesting = 1;
      at += 2;
      while (at < source.length && nesting) {
        if (source.startsWith("/*", at)) { nesting++; at += 2; }
        else if (source.startsWith("*/", at)) { nesting--; at += 2; }
        else at++;
      }
      continue;
    }
    if (source[at] === "`") {
      let run = 1;
      while (source[at + run] === "`") run++;
      const marker = "`".repeat(run), close = source.indexOf(marker, at + run);
      at = close < 0 ? source.length : close + run;
      continue;
    }
    const match = /^#set\s+document\s*\(/.exec(source.slice(at));
    if (match && depth === 0) matches.push({ index: at, 0: match[0] });
    if (source[at] === "(" || source[at] === "[" || source[at] === "{") depth++;
    else if (source[at] === ")" || source[at] === "]" || source[at] === "}") depth = Math.max(0, depth - 1);
    at++;
  }
  if (matches.length !== 1) return null;
  const match = matches[0], open = match.index + match[0].lastIndexOf("(");
  const end = balancedGroupEnd(source, open, "(", ")");
  if (end == null) return null;
  const body = source.slice(open + 1, end - 1);
  const title = /(?:^|,)\s*title\s*:\s*"([^"\\\r\n]+)"\s*(?=,|$)/g;
  const found = [...body.matchAll(title)];
  if (found.length !== 1) return null;
  const item = found[0], start = open + 1 + item.index + item[0].indexOf('"') + 1;
  return { kind: "typst", value: item[1], from: start, to: start + item[1].length, fieldFrom: match.index, fieldTo: end };
}

export function findMetadataTitle(source, format) {
  if (format === "markdown" || format === "quarto") return yamlTitle(source);
  if (format === "latex") return latexTitle(source);
  if (format === "typst") return typstTitle(source);
  return null;
}

export function metadataPrefix(source, format) {
  if (format === "markdown" || format === "quarto") {
    const match = /^---[ \t]*\r?\n[\s\S]*?^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m.exec(source);
    return match?.index === 0 ? match[0] : "";
  }
  if (format === "latex") {
    const at = source.search(/\\begin\{document\}/);
    return at > 0 ? source.slice(0, at) : "";
  }
  if (format === "typst") {
    const at = source.search(/^=+\s/m);
    return at > 0 ? source.slice(0, at) : "";
  }
  return "";
}

export function encodeMetadataTitle(value, info) {
  if (/[\r\n]/.test(value)) return null;
  if (info.kind === "yaml" && info.quote === '"') return /[\\"]/.test(value) ? null : value;
  if (info.kind === "yaml" && info.quote === "'") return value.includes("'") ? null : value;
  if (info.kind === "yaml") return !value.trim() || /^[!&*|>{}\[\],?]/.test(value) || /:(?:[ \t]|$)/.test(value) || /(^|[ \t])#/.test(value) ? null : value;
  if (info.kind === "latex") return /[\\{}%$#&_]/.test(value) ? null : value;
  if (info.kind === "typst") return /[\\"]/.test(value) ? null : value;
  return null;
}

export function replaceMetadataTitle(source, format, value, expectedValue = null) {
  const info = findMetadataTitle(source, format);
  if (!info || expectedValue != null && info.value !== expectedValue) return null;
  const encoded = encodeMetadataTitle(value, info);
  return encoded == null ? null : source.slice(0, info.from) + encoded + source.slice(info.to);
}
