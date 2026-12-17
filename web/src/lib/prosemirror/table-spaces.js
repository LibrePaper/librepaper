import { fingerprint } from "./native.js";

/**
 * Reconcile a cell that the parser cannot split on its own: one holding only
 * spaces, or a LaTeX row's first cell, whose leading spaces the parser skips
 * as indentation.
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
  const visible = shown.textContent;
  const left = /^[ \t]*/.exec(visible)[0];
  // An atom or line break has no text, so positions would not line up.
  if (!left || shown.content.size !== visible.length) return;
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
    if (skipped && /^[ \t]+$/.test(skipped)) {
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
  paragraph.content = [{ type: "text", text: visible }];
  cell.attrs.visibleText = visible;
  cell.attrs.original = fingerprint(cell);
}

function reconcileCells(table, live) {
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
    const parsed = (paragraph.content || []).map(child => child.text || "").join("");
    const visible = live.firstChild.textContent;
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
  if (!["doc", "container", "bullet_list", "ordered_list", "list_item", "table", "table_row"].includes(node.type) || node.content?.length !== live.childCount) return;
  node.content?.forEach((child, i) => exposeCommittedTableSpaces(child, live.child(i)));
}
