// The literal text of `tbl-cap` and `tbl-subcap` in a code cell: one quoted value, or a flow or
// block list of quoted values. An option in any other form has no fields and stays source.
import { readValue } from "./quarto-metadata-nested.js";

const FLOW_ITEM = /[ \t]*("(?:[^"\\]|\\["\\])*"|'(?:[^']|'')*')[ \t]*([,\]])/y;

function readQuoted(text, start) {
  const value = readValue(text, start);
  return value?.quote ? value : null;
}

function flowItems(text, start) {
  const items = [];
  let match;
  FLOW_ITEM.lastIndex = 1;
  while ((match = FLOW_ITEM.exec(text))) {
    items.push(readQuoted(match[1], start + match.index + match[0].indexOf(match[1])));
    if (match[2] === "]") return /^(?:[ \t]+#.*)?[ \t]*$/.test(text.slice(FLOW_ITEM.lastIndex)) ? items : null;
  }
  return null;
}

/** The items up to the next option, which starts right after `lead`, or the first line of code. */
function blockItems(rows, index, lead) {
  const items = [];
  let indent = null, next = index + 1;
  for (; next < rows.length && /^[ \t]*(?:#\||\/\/\||%%\|)/.test(rows[next].value); next++) {
    const { value: row, from } = rows[next], content = row.startsWith(lead) ? row.slice(lead.length) : "";
    if (/^[A-Za-z]/.test(content)) break;
    const dash = /^( *)- +/.exec(content);
    if (!dash || (indent ??= dash[1]) !== dash[1]) return null;
    const start = lead.length + dash[0].length, item = readQuoted(row.slice(start), from + start);
    if (!item) return null;
    items.push(item);
  }
  return items.length ? { items, next } : null;
}

/** The captions of the option at `rows[index]` and the index of the row after it, or null when it has to stay source. */
export function tableCaptionFields(rows, index, { key, value, valueStart }) {
  const { value: row, from } = rows[index], start = from + valueStart, list = key === "tbl-subcap";
  if (list && /^(?:#.*)?$/.test(value)) return blockItems(rows, index, /^[ \t]*\S+[ \t]/.exec(row)[0]);
  const items = list && value.startsWith("[") ? flowItems(value, start) : [readQuoted(value, start)];
  return items?.length && items.every(Boolean) ? { items, next: index + 1 } : null;
}
