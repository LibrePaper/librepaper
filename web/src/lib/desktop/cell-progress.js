// Where a document's code has got to, read from the output a build tool has
// printed so far. Pure: it looks at a log tail and a format and answers with
// the latest position it can find, or null.
//
// Recognised (Quarto only; the others print nothing of the kind):
//   knitr, through Quarto's R engine: the progress bar knitr redraws for each
//   chunk, `  |.....     |  25% [chunk-label]`, between `processing file: x.qmd`
//   and `output file: x.knit.md`. It counts percent of the document, not
//   chunks, so the answer has `unit: "percent"` and a total of 100.
//   Jupyter, through Quarto: `  Cell 3/12: 'label'...` and `  Cell 3/12...Done`.
// Calepin (Typst) prints no per-chunk line that this repository documents, so
// Typst answers null.

/** @typedef {{ done: number, total: number, label: string, unit: "cell" | "percent" }} CellProgress */

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
const KNITR_BAR = /^\s*\|[^|]*\|\s*(\d{1,3})%(?:\s*\[([^\]]*)\])?\s*$/;
const JUPYTER_CELL = /\bCell\s+(\d+)\s*\/\s*(\d+)(?::\s*'([^']*)')?/;
const PROCESSING = /^\s*processing file:\s*\S/;
const OUTPUT_FILE = /^\s*output file:\s*\S/;

/** @param {string} logTail @param {string} format @returns {CellProgress | null} */
export function cellProgress(logTail, format) {
  if (format !== "quarto" || typeof logTail !== "string" || !logTail) return null;
  const lines = logTail.replace(ANSI, "").split(/[\r\n]+/);
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index];
    const bar = KNITR_BAR.exec(line);
    if (bar) {
      return { done: Math.min(100, Number(bar[1])), total: 100, label: bar[2] ?? "", unit: "percent" };
    }
    const cell = JUPYTER_CELL.exec(line);
    if (cell && Number(cell[2]) > 0) {
      const total = Number(cell[2]);
      return { done: Math.min(total, Number(cell[1])), total, label: cell[3] ?? "", unit: "cell" };
    }
    if (OUTPUT_FILE.test(line)) return { done: 100, total: 100, label: "", unit: "percent" };
    if (PROCESSING.test(line)) return { done: 0, total: 100, label: "", unit: "percent" };
  }
  return null;
}
