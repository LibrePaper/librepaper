import { Plugin } from "prosemirror-state";
import { fingerprint, minimalChange } from "./native.js";

// Literal HTML tables in Markdown and Quarto. Only <table>, <thead>, <tbody>,
// <tfoot>, <tr>, <th> and <td> around plain-text cells are editable. Anything
// else returns null and the block is parsed as it was before. Cell text is
// HTML: Markdown syntax inside a cell is literal, and only &amp; &lt; &gt;
// &quot; &#x27; and decimal references to printable ASCII are decoded.

const ENVIRONMENT = "markdown-html-table";
const entities = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#x27;": "'" };
const attributePattern = String.raw`(?:\s+[A-Za-z_:][-\w:.]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>\x60]+))?)*\s*>`;

function openTag(source, at, name) {
  const pattern = new RegExp(`<${name}${attributePattern}`, "iy");
  pattern.lastIndex = at;
  const match = pattern.exec(source);
  return match ? { end: at + match[0].length, attrs: match[0] } : null;
}

function closeTag(source, at, name) {
  const pattern = new RegExp(`</${name}\\s*>`, "iy");
  pattern.lastIndex = at;
  const match = pattern.exec(source);
  return match ? at + match[0].length : null;
}

// Whitespace and comments between structural tags carry no content.
function skipFiller(source, at) {
  const pattern = /\s+|<!--[\s\S]*?-->/y;
  let cursor = at;
  while (cursor < source.length) {
    pattern.lastIndex = cursor;
    const match = pattern.exec(source);
    if (!match) break;
    cursor += match[0].length;
  }
  return cursor;
}

function spanValue(attrs, name) {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\\x60]+))`, "i").exec(attrs);
  const value = match ? (match[1] ?? match[2] ?? match[3]).trim() : "";
  return /^[1-9]\d*$/.test(value) ? Number(value) : null;
}

const decodeEntity = entity => {
  const code = Number(/^&#(\d{2,3});$/.exec(entity)?.[1]);
  return entities[entity] ?? (code >= 32 && code <= 126 ? String.fromCharCode(code) : null);
};

// Unknown entities return null, so the caller keeps the source instead of guessing.
function decodeEntities(inner) {
  let known = true;
  const text = inner.replace(/&[#A-Za-z0-9]+;/g, entity => {
    const character = decodeEntity(entity);
    if (character == null) known = false;
    return character ?? entity;
  });
  return known ? text : null;
}

/** Map each decoded text boundary to its source offset, or return null if it does not match. */
export function htmlTextSourceOffsets(source, value, from) {
  const entity = /&[#A-Za-z0-9]+;/y;
  const offsets = [0];
  let cursor = from;
  for (const character of value) {
    entity.lastIndex = cursor;
    const reference = entity.exec(source)?.[0];
    const native = reference ?? character;
    if (reference ? decodeEntity(reference) !== character : !source.startsWith(character, cursor)) return null;
    cursor += native.length;
    // The interior of a surrogate pair has no source boundary.
    for (let part = 1; part <= character.length; part++) offsets.push(part === character.length ? cursor - from : null);
  }
  return { end: cursor, offsets };
}

// Trimmed span of one cell's content, with its decoded text.
function htmlCellText(content) {
  const start = content.match(/^\s*/)[0].length;
  const end = content.length - content.slice(start).match(/\s*$/)[0].length;
  const text = decodeEntities(content.slice(start, end));
  return text == null ? null : { start, end, text };
}

const escapeHtmlText = value => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function parseCell(raw, at, format) {
  const name = ["td", "th"].find(tag => openTag(raw, at, tag));
  if (!name) return null;
  const open = openTag(raw, at, name);
  const closer = new RegExp(`</${name}\\s*>`, "gi");
  closer.lastIndex = open.end;
  const close = closer.exec(raw);
  if (!close) return null;
  const content = raw.slice(open.end, close.index);
  // Child elements, comments, scripts and nested tables all contain "<".
  if (content.includes("<")) return null;
  const decoded = htmlCellText(content);
  if (!decoded) return null;
  const leading = content.slice(0, decoded.start), trailing = content.slice(decoded.end);
  const header = name === "th";
  const paragraph = {
    type: "paragraph",
    attrs: { raw: content, format, leading, trailing },
    content: decoded.text ? [{ type: "text", text: decoded.text }] : [],
  };
  const cell = {
    type: "table_cell",
    attrs: {
      raw: content, format, sourceFrom: open.end, sourceTo: close.index,
      visibleText: decoded.text, alignment: "", leading, trailing, header,
      colspan: spanValue(open.attrs, "colspan"), rowspan: spanValue(open.attrs, "rowspan"),
      coveredByRowspan: null, stroke: null,
    },
    content: [paragraph],
  };
  cell.attrs.original = fingerprint(cell);
  return { cell, end: close.index + close[0].length };
}

function parseRow(raw, at, format) {
  const open = openTag(raw, at, "tr");
  if (!open) return null;
  const cells = [];
  let cursor = skipFiller(raw, open.end);
  while (!closeTag(raw, cursor, "tr")) {
    const parsed = parseCell(raw, cursor, format);
    if (!parsed) return null;
    cells.push(parsed.cell);
    cursor = skipFiller(raw, parsed.end);
  }
  if (!cells.length) return null;
  const end = closeTag(raw, cursor, "tr");
  const row = { type: "table_row", attrs: { raw: raw.slice(at, end), header: false }, content: cells };
  return { row, end };
}

/** Parses one literal <table> block into an editable table node, or returns null. */
export function parseMarkdownHtmlTable(raw, format) {
  if (typeof raw !== "string") return null;
  const leading = raw.match(/^\s*/)[0];
  const trailing = raw.match(/\s*$/)[0];
  const start = leading.length, end = raw.length - trailing.length;
  if (end <= start) return null;
  const open = openTag(raw, start, "table");
  if (!open) return null;
  const rows = [];
  let cursor = skipFiller(raw, open.end);
  for (;;) {
    const tableEnd = closeTag(raw, cursor, "table");
    if (tableEnd != null) {
      if (tableEnd !== end) return null;
      break;
    }
    const group = ["thead", "tbody", "tfoot"].find(name => openTag(raw, cursor, name));
    if (group) {
      cursor = skipFiller(raw, openTag(raw, cursor, group).end);
      while (!closeTag(raw, cursor, group)) {
        const parsed = parseRow(raw, cursor, format);
        if (!parsed) return null;
        rows.push(parsed.row);
        cursor = skipFiller(raw, parsed.end);
      }
      cursor = skipFiller(raw, closeTag(raw, cursor, group));
      continue;
    }
    const parsed = parseRow(raw, cursor, format);
    if (!parsed) return null;
    rows.push(parsed.row);
    cursor = skipFiller(raw, parsed.end);
  }
  if (!rows.length) return null;
  const table = {
    type: "table",
    attrs: { raw, format, environment: ENVIRONMENT, leading, trailing, original: "" },
    content: rows,
  };
  table.attrs.original = fingerprint(table);
  return table;
}

const typeName = node => node.type?.name || node.type;
const nodeChildren = node => typeof node.childCount === "number" && typeof node.child === "function"
  ? Array.from({ length: node.childCount }, (_, i) => node.child(i))
  : node.content || [];

// Whole-table rendering serves recovery drafts and unchanged blocks. Edits are
// planned by htmlCellChange. Formatting has no source form here, but the text a
// person sees is always kept, never replaced by the cell's older source.
function serializeHtmlCell(cell) {
  if (cell.attrs?.original && fingerprint(cell.toJSON ? cell.toJSON() : cell) === cell.attrs.original) return cell.attrs.raw;
  const paragraph = nodeChildren(cell)[0];
  const raw = cell.attrs?.raw;
  if (!paragraph || typeName(paragraph) !== "paragraph" || typeof raw !== "string") return null;
  const parsed = htmlCellText(raw);
  if (!parsed) return null;
  const visible = nodeChildren(paragraph).map(child => child.text ?? child.attrs?.raw ?? child.attrs?.value ?? "").join("");
  const change = minimalChange(parsed.text, visible);
  const offsets = htmlTextSourceOffsets(raw, parsed.text, parsed.start)?.offsets;
  const from = offsets?.[change.from], to = offsets?.[change.to];
  const inner = raw.slice(parsed.start, parsed.end);
  let next = Number.isInteger(from) && Number.isInteger(to)
    ? inner.slice(0, from) + escapeHtmlText(change.insert) + inner.slice(to) : null;
  // A bare "&" beside typed "amp;" would form an entity.
  if (next == null || decodeEntities(next) !== visible) next = escapeHtmlText(visible);
  return raw.slice(0, parsed.start) + next + raw.slice(parsed.end);
}

/** Native source for an edited literal HTML table, or null to decline. */
export function serializeHtmlTable(table) {
  const source = table.attrs?.raw;
  if (typeof source !== "string") return null;
  const edits = [];
  for (const row of nodeChildren(table)) {
    for (const cell of nodeChildren(row)) {
      const from = cell.attrs.sourceFrom, to = cell.attrs.sourceTo;
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > source.length) return null;
      const replacement = serializeHtmlCell(cell);
      if (replacement == null) return null;
      const expected = source.slice(from, to);
      if (expected !== replacement) edits.push({ from, to, expected, insert: replacement });
    }
  }
  edits.sort((a, b) => a.from - b.from);
  for (let i = 1; i < edits.length; i++) if (edits[i - 1].to > edits[i].from) return null;
  let result = source;
  for (const edit of [...edits].reverse()) {
    if (result.slice(edit.from, edit.to) !== edit.expected) return null;
    result = result.slice(0, edit.from) + edit.insert + result.slice(edit.to);
  }
  return result;
}

/** Whether a document position lies in a literal HTML table, at any nesting depth. */
export const insideHtmlTable = (doc, pos) => {
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth--) {
    if ($pos.node(depth).attrs.environment === ENVIRONMENT) return true;
  }
  return false;
};

// What splitBlocks takes for the start of a block, up to the character that completes it.
const blockMarker = /^[ \t]*(?:>|#{1,6}[ \t]|(?:[-+*]|\d+[.)]|\(\d+\))[ \t]|[:~][ \t]|`{3}|~{3}|:{3}|\$\$|\[[^\]\r\n]+\]:[ \t])/;

/**
 * Splice for a text change inside one literal HTML cell, at any nesting depth.
 * Returns undefined outside such a table and null when the change must be declined.
 */
export function htmlCellChange(doc, pos, source, { from, to }, oldText, newText) {
  if (!insideHtmlTable(doc, pos)) return undefined;
  const expected = source.slice(from, to);
  if (decodeEntities(expected) !== oldText || /[\r\n]/.test(newText)) return null;
  let insert = oldText === newText ? expected : escapeHtmlText(newText);
  const before = source.slice(Math.max(0, from - 200), from), after = source.slice(to, to + 200);
  const $pos = doc.resolve(pos), cellText = $pos.parent.textContent, whole = oldText === cellText;
  const left = cellText.slice(0, $pos.parentOffset), right = cellText.slice($pos.parentOffset + oldText.length);
  // The parser trims a cell that holds only spaces, so all of them are written as references.
  if (/^ +$/.test(left + newText + right)) {
    const spacesBefore = new RegExp(`(?:&#32;| ){${left.length}}$`).exec(before)?.[0];
    const spacesAfter = new RegExp(`^(?:&#32;| ){${right.length}}`).exec(after)?.[0];
    if (spacesBefore == null || spacesAfter == null) return null;
    const textFrom = from - spacesBefore.length, textTo = to + spacesAfter.length;
    return { from: textFrom, to: textTo, expected: source.slice(textFrom, textTo),
      insert: "&#32;".repeat(left.length + newText.length + right.length) };
  }
  // Text typed beside a bare "&" must not turn it into an entity.
  const ampersand = /&[#A-Za-z0-9]*$/.exec(before)?.[0];
  if (ampersand && /^&[#A-Za-z0-9]+;/.test(ampersand + insert + after)) return null;
  // A blank line would end the HTML block and split the table.
  // Emptying the cell removes that line. Inside longer text the line stays visible, so decline.
  const blanks = /\n([ \t]*)$/.exec(before)?.[1], lineEnd = /^[ \t]*\r?\n/.exec(after)?.[0];
  if (!insert.trim() && blanks != null && lineEnd) {
    if (!whole || newText) return null;
    const lineFrom = from - blanks.length, lineTo = to + lineEnd.length;
    return { from: lineFrom, to: lineTo, expected: source.slice(lineFrom, lineTo), insert: "" };
  }
  // A block marker at the start of a source line would also split the table.
  // Writing one of its typed characters as a reference keeps the same text.
  const line = before.lastIndexOf("\n") + 1, lead = before.slice(line);
  const marker = line ? blockMarker.exec(lead + insert + after)?.[0].length : 0;
  if (marker > lead.length) {
    const at = Math.min(marker - lead.length, insert.length) - 1;
    if (at < 0) {
      // Deleting text immediately before an existing Markdown block marker
      // can expose that marker at the start of a cell line (for example,
      // `a- b` -> `- b`). Extend the splice over just the first marker byte.
      const exposed = after[0];
      if (insert || !/[\-+*#>0-9]/.test(exposed || "") || to >= source.length) return null;
      const expandedTo = to + exposed.length;
      insert = `&#${exposed.charCodeAt(0)};`;
      if (decodeEntities(insert) !== exposed || !right.startsWith(exposed)) return null;
      return { from, to: expandedTo, expected: source.slice(from, expandedTo), insert };
    }
    insert = `${insert.slice(0, at)}&#${insert.charCodeAt(at)};${insert.slice(at + 1)}`;
    if (decodeEntities(insert) !== newText) return null;
  }
  return { from, to, expected, insert };
}

const collectHtmlTables = tables => node => {
  if (node.attrs.environment !== ENVIRONMENT) return !node.isTextblock;
  tables.push(node);
  return false;
};
const htmlTables = blocks => {
  const tables = [], visit = collectHtmlTables(tables);
  for (const { node } of blocks) if (visit(node)) node.descendants(visit);
  return tables;
};

/** Marks, breaks and inline atoms have no source form in a literal HTML cell. */
export function htmlTablesArePlain(blocks) {
  return htmlTables(blocks).every(table => {
    let plain = true;
    table.descendants(node => { if (node.isInline && (!node.isText || node.marks.length)) plain = false; });
    return plain;
  });
}

/** Whole-block rendering may carry literal HTML tables along, but never an edit to one. */
export function htmlTablesAreUnchanged({ oldChanged, newChanged }) {
  const before = htmlTables(oldChanged);
  return htmlTables(newChanged).every(table => before.some(old => old.eq(table)));
}

// Positions in the final document that a transaction's steps changed.
function changedRanges(tr) {
  const ranges = [];
  tr.steps.forEach((step, index) => {
    const later = tr.mapping.slice(index + 1);
    const add = (from, to) => ranges.push([later.map(from, -1), later.map(to, 1)]);
    let moved = false;
    step.getMap().forEach((_from, _to, from, to) => { moved = true; add(from, to); });
    // Mark steps have an empty map.
    if (!moved && Number.isInteger(step.from) && Number.isInteger(step.to)) add(step.from, step.to);
  });
  return ranges;
}

/**
 * Formatting has no source form in a literal HTML cell. Pasted content becomes one
 * line of plain text, and a command that would add formatting does nothing, so no
 * declined edit is left pending.
 */
export function htmlTablePlugin() {
  // ProseMirror calls transformPasted for drops too, without the drop position.
  let dropPos = null;
  return new Plugin({
    filterTransaction(tr) {
      if (tr.storedMarks?.length && insideHtmlTable(tr.doc, tr.selection.from)) return false;
      return changedRanges(tr).every(([from, to]) => {
        const tables = [];
        tr.doc.nodesBetween(from, to, collectHtmlTables(tables));
        return htmlTablesArePlain(tables.map(node => ({ node })));
      });
    },
    props: {
      handleDOMEvents: {
        drop(view, event) {
          dropPos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null;
          // The drop is handled synchronously, so a later paste uses the caret again.
          queueMicrotask(() => { dropPos = null; });
          return false;
        },
      },
      transformPasted(slice, view) {
        const { doc, selection } = view.state;
        if (!insideHtmlTable(doc, dropPos ?? selection.from)) return slice;
        const text = slice.content.textBetween(0, slice.content.size, "\n", node => String(node.attrs.value ?? " "));
        const line = /[\r\n]/.test(text) ? text.split(/[\r\n]+/).map(part => part.trim()).filter(Boolean).join(" ") : text;
        const { schema } = doc.type;
        return schema.nodes.paragraph.create(null, line ? schema.text(line) : null).slice(0);
      },
    },
  });
}
