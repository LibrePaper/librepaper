import { Plugin, TextSelection } from "prosemirror-state";
import { Mapping } from "prosemirror-transform";
import { collectHtmlTables, htmlTablesArePlain, insideHtmlTable } from "./markdown-html-table.js";
import { typstRotatePresentation } from "./typst-rotate-cells.js";

function findCell($position) {
  for (let depth = $position.depth; depth > 0; depth--) {
    const node = $position.node(depth);
    if (node.type.name === "table_cell") return { node, pos: $position.before(depth), depth };
  }
  return null;
}

function tableCells(doc, tablePos, table) {
  const cells = [];
  let rowOffset = 0;
  for (let r = 0; r < table.childCount; r++) {
    const row = table.child(r);
    let cellOffset = 0;
    for (let c = 0; c < row.childCount; c++) {
      const cell = row.child(c);
      const pos = tablePos + 1 + rowOffset + 1 + cellOffset;
      if (!cell.attrs.coveredByRowspan) cells.push({ node: cell, pos });
      cellOffset += cell.nodeSize;
    }
    rowOffset += row.nodeSize;
  }
  return cells;
}

// Marks the trim's own transaction, so the planner maps its steps one by one.
export const LIST_TABLE_TRIM = "listTableTrim";

// Visit only the list-table cells inside the ranges the steps changed.
export function changedListTableCells(doc, maps, visit) {
  const mapping = new Mapping(maps);
  maps.forEach((map, index) => map.forEach((_oldFrom, _oldTo, from, to) => {
    const rest = mapping.slice(index + 1);
    doc.nodesBetween(rest.map(from, -1), rest.map(to, 1), (node, pos) => {
      if (node.type.name === "table") return node.attrs.environment === "quarto-list-table";
      if (node.type.name === "table_cell") {
        if (node.firstChild?.type.name === "paragraph") visit(node, pos);
        return false;
      }
      return !node.isTextblock;
    });
  }));
}

// A Quarto list-table cell may start with at most three spaces, and no tab,
// after its separator space. Keep this in step with `cellSpan` in
// quarto-list-table.js, which otherwise declines the whole table. The live
// padding counts too, since it is in the source but not in the visible text.
const LIST_TABLE_SPACES = 3;
const visibleCellText = cell => cell.firstChild.textBetween(0, cell.firstChild.content.size, "", "\ufffc");
// `removed` counts visible characters to leave out at the start of the cell.
function listTableCellIndent(cell, removed = 0) {
  const { leading, trailing } = cell.firstChild.attrs;
  const indent = /^[ \t]*/.exec(((leading || "") + visibleCellText(cell).slice(removed) + (trailing || "")).slice(1))[0];
  return indent.includes("\t") ? Infinity : indent.length;
}
// How many visible leading spaces and tabs must go for the cell to fit. When
// hidden padding alone is too wide this is all of them, and never any text.
function extraListTableSpaces(cell) {
  const visible = /^[ \t]*/.exec(visibleCellText(cell))[0].length;
  let count = 0;
  while (count < visible && listTableCellIndent(cell, count) > LIST_TABLE_SPACES) count++;
  return count;
}

// Source projections and undo are never touched. Nor is composition: changing
// an intermediate step would redraw the text the input method is still editing.
const leavesListTableAlone = tr => tr.getMeta("addToHistory") === false || tr.getMeta("history$") ||
  tr.getMeta("contextReconcile") || tr.getMeta("composition");

// Refuse an insertion that widens a cell past the limit. Deletions always
// pass; `trimListTableCell` and the planner remove the spaces they bring together.
function keepsListTableCells(tr) {
  if (!tr.docChanged || leavesListTableAlone(tr) || tr.steps.every(step => step.slice?.size === 0)) return true;
  let keeps = true;
  changedListTableCells(tr.doc, tr.mapping.maps, (cell, pos) => {
    const indent = listTableCellIndent(cell);
    if (indent <= LIST_TABLE_SPACES) return;
    const old = findCell(tr.before.resolve(tr.mapping.invert().map(pos + 2, -1)))?.node;
    if (!old || indent > listTableCellIndent(old)) keeps = false;
  });
  return keeps;
}

// Remove the extra visible spaces of every changed cell in one transaction.
// ProseMirror does not call this again for its own transaction; if another
// plugin appends one, the cells already fit. Each space is its own step: one
// step over the deleted text's place would have no exact source range.
function trimListTableCell(transactions, _oldState, state) {
  if (!transactions.some(tr => tr.docChanged) || transactions.some(leavesListTableAlone)) return null;
  const extra = new Map();
  changedListTableCells(state.doc, transactions.flatMap(tr => tr.mapping.maps), (cell, pos) => {
    const count = extraListTableSpaces(cell);
    if (count) extra.set(pos + 2, count);
  });
  if (!extra.size) return null;
  const tr = state.tr.setMeta(LIST_TABLE_TRIM, true);
  // From the last cell to the first, so earlier positions stay valid.
  for (const [at, count] of [...extra].sort((a, b) => b[0] - a[0])) {
    for (let i = 0; i < count; i++) tr.delete(at, at + 1);
  }
  return tr;
}

// Pasted text loses its indentation at the start of a list-table cell.
function trimListTablePaste(text, _plain, view) {
  const { $from } = view.state.selection;
  const cell = findCell($from);
  if (!cell || $from.node(cell.depth - 2).attrs.environment !== "quarto-list-table" ||
      $from.parent.textBetween(0, $from.parentOffset, "", "\ufffc").trim()) return text;
  return text.replace(/^[ \t]+(?=\S)/, "");
}

/** Navigate cells with Tab and Shift-Tab without inserting literal tab characters. */
export function tableNavigationPlugin() {
  return new Plugin({ filterTransaction: keepsListTableCells, appendTransaction: trimListTableCell, props: { transformPastedText: trimListTablePaste, handleKeyDown(view, event) {
    if (event.isComposing || event.keyCode === 229 || view.composing) return false;
    const current = findCell(view.state.selection.$head);
    if (!current) return false;
    if ((event.key === "Home" || event.key === "End") && !event.altKey && !event.ctrlKey && !event.metaKey &&
        current.node.attrs.rotateReflow === true && typstRotatePresentation(current.node.attrs.rotate, current.node.attrs.rotateReflow)) {
      const selection = view.state.selection;
      const edge = event.key === "Home" ? selection.$head.start() : selection.$head.end();
      const anchor = event.shiftKey ? selection.anchor : edge;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, anchor, edge)).scrollIntoView());
      event.preventDefault();
      return true;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      return true;
    }
    if (event.key !== "Tab") return false;
    let tableDepth = current.depth - 1;
    while (tableDepth > 0 && view.state.selection.$head.node(tableDepth).type.name !== "table") tableDepth--;
    if (!tableDepth) return false;
    const tablePos = view.state.selection.$head.before(tableDepth);
    const table = view.state.selection.$head.node(tableDepth);
    const cells = tableCells(view.state.doc, tablePos, table);
    const index = cells.findIndex(cell => cell.pos === current.pos);
    const nextIndex = index + (event.shiftKey ? -1 : 1);
    if (nextIndex < 0 || nextIndex >= cells.length) return false;
    const target = cells[nextIndex];
    const start = target.pos + 2;
    const end = target.pos + target.node.nodeSize - 1;
    const selection = TextSelection.near(view.state.doc.resolve(Math.min(start, end)), event.shiftKey ? -1 : 1);
    view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
    event.preventDefault();
    return true;
  } } });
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
