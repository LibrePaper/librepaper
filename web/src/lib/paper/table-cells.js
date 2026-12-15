import { EditorView } from "@codemirror/view";
import { getLanguage } from "../visual-markup/core/language.ts";
import { walk } from "../visual-markup/core/tokens.ts";
import { m } from "../paraglide/messages.js";

const FORMAT_LANGUAGE = { quarto: "markdown", qmd: "markdown" };
const SIMPLE_CELL_SYNTAX = {
  latex: /\\[A-Za-z@]+|[{}$]/,
  markdown: /[*_~`\[\]!<>]/,
  org: /[*_\/~=+\[\]<>]/,
  typst: /[#*_[\]{}$]/,
};

/**
 * Open a small, layout-neutral editor over a simple rendered table cell.
 * Returns false when the click is not in a cell we can map without guessing.
 */
export function startCellEdit(view, div, target, format, block) {
  if (!view.state.facet(EditorView.editable) || view.state.readOnly) return false;
  if (!(target instanceof Element) || !div.contains(target)) return false;
  const foundCell = target.closest("td, th");
  if (!(foundCell instanceof HTMLTableCellElement)) return false;
  const table = foundCell.closest("table");
  const foundRow = foundCell.parentElement;
  if (!table || div.querySelectorAll("table").length !== 1 || !div.contains(table) || !(foundRow instanceof HTMLTableRowElement)) return false;

  const languageId = FORMAT_LANGUAGE[format] ?? format;
  let language;
  try {
    language = getLanguage(languageId);
  } catch {
    return false;
  }
  const adapter = language.table;
  if (!adapter?.ranges) return false;

  const originalDoc = view.state.doc;
  const localSource = view.state.sliceDoc(block.from, block.to);
  const tokens = language.tokenize(localSource);
  if (!tokens) return false;
  const candidates = [];
  walk(tokens, token => {
    const candidate = token.kind === "table" || token.name === "mdtable" ||
      ["tabular", "tabular*", "tabularx", "tabulary", "xltabular", "longtable", "NiceTabular", "NiceTabular*", "NiceTabularX", "table", "grid"].includes(token.name ?? "");
    if (candidate) candidates.push(token);
  });
  const row = foundRow.rowIndex;
  const col = foundCell.cellIndex;
  const renderedRows = Array.from(table.rows);
  if (renderedRows.some(renderedRow =>
    Array.from(renderedRow.cells).some(sourceCell => sourceCell.colSpan !== 1 || sourceCell.rowSpan !== 1)
  )) return false;
  let range;
  for (const candidate of candidates.sort((a, b) => (a.to - a.from) - (b.to - b.from))) {
    if (adapter.editable && !adapter.editable(localSource, candidate)) continue;
    const candidateRows = adapter.ranges(localSource, candidate);
    if (candidateRows.length !== renderedRows.length || candidateRows.some((cells, index) => cells.length !== renderedRows[index].cells.length)) continue;
    const candidateRange = candidateRows[row]?.[col];
    if (!candidateRange || candidateRange.from < 0 || candidateRange.to > localSource.length) continue;
    if ((foundCell.textContent ?? "").trim() !== localSource.slice(candidateRange.from, candidateRange.to).trim()) continue;
    range = candidateRange;
    break;
  }
  if (!range || range.from < 0 || range.to > localSource.length) return false;
  const value = localSource.slice(range.from, range.to);
  if (SIMPLE_CELL_SYNTAX[languageId]?.test(value)) return false;
  const rect = foundCell.getBoundingClientRect();
  if (!rect.width || !rect.height) return false;
  const input = document.createElement("input");
  input.type = "text";
  input.className = "cm-lp-table-cell-editor";
  input.setAttribute("aria-label", m.common_table());
  input.value = value;
  Object.assign(input.style, {
    position: "fixed",
    zIndex: "2147483647",
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${Math.max(72, rect.width)}px`,
    height: `${Math.max(28, rect.height)}px`,
    boxSizing: "border-box",
    margin: "0",
    padding: "2px 6px",
    border: "2px solid var(--color-focus, currentColor)",
    borderRadius: "3px",
    background: "var(--color-shell)",
    color: "var(--color-text)",
    font: "inherit",
    lineHeight: "normal",
  });
  document.body.append(input);

  let finished = false;
  const onScroll = () => finish(false);
  const finish = (commit, refocus = false) => {
    if (finished) return;
    finished = true;
    input.remove();
    window.removeEventListener("scroll", onScroll, true);
    if (commit && view.state.doc === originalDoc && view.state.facet(EditorView.editable) && !view.state.readOnly) {
      view.dispatch({
        changes: { from: block.from + range.from, to: block.from + range.to, insert: input.value },
        selection: { anchor: block.from + range.from + input.value.length },
        userEvent: "input",
      });
    }
    if (refocus) view.focus();
  };
  input.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      finish(true, true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      finish(false, true);
    }
  });
  input.addEventListener("blur", () => finish(false), { once: true });
  window.addEventListener("scroll", onScroll, { once: true, capture: true });
  input.focus();
  input.select();
  return true;
}
