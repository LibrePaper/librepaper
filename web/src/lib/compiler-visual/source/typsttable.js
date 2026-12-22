import { balancedGroupEnd, typstLinks } from "../../prosemirror-shared/inline-scanner.js";

const closers = { "(": ")", "[": "]", "{": "}", "$": "$" };
// These embed an expression whose end brackets alone do not show.
export const statement = /(?:let|set|show|if|for|while|context|import|include|return|break|continue)(?![\p{L}\p{N}_-])/uy;
const identifier = /[\p{L}_][\p{L}\p{N}_-]*/uy;
const label = /<[\p{L}_][\w:.-]*>/uy;
const argumentName = /^([\p{L}_][\p{L}\p{N}_-]*)\s*:/u;
const track = /^(?:auto|(?:\d+(?:\.\d+)?|\.\d+)(?:fr|pt|mm|cm|in|em|%))$/;
const list = /^(?:[ \t]*[-+] (?:\\[^\r\n]|\/(?![/*])|[^\\/$`#[\]\r\n])*(?:\r?\n|$))+$/;
// Groups nested deeper than this would in time fill the call stack. Real documents stay far below it.
const deepest = 100;
export class TooDeep extends Error {}
const endOf = (pattern, text, at) => { pattern.lastIndex = at; return pattern.test(text) ? pattern.lastIndex : null; };

/**
 * Ends of Typst tokens and groups. Parentheses and braces hold code. Brackets hold markup, where only brackets,
 * escapes, comments, links, raw text, math and `#` expressions count, and all other characters are text.
 * `strict` refuses statements and comments that the projection missed.
 */
export function typstScanner(source, limit, comments, strict = false) {
  const scan = { unclear: false, tokenEnd, groupEnd }; // Unclear: the inline projection would find other ends.
  let depth = 0;

  /** End of the token at `at` inside a `(`, `{`, `[` or `$` group, or null. */
  function tokenEnd(at, mode) {
    const char = source[at], code = mode === "(" || mode === "{";
    if (comments.has(at)) return comments.get(at);
    if (mode === "[" && char === "h" && /^https?:\/\//.test(source.slice(at, at + 8))) {
      const line = source.indexOf("\n", at);
      return at + typstLinks(source.slice(at, line < 0 ? limit : line))[0].to;
    }
    if (strict && (source.startsWith("//", at) || source.startsWith("/*", at))) return null;
    // The comment projection misses a comment after a lone quote mark, but the comment still hides brackets.
    if (source.startsWith("//", at)) return endOf(/.*/y, source, at);
    if (!code && char === "\\") return at + 2;
    if (mode !== "[" && char === '"') {
      for (let end = at + 1; end < limit; end++) {
        if (source[end] === "\\") end++;
        else if (source[end] === '"') return end + 1;
      }
      return null;
    }
    if (mode !== "$" && char === "`") {
      const ticks = endOf(/`+/y, source, at) - at;
      if (ticks > 1) scan.unclear = true;
      if (ticks === 2) return at + 2;
      const close = source.indexOf("`".repeat(ticks), at + ticks);
      return close < 0 ? null : close + ticks;
    }
    if (mode !== "$" && char === "$") {
      const end = groupEnd(at);
      if (end != null && source.indexOf("$", at + 1) !== end - 1) scan.unclear = true;
      return end;
    }
    if (code) return /[)\]}#]/.test(char) ? null : closers[char] ? groupEnd(at) : at + 1;
    if (char === "#") return expressionEnd(at + 1, closers[mode]);
    if (mode === "[" && char === "[") return nestedEnd(at);
    if (mode === "[" && char === "<" && endOf(label, source, at)) scan.unclear = true;
    return at + 1;
  }
  function groupEnd(from) {
    const mode = source[from];
    if (++depth > deepest) throw new TooDeep();
    let at = from + 1;
    while (at != null && at < limit && source[at] !== closers[mode]) at = tokenEnd(at, mode);
    depth--;
    return at != null && at < limit ? at + 1 : null;
  }
  function nestedEnd(at) {
    const end = groupEnd(at), rough = strict && balancedGroupEnd(source, at, source[at], closers[source[at]]);
    if (rough && rough < end) scan.unclear = true;
    return end;
  }
  /** End of the embedded expression after a `#` in content or math. */
  function expressionEnd(from, close) {
    const keyword = endOf(statement, source, from);
    if (keyword) return strict ? null : statementEnd(keyword, source.slice(from, keyword), close);
    let at = endOf(identifier, source, from);
    if (!at || !/^[A-Za-z_][\w-]*$/.test(source.slice(from, at))) scan.unclear = true;
    at ??= /[([{"$]/.test(source[from] || "") ? tokenEnd(from, "(") : from;
    while (at != null && at < limit) {
      const member = source[at] === "." ? endOf(identifier, source, at + 1) : null;
      if (member) at = member;
      else if (source[at] === "(" || source[at] === "[") at = nestedEnd(at);
      else break;
    }
    return at;
  }
  /** A context's expression, a conditional or loop with its bodies, or code up to a `;` or the end of its line. */
  function statementEnd(at, word, close) {
    if (word === "context") return expressionEnd(endOf(/\s*(?:context\s+)*/uy, source, at), close);
    const bodies = /^(?:if|for|while)$/.test(word);
    while (at != null && at < limit && source[at] !== close && !/[;\n]/.test(source[at])) {
      const body = bodies && /[[{]/.test(source[at]);
      at = tokenEnd(at, "(");
      if (!body || at == null) continue;
      const next = endOf(/\s*else(?![\p{L}\p{N}_-])/uy, source, at);
      if (!next) break;
      at = next;
    }
    return at;
  }
  return scan;
}

/**
 * A `#table(...)` or `#grid(...)` call starting at `start`, or null when there is none or its end is unsure.
 * `rows` is null when the layout is computed. A cell is `text`, a `list` of one-line items, or protected `code`.
 * `comments` maps the start of each native comment to its end.
 * `code` accepts the hashless spelling only inside an already owned code argument.
 */
export function typstTableAt(source, start, limit, comments, code = false) {
  const head = (code ? /^(table|grid)(?=\()/ : /^#(table|grid)(?=\()/).exec(source.slice(start, start + 7));
  if (!head) return null;
  const family = head[1];
  const scan = typstScanner(source, limit, comments, true), { tokenEnd, groupEnd } = scan;
  /** Trimmed ranges between the commas of a `(` group. An empty place is null. */
  function split(open) {
    const parts = [];
    let first = null, last = null;
    for (let at = open + 1; at != null && at < limit;) {
      const char = source[at], comment = comments.has(at);
      if (!comment && (char === "," || char === ")")) {
        parts.push(first == null ? null : [first, last]);
        if (char === ")") return { to: at + 1, parts };
        first = null; at++; continue;
      }
      const next = tokenEnd(at, "(");
      if (!comment && !/\s/.test(char)) { first ??= at; last = next; }
      at = next;
    }
    return null;
  }
  /** Arguments in parentheses, then trailing content blocks. */
  function call(at) {
    const args = [];
    if (source[at] === "(") {
      const group = split(at);
      if (!group) return null;
      args.push(...group.parts);
      if (args.at(-1) === null) args.pop();
      at = group.to;
    }
    while (source[at] === "[") {
      const end = groupEnd(at);
      if (end == null) return null;
      args.push([at, end]); at = end;
    }
    return { to: at, args };
  }
  function columnCount(from, to) {
    while (/\s/.test(source[from])) from++;
    const text = source.slice(from, to);
    if (/^[1-9]\d*$/.test(text)) return Number(text);
    if (track.test(text)) return 1;
    const group = source[from] === "(" ? split(from) : null;
    if (group?.to !== to) return null;
    const parts = group.parts;
    // `(2)` is a plain number, `(auto,)` is an array of one.
    if (parts.length === 1) return parts[0] && columnCount(...parts[0]);
    if (parts.at(-1) === null) parts.pop();
    return parts.length && parts.every(part => part && track.test(source.slice(...part))) ? parts.length : null;
  }
  function literalCell(from, to) {
    const inside = source.slice(from + 1, to - 1);
    // Line breaks and indentation next to the brackets are layout. Spaces on the text's own line stay editable.
    const lead = /^\s*\n[ \t]*(?![\s/])/.exec(inside)?.[0].length ?? 0;
    const tail = /(?:\r?\n[ \t]*)+$/.exec(inside.slice(lead))?.[0].length ?? 0;
    const body = [from + 1 + lead, to - 1 - tail];
    return { from, to, body, kind: scan.unclear ? "code" : list.test(source.slice(...body)) ? "list" : "text" };
  }
  /** A `table.cell(...)` call with its literal spans, or null when its place is computed. */
  function elementCell(from, to, args) {
    /** @type {Record<string, number>} */
    const spans = {}, body = args.at(-1) ?? [from, to];
    let literal = source[body[0]] === "[" && body[1] === to;
    for (const item of args) {
      const text = item ? source.slice(...item) : "..";
      // HTML stops at 1000 columns, so a longer span would be drawn wrong.
      const span = /^(colspan|rowspan)\s*:\s*([1-9]\d{0,2})$/.exec(text);
      if (span && !(span[1] in spans)) spans[span[1]] = Number(span[2]);
      else if (/^(?:\.\.|(?:colspan|rowspan|x|y)\s*:)/.test(text)) return null;
      else if (item !== body && !argumentName.test(text)) literal = false;
    }
    scan.unclear = false;
    literal &&= groupEnd(body[0]) === to;
    return { ...(literal ? literalCell(...body) : { body: [from, to], kind: "code" }), from, to, ...spans };
  }
  /** Rows of cells as Typst places them, or null unless every row, header and footer is exactly full. */
  function place({ cells, edges }, columns) {
    /** @type {any[][]} */
    const rows = [[]];
    /** @type {number[]} */
    const filled = []; // The last row that each column is taken in, counted from one.
    let column = 0;
    for (let index = 0; index <= cells.length; index++) {
      for (; column === columns || filled[column] >= rows.length; column++) {
        if (column < columns) continue;
        if (!rows.at(-1).length) return null; // Spans from above cover this whole row.
        rows.push([]); column = -1;
      }
      if ((index === cells.length || edges.includes(index)) && filled.some(row => row >= rows.length)) return null;
      if (index === cells.length) break;
      const { colspan = 1, rowspan = 1 } = cells[index];
      for (const end = column + colspan; column < end; column++) {
        if (column >= columns || filled[column] >= rows.length) return null;
        filled[column] = rows.length + rowspan - 1;
      }
      rows.at(-1).push(cells[index]);
    }
    return rows.slice(0, -1);
  }
  /** Cells in source order, or null when the place of one is computed. */
  function layout(args, nested) {
    const cells = [], edges = [];
    let columns = null;
    for (const arg of args) {
      if (!arg) return null;
      const [from, to] = arg, text = source.slice(from, to);
      const named = argumentName.exec(text);
      if (named) {
        if (nested || named[1] !== "columns") continue;
        if (columns != null) return null;
        columns = columnCount(from + named[0].length, to);
        if (columns == null) return null;
        continue;
      }
      const element = /^(table|grid)\.([\w-]+)/.exec(text);
      if (element) {
        const inner = call(from + element[0].length), name = element[2];
        if (element[1] !== family || inner?.to !== to) return null;
        if (name === "hline" || name === "vline") continue;
        if (name === "cell") {
          const cell = elementCell(from, to, inner.args);
          if (!cell) return null;
          cells.push(cell);
          continue;
        }
        const group = !nested && (name === "header" || name === "footer") ? layout(inner.args, true) : null;
        if (!group) return null;
        edges.push(cells.length, cells.length + group.cells.length);
        cells.push(...group.cells);
        continue;
      }
      scan.unclear = false;
      if (text[0] === "[" && groupEnd(from) === to) { cells.push(literalCell(from, to)); continue; }
      // A spread, an array, or an element imported from `table`.
      if (/^(?:\.\.|\(|(?:cell|header|footer|hline|vline)(?![\w-]))/.test(text)) return null;
      cells.push({ from, to, body: arg, kind: "code" });
    }
    return { cells, edges, columns };
  }

  const table = call(start + head[0].length);
  // `#table(...).field` is a program, not a table.
  if (!table || table.to > limit || source[table.to] === "." && endOf(identifier, source, table.to + 1)) return null;
  const named = endOf(/[ \t]*<[\p{L}_][\w:.-]*>/uy, source, table.to);
  const to = named && named <= limit ? named : table.to;
  const found = layout(table.args, false), columns = found?.columns;
  return { to, rows: columns && found.cells.length ? place(found, columns) : null };
}
