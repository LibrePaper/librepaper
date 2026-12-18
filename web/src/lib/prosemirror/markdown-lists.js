import { fingerprint, restoreParagraphStart } from "../prosemirror-shared/native.js";
// Nested Markdown and Quarto lists. A row is a child of the previous item when
// its indent column lies between that item's content column and three columns
// past it; a row is a sibling when its indent equals an open level's indent.
// Every other shape declines, so the caller keeps the literal paragraph.
const ROW = /^([ \t]*)([-+*]|#(?:[.)])|(?:\d+|[A-Za-z]+)[.)]|\([A-Za-z0-9]+\))([ \t]+)/;
const LIST_TYPES = ["ordered_list", "bullet_list"];

export function markdownListMarker(row) {
  const match = ROW.exec(row ?? "");
  if (!match) return null;
  const token = match[2];
  const bullet = /^[-+*]$/.test(token);
  return { marker: match[0], token, text: row.slice(match[0].length), ordered: !bullet, bullet,
    indentation: match[1], spacing: match[3] };
}

function romanValue(value) {
  const symbols = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
  const lower = value.toLowerCase();
  if (!/^(?=[ivxlcdm]+$)m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/i.test(value)) return null;
  let total = 0;
  for (let i = 0; i < lower.length; i++) total += (symbols[lower[i]] < (symbols[lower[i + 1]] || 0) ? -1 : 1) * symbols[lower[i]];
  return total;
}

/** Reject isolated letter/roman/hash rows and ordinary sentence initials. */
export function validMarkdownListRows(rows) {
  if (!rows.length) return false;
  const markers = rows.map(markdownListMarker);
  if (markers.some(marker => !marker)) return false;
  const first = markers[0];
  if (markers.some(marker => marker.ordered !== first.ordered || marker.bullet !== first.bullet)) return false;
  if (!first.ordered) return true;
  const tokens = markers.map(marker => marker.token);
  if (tokens.every(token => /^[0-9]+[.)]$/.test(token) || /^\([0-9]+\)$/.test(token))) return true;
  if (tokens.every(token => /^#[.)]$/.test(token))) return tokens.length >= 2;
  if (tokens.length < 2) return false;
  if (tokens.some(token => /^\([A-Za-z0-9]+\)$/.test(token))) return false;
  const bare = tokens.map(token => token.slice(0, -1));
  const delimiter = first.token.at(-1);
  if (tokens.some(token => token.at(-1) !== delimiter)) return false;
  if (bare.every(token => /^[A-Za-z]$/.test(token)) && bare.every((token, index) => index === 0 || token === String.fromCharCode(bare[index - 1].charCodeAt(0) + 1))) {
    if (bare[0] === bare[0].toUpperCase() && delimiter === "." && markers[0].spacing.length < 2) return false;
    return true;
  }
  const roman = bare.map(romanValue);
  return roman.every((value, index) => value != null && (index === 0 || value === roman[index - 1] + 1));
}

export function markdownOrderedListAttributes(markers) {
  const parsed = markers.map(marker => markdownListMarker(marker));
  if (!parsed.length || parsed.some(item => !item?.ordered)) return {};
  const tokens = parsed.map(item => item.token);
  const numeric = tokens.map(token => /^(\d+)[.)]$/.exec(token));
  if (numeric.every(Boolean)) return Number(numeric[0][1]) > 1 ? { start: Number(numeric[0][1]) } : {};
  if (tokens.every(token => /^#[.)]$/.test(token))) return {};
  const bare = tokens.map(token => token.slice(0, -1));
  const delimiter = parsed[0].token.at(-1);
  if (bare.every(token => /^[A-Za-z]$/.test(token)) && bare.every((token, index) => index === 0 || token === String.fromCharCode(bare[index - 1].charCodeAt(0) + 1))) {
    return { type: bare[0] === bare[0].toUpperCase() ? "A" : "a", start: bare[0].toLowerCase().charCodeAt(0) - 96, "data-marker-delimiter": delimiter };
  }
  const roman = bare.map(romanValue);
  if (roman.every((value, index) => value != null && (index === 0 || value === roman[index - 1] + 1))) {
    return { type: bare[0] === bare[0].toUpperCase() ? "I" : "i", start: roman[0], "data-marker-delimiter": delimiter };
  }
  return {};
}

function romanText(number) {
  if (!Number.isInteger(number) || number < 1 || number > 3999) return null;
  /** @type {[number, string][]} */
  const values = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
  let output = "";
  for (const [value, token] of values) while (number >= value) { output += token; number -= value; }
  return output;
}

export function nextMarkdownListMarker(markers) {
  const parsed = markers.map(marker => markdownListMarker(marker)).filter(Boolean);
  const last = parsed.at(-1);
  if (!last) return "1. ";
  if (!last.ordered) return `${last.token}${last.spacing}`;
  const sourceTokens = parsed.map(item => item.token);
  const delimiter = last.token.at(-1);
  const spacing = last.spacing;
  if (sourceTokens.every(token => /^#[.)]$/.test(token))) return `${last.token}${spacing}`;
  if (sourceTokens.every(token => /^\d+[.)]$/.test(token))) {
    const values = sourceTokens.map(token => Number(token.slice(0, -1)));
    return `${values.every(value => value === values[0]) ? values[0] : values.at(-1) + 1}${delimiter}${spacing}`;
  }
  const bare = sourceTokens.map(token => token.slice(0, -1));
  if (bare.every(token => /^[A-Za-z]$/.test(token))) {
    const next = String.fromCharCode(bare.at(-1).charCodeAt(0) + 1);
    return `${next}${delimiter}${spacing}`;
  }
  const roman = bare.map(romanValue);
  if (roman.every(value => value != null)) {
    const rendered = romanText(roman.at(-1) + 1);
    return rendered ? `${bare[0] === bare[0].toUpperCase() ? rendered.toUpperCase() : rendered}${delimiter}${spacing}` : `1.${spacing}`;
  }
  return `1.${spacing}`;
}

export function columnWidth(text) {
  let column = 0;
  for (const char of text) column = char === "\t" ? column + 4 - (column % 4) : column + 1;
  return column;
}

// Trailing text that parseBlock keeps outside the list body.
export function listTrail(raw, preserveItemSpaces = false) {
  const emptyLastItem = /(?:^|\r?\n)[ \t]*(?:[-+*]|(?:\d+|[A-Za-z]+|#)[.)]|\(\d+\))([ \t]+)((?:\r?\n[ \t]*)*)$/.exec(raw);
  if (emptyLastItem) return emptyLastItem[2];
  if (!preserveItemSpaces) return raw.match(/\s*$/)?.[0] || "";
  // Horizontal spaces before a final line ending belong to the editable list
  // item. Keep only line endings and indentation outside the parsed rows.
  return /(?:\r?\n[ \t]*)+$/.exec(raw)?.[0] || "";
}

function markerInfo(prefix) {
  const match = ROW.exec(prefix ?? "");
  if (!match || match[0] !== prefix) return null;
  const bullet = match[2];
  const ordered = !/^[-+*]$/.test(bullet);
  return {
    prefix,
    width: columnWidth(match[1]),
    ordered,
    key: ordered ? bullet.slice(-1) : bullet,
    number: ordered ? Number(bullet.slice(0, -1)) : null,
    spacing: match[3],
  };
}

// Returns {ordered, start, end, items:[{marker, start, textStart, textEnd, lineEnd, child}]}
// with offsets relative to body, or null when the body declines.
export function parseNestedListTree(body) {
  const rows = [];
  for (let start = 0; ;) {
    const newline = body.indexOf("\n", start);
    let textEnd = newline < 0 ? body.length : newline;
    if (newline > start && body[newline - 1] === "\r") textEnd--;
    const value = body.slice(start, textEnd);
    const match = ROW.exec(value);
    if (!match) return null;
    rows.push({
      start, textEnd, next: newline < 0 ? body.length : newline + 1,
      value,
      prefix: match[0], textStart: start + match[0].length,
      indented: match[1] !== "", indentWidth: columnWidth(match[1]), contentCol: columnWidth(match[0]),
      info: markerInfo(match[0]),
    });
    if (newline < 0) break;
    start = newline + 1;
  }
  if (rows[0].indented || !rows.some(row => row.indented)) return null;
  const levels = [{ col: 0, items: [] }];
  let previous = null;
  for (const row of rows) {
    const index = levels.findLastIndex(level => level.col === row.indentWidth);
    let level;
    if (index >= 0) {
      level = levels[index];
      levels.length = index + 1;
    } else {
      if (!previous || row.indentWidth < previous.row.contentCol || row.indentWidth > previous.row.contentCol + 3) return null;
      level = { col: row.indentWidth, items: [] };
      previous.child = level;
      levels.push(level);
    }
    if (level.items.length && level.key !== row.info.key) return null;
    if (!level.items.length) Object.assign(level, { key: row.info.key, ordered: row.info.ordered });
    previous = { row, child: null };
    level.items.push(previous);
  }
  const validLevels = level => validMarkdownListRows(level.items.map(item => item.row.value)) &&
    level.items.every(item => !item.child || validLevels(item.child));
  if (!validLevels(levels[0])) return null;
  const build = level => {
    const items = level.items.map(({ row, child }) => ({
      marker: row.prefix, start: row.start, textStart: row.textStart, textEnd: row.textEnd, lineEnd: row.next,
      child: child ? build(child) : null,
    }));
    const last = items.at(-1);
    return { ordered: level.ordered, items, start: items[0].start, end: last.child ? last.child.end : last.textEnd };
  };
  return build(levels[0]);
}

const make = (type, attrs, content) => ({ type, attrs, content });

function listNode(tree, body, format, inlineOf) {
  const content = tree.items.map(item => {
    const raw = body.slice(item.textStart, item.textEnd);
    const children = [make("paragraph", { raw }, inlineOf(raw))];
    if (item.child) {
      const nested = listNode(item.child, body, format, inlineOf);
      nested.attrs.raw = body.slice(item.child.start, item.child.end);
      nested.attrs.original = fingerprint(nested);
      children.push(nested);
    }
    return make("list_item", { raw: item.marker }, children);
  });
  return make(tree.ordered ? "ordered_list" : "bullet_list", { format }, content);
}

// Parse a Markdown or Quarto list body whose rows nest. Callers wrap the
// result with source attributes; flat lists never reach this path.
export function parseNestedList(body, format, inlineOf) {
  if (format !== "markdown" && format !== "quarto") return null;
  const tree = parseNestedListTree(body);
  return tree ? listNode(tree, body, format, inlineOf) : null;
}

// JSON-side test only (serialized nodes); live ProseMirror nodes use childCount.
export function hasNestedItems(list) {
  return (list.content || []).some(item => (item.content || []).length > 1);
}

// Items with a nested block, or a stored marker that is indented (a lifted item
// still carrying its old indentation). Flat parsing never stores an indented raw.
export function needsNestedRender(list) {
  return hasNestedItems(list) || (list.content || []).some(item => /^[ \t]/.test(item.attrs?.raw || ""));
}

// Serialized lines of a list. Unchanged nested lists keep their source rows
// when their first indent still fits under the parent's content column.
function listLines(list, options, parentColumn) {
  const { format, newline, inline, renderBlock } = options;
  const raw = list.attrs?.raw;
  if (parentColumn != null && raw && list.attrs.original === fingerprint(list)) {
    const rows = raw.split(/\r?\n/);
    const first = ROW.exec(rows[0]);
    if (first && columnWidth(first[1]) >= parentColumn && columnWidth(first[1]) <= parentColumn + 3) return rows;
  }
  const ordered = list.type === "ordered_list";
  const items = (list.content || []).map(item => ({ item, info: markerInfo(item.attrs?.raw) }));
  const style = items.find(({ info }) => info && info.ordered === ordered)?.info;
  const key = style?.key ?? (ordered ? "." : "-");
  const spacing = style?.spacing ?? " ";
  let column = 0;
  if (parentColumn != null) {
    const width = style?.width;
    column = width != null && width >= parentColumn && width <= parentColumn + 3 ? width : parentColumn;
  }
  const lines = [];
  let number = 0;
  for (const { item, info } of items) {
    const keep = info && info.ordered === ordered && info.key === key && info.width === column;
    if (keep && ordered) number = info.number;
    const prefix = keep ? info.prefix : " ".repeat(column) + (ordered ? `${++number}${key}` : key) + spacing;
    const children = item.content || [];
    const paragraph = children[0]?.type === "paragraph" ? children[0] : null;
    lines.push(prefix + (paragraph ? restoreParagraphStart(paragraph, inline(paragraph.content || []), format) : ""));
    for (const child of children.slice(paragraph ? 1 : 0)) {
      if (LIST_TYPES.includes(child.type)) lines.push(...listLines(child, options, columnWidth(prefix)));
      else lines.push(...renderBlock(child).split(/\r?\n/));
    }
  }
  return lines;
}

export function renderNestedList(list, options) {
  return listLines(list, options, null);
}
