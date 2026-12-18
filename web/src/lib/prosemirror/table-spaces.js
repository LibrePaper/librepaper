import { fingerprint, pairCommittedChildren } from "../prosemirror-shared/native.js";
import { cellNode, rowNode } from "./tables.js";

/**
 * Shown text in which an escaped character such as `\%` reads the same typed or parsed.
 * Other atoms are one placeholder, also a blank one such as `\ ` or `~`, which is not a typed space.
 */
const shownText = children => (children || []).map(child => {
  const type = child.type.name || child.type;
  return type === "text" ? child.text : type === "literal" && /^\S$/.test(child.attrs.value) ? child.attrs.value : "\ufffc";
}).join("");

/**
 * Reconcile a cell that the parser cannot split on its own: one holding only
 * spaces, an emptied LaTeX cell, or a LaTeX row's first cell, whose leading
 * blanks the parser skips as indentation.
 *
 * Edits land between the live cell's own padding, so that padding still says
 * which spaces are the user's: live leading + visible text + live trailing is
 * the new cell source. Only a fixed-width Pandoc column differs, because
 * typed spaces replace padding there; it keeps the leading padding and gives
 * up trailing padding.
 */
function reconcileCell(table, cell, live) {
  const paragraph = cell.content?.[0], shown = live.firstChild;
  if (!paragraph || shown?.type.name !== "paragraph") return;
  const visible = shownText(shown.content.content);
  const left = /^[ \t]*/.exec(visible)[0];
  // An atom or line break has no text, so positions would not line up.
  if (visible.includes("\ufffc")) return;
  if (!left && (visible || table.attrs.format !== "latex")) return;
  const blank = left === visible;
  if (blank && paragraph.content?.length) return;
  const leading = shown.attrs.leading || "", trailing = shown.attrs.trailing || "";
  const { attrs } = paragraph;
  if (table.attrs.format === "latex") {
    const missing = blank
      ? leading.length + visible.length + trailing.length - attrs.raw.length
      : leading.length + left.length - attrs.leading.length;
    const from = cell.attrs.sourceFrom - missing;
    const skipped = missing > 0 && from >= 0 ? table.attrs.raw.slice(from, cell.attrs.sourceFrom) : "";
    if (skipped && /^[ \t\r\n]+$/.test(skipped)) {
      cell.attrs.sourceFrom = from;
      cell.attrs.raw = attrs.raw = skipped + attrs.raw;
      attrs.leading = skipped + attrs.leading;
    }
  }
  if (!blank) return;
  const { raw } = attrs;
  let at = leading.length;
  if (leading + visible + trailing !== raw) {
    if (!/^[ \t]*$/.test(raw) || raw.length < visible.length) return;
    at = Math.min(at, raw.length - visible.length);
    if (raw.slice(at, at + visible.length) !== visible) return;
  }
  attrs.leading = raw.slice(0, at);
  attrs.trailing = raw.slice(at + visible.length);
  paragraph.content = visible ? [{ type: "text", text: visible }] : [];
  cell.attrs.visibleText = visible;
  cell.attrs.original = fingerprint(cell);
}

/**
 * An emptied last LaTeX row without `&` or `\\` parses as the blank tail before
 * `\end`. Restore it while the live table still shows it and its exact padding
 * is there, directly after a row end.
 */
function restoreLastRow(table, live) {
  if (table.attrs.format !== "latex" || live.childCount !== table.content.length + 1 || live.lastChild.childCount !== 1) return;
  const cell = live.lastChild.firstChild, shown = cell.firstChild, visible = shown.textContent;
  // The live row must itself have been unterminated when it was parsed.
  if (cell.attrs.sourceTo !== live.attrs.closeStart || visible.trim() || shown.content.size !== visible.length) return;
  const { raw, closeStart: to } = table.attrs, padding = shown.attrs.leading + visible + shown.attrs.trailing;
  const from = to - padding.length, rowEnd = table.content.at(-1).content.at(-1).attrs.sourceTo;
  if (padding.trim() || from < rowEnd + 2 || !raw.startsWith("\\\\", rowEnd) || raw.slice(from, to) !== padding) return;
  table.content.push(rowNode(padding, [cellNode(padding, from, to, "latex", () => [], { alignment: cell.attrs.alignment })]));
}

function reconcileCells(table, live) {
  restoreLastRow(table, live);
  if (table.content?.length !== live.childCount) return;
  table.content.forEach((row, r) => {
    const liveRow = live.child(r);
    if (row.content?.length !== liveRow.childCount) return;
    row.content.forEach((cell, c) => reconcileCell(table, cell, liveRow.child(c)));
  });
}

/**
 * The parser trims cell padding. Re-expose only spaces present in the
 * committed view, so typing the next letter still maps to the same cell.
 */
export function exposeCommittedTableSpaces(node, live) {
  if (!live || node.type !== live.type.name) return;
  if (node.type === "table_cell") {
    const paragraph = node.content?.[0];
    if (!paragraph || !live.firstChild) return;
    const parsed = shownText(paragraph.content);
    const visible = shownText(live.firstChild.content.content);
    if (visible === parsed || !visible.trim()) return;
    const left = /^[ \t]*/.exec(visible)[0], right = /[ \t]*$/.exec(visible)[0];
    if (left + parsed + right !== visible) return;
    const { leading, trailing } = paragraph.attrs;
    if (!leading.endsWith(left) || !trailing.startsWith(right)) return;
    paragraph.attrs.leading = leading.slice(0, leading.length - left.length);
    paragraph.attrs.trailing = trailing.slice(right.length);
    if (left) paragraph.content.unshift({ type: "text", text: left });
    if (right) paragraph.content.push({ type: "text", text: right });
    return;
  }
  if (node.type === "table") reconcileCells(node, live);
  if (!["doc", "container", "bullet_list", "ordered_list", "list_item", "table", "table_row"].includes(node.type)) return;
  pairCommittedChildren(node, live, exposeCommittedTableSpaces);
}
