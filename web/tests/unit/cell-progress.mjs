// Cell progress read from a build tool's output so far.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cellProgress } from "../../src/lib/desktop/cell-progress.js";

test("knitr's progress bar gives the latest percent and chunk", () => {
  const log = [
    "processing file: paper.qmd",
    "  |..........                                   |  20% [setup]",
    "  |...................                           |  40% [unnamed-chunk-1]",
    "  |...............................               |  60% [model-fit]",
  ].join("\n");
  assert.deepEqual(cellProgress(log, "quarto"), { done: 60, total: 100, label: "model-fit", unit: "percent" });
});

test("a knitr bar redrawn with carriage returns and colors is read", () => {
  const log = "\u001b[0m  |....      |  25% [a]\r  |.......   |  50% [b]\r";
  assert.equal(cellProgress(log, "quarto")?.label, "b");
});

test("processing file starts at zero and output file ends at one hundred", () => {
  assert.deepEqual(cellProgress("processing file: paper.qmd\n", "quarto"), { done: 0, total: 100, label: "", unit: "percent" });
  const done = "processing file: paper.qmd\n  |....|  90% [x]\noutput file: paper.knit.md\n";
  assert.equal(cellProgress(done, "quarto")?.done, 100);
});

test("Quarto's Jupyter cell lines give done, total and label", () => {
  const log = "Executing 'paper.ipynb'\n  Cell 1/12: 'setup'...Done\n  Cell 2/12...Done\n  Cell 3/12: 'fit-model'...";
  assert.deepEqual(cellProgress(log, "quarto"), { done: 3, total: 12, label: "fit-model", unit: "cell" });
  assert.deepEqual(cellProgress("  Cell 2/12...Done", "quarto"), { done: 2, total: 12, label: "", unit: "cell" });
});

test("other formats and unrelated output give null", () => {
  assert.equal(cellProgress("  Cell 3/12: 'x'...", "typst"), null);
  assert.equal(cellProgress("  |...|  25% [x]", "latex"), null);
  assert.equal(cellProgress("This is pdfTeX\n(./main.tex", "quarto"), null);
  assert.equal(cellProgress("", "quarto"), null);
});
