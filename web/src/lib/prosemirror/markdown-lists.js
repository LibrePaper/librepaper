import { fingerprint } from "./native.js";
// Nested Markdown and Quarto lists. A row is a child of the previous item when
// its indent column lies between that item's content column and three columns
// past it; a row is a sibling when its indent equals an open level's indent.
// Every other shape declines, so the caller keeps the literal paragraph.
const ROW = /^([ \t]*)([-+*]|\d+[.)])([ \t]+)/;
const LIST_TYPES = ["ordered_list", "bullet_list"];

export function columnWidth(text) {
  let column = 0;
  for (const char of text) column = char === "\t" ? column + 4 - (column % 4) : column + 1;
  return column;
}

// Trailing text that parseBlock keeps outside the list body.
export function listTrail(raw) {
  const emptyLastItem = /(?:^|\r?\n)[ \t]*(?:[-+*]|\d+[.)])([ \t]+)(\r?\n*)$/.exec(raw);
  return emptyLastItem ? emptyLastItem[2] : raw.match(/\s*$/)?.[0] || "";
}

function markerInfo(prefix) {
  const match = ROW.exec(prefix ?? "");
  if (!match || match[0] !== prefix) return null;
  const bullet = match[2];
  const ordered = /^\d/.test(bullet);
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
    const children = [make("paragraph", {}, inlineOf(body.slice(item.textStart, item.textEnd)))];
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
    lines.push(prefix + (paragraph ? inline(paragraph.content || []) : ""));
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
