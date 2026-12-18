import { maskTypstMetadataProse, literalTypstMetadataEnd } from "./typst-metadata-scan.js";
import { typstFrontmatter, decodeTypstString, encodeTypstString, decodeTypstProse, encodeTypstProse } from "./typst-frontmatter.js";
import { splitTypstArgs } from "./tables.js";
import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";
import { minimalChange } from "../prosemirror-shared/native.js";

export function parseYamlBlockScalar(lines, index, headerOffset, style) {
  const bodyStart = headerOffset + lines[index].length;
  const parts = [];
  let endIndex = index + 1, indent = null, blank = false;
  for (; endIndex < lines.length - 1; endIndex++) {
    const content = lines[endIndex].replace(/\r?\n$/, "");
    if (!content.trim()) { blank = true; continue; }
    const spaces = /^ */.exec(content)[0].length;
    if (spaces < 2 || spaces === content.length) break;
    if (blank) return null;
    indent ??= spaces;
    if (spaces < indent) break;
    const start = bodyStart + lines.slice(index + 1, endIndex).reduce((sum, item) => sum + item.length, 0) + indent;
    parts.push({ value: content.slice(indent), start, end: start + content.length - indent });
  }
  if (!parts.length || parts.some(part => !part.value)) return null;
  const value = parts.map(part => part.value).join(style === ">" ? " " : "\n");
  const from = parts[0].start, offsets = [0];
  for (let partIndex = 0; partIndex < parts.length; partIndex++) {
    const part = parts[partIndex];
    for (let char = 0; char < part.value.length; char++) offsets.push(part.start + char + 1 - from);
    if (partIndex + 1 < parts.length) offsets.push(parts[partIndex + 1].start - from);
  }
  const fieldTo = bodyStart + lines.slice(index + 1, endIndex).reduce((sum, item) => sum + item.length, 0);
  return { style, value, from, to: parts.at(-1).end, fieldFrom: headerOffset, fieldTo, offsets,
    indent, newline: /\r\n/.test(lines[index + 1] || "") ? "\r\n" : "\n", endIndex };
}

function yamlTitle(source) {
  const front = /^---[ \t]*\r?\n[\s\S]*?^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m.exec(source);
  if (!front || front.index !== 0) return null;
  let offset = 0, found = null, count = 0;
  const lines = front[0].match(/[^\n]*\n|[^\n]+$/g) || [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const content = line.replace(/\r?\n$/, "");
    const key = /^title[ \t]*:[ \t]*/.exec(content);
    if (!key) { offset += line.length; continue; }
    count++;
    const rest = content.slice(key[0].length);
    let value, from, to, quote = "";
    const block = /^([>|])(?:[+-]?[1-9]?|[1-9]?[+-]?)[ \t]*$/.exec(rest);
    if (block) {
      const parsed = parseYamlBlockScalar(lines, index, offset, block[1]);
      if (!parsed) { offset += line.length; continue; }
      found = { ...parsed, kind: block[1] === ">" ? "yaml-folded" : "yaml-literal" };
      offset = parsed.fieldTo;
      index = parsed.endIndex - 1;
      continue;
    }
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

export function pandocPercentTitleBlock(source) {
  if (typeof source !== "string") return "";
  return /^(?:%[^\r\n]*(?:\r\n|\n|$)){1,3}/.exec(source)?.[0] || "";
}

function percentTitle(source) {
  const block = pandocPercentTitleBlock(source);
  if (!block) return null;
  const lineEnd = block.search(/\r?\n/);
  const end = lineEnd < 0 ? block.length : lineEnd;
  const line = block.slice(0, end);
  const marker = /^%[ \t]*/.exec(line)?.[0];
  if (!marker || !line.slice(marker.length).trim()) return null;
  return { kind: "percent", value: line.slice(marker.length), from: marker.length, to: line.length, fieldFrom: 0, fieldTo: line.length };
}

export function latexMetadataCommands(source, name) {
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
        if (command[1] === name && depth === 0 && !/[A-Za-z@]/.test(source[scanAt + command[0].length] || "")) matches.push({ index: scanAt, 0: command[0] + (source.slice(scanAt + command[0].length).match(/^\s*/)?.[0] || "") });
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
  return matches;
}

function latexTitle(source) {
  const matches = latexMetadataCommands(source, "title");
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
  const residue = value.replace(/\\(?:LaTeXe|LaTeX|TeX)(?![A-Za-z@])(?:\{\})?/g, "").replace(/\\\\\*?(?:\[[^\]\r\n]*\])?(?:\r?\n)?/g, "");
  if (!value.trim() || /[{}%$\r\n]/.test(residue) || /\\/.test(residue)) return null;
  return { kind: "latex", value, from: at + 1, to: end - 1, fieldFrom: matches[0].index, fieldTo: end };
}

function typstTitle(source) {
  const original = source;
  source = maskTypstMetadataProse(source);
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
    const match = /^(?:#set\s+document|#show\s*:\s*[A-Za-z_][\w.-]*\.with)\s*\(/.exec(source.slice(at));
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
  const args = splitTypstArgs(body, 0, body.length);
  if (!args) return null;
  const items = args.map(({ from, to }) => ({ start: from, text: body.slice(from, to) }));
  const titles = items.filter(item => /^\s*title\s*:/.test(item.text));
  if (titles.length !== 1) return null;
  const item = titles[0];
  item.text = original.slice(open + 1 + item.start, open + 1 + item.start + item.text.length);
  const literal = /^\s*title\s*:\s*"((?:\\[\\"]|[^"\\\r\n])*)"\s*$/.exec(item.text);
  if (!literal) {
    const content = /^\s*title\s*:\s*\[([\s\S]*)\]\s*$/.exec(item.text);
    if (!content) return null;
    const body = content[1], value = body.trim();
    const from = open + 1 + item.start + item.text.indexOf("[") + 1 + body.indexOf(value);
    const decoded = decodeTypstProse(value, from);
    return decoded ? { kind: "typst-content", ...decoded, fieldFrom: match.index, fieldTo: end } : null;
  }
  const startAt = open + 1 + item.start + item.text.indexOf('"') + 1;
  const decoded = decodeTypstString(literal[1], startAt);
  return decoded ? { kind: "typst", ...decoded, fieldFrom: match.index, fieldTo: end } : null;
}

export function replaceTypstField(prefix, index, value) {
  const field = typstFrontmatter(prefix)[index];
  if (!field || field.encoding !== "prose" && /[\r\n]/.test(value)) return null;
  const change = minimalChange(field.value, value);
  const from = field.from + (field.offsets?.[change.from] ?? change.from);
  const to = field.from + (field.offsets?.[change.to] ?? change.to);
  const encoded = field.encoding === "prose" ? encodeTypstProse(change.insert) : encodeTypstString(change.insert);
  return prefix.slice(0, from) + encoded + prefix.slice(to);
}

/** End the leading run of complete Typst setup declarations, if any. */
export function typstSetupEnd(source) {
  let cursor = 0, end = 0;
  while (cursor < source.length) {
    let start = cursor;
    while (/[ \t\r\n]/.test(source[start] || "")) start++;
    const declaration = /^#(?:set|let|import|show(?=\s*:\s*[A-Za-z_][\w.-]*\.with\s*\())\b/.exec(source.slice(start));
    if (!declaration) break;
    let at = start + declaration[0].length, depth = 0, quote = null, escaped = false, sawContent = false;
    for (; at < source.length; at++) {
      const char = source[at];
      if (escaped) { escaped = false; sawContent = true; continue; }
      if (quote) {
        if (char === "\\") escaped = true;
        else if (char === quote) quote = null;
        sawContent = true;
        continue;
      }
      if (char === "[") {
        const literalEnd = literalTypstMetadataEnd(source, at);
        if (literalEnd != null) { at = literalEnd - 1; sawContent = true; continue; }
      }
      if (char === '"') { quote = char; sawContent = true; continue; }
      if (char === "\\") { escaped = true; sawContent = true; continue; }
      if (depth === 0 && source.startsWith("//", at)) {
        const newline = source.indexOf("\n", at);
        if (newline < 0) { end = source.length; at = source.length; break; }
        end = newline + 1;
        at = end;
        break;
      }
      if (char === "(" || char === "[" || char === "{") depth++;
      else if (char === ")" || char === "]" || char === "}") depth--;
      else if (/\S/.test(char)) sawContent = true;
      if (depth < 0) break;
      if (char === ";" && depth === 0) {
        if (sawContent) end = at + 1;
        break;
      }
      if ((char === "\n" || char === "\r") && depth === 0) {
        if (sawContent) { at++; if (char === "\r" && source[at] === "\n") at++; end = at; }
        break;
      }
    }
    if (at >= source.length && depth === 0 && sawContent) end = source.length;
    if (end <= cursor || depth !== 0) break;
    cursor = end;
  }
  return end;
}

export function findMetadataTitle(source, format) {
  if (format === "markdown" || format === "quarto") return yamlTitle(source) || percentTitle(source);
  if (format === "latex") return latexTitle(source);
  if (format === "typst") return typstTitle(source);
  return null;
}

export function metadataPrefix(source, format) {
  if (format === "markdown" || format === "quarto") {
    const match = /^---[ \t]*\r?\n[\s\S]*?^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m.exec(source);
    return match?.index === 0 ? match[0] : pandocPercentTitleBlock(source);
  }
  if (format === "latex") {
    const at = source.search(/\\begin\{document\}/);
    return at > 0 ? source.slice(0, at) : "";
  }
  if (format === "typst") {
    return source.slice(0, typstSetupEnd(source));
  }
  return "";
}

export function encodeMetadataTitle(value, info) {
  if (info.kind === "latex") {
    const residue = value.replace(/\\(?:LaTeXe|LaTeX|TeX)(?![A-Za-z@])(?:\{\})?/g, "").replace(/\\\\\*?(?:\[[^\]\r\n]*\])?(?:\r?\n)?/g, "");
    return /[{}%$#&_\\\r\n]/.test(residue) ? null : value;
  }
  if (info.kind === "typst-content") return encodeTypstProse(value);
  if (/[\r\n]/.test(value)) return null;
  if (info.kind === "yaml-folded" || info.kind === "yaml-literal") return value;
  if (info.kind === "percent") return value.trim() ? value : null;
  if (info.kind === "yaml" && info.quote === '"') return /[\\"]/.test(value) ? null : value;
  if (info.kind === "yaml" && info.quote === "'") return value.includes("'") ? null : value;
  if (info.kind === "yaml") return !value.trim() || /^[!&*|>{}\[\],?]/.test(value) || /:(?:[ \t]|$)/.test(value) || /(^|[ \t])#/.test(value) ? null : value;
  if (info.kind === "typst") return encodeTypstString(value);
  return null;
}

export function replaceYamlBlockScalar(source, info, value) {
  const change = minimalChange(info.value, value);
  const from = info.offsets[change.from], to = info.offsets[change.to];
  if (!Number.isInteger(from) || !Number.isInteger(to)) return null;
  const insert = info.style === "|"
    ? change.insert.replace(/\r?\n/g, `${info.newline}${" ".repeat(info.indent)}`)
    : change.insert.replace(/\r?\n/g, " ");
  return source.slice(0, info.from + from) + insert + source.slice(info.from + to);
}

export function replaceMetadataTitle(source, format, value, expectedValue = null) {
  const info = findMetadataTitle(source, format);
  if (!info || expectedValue != null && info.value !== expectedValue) return null;
  if (info.kind === "typst-content" && info.value === value) return source;
  if ("style" in info) return replaceYamlBlockScalar(source, info, value);
  const encoded = encodeMetadataTitle(value, info);
  return encoded == null ? null : source.slice(0, info.from) + encoded + source.slice(info.to);
}
