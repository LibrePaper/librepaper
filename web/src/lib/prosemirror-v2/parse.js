import { escapeAt } from "./escapes.js";
import { fixedTableAt } from "./fixed.js";
import { balancedGroupEnd } from "../prosemirror/inline-scanner.js";
import { latexEnvironment } from "../prosemirror/advanced.js";
import { projectComments } from "../prosemirror/comments.js";

const formats = new Set(["latex", "typst", "markdown", "quarto"]);
const containers = new Set(["theorem", "lemma", "proof", "quote", "quotation", "abstract", "document"]);
const groups = { "{": "}", "[": "]", "(": ")" };

/** Native-only projection. Every field is an exact, undecoded source slice. */
export function parseDocument(source, format) {
  if (typeof source !== "string" || !formats.has(format)) throw new TypeError("Unsupported native document");
  const fields = [], comments = new Map(projectComments(source, format).spans.map(span => [span.from, span.to]));
  const opaque = (from, to) => {
    let text = "", cursor = from;
    for (const [start, end] of comments) if (start < to && end > from) { text += source.slice(cursor, Math.max(cursor, start)); cursor = Math.max(cursor, Math.min(to, end)); }
    return { kind: "opaque", from, to, text: text + source.slice(cursor, to) };
  };
  const endGroup = at => groups[source[at]] ? balancedGroupEnd(source, at, source[at], groups[source[at]]) : null;
  const trim = (from, to) => {
    while (from < to && /\s/.test(source[from])) from++;
    while (to > from && /\s/.test(source[to - 1])) to--;
    return [from, to];
  };
  function markedGroupEnd(from, limit) {
    const open = source[from], close = groups[open];
    let depth = 0;
    for (let at = from; at < limit; at++) {
      if (comments.has(at)) { at = comments.get(at) - 1; continue; }
      if (source[at] === "\\") { at++; continue; }
      if (source[at] === open) depth++;
      else if (source[at] === close && --depth === 0) return at + 1;
    }
    return null;
  }
  function closingMarker(from, to, token) {
    for (let at = from; at < to; at++) {
      if (comments.has(at)) { at = comments.get(at) - 1; continue; }
      if (source[at] === "\\") { at++; continue; }
      if (source[at] === "`" || source[at] === "$") {
        const end = source.indexOf(source[at], at + 1);
        if (end < 0 || end >= to) return -1;
        at = end; continue;
      }
      if (source.startsWith(token, at) && source[at - 1] !== token[0] && source[at + token.length] !== token[0] &&
          !(token === "_" && /[\p{L}\p{N}]/u.test(source[at + token.length] || ""))) return at;
    }
    return -1;
  }
  function mathEnd(from, to, token) {
    for (let at = from; at < to; at++) {
      if (comments.has(at)) { at = comments.get(at) - 1; continue; }
      if (source.startsWith(token, at)) return at + token.length;
      if (source[at] === "\\") at++;
    }
    return null;
  }
  function inline(from, to, kind, marks = [], marker, wrappers = []) {
    const result = [];
    const literal = (start, end, empty = false, value = null) => {
      if (start === end && !empty) return;
      const field = { id: `f${fields.length}`, from: start, to: end, text: source.slice(start, end), marks: [...marks], wrappers: [...wrappers], kind,
        ...(marker ? { marker } : {}), ...(value != null ? { value } : {}) };
      Object.defineProperty(field, "source", { value: source });
      fields.push(field);
      result.push(field);
    };
    let at = from, plain = from;
    while (at < to) {
      if (format === "latex" && source.startsWith("\\(", at)) {
        const end = mathEnd(at + 2, to, "\\)");
        if (end != null) {
          literal(plain, at); result.push(opaque(at, end)); at = plain = end; continue;
        }
      }
      if (comments.has(at)) { literal(plain, at); at = Math.min(to, comments.get(at)); plain = at; continue; }
      const escaped = escapeAt(source, at, format);
      if (escaped && escaped.to <= to) {
        literal(plain, at);
        literal(at, escaped.to, false, escaped.value);
        at = escaped.to; plain = at; continue;
      }
      const rest = source.slice(at, to);
      const command = format === "latex" ? /^\\(textbf|emph|textit)\{/.exec(rest)
        : format === "typst" ? /^#(strong|emph)\[/.exec(rest) : null;
      let delimiter = format === "latex" ? null : rest.startsWith("**") && format !== "typst" ? "**"
        : rest[0] === "*" || rest[0] === "_" ? rest[0] : null;
      if (delimiter && (source[at - 1] === delimiter[0] || source[at + delimiter.length] === delimiter[0] ||
          /\s/.test(source[at + delimiter.length] || " ") || delimiter === "_" && /[\p{L}\p{N}]/u.test(source[at - 1] || ""))) delimiter = null;
      const open = command ? at + command[0].length - 1 : null;
      const close = command ? markedGroupEnd(open, to) : delimiter ? closingMarker(at + delimiter.length, to, delimiter) : -1;
      if (command && close != null && close <= to || delimiter && close > at + delimiter.length && close < to && !/\s/.test(source[close - 1])) {
        const bodyFrom = command ? open + 1 : at + delimiter.length;
        const bodyTo = command ? close - 1 : close;
        const mark = command ? /^(textbf|strong)$/.test(command[1]) ? "strong" : "em"
          : delimiter === "**" || format === "typst" && delimiter === "*" ? "strong" : "em";
        literal(plain, at);
        const wrapper = { mark, from: at, to: command ? close : close + delimiter.length, bodyFrom, bodyTo };
        result.push(...inline(bodyFrom, bodyTo, kind, marks.includes(mark) ? marks : [...marks, mark], marker, [...wrappers, wrapper]));
        at = command ? close : close + delimiter.length;
        plain = at;
        continue;
      }
      const special = source[at] === "$" || source[at] === "`" || source[at] === "\\" ||
        format === "latex" && /[{}%&#^~]/.test(source[at]) ||
        format === "typst" && /[#@\[\]{}]/.test(source[at]) ||
        (format === "markdown" || format === "quarto") && /[\[\]<>@{}]/.test(source[at]);
      if (special || delimiter) {
        literal(plain, at);
        let end = at + 1;
        if (source[at] === "$" || source[at] === "`") {
          const token = rest.startsWith("$$") ? "$$" : source[at];
          const found = source.indexOf(token, at + token.length);
          end = found >= 0 && found < to ? found + token.length : to;
        } else if (source[at] === "\\" || source[at] === "#" || source[at] === "@") {
          const name = /^(?:\\[A-Za-z@]+|#[A-Za-z_][\w.-]*|@[\w:.-]+)/.exec(rest);
          end = name ? at + name[0].length : Math.min(to, at + 2);
          while (groups[source[end]]) {
            const groupEnd = endGroup(end);
            if (groupEnd == null || groupEnd > to) { end = to; break; }
            end = groupEnd;
          }
        } else if (groups[source[at]]) {
          end = Math.min(to, endGroup(at) ?? to);
          if (source[at] === "[" && source[end] === "(") end = Math.min(to, endGroup(end) ?? to);
        }
        result.push(opaque(at, end));
        at = end; plain = at; continue;
      }
      at++;
    }
    literal(plain, to, from === to);
    return result;
  }
  function prose(from, to, kind = "prose", extra = {}) {
    let start = from;
    while (start < to && /[\r\n]/.test(source[start])) start++;
    const end = Math.max(start, to - (/\r?\n$/.exec(source.slice(start, to))?.[0].length || 0));
    return { kind, from, to, ...extra, inline: inline(start, end, kind, [], extra.marker) };
  }
  function split(from, to, token) {
    const parts = []; let start = from;
    for (let at = from; at < to; at++) {
      if (comments.has(at)) { at = comments.get(at) - 1; continue; }
      if (groups[source[at]]) { const end = endGroup(at); if (end == null || end > to) return null; at = end - 1; }
      else if (source.startsWith(token, at)) { parts.push([start, at]); at += token.length - 1; start = at + 1; }
      else if (source[at] === "\\") at++;
    }
    parts.push([start, to]);
    return parts;
  }
  function protectedEnd(from, lineEnd, limit) {
    const stack = []; let quoted = false;
    for (let at = from; at < limit; at++) {
      if (comments.has(at) && !quoted) {
        const end = Math.min(limit, comments.get(at));
        if (!stack.length && source.slice(at, end).includes("\n")) return end;
        at = end - 1; continue;
      }
      const char = source[at];
      if (char === "\\") { at++; continue; }
      if (format === "typst" && char === '"') { quoted = !quoted; continue; }
      if (quoted) continue;
      if (groups[char]) stack.push(groups[char]);
      else if (/[})\]]/.test(char) && stack.pop() !== char) return limit;
      if (char === "\n" && !stack.length) return at + 1;
    }
    return limit;
  }
  function blocks(from, to) {
    const result = []; let at = from;
    const topLevel = from === 0 && to === source.length;
    while (at < to) {
      const newline = source.indexOf("\n", at), lineEnd = newline < 0 ? to : Math.min(to, newline + 1);
      const [start, end] = trim(at, lineEnd), line = source.slice(start, end);
      if (!line && topLevel && !/[ \t]/.test(source.slice(at, lineEnd))) {
        const blank = [];
        while (at < to) {
          const next = source.indexOf("\n", at), finish = next < 0 ? to : Math.min(to, next + 1);
          if (source.slice(at, finish).trim() || /[ \t]/.test(source.slice(at, finish))) break;
          blank.push(at); at = finish;
        }
        const leading = result.length === 0;
        for (let index = leading ? 0 : 1; index < blank.length; index += 2) result.push(prose(blank[index], blank[index]));
        if (at === to) result.push(prose(to, to));
        continue;
      }
      if (!line || comments.has(start) && comments.get(start) >= end) {
        if (!line && lineEnd === to && /[ \t]/.test(source.slice(at, lineEnd))) result.push(prose(at, lineEnd));
        at = Math.max(lineEnd, comments.get(start) || 0); continue;
      }
      if (line.startsWith("$$") && line.length > 4 && mathEnd(start + 2, end, "$$") === end ||
          format === "typst" && /^\$[ \t]/.test(line) && /[ \t]\$$/.test(line) && mathEnd(start + 1, end, "$") === end) {
        result.push(opaque(at, end)); at = end; continue;
      }
      if (format === "latex" && line.startsWith("\\[")) {
        const finish = mathEnd(start + 2, to, "\\]");
        const after = finish == null ? -1 : source.indexOf("\n", finish);
        if (finish != null && !source.slice(finish, after < 0 ? to : Math.min(after, to)).trim()) {
          result.push(opaque(at, finish)); at = finish; continue;
        }
      }
      if (/^\${1,2}$/.test(line)) {
        const close = line === "$" ? /^\$[ \t]*$/gm : /^\$\$[ \t]*$/gm; close.lastIndex = lineEnd;
        const found = close.exec(source), finish = found && found.index < to ? found.index + found[0].length : to;
        result.push(opaque(at, finish)); at = finish; continue;
      }
      const fence = /^(?:`{3,}|~{3,})/.exec(line);
      if (fence) {
        const close = new RegExp(`^${fence[0]}[ \t]*$`, "gm"); close.lastIndex = lineEnd;
        const found = close.exec(source), finish = found && found.index < to ? found.index + found[0].length : to;
        result.push(opaque(at, finish)); at = finish; continue;
      }
      if ((format === "markdown" || format === "quarto") && at === 0 && line === "---") {
        const close = /^---[ \t]*$/gm; close.lastIndex = lineEnd;
        const found = close.exec(source), finish = found ? found.index + found[0].length : to;
        result.push(opaque(at, finish)); at = finish; continue;
      }
      if (format === "markdown" || format === "quarto") {
        const fixed = fixedTableAt(source, at, to);
        if (fixed) {
          if (fixed.opaque) result.push(opaque(at, fixed.to));
          else result.push({ kind: "table", from: at, to: fixed.to, children: fixed.rows.map(row => ({ kind: "row", from: row.from, to: row.to,
            children: row.cells.map(cell => {
              const content = inline(cell.textFrom, cell.textTo, "cell");
              for (const field of content) if (field.id) field.fixed = cell.fixed;
              return { kind: "cell", from: cell.from, to: cell.to, inline: content };
            }) })) });
          at = fixed.to; continue;
        }
      }
      if ((format === "markdown" || format === "quarto") && line.startsWith("|")) {
        const rowParts = (a, b) => { const row = split(a, b, "|"); if (!row) return null; row.shift(); if (source[b - 1] === "|") row.pop(); return row; };
        const dividerEnd = source.indexOf("\n", lineEnd), dividerTo = dividerEnd < 0 ? to : Math.min(to, dividerEnd + 1);
        const divider = source.slice(lineEnd, dividerTo).trim();
        if (/^\|(?:[ \t]*:?-{3,}:?[ \t]*\|)+$/.test(divider)) {
          const rows = [rowParts(start, end)]; let finish = dividerTo;
          while (finish < to) {
            const next = source.indexOf("\n", finish), stop = next < 0 ? to : Math.min(to, next + 1), [a, b] = trim(finish, stop);
            if (source[a] !== "|") break;
            rows.push(rowParts(a, b)); finish = stop;
          }
          if (rows[0]?.length && rows.every(row => row && row.length === rows[0].length)) {
            result.push({ kind: "table", from: at, to: finish, children: rows.map(row => ({ kind: "row", from: row[0][0], to: row.at(-1)[1],
              children: row.map(([a, b]) => ({ kind: "cell", from: a, to: b, inline: inline(...trim(a, b), "cell") })) })) });
          } else result.push(opaque(at, finish));
          at = finish; continue;
        }
      }
      if (format === "typst" && line.startsWith("#table(")) {
        const finish = endGroup(start + 6), args = finish != null && finish <= to ? split(start + 7, finish - 1, ",") : null;
        const columns = args?.length ? /^columns\s*:\s*([1-9]\d*)$/.exec(source.slice(...trim(...args[0]))) : null;
        const cells = args?.slice(1).filter(([a, b]) => source.slice(a, b).trim()).map(range => trim(...range));
        if (columns && Number(columns[1]) <= 32 && cells.length && cells.length % Number(columns[1]) === 0 &&
            cells.every(([a, b]) => source[a] === "[" && endGroup(a) === b)) {
          const rows = [];
          for (let index = 0; index < cells.length; index += Number(columns[1])) {
            const row = cells.slice(index, index + Number(columns[1]));
            rows.push({ kind: "row", from: row[0][0], to: row.at(-1)[1], children: row.map(([a, b]) =>
              ({ kind: "cell", from: a, to: b, inline: inline(a + 1, b - 1, "cell") })) });
          }
          result.push({ kind: "table", from: at, to: finish, children: rows }); at = finish; continue;
        }
        if (finish && finish <= to) { result.push(opaque(at, finish)); at = finish; continue; }
      }
      if (format === "latex" && line.startsWith("\\begin{")) {
        const env = latexEnvironment(source, start);
        if (!env || env.end > to) { result.push(opaque(at, lineEnd)); at = lineEnd; continue; }
        let body = env.openEnd;
        if (source[body] === "[") body = endGroup(body) ?? env.closeStart;
        if (containers.has(env.environment)) {
          result.push({ kind: "container", from: at, to: env.end, children: blocks(body, env.closeStart) });
        } else if (/^(itemize|enumerate)$/.test(env.environment)) {
          const items = [...source.slice(body, env.closeStart).matchAll(/\\item(?![A-Za-z@])[ \t]*/g)];
          if (!items.length || source.slice(body, body + items[0].index).trim()) result.push(opaque(at, env.end));
          else result.push({ kind: "container", from: at, to: env.end, children: items.map((item, index) =>
            ({ ...prose(body + item.index + item[0].length, body + (items[index + 1]?.index ?? env.closeStart - body), "item", { marker: item[0] }), from: body + item.index })) });
        } else if (env.environment === "tabular" && source[body] === "{") {
          const columnsEnd = endGroup(body), rows = columnsEnd && split(columnsEnd, env.closeStart, "\\\\");
          const cells = rows?.map(([a, b]) => split(a, b, "&"));
          if (!cells || cells.some(row => !row)) result.push(opaque(at, env.end));
          else result.push({ kind: "table", from: at, to: env.end, children: cells.filter(row => row.some(([a, b]) => source.slice(a, b).trim())).map(row =>
            ({ kind: "row", from: row[0][0], to: row.at(-1)[1], children: row.map(([a, b]) => ({ kind: "cell", from: a, to: b, inline: inline(...trim(a, b), "cell") })) })) });
        } else result.push(opaque(at, env.end));
        at = env.end; continue;
      }
      if (format === "typst" && /^#(?:block|quote)\b/.test(line)) {
        const call = /^#(?:block|quote)/.exec(line); let body = start + call[0].length;
        if (source[body] === "(") body = endGroup(body) ?? to;
        while (/\s/.test(source[body] || "")) body++;
        const finish = source[body] === "[" ? endGroup(body) : null;
        if (finish != null && finish <= to) { result.push({ kind: "container", from: at, to: finish, children: blocks(body + 1, finish - 1) }); at = finish; continue; }
      }
      if ((format === "markdown" || format === "quarto") && /^:::\s*\{[^{}]*\}$/.test(line)) {
        const close = /^:::[ \t]*$/gm; close.lastIndex = lineEnd;
        const found = close.exec(source);
        if (found && found.index < to) { result.push({ kind: "container", from: at, to: found.index + found[0].length, children: blocks(lineEnd, found.index) }); at = found.index + found[0].length; continue; }
      }
      const heading = format === "latex" ? /^\\(section|subsection|subsubsection)\*?\{/.exec(line)
        : new RegExp(format === "typst" ? "^(={1,6}) +" : "^(#{1,6}) +").exec(source.slice(start, lineEnd));
      if (heading) {
        const body = start + heading[0].length;
        const finish = format === "latex" ? endGroup(body - 1) : end;
        if (finish != null && (format !== "latex" || finish === end)) {
          const level = format === "latex" ? ["section", "subsection", "subsubsection"].indexOf(heading[1]) + 1 : heading[1].length;
          result.push({ ...prose(body, format === "latex" ? finish - 1 : lineEnd, "heading", { level }), from: at, to: lineEnd }); at = lineEnd; continue;
        }
      }
      const item = format === "latex" ? null : /^(?:[-+] |\d+[.)] )/.exec(source.slice(start, lineEnd));
      if (item) result.push({ ...prose(start + item[0].length, lineEnd, "item", { marker: item[0] }), from: at, to: lineEnd });
      else if ((format === "markdown" || format === "quarto") && /<[^>]*>/.test(line) || format === "latex" && /^\\/.test(line) && !escapeAt(source, start, format) && !/^\\(?:textbf|emph|textit)\{/.test(line) || format === "typst" && /^#/.test(line) && !/^#(?:strong|emph)\[/.test(line) || /^(?:```|~~~|:::|---$)/.test(line)) {
        const finish = protectedEnd(start, lineEnd, to);
        result.push(opaque(at, finish)); at = finish; continue;
      }
      else result.push(prose(at, lineEnd));
      at = lineEnd;
    }
    if (!topLevel && /(?:\r?\n)[ \t]*(?:\r?\n)$/.test(source.slice(from, to)) && result.at(-1)?.to < to) result.push(prose(to, to));
    return result;
  }
  return { source, format, blocks: source.length ? blocks(0, source.length) : [prose(0, 0)], fields };
}
