const rawIncompatibilities = new Set([
  "parse", "q-2-3", "q-2-26", "q-2-55", "q-2-56", "q-2-62", "remote-csl", "unsupported-filter",
]);

const recoverable = new Set(["q-2-3", "q-2-55", "q-2-56", "q-2-62"]);

export function classify(row) {
  const { error, stage, editor } = row;
  if (row.wrongRange > 0) return { ...row, error: "wrong-range" };
  if (row.rawParity === false) return { ...row, error: "raw-parity" };
  if (row.editorRawParity === false) return { ...row, error: "editor-raw-parity" };

  if (stage === "raw" && rawIncompatibilities.has(error) && editor !== "missing-map") {
    const { error: reason, ...record } = row;
    if (recoverable.has(reason) && editor === "mapped") return { ...record, recovered: reason };
    return { ...record, warning: reason };
  }

  if (!error && (editor === "missing-map" || editor === "compile-failed")) {
    return { ...row, error: editor };
  }
  return row;
}
